use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver};
use std::thread;

use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use crate::error::Result;
use crate::vault::Vault;

pub struct VaultWatcher {
    _watcher: RecommendedWatcher,
    pub events_rx: Receiver<PathBuf>,
}

impl Vault {
    /// Starts a background file watcher (`notify`) on `cases/` and `principles/` directories.
    /// Any modified or created `.md` file is automatically incrementally synced into SQLite (`<5ms`),
    /// and its path is emitted on `events_rx`.
    pub fn start_watcher(vault_root: impl AsRef<Path>) -> Result<VaultWatcher> {
        let root = vault_root.as_ref().to_path_buf();
        let (raw_tx, raw_rx) = mpsc::channel::<notify::Result<Event>>();
        let (sync_tx, sync_rx) = mpsc::channel::<PathBuf>();

        let mut watcher = RecommendedWatcher::new(raw_tx, Config::default())
            .map_err(|e| std::io::Error::other(format!("Watcher error: {e}")))?;

        let cases_dir = root.join("cases");
        let principles_dir = root.join("principles");
        if cases_dir.exists() {
            watcher
                .watch(&cases_dir, RecursiveMode::NonRecursive)
                .map_err(|e| std::io::Error::other(format!("Watch cases error: {e}")))?;
        }
        if principles_dir.exists() {
            watcher
                .watch(&principles_dir, RecursiveMode::NonRecursive)
                .map_err(|e| std::io::Error::other(format!("Watch principles error: {e}")))?;
        }

        let thread_root = root.clone();
        thread::spawn(move || {
            let Ok(mut vault) = Vault::open(&thread_root) else {
                return;
            };
            while let Ok(Ok(event)) = raw_rx.recv() {
                match event.kind {
                    EventKind::Create(_) | EventKind::Modify(_) => {
                        for path in event.paths {
                            if path.extension().and_then(|s| s.to_str()) == Some("md")
                                && path.exists()
                            {
                                if let Ok(true) = vault.sync_file(&path) {
                                    let _ = sync_tx.send(path);
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        });

        Ok(VaultWatcher {
            _watcher: watcher,
            events_rx: sync_rx,
        })
    }
}
