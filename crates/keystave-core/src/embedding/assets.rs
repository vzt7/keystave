//! The shared cache holds only the three immutable model assets. Neither the
//! URL nor a cache path comes from a project, the webview, or provider config.
use super::{repack, Assets, MODEL};
use anyhow::{ensure, Result};
use std::{
    cell::Cell,
    fs::{self, File},
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    sync::Mutex,
    time::{Duration, Instant, SystemTime},
};

const ORIGIN: &str = "https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/";
const ONNX: Asset = Asset {
    name: "onnx/model_int8.onnx",
    bytes: 118_054_593,
    digest: "55e2df6c161a973802eb35438d94794a328d5b28ce7155e8aeb868239582551c",
};
const TOKENIZER: Asset = Asset {
    name: "tokenizer.json",
    bytes: 17_082_730,
    digest: "8e30c0bbbb7ebc0f4b46034ecfcb413f69e2b1c3aef9dfbb421c607f2355bad2",
};

struct Asset {
    name: &'static str,
    bytes: usize,
    digest: &'static str,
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

fn cache_directory(home: &Path) -> Result<PathBuf> {
    let mut dir = home.to_path_buf();
    for part in ["models", MODEL] {
        dir.push(part);
        #[cfg(unix)]
        let created = {
            use std::os::unix::fs::DirBuilderExt;
            fs::DirBuilder::new().mode(0o700).create(&dir)
        };
        #[cfg(not(unix))]
        let created = fs::create_dir(&dir);
        if let Err(err) = created {
            if err.kind() != ErrorKind::AlreadyExists {
                return Err(err.into());
            }
        }
        let meta = dir.symlink_metadata()?;
        check_entry(&meta)?;
        ensure!(meta.is_dir(), "Invalid model cache directory");
    }
    Ok(dir)
}

fn check(stop: &AtomicBool) -> Result<()> {
    ensure!(!stop.load(Ordering::Acquire), "Model load cancelled");
    Ok(())
}

impl Asset {
    // Limit both network and disk input, including chunked responses. Pass
    // these same verified buffers to the runtime, never reopen by filename.
    fn verify(&self, mut reader: impl Read, stop: &AtomicBool) -> Result<Option<Vec<u8>>> {
        let mut bytes = Vec::with_capacity(self.bytes);
        let mut buf = [0u8; 32 * 1024];
        loop {
            check(stop)?;
            let n = reader.read(&mut buf)?;
            if n == 0 {
                break;
            }
            if bytes.len() + n > self.bytes {
                return Ok(None);
            }
            bytes.extend_from_slice(&buf[..n]);
        }
        let valid =
            bytes.len() == self.bytes && blake3::hash(&bytes).to_hex().as_str() == self.digest;
        Ok(valid.then_some(bytes))
    }

    fn get(
        &self,
        dir: &Path,
        stop: &AtomicBool,
        fetch: &impl Fn(&str) -> Result<Box<dyn Read>>,
    ) -> Result<Vec<u8>> {
        check(stop)?;
        let path = dir.join(self.name);
        match path.symlink_metadata() {
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
            Ok(meta) => {
                check_entry(&meta)?;
                ensure!(meta.is_file(), "Invalid model cache file");
                if meta.len() == self.bytes as u64 {
                    if let Some(bytes) = self.verify(File::open(&path)?, stop)? {
                        return Ok(bytes);
                    }
                }
            }
        }
        check(stop)?;
        let bytes = self
            .verify(fetch(self.name)?, stop)?
            .ok_or_else(|| anyhow::anyhow!("Invalid model download: {}", self.name))?;
        check(stop)?;
        // Publish each validated asset independently: a later failure should
        // never cost another full download of the weights.
        check_entry(&dir.parent().unwrap().symlink_metadata()?)?;
        check_entry(&dir.symlink_metadata()?)?;
        use std::io::Write;
        let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
        tmp.write_all(&bytes)?;
        tmp.as_file().sync_all()?;
        tmp.persist(&path)?;
        Ok(bytes)
    }
}

fn request(url: String, fixture: bool) -> Result<Box<dyn Read>> {
    // The pinned public revision redirects to the Hugging Face CDN.
    let config = ureq::Agent::config_builder()
        .https_only(true)
        .max_redirects(5)
        .timeout_global(Some(Duration::from_secs(600)))
        .timeout_resolve(Some(Duration::from_secs(10)))
        .timeout_connect(Some(Duration::from_secs(10)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_per_read(Some(Duration::from_secs(30)));
    #[cfg(debug_assertions)]
    let config = if fixture {
        config.proxy(None).https_only(false).max_redirects(0)
    } else {
        config
    };
    #[cfg(not(debug_assertions))]
    debug_assert!(!fixture);
    let agent: ureq::Agent = config.build().into();
    let reply = agent
        .get(url)
        .header("accept-encoding", "identity")
        .call()?;
    ensure!(reply.status().as_u16() == 200, "Unexpected model response");
    Ok(Box::new(reply.into_body().into_reader()))
}

fn fetch(
    name: &str,
    stop: &AtomicBool,
    normalization: &Cell<Option<Vec<u8>>>,
) -> Result<Box<dyn Read>> {
    #[cfg(debug_assertions)]
    {
        let example = std::env::current_exe()?.file_stem() == Some("agent_ipc_stdio".as_ref());
        if let (true, Ok(url)) = (example, std::env::var("KEYSTAVE_TEST_MODEL_ORIGIN")) {
            let port = url
                .strip_prefix("http://127.0.0.1:")
                .and_then(|s| s.strip_suffix('/'))
                .and_then(|s| s.parse::<u16>().ok())
                .filter(|&p| p != 0)
                .ok_or_else(|| anyhow::anyhow!("Expected a loopback model fixture"))?;
            return request(format!("http://127.0.0.1:{port}/{name}"), true);
        }
        let seed = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../assets/organizer")
            .join(name);
        if !example && seed.is_file() {
            return Ok(Box::new(File::open(seed)?));
        }
    }

    // Tokenizer JSON contains both tables. Reuse the second one if needed,
    // and never persist the larger source files.
    if name == NORMALIZATION.name {
        if let Some(bytes) = normalization.take() {
            return Ok(Box::new(std::io::Cursor::new(bytes)));
        }
    }
    let source = if name == WEIGHTS.name {
        ONNX
    } else {
        TOKENIZER
    };
    let input = source
        .verify(request(format!("{ORIGIN}{}", source.name), false)?, stop)?
        .ok_or_else(|| anyhow::anyhow!("Invalid upstream model asset"))?;
    let bytes = if name == WEIGHTS.name {
        repack::weights(&input, stop)?
    } else {
        let (vocab, norm) = repack::tokenizer(&input)?;
        if name == VOCAB.name {
            normalization.set(Some(norm));
            vocab
        } else {
            norm
        }
    };
    Ok(Box::new(std::io::Cursor::new(bytes)))
}

// File presence is a scheduling hint, never an integrity check. Even a
// warm start must verify the exact buffers passed to the inference runtime.
pub(super) fn present(home: &Path) -> bool {
    status(home) == "ready"
}

pub(super) fn cached(home: &Path, stop: &AtomicBool) -> Result<Assets> {
    load_with(home, stop, |_| anyhow::bail!("Model needs repair"))
}

pub(super) fn cached_tokenizer(home: &Path, stop: &AtomicBool) -> Result<(Vec<u8>, Vec<u8>)> {
    let dir = cache_directory(home)?;
    let get = |asset: Asset| asset.get(&dir, stop, &|_| anyhow::bail!("Tokenizer needs repair"));
    Ok((get(VOCAB)?, get(NORMALIZATION)?))
}

// A different process may repair the same cache after a failed download.
// A changed timestamp only clears the failed hint. The worker still verifies
// every digest before it creates a new inference session.
type Stamp = [Option<SystemTime>; 3];

fn stamp(home: &Path) -> Stamp {
    let dir = home.join("models").join(MODEL);
    [WEIGHTS, VOCAB, NORMALIZATION].map(|asset| {
        let meta = dir.join(asset.name).symlink_metadata().ok()?;
        if meta.is_file() && meta.len() == asset.bytes as u64 {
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

// Provisioning is serialized across the two consumers. The separate
// status lock never spans I/O and is safe for settings polls.
static STATUS: Mutex<Option<(PathBuf, Transfer)>> = Mutex::new(None);

pub(super) fn status(home: &Path) -> &'static str {
    let current = stamp(home);
    let slot = STATUS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, state)) = slot.as_ref().filter(|(path, _)| path == home) {
        match state {
            Transfer::Downloading => return "downloading",
            Transfer::Failed(_, old) if *old == current => return "offline",
            Transfer::Repair(old) if *old == current => return "missing",
            _ => {}
        }
    }
    if current.iter().all(Option::is_some) {
        "ready"
    } else {
        "missing"
    }
}

pub(super) fn needs_repair(home: &Path) {
    let current = stamp(home);
    let mut slot = STATUS.lock().unwrap_or_else(|e| e.into_inner());
    if !matches!(*slot, Some((_, Transfer::Downloading))) {
        *slot = Some((home.to_owned(), Transfer::Repair(current)));
    }
}

pub(super) fn provision(home: &Path, stop: &AtomicBool, manual: bool) -> Result<()> {
    static TRANSFER: Mutex<()> = Mutex::new(());
    let _guard = TRANSFER.lock().unwrap_or_else(|e| e.into_inner());
    check(stop)?;
    {
        let mut slot = STATUS.lock().unwrap_or_else(|e| e.into_inner());
        if !manual
            && matches!(&*slot, Some((path, Transfer::Failed(at, _)))
            if path == home && at.elapsed() < Duration::from_secs(30))
        {
            anyhow::bail!("Local E5 download unavailable, retry later");
        }
        *slot = Some((home.to_owned(), Transfer::Downloading));
    }
    let normalization = Cell::new(None);
    let result = load_with(home, stop, |name| fetch(name, stop, &normalization));
    let failed = (result.is_err() && !stop.load(Ordering::Acquire)).then(|| {
        (
            home.to_owned(),
            Transfer::Failed(Instant::now(), stamp(home)),
        )
    });
    *STATUS.lock().unwrap_or_else(|e| e.into_inner()) = failed;
    result.map(drop)
}

fn load_with(
    home: &Path,
    stop: &AtomicBool,
    fetch: impl Fn(&str) -> Result<Box<dyn Read>>,
) -> Result<Assets> {
    check(stop)?;
    let dir = cache_directory(home)?;
    let get = |asset: Asset| asset.get(&dir, stop, &fetch);
    Ok(Assets {
        weights: get(WEIGHTS)?,
        vocab: get(VOCAB)?,
        normalization: get(NORMALIZATION)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::RefCell, io::Cursor};

    fn seed(name: &str) -> Result<Box<dyn Read>> {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../assets/organizer");
        Ok(Box::new(File::open(dir.join(name))?))
    }

    #[test]
    fn failures_keep_verified_files_and_offline_reuse_needs_no_transport() {
        let home = tempfile::tempdir().unwrap();
        let cache = home.path().join("models").join(MODEL);
        let stop = AtomicBool::new(false);
        let requests = RefCell::new(Vec::new());
        let fetch = |name: &str| {
            requests.borrow_mut().push(name.to_owned());
            seed(name)
        };
        let load = |f: &dyn Fn(&str) -> Result<Box<dyn Read>>| load_with(home.path(), &stop, f);

        assert!(load(&|_| anyhow::bail!("offline")).is_err());
        assert!(load(&|name| {
            if name == VOCAB.name {
                return Ok(Box::new(Cursor::new(b"partial")));
            }
            fetch(name)
        })
        .is_err());
        assert!(cache.join(WEIGHTS.name).is_file());
        assert!(!cache.join(VOCAB.name).exists());

        drop(load(&fetch).unwrap());
        assert_eq!(
            *requests.borrow(),
            [WEIGHTS.name, VOCAB.name, NORMALIZATION.name]
        );
        requests.borrow_mut().clear();
        drop(load(&|_| panic!("cache hit must work offline")).unwrap());

        // An intact length alone does not qualify a cached item for inference.
        let norm = cache.join(NORMALIZATION.name);
        fs::write(&norm, vec![0; NORMALIZATION.bytes]).unwrap();
        assert!(cached_tokenizer(home.path(), &stop).is_err());
        assert!(load(&|_| Ok(Box::new(Cursor::new(vec![1; NORMALIZATION.bytes])))).is_err());
        assert_eq!(fs::read(&norm).unwrap(), vec![0; NORMALIZATION.bytes]);
        drop(load(&fetch).unwrap());
        assert_eq!(*requests.borrow(), [NORMALIZATION.name]);
        assert_eq!(fs::read_dir(&cache).unwrap().count(), 3);
        fs::remove_file(cache.join(WEIGHTS.name)).unwrap();
        assert!(cached_tokenizer(home.path(), &stop).is_ok());
    }

    #[test]
    fn another_process_can_repair_a_cache_after_a_failed_load() {
        let home = tempfile::tempdir().unwrap();
        let stop = AtomicBool::new(false);
        needs_repair(home.path());
        assert_eq!(status(home.path()), "missing");
        drop(load_with(home.path(), &stop, seed).unwrap());
        assert_eq!(status(home.path()), "ready");
        assert!(cached(home.path(), &stop).is_ok());
    }

    #[test]
    fn cancelled_or_oversized_input_never_reaches_the_cache() {
        let home = tempfile::tempdir().unwrap();
        let stop = AtomicBool::new(false);
        let load = |cancel| {
            let result = load_with(home.path(), &stop, |_| {
                stop.store(cancel, Ordering::Release);
                Ok(Box::new(std::io::repeat(0)))
            });
            assert!(result.is_err());
            let dir = cache_directory(home.path()).unwrap();
            assert_eq!(fs::read_dir(dir).unwrap().count(), 0);
        };
        load(false);
        load(true);
    }

    #[cfg(unix)]
    #[test]
    fn linked_directories_and_files_are_never_followed_or_replaced() {
        use std::os::unix::fs::symlink;
        let home = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let check = || {
            let flag = AtomicBool::new(false);
            let value = load_with(home.path(), &flag, |_| {
                panic!("invalid path must not trigger a download")
            });
            assert!(value.is_err());
            assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
        };
        let models = home.path().join("models");
        symlink(outside.path(), &models).unwrap();
        check();
        fs::remove_file(&models).unwrap();
        let dir = cache_directory(home.path()).unwrap();
        let file = dir.join(WEIGHTS.name);
        symlink(outside.path().join("missing"), &file).unwrap();
        check();
        assert!(file.is_symlink());
    }
}
