//! Coalesce automatic CLI indexing by canonical project root. No registry lock
//! is held while spawning a worker or contacting an embedding provider.

use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use super::config::{canonical_or_logical_path, load_semantic_config};
use super::source_index::{source_vectors_db_path, sync_source_vectors};
use super::sync::sync_project_vectors;
use crate::vault::{scan_source_tree, Vault};

const MAX_CLI_BG_SYNC_THREADS: usize = 2;
const CLI_BG_SYNC_FAILURE_COOLDOWN: Duration = Duration::from_secs(30);

/// Coalesced, concurrency-capped, failure-backed-off background indexer for standalone headless
/// CLI (`keystave mcp` stdio). Graph refreshes and source checks use the same slots.
#[derive(Default)]
struct CliBgSyncRegistry {
    inflight: HashSet<PathBuf>,
    cooldown_until: HashMap<PathBuf, Instant>,
    source_stamps: HashMap<PathBuf, u64>,
}

impl CliBgSyncRegistry {
    fn claim(&mut self, key: &Path, now: Instant) -> bool {
        self.cooldown_until.retain(|_, until| *until > now);
        self.inflight.len() < MAX_CLI_BG_SYNC_THREADS
            && !self.cooldown_until.contains_key(key)
            && self.inflight.insert(key.to_path_buf())
    }

    fn finish(&mut self, key: &Path, failed: bool, now: Instant) {
        self.inflight.remove(key);
        if failed {
            self.cooldown_until
                .insert(key.to_path_buf(), now + CLI_BG_SYNC_FAILURE_COOLDOWN);
        }
    }
}

fn cli_bg_sync_registry() -> &'static Mutex<CliBgSyncRegistry> {
    static REG: OnceLock<Mutex<CliBgSyncRegistry>> = OnceLock::new();
    REG.get_or_init(Mutex::default)
}

// Move the guard into the closure. Failure to spawn also drops it and releases the slot.
struct Job {
    key: PathBuf,
    failed: bool,
}

impl Drop for Job {
    fn drop(&mut self) {
        if let Ok(mut reg) = cli_bg_sync_registry().lock() {
            reg.finish(&self.key, self.failed, Instant::now());
        }
    }
}

pub(crate) fn schedule_cli_background_sync(
    project_root: &Path,
    ks_home: &Path,
    force_rebuild: bool,
) {
    schedule(project_root, ks_home, Task::Graph { force_rebuild });
}

/// Stdio has no open desktop watcher. Probe file metadata on an authorized text
/// recall in the background, without reading every source on every query.
pub(crate) fn schedule_cli_source_check(project_root: &Path, ks_home: &Path) {
    schedule(project_root, ks_home, Task::Sources);
}

enum Task {
    Graph { force_rebuild: bool },
    Sources,
}

fn source_stamp(root: &Path, model_key: &str) -> crate::Result<u64> {
    let mut hash = DefaultHasher::new();
    model_key.hash(&mut hash);
    for rel in scan_source_tree(root)?.files {
        let path = Vault::resolve_rel_path_in_root(root, &rel)?;
        let meta = path.metadata()?;
        rel.hash(&mut hash);
        meta.len().hash(&mut hash);
        meta.modified()?.hash(&mut hash);
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            (meta.ino(), meta.ctime(), meta.ctime_nsec()).hash(&mut hash);
        }
    }
    Ok(hash.finish())
}

fn check_sources(root: &Path, home: &Path, model: &str) -> crate::Result<()> {
    // Record only the pre-sync stamp. A concurrent edit must remain visible to
    // the next recall, including one that happens during a slow provider call.
    let stamp = source_stamp(root, model)?;
    if source_vectors_db_path(root).is_file()
        && cli_bg_sync_registry()
            .lock()
            .is_ok_and(|reg| reg.source_stamps.get(root) == Some(&stamp))
    {
        return Ok(());
    }
    let stats = sync_source_vectors(root, home, true, None, false, None)?;
    if !stats.cancelled && source_vectors_db_path(root).is_file() {
        if let Ok(mut reg) = cli_bg_sync_registry().lock() {
            reg.source_stamps.insert(root.to_path_buf(), stamp);
        }
    }
    Ok(())
}

fn schedule(project_root: &Path, ks_home: &Path, task: Task) {
    let key = canonical_or_logical_path(project_root);
    if !cli_bg_sync_registry()
        .lock()
        .is_ok_and(|mut reg| reg.claim(&key, Instant::now()))
    {
        return;
    }
    let job = Job { key, failed: false };
    let home = ks_home.to_path_buf();
    let _ = std::thread::Builder::new()
        .name("keystave-mcp-semantic-sync".to_string())
        .spawn(move || {
            let mut job = job;
            let root = &job.key;
            let cfg = load_semantic_config(&home, Some(root));
            if !cfg.enabled || !cfg.auto_index {
                return;
            }
            job.failed = true;
            job.failed = match task {
                Task::Graph { force_rebuild } => {
                    sync_project_vectors(root, &home, None, force_rebuild, None).is_err()
                }
                Task::Sources => {
                    cfg.index_sources && check_sources(root, &home, &cfg.model_key()).is_err()
                }
            };
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_stamp_tracks_edits_moves_and_deletions_but_ignores_index_files() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let stamp = || source_stamp(root, "model-a").unwrap();
        let empty = stamp();
        let note = root.join("note.md");
        std::fs::write(&note, "pickup").unwrap();
        let before = stamp();
        assert_ne!(empty, before);
        std::fs::create_dir(root.join(".keystave")).unwrap();
        std::fs::write(source_vectors_db_path(root), "index").unwrap();
        assert_eq!(before, stamp());
        assert_ne!(before, source_stamp(root, "model-b").unwrap());
        std::fs::write(&note, "delivery").unwrap();
        let edited = stamp();
        assert_ne!(before, edited);
        let moved = root.join("summary.md");
        std::fs::rename(note, &moved).unwrap();
        assert_ne!(edited, stamp());
        std::fs::remove_file(moved).unwrap();
        assert_eq!(empty, stamp());
    }

    #[test]
    fn jobs_coalesce_per_project_and_release_capacity_during_backoff() {
        let mut registry = CliBgSyncRegistry::default();
        let now = Instant::now();
        let a = Path::new("alpha");
        let b = Path::new("beta");
        let c = Path::new("gamma");
        assert!(registry.claim(a, now));
        assert!(!registry.claim(a, now));
        assert!(registry.claim(b, now));
        assert!(!registry.claim(c, now));
        registry.finish(a, true, now);
        assert!(!registry.claim(a, now));
        assert!(registry.claim(c, now));
        registry.finish(b, false, now);
        assert!(registry.claim(b, now));
        registry.finish(c, false, now);
        assert!(registry.claim(a, now + CLI_BG_SYNC_FAILURE_COOLDOWN));
    }
}
