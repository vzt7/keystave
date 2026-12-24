//! Exercise the real host paths. A loopback Ollama stub lets us hold a request in
//! flight while the editor changes the note and then observe the trailing pass.
use super::*;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::time::{Duration, Instant};
use tempfile::TempDir;

struct Notes {
    bridge: Arc<TauriHostBridge>,
    home: PathBuf,
    root: PathBuf,
    server: TcpListener,
    _temp: TempDir,
}

fn wait_for<T>(mut check: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(value) = check() {
            return value;
        }
        assert!(
            Instant::now() < deadline,
            "timeout waiting for source indexer"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

impl Notes {
    fn new() -> Self {
        let temp = TempDir::new().unwrap();
        let home = temp.path().join("home");
        let root = temp.path().join("notes");
        let bridge =
            Arc::new(TauriHostBridge::open_workspace(home.clone(), Some(&root), 800, 600).unwrap());
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        server.set_nonblocking(true).unwrap();
        let notes = Self {
            bridge,
            home,
            root: root.canonicalize().unwrap(),
            server,
            _temp: temp,
        };
        notes.configure(true, true, true, true);
        notes
    }

    fn configure(&self, plugin: bool, auto: bool, project: bool, host: bool) {
        let key = self.root.to_string_lossy();
        fs::write(
            self.home.join("plugins.json"),
            json!({
                "enabled_map": {"ext.semantic-recall": plugin},
                "settings": {"ext.semantic-recall": {
                    "provider":"ollama", "model":"test", "autoIndex":auto,
                    "baseUrl":format!("http://{}", self.server.local_addr().unwrap()),
                    "indexSourcesConsent":{(key):host}
                }}
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            self.root.join(".keystave/plugin-state.json"),
            json!({
                "settings":{"ext.semantic-recall":{"indexSources":project}}
            })
            .to_string(),
        )
        .unwrap();
    }

    fn capture(&self, content: &str) -> Value {
        self.bridge
            .dispatch_current("capture_note", json!({"raw_text":content}))
            .unwrap()
    }

    fn respond(&self, expected: &str) {
        let (mut stream, _) = wait_for(|| self.server.accept().ok());
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut reader = BufReader::new(&stream);
        let mut len = 0;
        for line in reader.by_ref().lines() {
            let line = line.unwrap();
            if line.is_empty() {
                break;
            }
            if let Some((key, n)) = line.split_once(':') {
                if key.eq_ignore_ascii_case("content-length") {
                    len = n.trim().parse().unwrap();
                }
            }
        }
        let mut body = vec![0; len];
        reader.read_exact(&mut body).unwrap();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert!(
            json["input"][0].as_str().unwrap().contains(expected),
            "{json}"
        );
        let response = r#"{"embeddings":[[1,0,0]]}"#;
        write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}", response.len()).unwrap();
    }

    fn idle(&self) {
        wait_for(|| {
            let (busy, error) = self.bridge.semantic_indexer.status_for(Some(&self.root));
            assert!(error.is_none(), "{error:?}");
            (!busy).then_some(())
        });
    }

    fn next_source_job(&self) -> SemanticSyncJob {
        let job = wait_for(|| {
            self.bridge
                .semantic_indexer
                .inner
                .lock()
                .unwrap()
                .pending_jobs
                .pop_front()
        });
        assert_eq!(job.project_root, self.root);
        assert_eq!(job.scope, SemanticSyncScope::AutoSources);
        job
    }
}

#[test]
fn capture_and_editor_refresh_sources_during_embedding_without_graph_sync() {
    let notes = Notes::new();
    let saved = notes.capture("发货前逐件清点");
    let snapshot = &saved["snapshot"];
    let rel = &saved["result"]["file_path"];
    // Wait until the first pass has read the old bytes, without answering it yet.
    wait_for(|| {
        keystave_core::source_vectors_db_path(&notes.root)
            .exists()
            .then_some(())
    });
    notes.bridge.dispatch_current("save_markdown_file", json!({
        "project_id":snapshot["active_project_id"], "project_root":snapshot["active_project_root"],
        "branch_id":snapshot["active_branch_id"], "rel_path":rel,
        "expected_content":"发货前逐件清点", "content":"装车前复核每箱数量"
    })).unwrap();
    notes.respond("发货前逐件清点");
    notes.respond("装车前复核每箱数量");
    notes.idle();
    notes
        .bridge
        .dispatch_current(
            "move_source_entry",
            json!({"from_rel":rel,"to_rel":"sources/仓库.md"}),
        )
        .unwrap();
    notes.respond("装车前复核每箱数量");
    notes.idle();
    assert!(!keystave_core::vectors_db_path(&notes.root).exists());
}

#[test]
fn source_auto_index_needs_all_permissions_and_cancels_on_revocation() {
    let notes = Notes::new();
    let indexer = &notes.bridge.semantic_indexer;
    // Hold the worker so we can inspect exactly which commands queued work.
    indexer.inner.lock().unwrap().worker_running = true;
    for (plugin, auto, project, consent) in [
        (false, true, true, true),
        (true, false, true, true),
        (true, true, false, true),
        (true, true, true, false),
    ] {
        notes.configure(plugin, auto, project, consent);
        notes.capture("private");
        assert!(indexer.inner.lock().unwrap().pending_jobs.is_empty());
    }
    notes.configure(true, true, true, true);
    let saved = notes.capture("opted in");
    let job = notes.next_source_job();
    notes
        .bridge
        .dispatch_current(
            "open_markdown_file",
            json!({"rel_path":saved["result"]["file_path"]}),
        )
        .unwrap();
    assert!(indexer.inner.lock().unwrap().pending_jobs.is_empty());
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut g = indexer.inner.lock().unwrap();
        g.active_project = Some(notes.root.clone());
        g.in_progress = true;
        g.active_scope = Some(job.scope);
        g.active_cancel = Some(Arc::clone(&cancel));
    }
    indexer.schedule(notes.root.clone(), notes.home.clone(), None, false, false);
    let graph = indexer
        .inner
        .lock()
        .unwrap()
        .pending_jobs
        .pop_front()
        .unwrap();
    assert_eq!(graph.scope, SemanticSyncScope::Project);
    notes.capture("extra");
    notes.capture("extra again");
    assert_eq!(indexer.inner.lock().unwrap().pending_jobs.len(), 1);
    notes.bridge.maybe_schedule_auto_semantic_sync();
    notes.capture("keep graph task");
    assert_eq!(
        indexer.inner.lock().unwrap().pending_jobs[0].scope,
        SemanticSyncScope::Project
    );
    assert!(!cancel.load(Ordering::Acquire));
    notes.configure(true, false, true, true);
    notes.bridge.notify_plugin_state_saved();
    assert!(cancel.load(Ordering::Acquire));
    assert!(indexer.inner.lock().unwrap().pending_jobs.is_empty());
    assert!(job.run(&AtomicBool::new(false)).unwrap().source.is_none());
    assert!(!keystave_core::source_vectors_db_path(&notes.root).exists());
}

#[test]
fn watcher_catches_external_markdown_changes_and_drops_old_project_work() {
    let notes = Notes::new();
    notes.bridge.watch_vault().unwrap();
    let indexer = &notes.bridge.semantic_indexer;
    // The watcher remains real. Drive its queued jobs one at a time so deletion
    // is verified via the number of pruned rows, without relying on a timer.
    indexer.inner.lock().unwrap().worker_running = true;
    let path = notes.root.join("external.md");
    fs::write(&path, "外部新增").unwrap();
    let embed = |expected: &str| {
        let job = notes.next_source_job();
        let run = std::thread::spawn(move || job.run(&AtomicBool::new(false)).unwrap());
        notes.respond(expected);
        run.join().unwrap().source.unwrap()
    };
    assert_eq!(embed("外部新增").embedded_now, 1);
    fs::write(&path, "用户改写").unwrap();
    assert_eq!(embed("用户改写").embedded_now, 1);
    let moved = notes.root.join("renamed.md");
    fs::rename(&path, &moved).unwrap();
    assert_eq!(embed("用户改写").deleted_stale, 1);
    fs::remove_file(&moved).unwrap();
    let pruned = notes
        .next_source_job()
        .run(&AtomicBool::new(false))
        .unwrap()
        .source
        .unwrap();
    assert_eq!(pruned.deleted_stale, 1);
    assert_eq!(pruned.indexed_chunks, 0);
    notes.capture("switch projects");
    assert!(!indexer.inner.lock().unwrap().pending_jobs.is_empty());
    let other = notes.home.with_file_name("other");
    notes
        .bridge
        .dispatch_ipc_command(
            "open_or_init_project_directory",
            json!({"path":other, "name":"Other", "mode":"research_inquiry"}),
        )
        .unwrap();
    let g = indexer.inner.lock().unwrap();
    assert!(g
        .pending_jobs
        .iter()
        .all(|job| job.project_root != notes.root));
    assert_eq!(
        g.pending_jobs.front().unwrap().project_root,
        other.canonicalize().unwrap()
    );
}
