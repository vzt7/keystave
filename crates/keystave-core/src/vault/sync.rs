use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use crate::ast::{
    parse_case_markdown, parse_principles_markdown, parse_what_if_markdown, ParsedWhatIfDoc,
};
use crate::error::Result;

use super::{RebuildStats, Vault};

// A rusqlite Transaction borrows the connection and would prevent the callback from
// using the rest of Vault. Keep the entire Vault borrowed until commit or rollback.
struct IndexTransaction<'a>(&'a mut Vault);

impl Drop for IndexTransaction<'_> {
    fn drop(&mut self) {
        let conn = self.0.db.connection();
        if !conn.is_autocommit() {
            let _ = conn.execute_batch("ROLLBACK");
        }
    }
}

fn markdown_paths(dir: &Path) -> Result<Vec<PathBuf>> {
    let mut paths = Vec::new();
    if dir.try_exists()? {
        for entry in fs::read_dir(dir)? {
            let path = entry?.path();
            if path.extension().is_some_and(|s| s == "md") {
                paths.push(path);
            }
        }
        paths.sort();
    }
    Ok(paths)
}

impl Vault {
    /// Coordinate writers before reading the baseline. Nested operations use their
    /// caller's transaction and the graph methods use savepoints for local rollback.
    pub(super) fn with_index_transaction<T>(
        &mut self,
        apply: impl FnOnce(&mut Self) -> Result<T>,
    ) -> Result<T> {
        if !self.db.connection().is_autocommit() {
            return apply(self);
        }
        // A failed file batch restores its files *after* the SQL rollback. Take the
        // same writer lock before reading Markdown so sync never indexes those bytes.
        let _lock = if self.pending_files.is_none() && !self.db.is_read_only_newer_version() {
            let lock = self.writer_lock()?;
            self.check_writable()?;
            if self.journal_path().try_exists()? {
                self.db.check_index_version()?;
                self.recover_locked()?;
            }
            Some(lock)
        } else {
            None
        };
        self.db.connection().execute_batch("BEGIN IMMEDIATE")?;
        let tx = IndexTransaction(self);
        tx.0.db.check_index_version()?;
        let result = apply(tx.0)?;
        tx.0.db.connection().execute_batch("COMMIT")?;
        Ok(result)
    }

    pub fn sync_all(&mut self) -> Result<(usize, usize)> {
        self.with_index_transaction(Self::sync_all_inner)
    }

    fn sync_all_inner(&mut self) -> Result<(usize, usize)> {
        let (mut cases_forgotten, mut principles_forgotten) = (0usize, 0usize);
        for rel_path in self.db.indexed_document_paths()? {
            let physical = Self::resolve_rel_path_in_root(&self.root, &rel_path)
                .unwrap_or_else(|_| self.root.join(&rel_path));
            if !physical.try_exists()? && self.db.forget_document(&rel_path)? {
                if rel_path.starts_with("principles/") {
                    principles_forgotten += 1;
                } else {
                    cases_forgotten += 1;
                }
            }
        }

        let mut principles_synced = principles_forgotten;
        let principles_dir = self.root.join(".keystave").join("principles");
        for path in markdown_paths(&principles_dir)? {
            if self.sync_file_inner(&path, false)? {
                principles_synced += 1;
            }
        }

        let mut cases_synced = cases_forgotten;
        let cases_dir = self.root.join(".keystave").join("cases");
        for path in markdown_paths(&cases_dir)? {
            if self.sync_file_inner(&path, false)? {
                cases_synced += 1;
            }
        }

        self.sync_what_if_branches_inner()?;

        Ok((cases_synced, principles_synced))
    }

    /// Replays all `.keystave/what-if/*.md` files over the current `main` baseline in SQLite and
    /// drops any SQLite `what-if/*` branch whose file was deleted on disk.
    pub fn sync_what_if_branches(&mut self) -> Result<usize> {
        self.with_index_transaction(Self::sync_what_if_branches_inner)
    }

    fn sync_what_if_branches_inner(&mut self) -> Result<usize> {
        let what_if_dir = self.root.join(".keystave").join("what-if");
        let disk_files = markdown_paths(&what_if_dir)?;

        let mut on_disk_branches: BTreeSet<String> = BTreeSet::new();
        let mut parsed_docs: Vec<ParsedWhatIfDoc> = Vec::with_capacity(disk_files.len());
        for path in disk_files {
            if path
                .file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with('.'))
            {
                continue;
            }
            let raw = fs::read_to_string(&path)?;
            let mut doc = parse_what_if_markdown(&raw)?;
            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                if doc.frontmatter.branch.trim().is_empty() || doc.frontmatter.branch == "what-if/"
                {
                    doc.frontmatter.branch = format!("what-if/{stem}");
                }
            }
            on_disk_branches.insert(doc.frontmatter.branch.clone());
            parsed_docs.push(doc);
        }

        for existing_branch in self.db.what_if_branch_ids()? {
            if !on_disk_branches.contains(&existing_branch) {
                let _ = self.db.forget_what_if_branch(&existing_branch)?;
            }
        }

        if parsed_docs.is_empty() {
            return Ok(0);
        }
        let mode_schema = self.active_mode_schema()?;
        let count = parsed_docs.len();
        for doc in &parsed_docs {
            self.db.sync_what_if_doc(doc, &mode_schema)?;
        }
        Ok(count)
    }

    pub fn sync_file(&mut self, file_path: &Path) -> Result<bool> {
        self.with_index_transaction(|vault| vault.sync_file_inner(file_path, true))
    }

    pub(super) fn sync_file_inner(
        &mut self,
        file_path: &Path,
        replay_what_if: bool,
    ) -> Result<bool> {
        let abs_path = if file_path.is_absolute() {
            file_path.to_path_buf()
        } else if self.root.join(file_path).exists() {
            self.root.join(file_path)
        } else if let Ok(resolved) =
            Self::resolve_rel_path_in_root(&self.root, &file_path.to_string_lossy())
        {
            resolved
        } else if file_path.exists() {
            file_path.to_path_buf()
        } else {
            self.root.join(file_path)
        };
        let canon_abs = fs::canonicalize(&abs_path).unwrap_or_else(|_| abs_path.clone());
        let raw = fs::read_to_string(&canon_abs)?;
        let content_hash = blake3::hash(raw.as_bytes()).to_hex().to_string();
        let rel_path = Self::rel_path_from_abs(&self.root, &canon_abs).unwrap_or_else(|| {
            canon_abs
                .strip_prefix(&self.root)
                .unwrap_or(file_path)
                .to_string_lossy()
                .replace('\\', "/")
        });

        if rel_path.starts_with("sources/") {
            Ok(false)
        } else if rel_path.starts_with("principles/") {
            let doc = parse_principles_markdown(&raw)?;
            self.db.sync_principles_doc(&rel_path, &content_hash, &doc)
        } else if rel_path.starts_with("what-if/") {
            let doc = parse_what_if_markdown(&raw)?;
            let mode_schema = self.active_mode_schema()?;
            self.db.sync_what_if_doc(&doc, &mode_schema)?;
            Ok(true)
        } else if rel_path.starts_with(".keystave/project.json")
            || rel_path.starts_with(".keystave/modes/")
            || rel_path.starts_with(".keystave/config.toml")
        {
            Ok(false)
        } else {
            let doc = parse_case_markdown(&raw)?;
            let mode_schema = self.active_mode_schema()?;
            let changed = self
                .db
                .sync_case_doc(&rel_path, &content_hash, &doc, &mode_schema)?;
            if changed && replay_what_if {
                self.sync_what_if_branches_inner()?;
            }
            Ok(changed)
        }
    }

    pub fn rebuild(&mut self) -> Result<RebuildStats> {
        let start = Instant::now();
        self.check_writable()?;
        let ((cases_synced, principles_synced), snapshot_hash) =
            self.with_index_transaction(|vault| {
                vault.invalidate_mode_cache();
                vault.db.reset_derived_schema()?;
                let counts = vault.sync_all_inner()?;
                Ok((counts, vault.db.snapshot_hash()?))
            })?;

        Ok(RebuildStats {
            cases_synced,
            principles_synced,
            snapshot_hash,
            elapsed_micros: start.elapsed().as_micros(),
        })
    }

    pub fn compute_layout(
        &mut self,
        include_what_if_branches: bool,
        persist_to_sqlite: bool,
    ) -> Result<crate::layout::SceneLayout> {
        let mode_schema = self.active_mode_schema()?;
        self.db
            .compute_scene_layout(&mode_schema, include_what_if_branches, persist_to_sqlite)
    }

    pub fn snapshot_hash(&self) -> Result<String> {
        self.db.snapshot_hash()
    }
}
