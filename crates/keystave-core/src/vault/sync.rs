use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use crate::ast::{
    parse_case_markdown, parse_principles_markdown, parse_what_if_markdown, ParsedWhatIfDoc,
};
use crate::error::{KeystaveError, Result};
use crate::mode::ModeSchema;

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

pub(super) fn parse_branch(path: &Path, raw: &str) -> Result<ParsedWhatIfDoc> {
    let mut doc = parse_what_if_markdown(raw)?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    let slug = Vault::what_if_slug(name)?;
    let expected = format!("what-if/{slug}");
    if doc.frontmatter.branch == "what-if/" {
        doc.frontmatter.branch.clone_from(&expected);
    }
    if doc.frontmatter.branch != expected || name != format!("{slug}.md") {
        return Err(KeystaveError::InvalidInput(format!(
            "What-if branch conflict: {name} declares '{}', expected '{expected}' in {slug}.md",
            doc.frontmatter.branch
        )));
    }
    Ok(doc)
}

impl Vault {
    /// Coordinate writers before reading the baseline. Nested operations use their
    /// caller's transaction and the graph methods use savepoints for local rollback.
    pub(super) fn with_index_transaction<T>(
        &mut self,
        apply: impl FnOnce(&mut Self) -> Result<T>,
    ) -> Result<T> {
        self.index_change(apply, |_| true)
    }

    // Source-only transactions can move a verified citation without a
    // topology change. Let the operation report whether the graph changed.
    pub(super) fn index_change<T>(
        &mut self,
        apply: impl FnOnce(&mut Self) -> Result<T>,
        graph_changed: impl FnOnce(&T) -> bool,
    ) -> Result<T> {
        self.index_transaction(Self::replay_unread_proofs, apply, graph_changed)
    }

    fn index_transaction<T>(
        &mut self,
        prepare: impl FnOnce(&mut Self) -> Result<bool>,
        apply: impl FnOnce(&mut Self) -> Result<T>,
        graph_changed: impl FnOnce(&T) -> bool,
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
        let before = tx.0.db.connection().total_changes();
        let replayed = prepare(tx.0)?;
        let result = apply(tx.0)?;
        let mut projection_changed = false;
        if let Some(batch) = &tx.0.pending_files {
            for path in batch.changed_sources() {
                projection_changed |= tx.0.refresh_causes(path)?;
            }
        }
        if projection_changed {
            tx.0.sync_what_if_branches()?;
        }
        // Compare within the outermost transaction only. A nested sync, including
        // branch replay, participates in its caller's single atomic revision.
        if tx.0.db.connection().total_changes() != before {
            let (graph, files) =
                tx.0.pending_files
                    .as_ref()
                    .map(|batch| (batch.affects_graph(), batch.affects_files()))
                    .unwrap_or_else(|| (graph_changed(&result), true));
            tx.0.db
                .advance_project_revision(graph || projection_changed || replayed, files)?;
        }
        // Sample under the lock, publish only after commit. Sampling after
        // COMMIT could acknowledge another writer's unverified projection.
        let generation = tx.0.db.project_revision()?.generation;
        tx.0.db.connection().execute_batch("COMMIT")?;
        tx.0.verified_generation = Some(generation);
        Ok(result)
    }

    /// Check a shared index before a graph read. The host can use the
    /// return value to rebind authenticated history after an external rebuild.
    pub fn refresh_external_projection(&mut self) -> Result<bool> {
        if self.db.is_read_only_newer_version()
            || !self.db.connection().is_autocommit()
            || Some(self.db.project_revision()?.generation) == self.verified_generation
        {
            return Ok(false);
        }
        self.index_change(|_| Ok(()), |_| false)?;
        Ok(true)
    }

    // A legacy writer may have used this project since it was opened.
    // Restore its affected cases before the caller checks or writes a claim.
    fn replay_unread_proofs(&mut self) -> Result<bool> {
        let external = Some(self.db.project_revision()?.generation) != self.verified_generation;
        let paths = self.db.unread_proof_cases(external)?;
        let replay = !paths.is_empty();
        if !replay && !external {
            return Ok(false);
        }
        let mode = self.active_mode_schema()?;
        for rel in paths {
            let path = Self::resolve_rel_path_in_root(&self.root, &rel)?;
            if path.try_exists()? {
                self.sync_file_with_mode(&path, false, &mode)?;
            } else {
                self.db.forget_document(&rel)?;
            }
        }
        let changed = self.refresh_all_causes(replay)?;
        if changed {
            self.sync_what_if_branches_inner(&mode)?;
        }
        Ok(changed)
    }

    pub fn sync_all(&mut self) -> Result<(usize, usize)> {
        self.with_index_transaction(|vault| {
            let mode = vault.active_mode_schema()?;
            vault.sync_all_inner(&mode, true)
        })
    }

    // A replacement must not inspect or replay the previous projection.
    pub(super) fn reset_and_sync_index<T>(
        &mut self,
        inspect: impl FnOnce(&Self, (usize, usize)) -> Result<T>,
    ) -> Result<T> {
        self.index_transaction(
            |_| Ok(false),
            |vault| {
                vault.invalidate_mode_cache();
                let mode = vault.active_mode_schema()?;
                vault.db.reset_derived_schema(&mode)?;
                let counts = vault.sync_all_inner(&mode, true)?;
                inspect(vault, counts)
            },
            |_| true,
        )
    }

    pub(super) fn sync_for_extraction(&mut self, path: &str) -> Result<()> {
        self.with_index_transaction(|vault| {
            let mode = vault.active_mode_schema()?;
            vault.refresh_causes(path)?;
            vault.sync_all_inner(&mode, false)?;
            Ok(())
        })
    }

    fn sync_all_inner(&mut self, mode: &ModeSchema, check_sources: bool) -> Result<(usize, usize)> {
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
            if self.sync_file_with_mode(&path, false, mode)? {
                principles_synced += 1;
            }
        }

        let mut cases_synced = cases_forgotten;
        let cases_dir = self.root.join(".keystave").join("cases");
        for path in markdown_paths(&cases_dir)? {
            if self.sync_file_with_mode(&path, false, mode)? {
                cases_synced += 1;
            }
        }

        if check_sources || cases_synced > 0 {
            self.refresh_all_causes(cases_synced > 0)?;
        }
        self.sync_what_if_branches_inner(mode)?;

        Ok((cases_synced, principles_synced))
    }

    /// Returns the number of branches replayed or removed. Unchanged projections
    /// are reused across connections and never write to the index.
    pub fn sync_what_if_branches(&mut self) -> Result<usize> {
        self.with_index_transaction(|vault| {
            let mode = vault.active_mode_schema()?;
            vault.sync_what_if_branches_inner(&mode)
        })
    }

    pub(super) fn what_if_documents(
        &self,
    ) -> Result<BTreeMap<String, (ParsedWhatIfDoc, blake3::Hash)>> {
        let what_if_dir = self.root.join(".keystave").join("what-if");
        let disk_files = markdown_paths(&what_if_dir)?;

        // Validate every declaration against its unique filename before replacing
        // any projection. A stray copy must never win by directory sort order.
        let mut parsed_docs = BTreeMap::new();
        for path in disk_files {
            if path
                .file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with('.'))
            {
                continue;
            }
            let raw = fs::read_to_string(&path)?;
            let doc = parse_branch(&path, &raw)?;
            parsed_docs.insert(
                doc.frontmatter.branch.clone(),
                (doc, blake3::hash(raw.as_bytes())),
            );
        }

        Ok(parsed_docs)
    }

    fn sync_what_if_branches_inner(&mut self, mode: &ModeSchema) -> Result<usize> {
        let parsed_docs = self.what_if_documents()?;
        let mut removed = 0;
        for existing_branch in self.db.what_if_branch_ids()? {
            if !parsed_docs.contains_key(&existing_branch) {
                removed += usize::from(self.db.forget_what_if_branch(&existing_branch)?);
            }
        }

        Ok(removed
            + self
                .db
                .sync_what_if_projections(parsed_docs.into_values(), mode)?)
    }

    pub fn sync_file(&mut self, file_path: &Path) -> Result<bool> {
        self.index_change(
            |vault| vault.sync_file_inner(file_path, true),
            |changed| *changed,
        )
    }

    pub(super) fn sync_file_inner(
        &mut self,
        file_path: &Path,
        replay_what_if: bool,
    ) -> Result<bool> {
        let mode = self.active_mode_schema()?;
        self.sync_file_with_mode(file_path, replay_what_if, &mode)
    }

    fn sync_file_with_mode(
        &mut self,
        file_path: &Path,
        replay_what_if: bool,
        mode: &ModeSchema,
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
        let content_hash = blake3::hash(raw.as_bytes());
        let rel_path = Self::rel_path_from_abs(&self.root, &canon_abs).unwrap_or_else(|| {
            canon_abs
                .strip_prefix(&self.root)
                .unwrap_or(file_path)
                .to_string_lossy()
                .replace('\\', "/")
        });

        if rel_path.starts_with("sources/") {
            if !replay_what_if {
                return Ok(false);
            }
            let changed = self.refresh_causes(&rel_path)?;
            if changed {
                self.sync_what_if_branches_inner(mode)?;
            }
            Ok(changed)
        } else if rel_path.starts_with("principles/") {
            let doc = parse_principles_markdown(&raw)?;
            self.db
                .sync_principles_doc(&rel_path, content_hash.to_hex().as_str(), &doc)
        } else if rel_path.starts_with("what-if/") {
            let doc = parse_branch(&canon_abs, &raw)?;
            let mut docs = self.what_if_documents()?;
            let entry = docs.remove(&doc.frontmatter.branch).ok_or_else(|| {
                KeystaveError::InvalidInput(format!("Missing branch file {rel_path}"))
            })?;
            Ok(self.db.sync_what_if_projections([entry], mode)? > 0)
        } else if rel_path.starts_with(".keystave/project.json")
            || rel_path.starts_with(".keystave/modes/")
            || rel_path.starts_with(".keystave/config.toml")
        {
            let before = self.db.connection().total_changes();
            if replay_what_if {
                self.sync_what_if_branches_inner(mode)?;
            }
            Ok(self.db.connection().total_changes() != before)
        } else {
            let doc = parse_case_markdown(&raw)?;
            let changed =
                self.db
                    .index_case_doc(&rel_path, content_hash.to_hex().as_str(), &doc, mode)?;
            if changed && replay_what_if {
                self.refresh_all_causes(true)?;
                self.sync_what_if_branches_inner(mode)?;
            }
            Ok(changed)
        }
    }

    pub fn rebuild(&mut self) -> Result<RebuildStats> {
        let start = Instant::now();
        self.check_writable()?;
        let ((cases_synced, principles_synced), snapshot_hash) =
            self.reset_and_sync_index(|vault, counts| Ok((counts, vault.db.snapshot_hash()?)))?;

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
        self.refresh_external_projection()?;
        let mode_schema = self.active_mode_schema()?;
        // A view refresh stays available when an open project has just been
        // upgraded, but its cached coordinates must not touch that database.
        let persist_to_sqlite = persist_to_sqlite && !self.is_read_only_newer_format();
        self.db
            .compute_scene_layout(&mode_schema, include_what_if_branches, persist_to_sqlite)
    }

    pub fn snapshot_hash(&self) -> Result<String> {
        self.db.snapshot_hash()
    }
}
