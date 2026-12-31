//! One SQLite commit per logical write. A private before-image journal bridges the
//! filesystem/SQLite boundary until the commit token is visible to another opener.
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::paths::{atomic_write_checked, write_private_file_atomic};
use super::Vault;
use crate::error::{KeystaveError, Result};
use crate::graph::{GraphDb, MutationFileSnapshot};

const ORGANIZER_QUEUE: &str = ".keystave/organizer-queue.json";

#[derive(Serialize, Deserialize)]
pub(super) struct FileBatch {
    base: String,
    token: String,
    files: BTreeMap<String, Change>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_move: Option<crate::graph::SourceMove>,
}

impl FileBatch {
    pub(super) fn changed_sources(&self) -> impl Iterator<Item = &str> {
        self.files
            .keys()
            .map(String::as_str)
            .filter(|p| p.starts_with("sources/"))
    }

    pub(super) fn affects_graph(&self) -> bool {
        self.files
            .keys()
            .any(|rel| rel != ORGANIZER_QUEUE && !rel.starts_with("sources/"))
    }

    pub(super) fn affects_files(&self) -> bool {
        self.source_move.is_some() || self.files.keys().any(|rel| rel != ORGANIZER_QUEUE)
    }

    fn needs_journal(&self) -> bool {
        self.source_move.is_some() || !self.files.is_empty()
    }
}

#[derive(Serialize, Deserialize)]
struct Change {
    #[serde(deserialize_with = "Deserialize::deserialize")]
    before: Option<String>,
    // A batch can update one file more than once (e.g. several what-if steps).
    written: Vec<Option<String>>,
}

fn digest(text: Option<&str>) -> Option<String> {
    text.map(|s| blake3::hash(s.as_bytes()).to_hex().to_string())
}

pub(super) fn read_optional(path: &Path) -> Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn install(rel: &str, path: &Path, expected: Option<&str>, content: Option<&str>) -> Result<()> {
    let check = || {
        if path.is_symlink() || read_optional(path)?.as_deref() != expected {
            return Err(conflict(rel));
        }
        Ok(())
    };
    match content {
        Some(s) => atomic_write_checked(path, s, |staged| {
            // Check after flushing so a slow write cannot hide a concurrent edit.
            staged.sync_all()?;
            check()
        }),
        None => {
            check()?;
            Ok(fs::remove_file(path)?)
        }
    }
}

fn conflict(path: &str) -> KeystaveError {
    KeystaveError::InvalidInput(format!(
        "Write conflict: {path} changed on disk. Kept the new content. Reload before retrying."
    ))
}

impl Vault {
    pub const ORGANIZER_METADATA_LIMIT: usize = 64 * 1024 * 1024;

    // The organizer checkpoint participates in crash recovery, never in
    // mutation_log. An undo record cannot authorize a queue replacement.
    fn batch_path(&self, rel: &str) -> Result<PathBuf> {
        if rel != ORGANIZER_QUEUE {
            return self.mutation_path(rel);
        }
        let target = self.root.join(rel);
        Self::verify_within_root(&self.root, &target, false)?;
        if self.root.join(".keystave").is_symlink() {
            return Err(conflict(rel));
        }
        match target.symlink_metadata() {
            Ok(meta) if !meta.is_file() || meta.len() >= Self::ORGANIZER_METADATA_LIMIT as u64 => {
                return Err(conflict(rel))
            }
            Err(error) if error.kind() != ErrorKind::NotFound => return Err(error.into()),
            _ => {}
        }
        Ok(target)
    }

    /// The host holds the organizer lock and authenticates both images.
    /// Nested extraction / link operations join this same SQLite transaction.
    /// If the new checkpoint cannot be prepared or installed, roll back the
    /// graph and Markdown too, including any mutation history.
    pub fn commit_organizer_checkpoint(
        &mut self,
        expected_digest: &str,
        apply: impl FnOnce(&mut Self) -> Result<String>,
    ) -> Result<()> {
        self.with_write_batch(|vault| {
            let path = vault.batch_path(ORGANIZER_QUEUE)?;
            let before = read_optional(&path)?;
            if digest(before.as_deref()).as_deref() != Some(expected_digest) {
                return Err(conflict(ORGANIZER_QUEUE));
            }
            let next = apply(vault)?;
            if next.len() >= Self::ORGANIZER_METADATA_LIMIT {
                return Err(KeystaveError::InvalidInput(
                    "Organizer metadata too large".into(),
                ));
            }
            vault.replace_file(ORGANIZER_QUEUE, before.as_deref(), Some(&next))
        })
    }

    pub(super) fn journal_path(&self) -> PathBuf {
        self.root.join(".keystave/.backup/pending-write.json")
    }

    pub(super) fn writer_lock(&self) -> Result<File> {
        let path = self.root.join(".keystave/write.lock");
        Self::verify_within_root(&self.root, &path, false)?;
        let file = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)?;
        file.lock()?;
        Ok(file)
    }

    fn commit_token(&self) -> Result<String> {
        Ok(self.db.connection().query_row(
            "SELECT token FROM file_commit WHERE id=1",
            [],
            |row| row.get(0),
        )?)
    }

    pub(super) fn recover_interrupted_write(&mut self) -> Result<()> {
        if !self.journal_path().try_exists()? || self.is_read_only_newer_format() {
            return Ok(());
        }
        let _lock = self.writer_lock()?;
        self.db.check_index_version()?;
        self.recover_locked()
    }

    pub(super) fn recover_locked(&mut self) -> Result<()> {
        let path = self.journal_path();
        Self::verify_within_root(&self.root, &path, false)?;
        let Some(raw) = read_optional(&path)? else {
            return Ok(());
        };
        let journal: FileBatch = serde_json::from_str(&raw)?;
        let committed = self.commit_token()?;
        if committed != journal.token {
            if committed != journal.base {
                return Err(KeystaveError::InvalidInput(
                    "Pending write belongs to another index revision. Preserved its backup.".into(),
                ));
            }
            // Check every path before restoring anything. Re-running recovery after a
            // second interruption skips already-restored files and keeps outside edits.
            let mut restores = Vec::new();
            for (rel, change) in &journal.files {
                let target = self.batch_path(rel)?;
                let actual = read_optional(&target)?;
                if actual == change.before {
                    continue;
                }
                if !change.written.contains(&digest(actual.as_deref())) {
                    return Err(conflict(rel));
                }
                restores.push((rel, target, actual, change.before.as_deref()));
            }
            if let Some(movement) = &journal.source_move {
                self.recover_source_move(movement)?;
            }
            for (rel, target, observed, previous) in restores {
                install(rel, &target, observed.as_deref(), previous)?;
            }
            self.invalidate_mode_cache();
        }
        fs::remove_file(path)?;
        Ok(())
    }

    pub(super) fn with_write_batch<T>(
        &mut self,
        apply: impl FnOnce(&mut Self) -> Result<T>,
    ) -> Result<T> {
        if self.pending_files.is_some() {
            return apply(self);
        }
        self.check_writable()?;
        let _lock = self.writer_lock()?;
        self.db.check_index_version()?;
        self.recover_locked()?;
        self.check_writable()?;
        let conn = self.db.connection();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS file_commit (id INTEGER PRIMARY KEY, token TEXT NOT NULL);",
        )?;
        conn.execute(
            "INSERT OR IGNORE INTO file_commit VALUES (1, ?1)",
            [Uuid::new_v4().to_string()],
        )?;
        self.pending_files = Some(FileBatch {
            base: self.commit_token()?,
            token: Uuid::new_v4().to_string(),
            files: BTreeMap::new(),
            source_move: None,
        });
        let result = self.with_index_transaction(|vault| {
            let result = apply(vault)?;
            let batch = vault.pending_files.as_ref().unwrap();
            for (rel, change) in &batch.files {
                let actual = read_optional(&vault.batch_path(rel)?)?;
                if change.written.last() != Some(&digest(actual.as_deref())) {
                    return Err(conflict(rel));
                }
            }
            if let Some(movement) = &batch.source_move {
                vault.check_source_move(movement)?;
            }
            if batch.needs_journal()
                && vault.db.connection().execute(
                    "UPDATE file_commit SET token=?1 WHERE id=1 AND token=?2",
                    [&batch.token, &batch.base],
                )? != 1
            {
                return Err(KeystaveError::InvalidInput(
                    "Could not record file commit".into(),
                ));
            }
            Ok(result)
        });
        let wrote_files = self
            .pending_files
            .take()
            .is_some_and(|batch| batch.needs_journal());
        if let Err(ref original) = result {
            self.invalidate_mode_cache();
            if let Err(recovery) = self.recover_locked() {
                return Err(KeystaveError::InvalidInput(format!(
                    "{original}. Recovery pending at {} ({recovery})",
                    self.journal_path().display()
                )));
            }
        } else if wrote_files {
            // A leftover journal with the committed token is safe to clean on next open.
            let _ = fs::remove_file(self.journal_path());
        }
        result
    }

    pub(super) fn journal_source_move(
        &mut self,
        movement: &crate::graph::SourceMove,
    ) -> Result<()> {
        let path = self.journal_path();
        let batch = self
            .pending_files
            .as_mut()
            .expect("move outside a file batch");
        if batch.source_move.is_some() {
            return Err(conflict(&movement.from));
        }
        batch.source_move = Some(movement.clone());
        write_private_file_atomic(&path, &serde_json::to_vec(batch)?)
    }

    pub(super) fn replace_file(
        &mut self,
        rel: &str,
        previous: Option<&str>,
        next: Option<&str>,
    ) -> Result<()> {
        let target = self.batch_path(rel)?;
        let path = self.journal_path();
        if read_optional(&target)?.as_deref() != previous {
            return Err(conflict(rel));
        }
        if previous == next {
            return Ok(());
        }
        let batch = self
            .pending_files
            .as_mut()
            .expect("write outside a file batch");
        let change = batch.files.entry(rel.to_owned()).or_insert_with(|| Change {
            before: previous.map(str::to_owned),
            written: Vec::new(),
        });
        if change
            .written
            .last()
            .is_some_and(|last| *last != digest(previous))
        {
            return Err(conflict(rel));
        }
        change.written.push(digest(next));
        write_private_file_atomic(&path, &serde_json::to_vec(batch)?)?;
        install(rel, &target, previous, next)
    }

    pub(super) fn snapshot_hash_after(&self, snapshots: &[MutationFileSnapshot]) -> Result<String> {
        let files = snapshots
            .iter()
            .map(|s| {
                let path = self.mutation_path(&s.rel_path)?;
                Ok((s.rel_path.as_str(), read_optional(&path)?))
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(GraphDb::mutation_after_hash(
            files.iter().map(|(rel, text)| (*rel, text.as_deref())),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    // Stop at the two durable states a process can leave on either side of COMMIT.
    fn interrupted(committed: bool) -> TempDir {
        let tmp = TempDir::new().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        vault
            .save_source_document("sources/old.md", "old", None, "test")
            .unwrap();
        let base = vault.commit_token().unwrap();
        let token = Uuid::new_v4().to_string();
        vault.pending_files = Some(FileBatch {
            base,
            token: token.clone(),
            files: BTreeMap::new(),
            source_move: None,
        });
        vault
            .replace_file("sources/old.md", Some("old"), Some("interim"))
            .unwrap();
        vault
            .replace_file("sources/old.md", Some("interim"), Some("new"))
            .unwrap();
        vault
            .replace_file("sources/created.md", None, Some(""))
            .unwrap();
        fs::write(tmp.path().join(ORGANIZER_QUEUE), "leased").unwrap();
        vault
            .replace_file(ORGANIZER_QUEUE, Some("leased"), Some("completed"))
            .unwrap();
        fs::write(tmp.path().join("original.md"), "paper").unwrap();
        let movement = crate::graph::SourceMove::plan(
            tmp.path(),
            "sources/original.md",
            "sources/renamed.md",
            false,
        )
        .unwrap();
        vault.rename_source(&movement).unwrap();
        if committed {
            vault
                .db
                .connection()
                .execute("UPDATE file_commit SET token=?1 WHERE id=1", [token])
                .unwrap();
        }
        tmp
    }

    #[test]
    fn reopen_recovers_before_images_only_for_uncommitted_batches() {
        for committed in [false, true] {
            let tmp = interrupted(committed);
            let vault = Vault::open(tmp.path()).unwrap();
            assert_eq!(
                fs::read_to_string(tmp.path().join("old.md")).unwrap(),
                if committed { "new" } else { "old" }
            );
            assert_eq!(tmp.path().join("created.md").exists(), committed);
            assert_eq!(tmp.path().join("renamed.md").exists(), committed);
            assert_eq!(tmp.path().join("original.md").exists(), !committed);
            assert_eq!(
                fs::read_to_string(tmp.path().join(ORGANIZER_QUEUE)).unwrap(),
                if committed { "completed" } else { "leased" }
            );
            assert!(!vault.journal_path().exists());
            drop(vault);
            Vault::open(tmp.path()).unwrap();
        }
    }

    #[test]
    fn organizer_checkpoint_conflict_rolls_back_files_and_history() -> Result<()> {
        let tmp = TempDir::new()?;
        let mut vault = Vault::init_bare(tmp.path())?;
        let path = tmp.path().join(ORGANIZER_QUEUE);
        fs::write(&path, "lease")?;
        let expected = digest(Some("lease")).unwrap();
        let before = vault.db.project_revision()?;
        let result = vault.commit_organizer_checkpoint(&expected, |v| {
            v.save_source_document("sources/new.md", "text", None, "test")?;
            fs::write(&path, "outside edit")?;
            Ok("completed".into())
        });
        assert!(result.is_err());
        assert!(!tmp.path().join("new.md").exists());
        assert_eq!(fs::read_to_string(&path)?, "outside edit");
        assert!(matches!(
            vault.undo_mutation(None),
            Err(KeystaveError::NothingToUndo)
        ));
        assert!(vault
            .commit_organizer_checkpoint(&expected, |_| unreachable!())
            .is_err());
        let external = digest(Some("outside edit")).unwrap();
        vault.commit_organizer_checkpoint(&external, |_| Ok("done".into()))?;
        let after = vault.db.project_revision()?;
        assert_eq!((after.graph, after.files), (before.graph, before.files));
        assert!(vault.mutation_path(ORGANIZER_QUEUE).is_err());
        assert_eq!(fs::read_to_string(path)?, "done");
        Ok(())
    }

    #[test]
    fn recovery_checks_all_files_before_restoring_and_keeps_outside_edits() {
        let tmp = interrupted(false);
        let old = tmp.path().join("old.md");
        fs::write(&old, "external").unwrap();
        assert!(Vault::open(tmp.path()).is_err());
        assert_eq!(fs::read_to_string(&old).unwrap(), "external");
        assert!(tmp.path().join("created.md").exists());
        assert!(tmp
            .path()
            .join(".keystave/.backup/pending-write.json")
            .is_file());
        // An interrupted recovery can encounter an already-restored file.
        fs::write(&old, "old").unwrap();
        Vault::open(tmp.path()).unwrap();
        assert!(!tmp.path().join("created.md").exists());
    }

    #[test]
    fn recovery_does_not_overwrite_a_recreated_move_origin() {
        let tmp = interrupted(false);
        let recreated = tmp.path().join("original.md");
        fs::write(&recreated, "external").unwrap();
        assert!(Vault::open(tmp.path()).is_err());
        assert_eq!(fs::read_to_string(recreated).unwrap(), "external");
        assert_eq!(
            fs::read_to_string(tmp.path().join("renamed.md")).unwrap(),
            "paper"
        );
        assert!(tmp.path().join("created.md").exists());
    }

    #[test]
    fn incomplete_journal_cannot_authorize_deletion() {
        let tmp = interrupted(false);
        let path = tmp.path().join(".keystave/.backup/pending-write.json");
        let mut journal: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        journal["files"]["sources/old.md"]
            .as_object_mut()
            .unwrap()
            .remove("before");
        fs::write(path, journal.to_string()).unwrap();
        assert!(Vault::open(tmp.path()).is_err());
        assert_eq!(
            fs::read_to_string(tmp.path().join("old.md")).unwrap(),
            "new"
        );
    }
}
