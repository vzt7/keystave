//! Source trees may include binary files and empty directories. Rename the
//! original entry under the file batch lock and journal the inverse operation.
use std::fs;
use std::path::{Path, PathBuf};

use super::Vault;
use crate::error::{KeystaveError, Result};
use crate::graph::SourceMove;

fn conflict(rel: &str) -> KeystaveError {
    KeystaveError::InvalidInput(format!(
        "Source move conflict at {rel}. Check both paths before retrying."
    ))
}

pub fn source_tree_hash(path: &Path) -> Result<blake3::Hash> {
    let meta = fs::symlink_metadata(path)?;
    let mut hash = blake3::Hasher::new();
    if meta.is_file() {
        hash.update(b"file");
        std::io::copy(&mut fs::File::open(path)?, &mut hash)?;
    } else if meta.is_dir() {
        hash.update(b"directory");
        let mut entries = fs::read_dir(path)?.collect::<std::io::Result<Vec<_>>>()?;
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let name = entry.file_name();
            let bytes = name.as_encoded_bytes();
            hash.update(&(bytes.len() as u64).to_le_bytes());
            hash.update(bytes);
            hash.update(source_tree_hash(&entry.path())?.as_bytes());
        }
    } else {
        return Err(conflict(&path.display().to_string()));
    }
    Ok(hash.finalize())
}

/// Never replace another program's file between checking and installing.
pub fn rename_new(from: &Path, to: &Path) -> std::io::Result<()> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        use rustix::fs::{renameat_with, RenameFlags, CWD};
        renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE)?;
        Ok(())
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
        let (from, to) = (wide(from), wide(to));
        // SAFETY: the buffers are NUL-terminated and live until MoveFileW returns.
        if unsafe { windows_sys::Win32::Storage::FileSystem::MoveFileW(from.as_ptr(), to.as_ptr()) }
            == 0
        {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    {
        if to.try_exists()? || to.is_symlink() {
            return Err(std::io::ErrorKind::AlreadyExists.into());
        }
        fs::rename(from, to)
    }
}

impl SourceMove {
    pub(super) fn plan(root: &Path, from: &str, to: &str, directory: bool) -> Result<Self> {
        let mut movement = Self {
            from: from.into(),
            to: to.into(),
            directory,
            digest: String::new(),
        };
        let (src, _) = movement.paths(root)?;
        movement.digest = source_tree_hash(&src)?.to_hex().to_string();
        Ok(movement)
    }

    pub(super) fn after_hash(
        &self,
        documents: &str,
        snapshots: &[crate::graph::MutationFileSnapshot],
    ) -> Result<String> {
        let paths = snapshots.iter().map(|s| &s.rel_path).collect::<Vec<_>>();
        let payload = serde_json::to_vec(&(self, documents, paths))?;
        Ok(format!("move:{}", blake3::hash(&payload).to_hex()))
    }

    pub(crate) fn inverse(&self) -> Self {
        Self {
            from: self.to.clone(),
            to: self.from.clone(),
            ..self.clone()
        }
    }

    fn paths(&self, root: &Path) -> Result<(PathBuf, PathBuf)> {
        let resolve = |rel: &str| {
            let (sub, path) = Vault::resolve_source_dir_in_root(root, rel)?;
            if sub.is_empty()
                || rel != format!("sources/{sub}")
                || rel.contains(['\r', '\n'])
                || (!self.directory && !Vault::is_supported_source_extension(&path))
                || path
                    .ancestors()
                    .take_while(|p| *p != root)
                    .any(Path::is_symlink)
            {
                return Err(conflict(rel));
            }
            Ok(path)
        };
        let (from, to) = (resolve(&self.from)?, resolve(&self.to)?);
        if to.starts_with(&from) || from.starts_with(&to) {
            return Err(conflict(&self.to));
        }
        Ok((from, to))
    }

    fn verify(&self, root: &Path) -> Result<(PathBuf, PathBuf)> {
        let (from, to) = self.paths(root)?;
        if to.try_exists()?
            || !from.try_exists()?
            || from.is_dir() != self.directory
            || source_tree_hash(&from)?.to_hex().as_str() != self.digest
        {
            return Err(conflict(&self.from));
        }
        Ok((from, to))
    }
}

impl Vault {
    pub fn move_source(&mut self, from: &str, to: &str, directory: bool) -> Result<usize> {
        self.with_write_batch(|vault| {
            let movement = SourceMove::plan(vault.root(), from, to, directory)?;
            vault.rename_source(&movement)?;
            vault.rewrite_source_citations_on_move_inner(
                from,
                to,
                directory,
                "explorer-move",
                Some(movement),
            )
        })
    }

    pub(super) fn rename_source(&mut self, movement: &SourceMove) -> Result<()> {
        let (src, dst) = movement.verify(self.root())?;
        fs::create_dir_all(dst.parent().unwrap())?;
        self.journal_source_move(movement)?;
        rename_new(&src, &dst)?;
        Ok(())
    }

    pub(super) fn check_source_move(&self, movement: &SourceMove) -> Result<()> {
        movement.inverse().verify(self.root()).map(|_| ())
    }

    pub(super) fn recover_source_move(&self, movement: &SourceMove) -> Result<()> {
        let (src, _) = movement.paths(self.root())?;
        if src.try_exists()? && source_tree_hash(&src)?.to_hex().as_str() == movement.digest {
            return Ok(());
        }
        let (from, to) = movement.inverse().verify(self.root())?;
        rename_new(&from, &to)?;
        Ok(())
    }
}
