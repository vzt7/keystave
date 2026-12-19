//! Coalesce automatic CLI indexing by canonical project root. No registry lock
//! is held while spawning a worker or contacting an embedding provider.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use super::config::canonical_or_logical_path;
use super::sync::sync_project_vectors;

const MAX_CLI_BG_SYNC_THREADS: usize = 2;
const CLI_BG_SYNC_FAILURE_COOLDOWN: Duration = Duration::from_secs(30);

/// Coalesced, concurrency-capped, failure-backed-off background indexer for standalone headless
/// CLI (`keystave mcp` stdio) when a vault with `> 8` dirty nodes is queried with
/// `ext.semantic-recall` enabled and `autoIndex = true`.
#[derive(Default)]
struct CliBgSyncRegistry {
    inflight: HashSet<PathBuf>,
    cooldown_until: HashMap<PathBuf, Instant>,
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
    let key = canonical_or_logical_path(project_root);
    if !cli_bg_sync_registry()
        .lock()
        .is_ok_and(|mut reg| reg.claim(&key, Instant::now()))
    {
        return;
    }
    let job = Job { key, failed: false };
    let root = project_root.to_path_buf();
    let home = ks_home.to_path_buf();
    let _ = std::thread::Builder::new()
        .name("keystave-mcp-semantic-sync".to_string())
        .spawn(move || {
            let mut job = job;
            job.failed = true;
            job.failed = sync_project_vectors(&root, &home, None, force_rebuild, None).is_err();
        });
}

#[cfg(test)]
mod tests {
    use super::*;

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
