//! Undo validates the complete write set against disk before restoring any file.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use super::batch::read_optional;
use super::{UndoResponse, Vault};
use crate::error::{KeystaveError, Result};
use crate::graph::{BranchWhatIfRequest, GraphDb, MutationFileSnapshot};
use crate::mode::is_valid_mode_id;

impl Vault {
    /// Mutation records can also contain the two metadata paths used by mode changes.
    /// Never fall back to joining an unrecognized path from a journal or log onto the root.
    pub(super) fn mutation_path(&self, rel: &str) -> Result<PathBuf> {
        let mode_file = rel
            .strip_prefix(".keystave/modes/")
            .and_then(|name| name.strip_suffix(".yml"))
            .is_some_and(is_valid_mode_id);
        let path = if rel == ".keystave/project.json" || mode_file {
            let path = self.root.join(rel);
            Self::verify_within_root(&self.root, &path, false)?;
            path
        } else {
            Self::resolve_rel_path_in_root(&self.root, rel)?
        };
        if path.is_symlink() {
            return Err(KeystaveError::InvalidInput(format!(
                "Cannot replace a symbolic link: {rel}"
            )));
        }
        Ok(path)
    }

    /// Sandbox history cannot affect main, sources or another sandbox.
    pub fn undo_in_branch(
        &mut self,
        mutation_id: Option<&str>,
        branch: &str,
    ) -> Result<UndoResponse> {
        if branch == "main" {
            return self.undo_mutation(mutation_id);
        }
        self.with_write_batch(|vault| {
            let (_, rel, _) = vault.normalize_what_if_branch_and_path(branch)?;
            vault.undo_mutation_inner(mutation_id, Some(&rel), false)
        })
    }

    pub fn undo_from_tool(&mut self, id: &str, branch: &str) -> Result<UndoResponse> {
        if branch != "main" {
            return self.undo_in_branch(Some(id), branch);
        }
        self.with_write_batch(|v| v.undo_mutation_inner(Some(id), None, true))
    }

    pub(super) fn undo_mutation_inner(
        &mut self,
        mutation_id: Option<&str>,
        branch_path: Option<&str>,
        via_tool: bool,
    ) -> Result<UndoResponse> {
        let mut entry = self
            .db
            .undoable_mutation(mutation_id)?
            .ok_or(KeystaveError::NothingToUndo)?;
        if branch_path.is_some_and(|rel| {
            entry.source_move.is_some()
                || !entry.what_if_snapshot_json.is_empty()
                || entry.file_path != rel
                || entry.snapshots.is_empty()
                || entry.snapshots.iter().any(|s| s.rel_path != rel)
        }) {
            return Err(KeystaveError::InvalidInput(
                "Switch to main to undo changes outside this sandbox".into(),
            ));
        }
        if entry.source_channel == "explorer-move" && entry.source_move.is_none() {
            return Err(KeystaveError::InvalidInput(
                "This legacy move has no original source snapshot. Move the source back manually."
                    .into(),
            ));
        }
        let discard = is_discard(&entry.source_channel);
        // Early what-if entries predate file-backed branches. Recreate them only if
        // their path is still vacant. Discards stored a preview in previous_markdown.
        let legacy_branch = if entry.what_if_snapshot_json.trim().is_empty() {
            None
        } else {
            let req: BranchWhatIfRequest = serde_json::from_str(&entry.what_if_snapshot_json)?;
            let (_, rel, _) = self.normalize_what_if_branch_and_path(&req.branch_id)?;
            if self.mutation_path(&rel)?.try_exists()? {
                return Err(undo_conflict(&rel));
            }
            Some((req, rel))
        };

        if entry.snapshots.is_empty() && !discard && entry.source_move.is_none() {
            // Old single-file writes do not distinguish an empty file from a missing one.
            // Only a snapshot with an explicit null may authorize deletion.
            entry.snapshots.push(MutationFileSnapshot {
                rel_path: entry.file_path.clone(),
                previous_markdown: Some(entry.previous_markdown),
            });
        }
        if legacy_branch.is_none()
            && entry.source_move.is_none()
            && !entry
                .snapshots
                .iter()
                .any(|snap| snap.rel_path == entry.file_path)
        {
            return Err(undo_conflict(&entry.file_path));
        }

        // Only an explicit selection can reach past a newer pending write.
        if mutation_id.is_some() {
            let targets = entry.snapshots.iter().map(|snap| snap.rel_path.as_str());
            self.check_later_writes(
                &entry.mutation_id,
                targets
                    .chain(legacy_branch.iter().map(|(_, rel)| rel.as_str()))
                    .chain(
                        entry
                            .source_move
                            .iter()
                            .flat_map(|m| [m.from.as_str(), m.to.as_str()]),
                    ),
            )?;
        }

        let current = entry
            .snapshots
            .iter()
            .map(|snap| read_optional(&self.mutation_path(&snap.rel_path)?))
            .collect::<Result<Vec<_>>>()?;
        // A discarded branch must be absent even if a recreated file happens to
        // contain the exact text used as the legacy digest input (the branch ID).
        if discard && current.iter().any(Option::is_some) {
            return Err(undo_conflict(&entry.file_path));
        }
        let digest = GraphDb::mutation_after_hash(
            entry
                .snapshots
                .iter()
                .zip(&current)
                .map(|(snap, text)| (snap.rel_path.as_str(), text.as_deref())),
        );
        if let Some(movement) = &entry.source_move {
            if movement.after_hash(&digest, &entry.snapshots)? != entry.after_hash {
                return Err(undo_conflict(&entry.file_path));
            }
            // A later extraction can have introduced a reference in a completely
            // different document without changing the moved source itself.
            for change in self.citation_updates(&movement.to, &movement.from, movement.directory)? {
                if !entry
                    .snapshots
                    .iter()
                    .any(|s| s.rel_path == change.rel_path)
                {
                    return Err(undo_conflict(&change.rel_path));
                }
            }
        } else if !entry.snapshots.is_empty()
            && digest != entry.after_hash
            && !legacy_branch_digest_matches(&entry.snapshots, &current, &entry.after_hash, discard)
        {
            let files = entry
                .snapshots
                .iter()
                .map(|s| s.rel_path.as_str())
                .collect::<Vec<_>>();
            return Err(undo_conflict(&files.join(", ")));
        }

        // Validate every destination before restoring any of them.
        if via_tool {
            for (snap, content) in entry.snapshots.iter().zip(&current) {
                if snap.rel_path.starts_with("cases/") {
                    self.check_tool_undo(content.as_deref(), snap.previous_markdown.as_deref())?;
                }
            }
        }
        if let Some(movement) = &entry.source_move {
            self.rename_source(&movement.inverse())?;
        }
        for (snap, content) in entry.snapshots.iter().zip(&current) {
            self.replace_file(
                &snap.rel_path,
                content.as_deref(),
                snap.previous_markdown.as_deref(),
            )?;
        }

        let mut mode_files_restored = false;
        let mut cases_changed = false;
        // Promotion can move an existing ID from a case to principles. Release
        // the promoted ID before validating the restored case's uniqueness.
        entry
            .snapshots
            .sort_by_key(|s| !s.rel_path.starts_with("principles/"));
        for snap in &entry.snapshots {
            cases_changed |= snap.rel_path.starts_with("cases/");
            if snap.rel_path.starts_with(".keystave/") {
                mode_files_restored = true;
            } else if snap.previous_markdown.is_some() {
                self.sync_file_inner(&self.mutation_path(&snap.rel_path)?, false)?;
            } else {
                self.db.forget_document(&snap.rel_path)?;
            }
        }
        if mode_files_restored {
            self.invalidate_mode_cache();
            let schema = self.active_mode_schema()?;
            self.db.reclassify_nodes_with_mode(&schema)?;
        }
        // Replay once, after every mainline change (including deletions) is indexed.
        if cases_changed || mode_files_restored {
            self.refresh_all_causes(cases_changed)?;
            self.sync_what_if_branches()?;
        }
        if let Some((req, _)) = legacy_branch {
            self.branch_what_if(&req)?;
        }
        self.db.mark_mutation_undone(&entry.mutation_id)?;
        Ok(UndoResponse {
            mutation_id: entry.mutation_id,
            case_id: entry.case_id,
            file_path: entry.file_path,
        })
    }

    /// Matching bytes alone cannot distinguish A → B → A. Check the complete write
    /// sets under the same writer lock and transaction as restoration. The log's
    /// rowid defines insertion order even if timestamps tie or clocks move backwards.
    fn check_later_writes<'a>(
        &self,
        mutation_id: &str,
        targets: impl Iterator<Item = &'a str>,
    ) -> Result<()> {
        // Skip decoding potentially large Markdown before-images in unrelated rows.
        #[derive(serde::Deserialize)]
        struct SnapshotTarget {
            rel_path: String,
        }

        let path_key = |rel: &str| {
            let path = if rel.starts_with("sources/") {
                Self::resolve_source_dir_in_root(self.root(), rel)?.1
            } else {
                self.mutation_path(rel)?
            };
            UndoPath::resolve(&path)
        };
        let targets = targets.map(path_key).collect::<Result<HashSet<_>>>()?;
        let mut checked = HashSet::new();
        let mut check = |rel: String| -> Result<()> {
            if !checked.contains(&rel) {
                let path = path_key(&rel)?;
                if path.overlaps(&targets, case_insensitive)? {
                    return Err(KeystaveError::InvalidInput(format!(
                        "Undo conflict: a later edit to {rel} is still pending. No files restored."
                    )));
                }
                checked.insert(rel);
            }
            Ok(())
        };

        let mut stmt = self.db.connection().prepare_cached(
            "SELECT file_path, files_snapshot_json, what_if_snapshot_json, source_channel
             FROM mutation_log WHERE undone = 0 AND rowid > (
                 SELECT rowid FROM mutation_log WHERE mutation_id = ?1
             )",
        )?;
        let mut rows = stmt.query([mutation_id])?;
        while let Some(row) = rows.next()? {
            let legacy: String = row.get(2)?;
            if !legacy.trim().is_empty() {
                let req: BranchWhatIfRequest = serde_json::from_str(&legacy)?;
                check(self.normalize_what_if_branch_and_path(&req.branch_id)?.1)?;
                // Before file-backed branches, a discard named the parent case
                // solely for display. It only affected the branch.
                if is_discard(&row.get::<_, String>(3)?) {
                    continue;
                }
            }
            check(row.get(0)?)?;
            let (movement, files) = serde_json::from_str::<
                crate::graph::MutationFiles<SnapshotTarget>,
            >(&row.get::<_, String>(1)?)?
            .split();
            if let Some(m) = movement {
                check(m.from)?;
                check(m.to)?;
            }
            for file in files {
                check(file.rel_path)?;
            }
        }
        Ok(())
    }
}

/// A removed file no longer has a canonical path, but its nearest existing
/// ancestor identifies the directory whose lookup rules govern the missing tail.
#[derive(Hash, Eq, PartialEq)]
struct UndoPath {
    anchor: PathBuf,
    missing: PathBuf,
}

impl UndoPath {
    fn resolve(path: &Path) -> Result<Self> {
        for ancestor in path.ancestors() {
            match ancestor.canonicalize() {
                Ok(anchor) => {
                    return Ok(Self {
                        anchor,
                        missing: path.strip_prefix(ancestor).unwrap().to_owned(),
                    })
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(err) => return Err(err.into()),
            }
        }
        Err(undo_conflict(&path.to_string_lossy()))
    }

    fn overlaps(
        &self,
        targets: &HashSet<Self>,
        insensitive: impl FnOnce(&Path) -> Result<bool>,
    ) -> Result<bool> {
        let path = self.anchor.join(&self.missing);
        if targets.contains(self)
            || targets.iter().any(|t| {
                let other = t.anchor.join(&t.missing);
                path.starts_with(&other) || other.starts_with(&path)
            })
        {
            return Ok(true);
        }
        if !self.missing.as_os_str().is_empty() {
            let folded = self.missing.to_string_lossy().to_lowercase();
            if targets.iter().any(|other| {
                other.anchor == self.anchor
                    && other.missing.to_string_lossy().to_lowercase() == folded
            }) {
                return insensitive(&self.anchor);
            }
        }
        Ok(false)
    }
}

// Probe only case-ambiguous absent paths. A private, non-document temporary
// file tests this directory without creating or changing either history target.
fn case_insensitive(parent: &Path) -> Result<bool> {
    let probe = tempfile::Builder::new()
        .prefix(".ks-undo-")
        .suffix(".Aa")
        .tempfile_in(parent)?;
    Ok(probe.path().with_extension("aa").try_exists()?)
}

#[test]
fn missing_names_match_only_under_the_same_case_insensitive_parent() {
    let key = |parent: &str, missing: &str| UndoPath {
        anchor: parent.into(),
        missing: missing.into(),
    };
    let targets = HashSet::from([key("A", "Mix.md")]);
    let later = key("A", "mix.md");
    assert!(later.overlaps(&targets, |_| Ok(true)).unwrap());
    assert!(!later.overlaps(&targets, |_| Ok(false)).unwrap());
    assert!(!key("a", "mix.md").overlaps(&targets, |_| Ok(true)).unwrap());
}

fn is_discard(channel: &str) -> bool {
    matches!(channel, "what-if:discard" | "what-if-discard")
}

fn undo_conflict(files: &str) -> KeystaveError {
    KeystaveError::InvalidInput(format!(
        "Undo conflict: files changed or the saved version could not be verified ({files}). No files restored."
    ))
}

/// Old file-backed discards stored the branch ID digest, and promotions only the
/// mainline digest. Both operations also removed the branch file.
fn legacy_branch_digest_matches(
    snapshots: &[MutationFileSnapshot],
    current: &[Option<String>],
    expected: &str,
    discard: bool,
) -> bool {
    match (snapshots, current) {
        ([branch], [None]) if discard && branch.rel_path.starts_with("what-if/") => {
            let id = branch.rel_path.trim_end_matches(".md");
            blake3::hash(id.as_bytes()).to_hex().as_str() == expected
        }
        ([case, branch], [Some(text), None])
            if case.rel_path.starts_with("cases/") && branch.rel_path.starts_with("what-if/") =>
        {
            blake3::hash(text.as_bytes()).to_hex().as_str() == expected
        }
        _ => false,
    }
}
