//! Reports Markdown edits made outside Keystave (another editor, `git pull`, a file manager) so the
//! desktop host can re-index them. The watcher only observes: it never opens the vault itself, and
//! the callback decides what to sync (`WorkbenchController::sync_external_changes`).

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::Duration;

use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use crate::error::Result;

/// The vault folders whose `.md` files are documents (in the primary root and in every project).
const DOCUMENT_DIRS: [&str; 3] = ["cases", "principles", "sources"];

/// Whether `path` is a vault document: a `.md` file directly inside a `cases/`, `principles/` or
/// `sources/` folder. Editor swap and backup files, the SQLite index and transcripts are not.
pub fn is_vault_document(path: &Path) -> bool {
    let is_markdown = path.extension().and_then(|e| e.to_str()) == Some("md");
    let visible = path
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| !n.starts_with('.'));
    let in_document_dir = path
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .is_some_and(|dir| DOCUMENT_DIRS.contains(&dir));
    is_markdown && visible && in_document_dir
}

/// A running watcher; dropping it stops watching.
pub struct VaultWatcher {
    _watcher: RecommendedWatcher,
}

impl VaultWatcher {
    /// How long a burst of file events is collected before it is handed over as one batch. An
    /// editor's save or a `git pull` touches several files and fires several events per file.
    pub const DEBOUNCE: Duration = Duration::from_millis(200);

    /// Watches `root` recursively (the primary root also holds every other project under
    /// `.keystave/projects/`) and calls `on_batch` with the vault documents that were created,
    /// changed or removed, de-duplicated, at most once per [`Self::DEBOUNCE`] window. Writes
    /// Keystave makes itself come back too; syncing them is a hash-equal no-op.
    pub fn start(
        root: impl AsRef<Path>,
        mut on_batch: impl FnMut(Vec<PathBuf>) + Send + 'static,
    ) -> Result<Self> {
        let (raw_tx, raw_rx) = mpsc::channel::<notify::Result<Event>>();
        let mut watcher = RecommendedWatcher::new(raw_tx, Config::default())
            .map_err(|e| std::io::Error::other(format!("vault watcher: {e}")))?;
        watcher
            .watch(root.as_ref(), RecursiveMode::Recursive)
            .map_err(|e| std::io::Error::other(format!("vault watcher: {e}")))?;

        thread::Builder::new()
            .name("keystave-vault-watcher".into())
            .spawn(move || {
                let documents_of = |event: notify::Result<Event>| -> Vec<PathBuf> {
                    match event {
                        Ok(event)
                            if matches!(
                                event.kind,
                                EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
                            ) =>
                        {
                            event
                                .paths
                                .into_iter()
                                .filter(|p| is_vault_document(p))
                                .collect()
                        }
                        _ => Vec::new(),
                    }
                };
                // Blocks until the first event of a burst; ends when the watcher is dropped.
                while let Ok(first) = raw_rx.recv() {
                    let mut batch: BTreeSet<PathBuf> = documents_of(first).into_iter().collect();
                    loop {
                        match raw_rx.recv_timeout(Self::DEBOUNCE) {
                            Ok(event) => batch.extend(documents_of(event)),
                            Err(RecvTimeoutError::Timeout) => break,
                            Err(RecvTimeoutError::Disconnected) => return,
                        }
                    }
                    if !batch.is_empty() {
                        on_batch(batch.into_iter().collect());
                    }
                }
            })?;

        Ok(Self { _watcher: watcher })
    }
}
