//! The application home owns a version-scoped download grant and a shared,
//! immutable cache. Neither is inferred from project or plugin preferences.
use super::{package, Assets, MODEL};
use anyhow::{bail, ensure, Context, Result};
use std::{
    collections::HashMap,
    fs::{self, File, TryLockError},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        LazyLock, Mutex,
    },
    time::{Duration, Instant, SystemTime},
};

const CONSENT: &str = "model-download-consent";

pub(super) struct Asset {
    pub name: &'static str,
    pub bytes: usize,
    pub digest: &'static str,
}

const WEIGHTS: Asset = Asset {
    name: "e5-small.ort",
    bytes: 71_283_856,
    digest: "a914ee9710bb8327aabbd0de4dba8314b0a62da88809c802e74cc1326e2eb2f1",
};
const VOCAB: Asset = Asset {
    name: "unigram.bin",
    bytes: 3_831_355,
    digest: "320a15bdd517e6dd169794737f98a42fa2f332ac9e0f6816717124c20e1a0494",
};
const NORMALIZATION: Asset = Asset {
    name: "normalizer.bin",
    bytes: 237_539,
    digest: "d43f1d7d7359c993a81b55fe1b52c8ab8d3b122d367bde0e5e373f10c23201aa",
};
pub(super) const FILES: [Asset; 3] = [WEIGHTS, NORMALIZATION, VOCAB];

fn check_entry(meta: &fs::Metadata) -> Result<()> {
    ensure!(!meta.is_symlink(), "Unexpected link in model cache");
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        ensure!(
            meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
            "Unexpected reparse point in model cache"
        );
    }
    Ok(())
}

pub(super) fn regular_file(path: &Path) -> Result<Option<fs::Metadata>> {
    let meta = match path.symlink_metadata() {
        Ok(meta) => meta,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    check_entry(&meta)?;
    ensure!(meta.is_file(), "Expected a regular model file");
    Ok(Some(meta))
}

fn trusted_home(home: &Path) -> bool {
    !home.as_os_str().is_empty() && !crate::is_untrusted_project_ks_home(home, None)
}

/// Exact bytes bind consent to this model revision. In particular an upgrade,
/// a project-local preference or a previous local import cannot authorize I/O.
pub fn local_model_download_allowed(home: &Path) -> bool {
    let path = home.join(CONSENT);
    regular_file(&path).is_ok_and(|m| m.is_some_and(|m| m.len() == MODEL.len() as u64))
        && trusted_home(home)
        && fs::read(path).is_ok_and(|content| content == MODEL.as_bytes())
}

pub fn set_local_model_download_allowed(home: &Path, allowed: bool) -> Result<()> {
    ensure!(trusted_home(home), "Invalid model cache location");
    let path = home.join(CONSENT);
    let exists = regular_file(&path)?.is_some();
    if allowed {
        private_dir(true).create(home)?;
        let mut tmp = tempfile::NamedTempFile::new_in(home)?;
        tmp.write_all(MODEL.as_bytes())?;
        tmp.as_file().sync_all()?;
        tmp.persist(&path)?;
    } else if exists {
        fs::remove_file(path)?;
    }
    Ok(())
}

fn private_dir(recursive: bool) -> fs::DirBuilder {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(recursive);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
}

fn check_dir(path: &Path, create: bool) -> Result<()> {
    if create {
        if let Err(e) = private_dir(false).create(path) {
            if e.kind() != ErrorKind::AlreadyExists {
                return Err(e.into());
            }
        }
    }
    let meta = path.symlink_metadata()?;
    check_entry(&meta)?;
    ensure!(meta.is_dir(), "Invalid model cache directory");
    Ok(())
}

fn cache_directory(home: &Path, create: bool) -> Result<PathBuf> {
    let models = home.join("models");
    check_dir(&models, create)?;
    let dir = models.join(MODEL);
    check_dir(&dir, create)?;
    Ok(dir)
}

pub(super) fn check(stop: &AtomicBool) -> Result<()> {
    ensure!(!stop.load(Ordering::Acquire), "Model load cancelled");
    Ok(())
}

impl Asset {
    // Verify the exact buffers passed to ORT. A local file may have changed
    // since the last status check or a prior successful import.
    fn load(&self, dir: &Path, stop: &AtomicBool) -> Result<Vec<u8>> {
        check(stop)?;
        let path = dir.join(self.name);
        ensure!(
            regular_file(&path)?.is_some_and(|meta| meta.len() == self.bytes as u64),
            "Missing or incomplete E5 asset {}",
            self.name
        );
        let mut file = File::open(path)?;
        let mut bytes = vec![0u8; self.bytes];
        for chunk in bytes.chunks_mut(128 * 1024) {
            check(stop)?;
            file.read_exact(chunk)?;
        }
        ensure!(
            file.read(&mut [0])? == 0 && blake3::hash(&bytes).to_hex().as_str() == self.digest,
            "Invalid E5 asset {}",
            self.name
        );
        Ok(bytes)
    }
}

pub(super) fn cached(home: &Path, stop: &AtomicBool) -> Result<Assets> {
    let dir = cache_directory(home, false)?;
    Ok(Assets {
        weights: WEIGHTS.load(&dir, stop)?,
        vocab: VOCAB.load(&dir, stop)?,
        normalization: NORMALIZATION.load(&dir, stop)?,
    })
}

pub(super) fn cached_tokenizer(home: &Path, stop: &AtomicBool) -> Result<(Vec<u8>, Vec<u8>)> {
    let dir = cache_directory(home, false)?;
    Ok((VOCAB.load(&dir, stop)?, NORMALIZATION.load(&dir, stop)?))
}

// A different process can repair the model. A changed stamp clears only
// the failed hint, never the digest check at inference time.
type Stamp = [Option<SystemTime>; 3];

fn stamp(home: &Path) -> Stamp {
    let Ok(dir) = cache_directory(home, false) else {
        return [None; 3];
    };
    FILES.map(|asset| {
        let meta = regular_file(&dir.join(asset.name)).ok()??;
        if meta.len() == asset.bytes as u64 {
            meta.modified().ok()
        } else {
            None
        }
    })
}

enum Transfer {
    Downloading,
    Failed(Instant, Stamp),
    Repair(Stamp),
}

static STATUS: LazyLock<Mutex<HashMap<PathBuf, Transfer>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Passive availability hint. Does not create directories or start work.
pub fn local_model_state(home: &Path) -> &'static str {
    let current = stamp(home);
    let states = STATUS.lock().unwrap_or_else(|e| e.into_inner());
    match states.get(home) {
        Some(Transfer::Downloading) => "downloading",
        Some(Transfer::Failed(_, old)) if *old == current => "offline",
        Some(Transfer::Repair(old)) if *old == current => "missing",
        _ if current.iter().all(Option::is_some) => "ready",
        _ => "missing",
    }
}

pub(super) fn needs_repair(home: &Path) {
    let current = stamp(home);
    let mut states = STATUS.lock().unwrap_or_else(|e| e.into_inner());
    if !matches!(states.get(home), Some(Transfer::Downloading)) {
        states.insert(home.to_owned(), Transfer::Repair(current));
    }
}

// Share the lock between desktop, independent MCP processes and Auto-organize.
// Waiters re-check the cache under the lock before starting a download.
fn acquire(home: &Path, stop: &AtomicBool) -> Result<File> {
    ensure!(trusted_home(home), "Invalid model cache location");
    let dir = home.join("models");
    check_dir(&dir, true)?;
    let path = dir.join(format!("{MODEL}.lock"));
    regular_file(&path)?;
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)?;
    loop {
        check(stop)?;
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(e.into()),
        }
    }
}

fn install_dir(home: &Path) -> Result<PathBuf> {
    let dir = cache_directory(home, true)?;
    for asset in FILES {
        regular_file(&dir.join(asset.name))?;
    }
    Ok(dir)
}

/// Explicit import is independent of network consent. A bad archive must
/// neither mark an existing good model offline nor grant a future download.
pub fn import_local_model(home: &Path, path: &Path) -> Result<()> {
    let stop = AtomicBool::new(false);
    ensure!(trusted_home(home), "Invalid model cache location");
    private_dir(true).create(home)?;
    let _lock = acquire(home, &stop)?;
    regular_file(path)?.context("No local model ZIP selected")?;
    let dir = install_dir(home)?;
    package::install(File::open(path)?, &dir, || Ok(()))?;
    STATUS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(home);
    Ok(())
}

pub fn download_local_model(home: &Path, stop: &AtomicBool) -> Result<()> {
    provision(home, stop, true)
}

pub(super) fn provision(home: &Path, stop: &AtomicBool, manual: bool) -> Result<()> {
    check(stop)?;
    let check_permission = || {
        check(stop)?;
        ensure!(
            local_model_download_allowed(home),
            "Download or import the local E5 model first"
        );
        Ok(())
    };
    // No file writes (including a lock file) on a missing, unapproved model.
    if !local_model_download_allowed(home) {
        if local_model_state(home) == "ready" {
            return cached(home, stop).map(drop).inspect_err(|_| {
                if !stop.load(Ordering::Acquire) {
                    needs_repair(home);
                }
            });
        }
        bail!("Download or import the local E5 model first");
    }

    let _lock = acquire(home, stop)?;
    if cached(home, stop).is_ok() {
        STATUS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(home);
        return Ok(());
    }
    check_permission()?;
    let dir = install_dir(home)?;
    {
        let mut states = STATUS.lock().unwrap_or_else(|e| e.into_inner());
        if !manual
            && matches!(states.get(home), Some(Transfer::Failed(at, _))
            if at.elapsed() < Duration::from_secs(30))
        {
            bail!("Local E5 download unavailable, retry later");
        }
        states.insert(home.to_owned(), Transfer::Downloading);
    }
    let result = package::download(&dir, check_permission);
    let failed = result.is_err() && check_permission().is_ok();
    let current = stamp(home);
    let mut states = STATUS.lock().unwrap_or_else(|e| e.into_inner());
    if failed {
        states.insert(home.to_owned(), Transfer::Failed(Instant::now(), current));
    } else {
        states.remove(home);
    }
    result
}

#[cfg(test)]
#[path = "package_tests.rs"]
mod tests;
