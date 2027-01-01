//! Exercise the real host paths. A loopback Ollama stub lets us hold a request in
//! flight while the editor changes the note and then observe the trailing pass.
use super::*;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::time::{Duration, Instant};
use tempfile::TempDir;

#[test]
fn chat_uses_builtin_seeds_and_keeps_local_and_service_source_consent_separate() {
    use keystave_core::fixtures::{init_with_e5_recall_sample, E5_RECALL_QUERY};

    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("notes");
    drop(init_with_e5_recall_sample(&home, &root).unwrap());
    let root = root.canonicalize().unwrap();
    let bridge = TauriHostBridge::open_workspace(home.clone(), Some(&root), 800, 600).unwrap();
    let ctx = bridge.read_context.read().unwrap().clone();
    let project = root.to_string_lossy().into_owned();
    fs::write(
        root.join(".keystave/plugin-state.json"),
        json!({
            "settings": {"ext.semantic-recall": {"indexLocalSources":true, "indexSources":true}}
        })
        .to_string(),
    )
    .unwrap();
    let configure = |enabled: bool, provider: &str, local: bool, service: bool| {
        fs::write(
            home.join("plugins.json"),
            json!({
                "enabled_map":{"ext.semantic-recall":enabled},
                "settings":{"ext.semantic-recall":{
                    "provider":provider, "autoIndex":false,
                    "indexSourcesLocalConsent":{(project.as_str()):local},
                    "indexSourcesConsent":{(project.as_str()):service}
                }}
            })
            .to_string(),
        )
        .unwrap();
        bridge.notify_plugin_state_saved();
    };
    let status = || {
        bridge
            .dispatch_ipc_command("semantic_recall_status", json!({}))
            .unwrap()["result"]
            .clone()
    };
    let sync = || bridge.dispatch_current("semantic_recall_sync", json!({"wait":true}));
    // The bundled plugin supplies seeds to the assistant; source hits come from
    // the host on both the full and revision-matched read paths.
    let seeds = || {
        let request = json!({
            "query": E5_RECALL_QUERY, "branch_id": "main", "limit": 1,
            "settings_override": {
                "provider": "builtin", "enabled": true,
                "base_url": "", "model": "multilingual-e5-small"
            }
        });
        let reply = bridge
            .dispatch_ipc_command("semantic_recall_seeds", request)
            .unwrap();
        reply["result"]["seeds"].clone()
    };
    let chat = |seeds: &Value, revisions| {
        let request = json!({
            "project_id": ctx.active_project_id, "project_root": root,
            "tool": "keystave_recall",
            "arguments": {"query": E5_RECALL_QUERY, "external_seeds": seeds}
        });
        let response = bridge
            .dispatch_current_with_revisions("agent_tool_call", request, revisions)
            .unwrap();
        serde_json::from_value::<keystave_core::RecallResponse>(response["result"].clone()).unwrap()
    };

    // Existing service consent does not authorize local indexing.
    configure(true, "builtin", false, true);
    let initial = status();
    assert_eq!(initial["provider"], "builtin");
    assert_eq!(initial["configured"], true);
    assert_eq!(initial["recommended_min_score"], 0.20);
    assert_eq!(initial["model_state"], "ready");
    assert_eq!(initial["effective_key_source"], "local");
    assert_eq!(initial["has_embedding_api_key"], false);
    // A stale webview override must never turn a local query into a service call.
    let stale = bridge.dispatch_ipc_command(
        "semantic_recall_seeds",
        json!({
            "query": E5_RECALL_QUERY,
            "settings_override": {"provider": "ollama", "base_url": "http://127.0.0.1:9"}
        }),
    );
    assert!(stale.unwrap_err().to_string().contains("backend changed"));
    let graph = sync().unwrap();
    assert_eq!(graph["result"]["indexed_nodes"], 2);
    assert!(graph["result"].get("source").is_none());
    assert!(!keystave_core::source_vectors_db_path(&root).exists());
    let indexed = status();
    assert_eq!(indexed["indexed_nodes"], 2);
    assert_eq!(indexed["dims"], 384);
    let candidates = seeds();
    assert_eq!(candidates[0]["node_id"], "n-002");
    let graph_only = chat(&candidates, None);
    assert_eq!(graph_only.nodes[0].id, "n-002");
    assert!(graph_only.source_hits.is_empty());

    configure(true, "builtin", true, false);
    let indexed = sync().unwrap();
    assert_eq!(indexed["result"]["embedded_now"], 0);
    assert_eq!(indexed["result"]["source"]["indexed_chunks"], 1);
    for revisions in [None, Some(ctx.revisions)] {
        let recall = chat(&candidates, revisions);
        assert_eq!(recall.nodes[0].id, "n-002");
        let hit = &recall.source_hits[0];
        assert_eq!(hit.rel_path, "sources/timetable.md");
        assert_eq!(
            hit.project_id.as_deref(),
            Some(ctx.active_project_id.as_str())
        );
    }

    // Existing local consent cannot authorize a service after a provider switch.
    configure(true, "ollama", true, false);
    assert!(!load_semantic_config(&home, Some(&root)).index_sources);
    configure(false, "builtin", true, false);
    assert_eq!(status()["enabled"], false);
    assert!(sync().is_err());
    let disabled = seeds();
    assert_eq!(disabled, json!([]));
    let recall = chat(&disabled, Some(ctx.revisions));
    assert!(recall.nodes.is_empty() && recall.source_hits.is_empty());
}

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
        self.respond_after(expected, || {});
    }

    fn respond_after(&self, expected: &str, before_response: impl FnOnce()) {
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
        before_response();
        let response = json!({
            "embeddings": vec![[1, 0, 0]; json["input"].as_array().unwrap().len()]
        })
        .to_string();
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
fn hot_upgrade_cancels_active_and_queued_source_jobs_for_the_same_root() {
    let notes = Notes::new();
    notes.capture("in flight");
    notes.respond_after("in flight", || {
        notes.capture("pending");
        let indexer = &notes.bridge.semantic_indexer;
        let cancel = {
            let state = indexer.inner.lock().unwrap();
            assert_eq!(state.pending_jobs.len(), 1);
            state.active_cancel.clone().unwrap()
        };
        let other = notes.root.with_file_name("other");
        indexer.schedule(other.clone(), notes.home.clone(), None, false, false);
        fs::write(notes.root.join(".keystave/config.toml"), "schema = 99\n").unwrap();
        notes.bridge.snapshot_revisions().unwrap();
        assert!(
            notes
                .bridge
                .read_context
                .read()
                .unwrap()
                .read_only_newer_format
        );
        assert!(cancel.load(Ordering::Acquire));
        let mut state = indexer.inner.lock().unwrap();
        assert_eq!(state.pending_jobs.pop_front().unwrap().project_root, other);
        assert!(state.pending_jobs.is_empty());
    });
    notes.idle();
}

#[test]
fn hot_upgrade_during_blocking_embeddings_stops_writes_even_before_polling() {
    let notes = Notes::new();
    notes.configure(true, false, false, false);
    let other = Vault::open(&notes.root).unwrap();
    let bridge = Arc::clone(&notes.bridge);
    let sync = std::thread::spawn(move || {
        bridge.dispatch_current("semantic_recall_sync", json!({"wait":true}))
    });
    notes.respond_after("[case:", || {
        other
            .db()
            .connection()
            .execute_batch("PRAGMA user_version = 99")
            .unwrap();
    });
    let outcome = sync.join().unwrap();
    let db = other.db().connection();
    let path = keystave_core::vectors_db_path(&notes.root);
    assert!(path.exists());
    db.execute("ATTACH DATABASE ?1 AS vectors", [path.to_str().unwrap()])
        .unwrap();
    let rows: i64 = db
        .query_row("SELECT count(*) FROM vectors.node_vectors", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(rows, 0, "{outcome:?}");
    assert!(outcome.unwrap_err().to_string().contains("read-only"));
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
