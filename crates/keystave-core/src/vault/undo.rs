//! Undo validates the complete write set against disk before restoring any file.

use std::path::PathBuf;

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

    pub(super) fn undo_mutation_inner(
        &mut self,
        mutation_id: Option<&str>,
    ) -> Result<UndoResponse> {
        let mut entry = self
            .db
            .undoable_mutation(mutation_id)?
            .ok_or(KeystaveError::NothingToUndo)?;
        let discard = matches!(
            entry.source_channel.as_str(),
            "what-if:discard" | "what-if-discard"
        );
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
            Some(req)
        };

        if entry.snapshots.is_empty() && !discard {
            // Old single-file writes do not distinguish an empty file from a missing one.
            // Only a snapshot with an explicit null may authorize deletion.
            entry.snapshots.push(MutationFileSnapshot {
                rel_path: entry.file_path.clone(),
                previous_markdown: Some(entry.previous_markdown),
            });
        }
        if legacy_branch.is_none()
            && !entry
                .snapshots
                .iter()
                .any(|snap| snap.rel_path == entry.file_path)
        {
            return Err(undo_conflict(&entry.file_path));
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
        if !entry.snapshots.is_empty()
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
            self.sync_what_if_branches()?;
        }
        if let Some(req) = legacy_branch {
            self.branch_what_if(&req)?;
        }
        self.db.mark_mutation_undone(&entry.mutation_id)?;
        Ok(UndoResponse {
            mutation_id: entry.mutation_id,
            case_id: entry.case_id,
            file_path: entry.file_path,
        })
    }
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
