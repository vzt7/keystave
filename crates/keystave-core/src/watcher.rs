//! Reports document and folder changes made outside Keystave (another editor, `git pull`, a file
//! manager) so the desktop host can re-index them and refresh the Explorer tree. The watcher only
//! observes: it never opens the vault itself, and the callback decides what to sync
//! (`WorkbenchController::sync_external_changes`).

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use notify::event::{AccessKind, AccessMode, CreateKind, ModifyKind, RemoveKind};
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use crate::error::Result;
use crate::vault::{scan_source_tree, Vault};

/// Whether `path` inside `root` is a vault document: `.keystave/cases/*.md`,
/// `.keystave/principles/*.md`, or a visible `.md` / `.markdown` / `.txt` file in the `sources`
/// directory tree under `root` (outside dot-prefixed folders).
pub fn is_vault_document_in_root(root: &Path, path: &Path) -> bool {
    Vault::rel_path_from_abs(root, path).is_some()
}

/// Root-free check for whether `path` looks like a vault document: a visible `.md` file directly
/// inside `.keystave/cases/`, `.keystave/principles/`, or `.keystave/what-if/`, or a visible
/// `.md` / `.markdown` / `.txt` source file with no dot-prefixed path segment.
pub fn is_vault_document(path: &Path) -> bool {
    let visible = path
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| !n.starts_with('.'));
    if !visible {
        return false;
    }
    if path.extension().and_then(|e| e.to_str()) == Some("md") {
        if let Some(parent) = path.parent() {
            let parent_name = parent.file_name().and_then(|n| n.to_str());
            let grandparent_name = parent
                .parent()
                .and_then(|gp| gp.file_name())
                .and_then(|n| n.to_str());
            if grandparent_name == Some(".keystave")
                && matches!(parent_name, Some("cases" | "principles" | "what-if"))
            {
                return true;
            }
        }
    }
    let has_dot_component = path.components().any(
        |c| matches!(c, std::path::Component::Normal(os) if os.to_string_lossy().starts_with('.')),
    );
    !has_dot_component && Vault::is_supported_source_extension(path)
}

fn is_watched_source_dir_event(root: &Path, kind: &EventKind, path: &Path) -> bool {
    let is_structural_dir_event =
        matches!(
            kind,
            EventKind::Create(CreateKind::Folder)
                | EventKind::Remove(RemoveKind::Folder)
                | EventKind::Modify(ModifyKind::Name(_))
        ) || (matches!(kind, EventKind::Create(_) | EventKind::Remove(_)) && path.is_dir());
    if !is_structural_dir_event {
        return false;
    }
    let rel = path.strip_prefix(root).ok().or_else(|| {
        let canon_root = fs::canonicalize(root).ok()?;
        path.strip_prefix(&canon_root).ok()
    });
    let Some(rel) = rel else {
        return false;
    };
    if rel.as_os_str().is_empty() {
        return false;
    }
    let has_dot = rel
        .components()
        .any(|c| c.as_os_str().to_string_lossy().starts_with('.'));
    !has_dot && (path.is_dir() || path.extension().is_none())
}

/// A running watcher; dropping it stops watching.
pub struct VaultWatcher {
    _watcher: RecommendedWatcher,
}

impl VaultWatcher {
    /// How long a burst of file events is collected before it is handed over as one batch. An
    /// editor's save or a `git pull` touches several files and fires several events per file.
    pub const DEBOUNCE: Duration = Duration::from_millis(200);

    /// Upper bound on debouncing continuous bursts so rapid external edits still flush promptly.
    pub const MAX_DEBOUNCE: Duration = Duration::from_millis(800);

    /// Watches a project's `root` recursively and calls `on_batch` with the vault documents (and
    /// visible source subdirectories) that were created, changed or removed, de-duplicated, once
    /// per [`Self::DEBOUNCE`] quiet window (capped at [`Self::MAX_DEBOUNCE`]). Writes Keystave
    /// makes itself come back too; syncing them is a hash-equal no-op.
    pub fn start(
        root: impl AsRef<Path>,
        mut on_batch: impl FnMut(Vec<PathBuf>) + Send + 'static,
    ) -> Result<Self> {
        let watch_root = root.as_ref().to_path_buf();
        let (raw_tx, raw_rx) = mpsc::channel::<notify::Result<Event>>();
        let mut watcher = RecommendedWatcher::new(raw_tx, Config::default())
            .map_err(|e| std::io::Error::other(format!("vault watcher: {e}")))?;
        watcher
            .watch(&watch_root, RecursiveMode::Recursive)
            .map_err(|e| std::io::Error::other(format!("vault watcher: {e}")))?;

        thread::Builder::new()
            .name("keystave-vault-watcher".into())
            .spawn(move || {
                // Blocks until the first document event of a burst; ends when the watcher drops.
                while let Some(batch) =
                    next_debounced_batch(&raw_rx, &watch_root, Self::DEBOUNCE, Self::MAX_DEBOUNCE)
                {
                    on_batch(batch);
                }
            })?;

        Ok(Self { _watcher: watcher })
    }
}

fn collect_doc_dir(root: &Path, dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if is_vault_document_in_root(root, &path) {
            out.push(path);
        }
    }
}

fn rescan_vault_documents(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let ks_dir = root.join(".keystave");
    collect_doc_dir(root, &ks_dir.join("cases"), &mut out);
    collect_doc_dir(root, &ks_dir.join("principles"), &mut out);
    collect_doc_dir(root, &ks_dir.join("what-if"), &mut out);
    if let Ok(scan) = scan_source_tree(root) {
        for rel in scan.files {
            if let Some(sub) = rel.strip_prefix("sources/") {
                out.push(root.join(sub));
            }
        }
    }
    out
}

fn documents_of(event: notify::Result<Event>, root: &Path) -> Vec<PathBuf> {
    match event {
        Ok(event) if event.need_rescan() => {
            eprintln!("[keystave] vault watcher rescan requested");
            rescan_vault_documents(root)
        }
        Ok(event)
            if matches!(
                event.kind,
                EventKind::Create(_)
                    | EventKind::Modify(_)
                    | EventKind::Remove(_)
                    | EventKind::Access(AccessKind::Close(AccessMode::Write))
            ) =>
        {
            let kind = event.kind;
            event
                .paths
                .into_iter()
                .filter(|p| {
                    is_vault_document_in_root(root, p)
                        || is_watched_source_dir_event(root, &kind, p)
                })
                .collect()
        }
        Err(err) => {
            eprintln!("[keystave] vault watcher event error: {err}");
            Vec::new()
        }
        _ => Vec::new(),
    }
}

fn next_debounced_batch(
    raw_rx: &Receiver<notify::Result<Event>>,
    root: &Path,
    debounce: Duration,
    max_debounce: Duration,
) -> Option<Vec<PathBuf>> {
    let mut batch = BTreeSet::new();
    // Ignore non-document noise (SQLite WAL/SHM, directory metadata) until a vault document changes.
    while batch.is_empty() {
        let event = raw_rx.recv().ok()?;
        batch.extend(documents_of(event, root));
    }

    let max_deadline = Instant::now() + max_debounce;
    let mut quiet_deadline = (Instant::now() + debounce).min(max_deadline);
    while let Some(remaining) = quiet_deadline.checked_duration_since(Instant::now()) {
        if remaining.is_zero() {
            break;
        }
        match raw_rx.recv_timeout(remaining) {
            Ok(event) => {
                let docs = documents_of(event, root);
                if !docs.is_empty() {
                    batch.extend(docs);
                    quiet_deadline = (Instant::now() + debounce).min(max_deadline);
                }
            }
            Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => break,
        }
    }
    Some(batch.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{DataChange, Flag};

    #[test]
    fn non_document_events_do_not_starve_or_reset_debounce() {
        let (tx, rx) = mpsc::channel();
        let root = PathBuf::from("/vault");
        let doc = root.join(".keystave/cases/from-editor.md");
        let noise = root.join(".keystave/graph.sqlite-wal");

        tx.send(Ok(
            Event::new(EventKind::Create(CreateKind::File)).add_path(doc.clone())
        ))
        .unwrap();

        let feeder = thread::spawn(move || {
            for _ in 0..35 {
                if tx
                    .send(Ok(Event::new(EventKind::Modify(ModifyKind::Data(
                        DataChange::Any,
                    )))
                    .add_path(noise.clone())))
                    .is_err()
                {
                    break;
                }
                thread::sleep(Duration::from_millis(15));
            }
        });

        let started = Instant::now();
        let batch = next_debounced_batch(
            &rx,
            &root,
            Duration::from_millis(60),
            Duration::from_millis(600),
        );
        let elapsed = started.elapsed();
        drop(rx);
        feeder.join().unwrap();

        assert_eq!(batch, Some(vec![doc]));
        assert!(
            elapsed < Duration::from_millis(300),
            "non-document events should not extend debounce: elapsed={elapsed:?}"
        );
    }

    #[test]
    fn continuous_document_events_flush_within_max_debounce() {
        let (tx, rx) = mpsc::channel();
        let root = PathBuf::from("/vault");
        let doc = root.join(".keystave/cases/burst.md");
        let doc_feed = doc.clone();

        let feeder = thread::spawn(move || {
            for _ in 0..16 {
                let _ = tx.send(Ok(Event::new(EventKind::Modify(ModifyKind::Data(
                    DataChange::Any,
                )))
                .add_path(doc_feed.clone())));
                thread::sleep(Duration::from_millis(25));
            }
        });

        let started = Instant::now();
        let batch = next_debounced_batch(
            &rx,
            &root,
            Duration::from_millis(80),
            Duration::from_millis(180),
        );
        let elapsed = started.elapsed();
        feeder.join().unwrap();

        assert_eq!(batch, Some(vec![doc]));
        assert!(
            elapsed < Duration::from_millis(350),
            "burst should flush at max_debounce cap: elapsed={elapsed:?}"
        );
    }

    #[test]
    fn close_write_rescan_and_source_folder_events_surface_cleanly() {
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir_all(tmp.path().join(".keystave/cases")).unwrap();
        fs::create_dir_all(tmp.path().join("docs/arch")).unwrap();
        let doc = tmp.path().join(".keystave/cases/saved.md");
        let src = tmp.path().join("docs/arch/rfc.txt");
        fs::write(&doc, "# case").unwrap();
        fs::write(&src, "rfc text").unwrap();

        let close_write = Event::new(EventKind::Access(AccessKind::Close(AccessMode::Write)))
            .add_path(doc.clone());
        assert_eq!(documents_of(Ok(close_write), tmp.path()), vec![doc.clone()]);

        let rescan = Event::new(EventKind::Other).set_flag(Flag::Rescan);
        assert_eq!(documents_of(Ok(rescan), tmp.path()), vec![doc, src]);

        let folder_create = Event::new(EventKind::Create(CreateKind::Folder))
            .add_path(tmp.path().join("empty-folder"));
        assert_eq!(
            documents_of(Ok(folder_create), tmp.path()),
            vec![tmp.path().join("empty-folder")]
        );
    }
}
