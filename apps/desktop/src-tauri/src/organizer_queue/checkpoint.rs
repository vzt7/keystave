//! Commit the checkpoint in Core's file batch. Until the host can replace the
//! grant, its already-open project lock pins exactly one old -> new digest pair.
//! The lock never stores project data, a job token or a permission change.
use super::*;
use std::io::Seek;

pub(super) fn acquire(grant: &Path) -> Result<File> {
    let path = grant.with_extension("lock");
    ensure!(!path.is_symlink(), "Invalid organizer lock");
    let mut options = OpenOptions::new();
    options.create(true).truncate(false).write(true).read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        options.custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32);
    }
    let file = options.open(&path)?;
    ensure!(file.metadata()?.is_file(), "Invalid organizer lock");
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(file.metadata()?.nlink() == 1, "Shared organizer lock");
    }
    file.try_lock().context("Organizer queue is busy")?;
    Ok(file)
}

// A mount must not initialize a queue or wait for a poll holding its lock.
pub(super) fn mount_receipt(grant: &Path) -> Option<File> {
    let path = grant.with_extension("lock");
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() != 32 {
        return None;
    }
    let file = File::open(path).ok()?;
    file.try_lock_shared().ok()?;
    Some(file)
}

fn receipt(previous: &str, next: &str) -> blake3::Hash {
    blake3::hash(format!("{previous}\0{next}").as_bytes())
}

impl Grant {
    pub(super) fn prepared_checkpoint(
        &self,
        root: &Path,
        lock: Option<&File>,
        actual: Option<&str>,
    ) -> Result<bool> {
        let (Some(mut file), Some(next)) = (lock, actual) else {
            return Ok(false);
        };
        let mut saved = [0; 32];
        if file.metadata()?.len() != 32 {
            return Ok(false);
        }
        file.rewind()?;
        file.read_exact(&mut saved)?;
        // An interrupted ordinary two-phase save can leave either digest
        // as the last authenticated checkpoint.
        if !self
            .digest
            .iter()
            .chain(&self.preparing)
            .any(|before| receipt(before, next).as_bytes() == &saved)
        {
            return Ok(false);
        }
        // A second, already-mounted host must not bless a pre-COMMIT image
        // left by a crashed writer. Vault recovery decides which image wins.
        ensure!(
            !root
                .join(".keystave/.backup/pending-write.json")
                .try_exists()?,
            "Reopen the project to finish an interrupted write"
        );
        Ok(true)
    }
}

impl Progress {
    pub(super) fn encode(&self) -> Result<String> {
        let data = serde_json::to_string(self)?;
        ensure!(
            data.len() < Vault::ORGANIZER_METADATA_LIMIT,
            "Organizer metadata too large"
        );
        Ok(data)
    }
}

impl Queue {
    pub(super) fn update_grant(&mut self) {
        self.grant.manual.pending = self.selected_pending() != 0;
        self.grant.deferred_reports = self
            .progress
            .files
            .values()
            .any(|t| t.state.has_deferred_reports());
    }

    // Reproducible from the authenticated checkpoint even if the process
    // exited immediately after COMMIT. Never widen the original selection.
    pub(super) fn finalize_checkpoint(&mut self) {
        if let Some(last) = &self.progress.last {
            if let Some(hash) = self.grant.manual.files.get_mut(&last.path) {
                if self.progress.files.get(&last.path).is_some_and(|task| {
                    hash.as_ref() == Some(&task.completed) && task.due.is_none()
                }) {
                    *hash = None;
                }
            }
        }
        self.update_grant();
        self.checkpoint_pending = serde_json::to_vec(&self.grant)
            .map_err(anyhow::Error::from)
            .and_then(|bytes| write_private(&self.grant_path, &bytes))
            .is_err();
        if !self.checkpoint_pending {
            if let Some(file) = &self.lock {
                let _ = file.set_len(0);
            }
        }
    }

    pub(crate) fn commit(
        &mut self,
        vault: &mut Vault,
        apply: impl FnOnce(&mut Self, &mut Vault) -> Result<()>,
    ) -> Result<()> {
        ensure!(!self.checkpoint_pending, "Organizer checkpoint pending");
        ensure!(
            vault.root().canonicalize()? == self.root,
            "Organizer project changed"
        );
        let previous = self
            .grant
            .digest
            .clone()
            .context("Missing organizer checkpoint")?;
        let settled = self
            .progress
            .claim
            .as_ref()
            .map(|c| digest(c.token.as_bytes()));
        let prepare = |vault: &mut Vault| -> Result<String> {
            apply(self, vault)?;
            if settled.is_some() {
                self.progress.settled = settled;
            }
            let data = self.progress.encode()?;
            let next = digest(data.as_bytes());
            let file = self.lock.as_mut().context("Missing organizer lock")?;
            file.rewind()?;
            file.set_len(0)?;
            file.write_all(receipt(&previous, &next).as_bytes())?;
            file.sync_all()?;
            self.grant.digest = Some(next);
            self.grant.preparing = None;
            Ok(data)
        };
        vault.commit_organizer_checkpoint(&previous, |vault| {
            prepare(vault).map_err(|e| {
                e.downcast().unwrap_or_else(|error| {
                    keystave_core::KeystaveError::InvalidInput(error.to_string())
                })
            })
        })?;
        self.finalize_checkpoint();
        Ok(())
    }
}
