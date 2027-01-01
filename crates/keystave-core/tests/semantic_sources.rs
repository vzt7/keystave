use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use keystave_core::semantic::{
    chunk_source_text, load_semantic_config, search_source_vectors, source_vectors_db_path,
    sync_source_vectors, SemanticConfigOverride,
};
use keystave_core::{
    dispatch_tool_call_with_semantic_home, register_project_in_home, sync_project_vectors,
    write_mcp_tray_config_in_home, Vault, SEMANTIC_RECALL_PLUGIN_ID,
};
use serde_json::{json, Value};
use tempfile::TempDir;

struct MockSourceEmbedServer {
    addr: std::net::SocketAddr,
    stop: Arc<AtomicBool>,
    embedded_texts: Arc<AtomicUsize>,
    handle: Option<thread::JoinHandle<()>>,
}

impl MockSourceEmbedServer {
    fn start(axis: usize) -> Self {
        Self::with_request_hook(axis, 1, || {})
    }

    fn with_request_hook(axis: usize, at: usize, hook: impl FnOnce() + Send + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind source embedding server");
        listener
            .set_nonblocking(true)
            .expect("set source embedding listener nonblocking");
        let addr = listener.local_addr().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = Arc::clone(&stop);
        let embedded_texts = Arc::new(AtomicUsize::new(0));
        let texts_bg = Arc::clone(&embedded_texts);
        let handle = thread::spawn(move || {
            let mut hook = Some(hook);
            let mut requests = 0;
            while !stop_bg.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        requests += 1;
                        if requests == at {
                            hook.take().unwrap()();
                        }
                        handle_connection(&mut stream, axis, &texts_bg)
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(2));
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            addr,
            stop,
            embedded_texts,
            handle: Some(handle),
        }
    }

    fn base_url(&self) -> String {
        format!("http://{}", self.addr)
    }
}

impl Drop for MockSourceEmbedServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

fn handle_connection(stream: &mut TcpStream, axis: usize, embedded_texts: &AtomicUsize) {
    // macOS can inherit the listener's nonblocking mode before the request arrives.
    stream.set_nonblocking(false).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let mut buf = Vec::new();
    let mut tmp = [0u8; 4096];
    let header_end = loop {
        match stream.read(&mut tmp) {
            Ok(0) => return,
            Ok(n) => {
                buf.extend_from_slice(&tmp[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos + 4;
                }
            }
            Err(_) => return,
        }
    };
    let header = String::from_utf8_lossy(&buf[..header_end]);
    let content_length = header
        .lines()
        .find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.eq_ignore_ascii_case("content-length")
                .then(|| value.trim().parse::<usize>().ok())
                .flatten()
        })
        .unwrap_or(0);
    while buf.len() < header_end + content_length {
        match stream.read(&mut tmp) {
            Ok(0) | Err(_) => break,
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
        }
    }
    let body = &buf[header_end..buf.len().min(header_end + content_length)];
    let request: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let inputs = request
        .get("input")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).collect::<Vec<_>>())
        .unwrap_or_default();
    assert_eq!(request["truncate"], false);
    if request["model"] == "legacy-test" {
        if request["prompt"].is_string() {
            embedded_texts.fetch_add(1, Ordering::Relaxed);
            return reply(stream, "200 OK", json!({"embedding": [1.0, 0.0]}));
        }
        return reply(stream, "404 Not Found", json!({"error":"unknown endpoint"}));
    }
    assert!(!inputs.is_empty() && inputs.len() <= 32);
    assert!(inputs.iter().all(|s| s.chars().count() <= 1_800));
    embedded_texts.fetch_add(inputs.len(), Ordering::Relaxed);
    if inputs.iter().any(|s| s.contains("PROVIDER_REJECT")) {
        return reply(
            stream,
            "400 Bad Request",
            json!({"error":"input exceeds maximum context length"}),
        );
    }
    let embeddings = inputs
        .iter()
        .map(|text| {
            let lower = text.to_ascii_lowercase();
            let mut vector = vec![0.0f32; 4];
            if lower.contains("security plan") {
                vector[axis.min(3)] = 1.0;
                vector[(axis + 1) % 4] = 0.75;
            } else if lower.contains("security") || lower.contains("安全") {
                vector[axis.min(3)] = 1.0;
            } else {
                vector[(axis + 1) % 4] = 1.0;
            }
            vector
        })
        .collect::<Vec<_>>();
    reply(stream, "200 OK", json!({"embeddings": embeddings}));
}

fn reply(stream: &mut TcpStream, status: &str, response: Value) {
    let payload = serde_json::to_vec(&response).unwrap();
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        payload.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(&payload);
}

fn write_global_plugins(ks_home: &Path, endpoint: &str) {
    fs::create_dir_all(ks_home).unwrap();
    fs::write(
        ks_home.join("plugins.json"),
        serde_json::to_vec_pretty(&json!({
            "version": 1,
            "enabled_map": { SEMANTIC_RECALL_PLUGIN_ID: true },
            "settings": {
                SEMANTIC_RECALL_PLUGIN_ID: {
                    "provider": "ollama",
                    "baseUrl": endpoint,
                    "model": "source-test-model",
                    "autoIndex": false,
                    "indexSources": true
                }
            }
        }))
        .unwrap(),
    )
    .unwrap();
}

fn opt_in_project_sources(root: &Path) {
    fs::write(
        root.join(".keystave/plugin-state.json"),
        serde_json::to_vec_pretty(&json!({
            "settings": { SEMANTIC_RECALL_PLUGIN_ID: { "indexSources": true } }
        }))
        .unwrap(),
    )
    .unwrap();
}

fn grant_source_index_consent(home: &Path, root: &Path) {
    let path = home.join("plugins.json");
    let mut state: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    let key = root.canonicalize().unwrap().to_string_lossy().to_string();
    state["settings"][SEMANTIC_RECALL_PLUGIN_ID][keystave_core::SOURCE_INDEX_CONSENT_SETTING]
        [key] = json!(true);
    fs::write(path, serde_json::to_vec_pretty(&state).unwrap()).unwrap();
}

fn long_query_prefix() -> String {
    (0..40)
        .map(|i| format!("{i}{}", "文字".repeat(800)))
        .collect::<Vec<_>>()
        .join(" ")
}

#[test]
fn source_index_is_project_opt_in_and_preserves_path_and_line_citations() {
    let server = MockSourceEmbedServer::start(0);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let _vault = keystave_core::Vault::init_bare(&root).unwrap();
    write_global_plugins(&home, &server.base_url());
    fs::write(
        root.join("notes.md"),
        "planning\nsecurity review\nowner: team",
    )
    .unwrap();

    let cfg = load_semantic_config(&home, Some(&root));
    assert!(
        !cfg.index_sources,
        "sources remain disabled without project opt-in"
    );
    let disabled = sync_source_vectors(&root, &home, cfg.index_sources, None, false, None).unwrap();
    assert_eq!(disabled.total_files, 0);
    assert!(!source_vectors_db_path(&root).exists());

    opt_in_project_sources(&root);
    register_project_in_home(&home, &root).unwrap();
    let cfg = load_semantic_config(&home, Some(&root));
    assert!(!cfg.index_sources, "project opt-in needs host consent");
    let blocked = sync_source_vectors(&root, &home, true, None, false, None).unwrap();
    assert_eq!(blocked.total_files, 0, "direct API must honor host consent");
    assert!(!source_vectors_db_path(&root).exists());
    grant_source_index_consent(&home, &root);
    let cfg = load_semantic_config(&home, Some(&root));
    assert!(cfg.index_sources);
    let stats = sync_source_vectors(&root, &home, cfg.index_sources, None, false, None).unwrap();
    assert_eq!(stats.total_files, 1);
    assert_eq!(stats.total_chunks, 1);
    assert_eq!(stats.embedded_now, 1);
    assert!(source_vectors_db_path(&root).is_file());

    let integrated = sync_project_vectors(&root, &home, None, false, None).unwrap();
    assert_eq!(
        integrated
            .source
            .as_ref()
            .map(|source| source.indexed_chunks),
        Some(1)
    );

    let hits =
        search_source_vectors(&root, &home, true, "security", Some(5), Some(0.2), None).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].rel_path, "sources/notes.md");
    assert_eq!((hits[0].line_start, hits[0].line_end), (1, 3));
    assert!(hits[0].score > 0.9);

    let mut vault = Vault::open(&root).unwrap();
    let response = dispatch_tool_call_with_semantic_home(
        &mut vault,
        "keystave_recall",
        json!({"query": "security"}),
        "mcp",
        Some(&home),
    )
    .unwrap();
    assert_eq!(response["source_hits"][0]["rel_path"], "sources/notes.md");
    assert_eq!(response["source_hits"][0]["line_start"], 1);
    assert_eq!(response["source_hits"][0]["line_end"], 3);
    assert!(response["nodes"].as_array().unwrap().is_empty());

    // A draft provider is allowed to run a connection probe, but a source
    // query must never be sent to it until the new settings are persisted.
    let draft = SemanticConfigOverride {
        provider: Some("openai_compat".into()),
        base_url: Some(server.base_url()),
        ..Default::default()
    };
    let error = search_source_vectors(&root, &home, true, "security", None, None, Some(&draft))
        .unwrap_err()
        .to_string();
    assert!(error.contains("settings changed"), "{error}");

    fs::write(root.join(".keystave/plugin-state.json"), "{}").unwrap();
    let stale = SemanticConfigOverride {
        index_sources: Some(true),
        ..Default::default()
    };
    let calls = server.embedded_texts.load(Ordering::Relaxed);
    let result = sync_source_vectors(&root, &home, true, Some(&stale), true, None).unwrap();
    assert_eq!(result.total_files, 0);
    assert!(
        search_source_vectors(&root, &home, true, "security", None, None, Some(&stale))
            .unwrap()
            .is_empty()
    );
    assert_eq!(server.embedded_texts.load(Ordering::Relaxed), calls);
}

#[test]
fn source_index_reuses_unchanged_chunks_prunes_deleted_files_and_invalidates_endpoint_identity() {
    let server_a = MockSourceEmbedServer::start(0);
    let server_b = MockSourceEmbedServer::start(1);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let _vault = keystave_core::Vault::init_bare(&root).unwrap();
    write_global_plugins(&home, &server_a.base_url());
    opt_in_project_sources(&root);
    grant_source_index_consent(&home, &root);
    fs::write(root.join("notes.md"), "security review\nline two").unwrap();

    let cfg = load_semantic_config(&home, Some(&root));
    let first = sync_source_vectors(&root, &home, cfg.index_sources, None, false, None).unwrap();
    assert_eq!(first.embedded_now, 1);
    let second = sync_source_vectors(&root, &home, cfg.index_sources, None, false, None).unwrap();
    assert_eq!(second.embedded_now, 0);
    assert_eq!(server_a.embedded_texts.load(Ordering::Relaxed), 1);

    // A watcher/scheduler may lag behind an external edit. Search must not return a stale
    // citation while the old vector row is still present.
    fs::write(root.join("notes.md"), "planning review\nline two").unwrap();
    assert!(
        search_source_vectors(&root, &home, true, "security", None, Some(0.2), None)
            .unwrap()
            .is_empty()
    );
    fs::write(root.join("notes.md"), "security review\nline two").unwrap();

    // The same model behind another endpoint is a different embedding space, so source rows are
    // re-embedded instead of being reused by text hash alone.
    write_global_plugins(&home, &server_b.base_url());
    grant_source_index_consent(&home, &root);
    let cfg_b = load_semantic_config(&home, Some(&root));
    let switched =
        sync_source_vectors(&root, &home, cfg_b.index_sources, None, false, None).unwrap();
    assert_eq!(switched.embedded_now, 1);
    assert_eq!(server_b.embedded_texts.load(Ordering::Relaxed), 1);

    fs::remove_file(root.join("notes.md")).unwrap();
    assert!(
        search_source_vectors(&root, &home, true, "security", None, Some(0.2), None)
            .unwrap()
            .is_empty()
    );
    let pruned = sync_source_vectors(&root, &home, cfg_b.index_sources, None, false, None).unwrap();
    assert_eq!(pruned.total_files, 0);
    assert_eq!(pruned.deleted_stale, 1);
    assert!(
        search_source_vectors(&root, &home, true, "security", None, Some(0.2), None)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn long_single_line_matches_at_tail_and_only_reembeds_the_edited_window() {
    let server = MockSourceEmbedServer::start(0);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let _vault = Vault::init_bare(&root).unwrap();
    write_global_plugins(&home, &server.base_url());
    opt_in_project_sources(&root);
    grant_source_index_consent(&home, &root);
    let path = root.join("notes.md");
    let note = format!("# Header\n{}security\nFooter", "记录🪐".repeat(21_000));
    fs::write(&path, &note).unwrap();
    let sync = || sync_source_vectors(&root, &home, true, None, false, None).unwrap();
    let search = |query: &str| {
        search_source_vectors(&root, &home, true, query, Some(10), Some(0.9), None).unwrap()
    };

    let first = sync();
    assert!(first.total_chunks > 32);
    assert_eq!(first.embedded_now, first.total_chunks);
    assert_eq!(sync().embedded_now, 0);
    let hits = search("安全");
    assert_eq!(hits.len(), 1);
    assert_eq!((hits[0].line_start, hits[0].line_end), (2, 2));
    let filler = search("记录");
    assert_eq!(filler.iter().filter(|hit| hit.line_start == 2).count(), 1);
    assert_eq!(filler.len(), 3, "other lines must not be crowded out");

    // A legacy whole-line vector must not claim the citation, even when
    // accompanied by a hash that matches one of the new windows.
    let db = rusqlite::Connection::open(source_vectors_db_path(&root)).unwrap();
    let tail = chunk_source_text("sources/notes.md", &note)
        .into_iter()
        .find(|chunk| chunk.text.contains("security"))
        .unwrap();
    assert_eq!(
        db.execute(
            "UPDATE source_chunks SET chunk_id = '2-2' WHERE chunk_id = ?1",
            [&tail.chunk_id],
        )
        .unwrap(),
        1
    );
    assert!(search("安全").is_empty());
    let repaired = sync();
    assert_eq!((repaired.embedded_now, repaired.deleted_stale), (1, 1));
    assert_eq!(search("安全").len(), 1);

    let edited = note.replace("security", "meeting");
    fs::write(&path, &edited).unwrap();
    assert!(search("安全").is_empty(), "stale before the watcher runs");
    assert_eq!(sync().embedded_now, 1);
    assert!(search("安全").is_empty());
    assert_eq!(fs::read_to_string(path).unwrap(), edited);
}

#[test]
fn long_source_query_reaches_the_last_batch_and_reports_provider_rejection() {
    let server = MockSourceEmbedServer::start(0);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let _vault = Vault::init_bare(&root).unwrap();
    write_global_plugins(&home, &server.base_url());
    opt_in_project_sources(&root);
    grant_source_index_consent(&home, &root);
    fs::write(root.join("notes.md"), "安全审查").unwrap();
    sync_source_vectors(&root, &home, true, None, false, None).unwrap();
    let prefix = long_query_prefix();
    let search =
        |query: &str| search_source_vectors(&root, &home, true, query, None, Some(0.9), None);
    assert_eq!(search(&format!("{prefix} security")).unwrap().len(), 1);
    assert!(server.embedded_texts.load(Ordering::Relaxed) > 33);

    // Failure of a later batch must not return a partial hit for the prefix.
    let error = search(&format!("security {prefix} PROVIDER_REJECT"))
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("Ollama HTTP 400") && error.contains("context length"),
        "{error}"
    );
    fs::write(root.join("notes.md"), "PROVIDER_REJECT").unwrap();
    let error = sync_source_vectors(&root, &home, true, None, false, None)
        .unwrap_err()
        .to_string();
    assert!(error.contains("context length"), "{error}");
    assert!(search("security").unwrap().is_empty());
}

#[test]
fn source_context_retry_rechecks_permission_and_cancellation_before_resending() {
    for revoke in [true, false] {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        let root = tmp.path().join("project");
        let _vault = Vault::init_bare(&root).unwrap();
        let plugins = home.join("plugins.json");
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        let server = MockSourceEmbedServer::with_request_hook(0, 1, move || {
            if revoke {
                let mut state: Value =
                    serde_json::from_slice(&fs::read(&plugins).unwrap()).unwrap();
                state["settings"][SEMANTIC_RECALL_PLUGIN_ID]
                    [keystave_core::SOURCE_INDEX_CONSENT_SETTING] = json!({});
                fs::write(&plugins, serde_json::to_vec(&state).unwrap()).unwrap();
            } else {
                flag.store(true, Ordering::Relaxed);
            }
        });
        write_global_plugins(&home, &server.base_url());
        opt_in_project_sources(&root);
        grant_source_index_consent(&home, &root);
        fs::write(root.join("notes.md"), "PROVIDER_REJECT ".repeat(80)).unwrap();
        let stats = sync_source_vectors(&root, &home, true, None, false, Some(&cancel)).unwrap();
        assert!(stats.cancelled);
        assert_eq!(stats.embedded_now, 0);
        assert_eq!(server.embedded_texts.load(Ordering::Relaxed), 1);
    }
}

#[test]
#[cfg(unix)]
fn replacing_only_the_source_cache_during_encoding_cancels_the_pending_batch() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let _vault = Vault::init_bare(&root).unwrap();
    let path = source_vectors_db_path(&root);
    let saved = root.join(".keystave/original.sqlite");
    let server = MockSourceEmbedServer::with_request_hook(0, 1, move || {
        fs::rename(&path, saved).unwrap();
        fs::write(&path, "replacement").unwrap();
    });
    write_global_plugins(&home, &server.base_url());
    opt_in_project_sources(&root);
    grant_source_index_consent(&home, &root);
    fs::write(root.join("notes.md"), "waiting for provider").unwrap();
    let result = sync_source_vectors(&root, &home, true, None, true, None);
    assert!(result.is_err(), "{result:?}");
    assert_eq!(server.embedded_texts.load(Ordering::Relaxed), 1);
    assert_eq!(
        fs::read(source_vectors_db_path(&root)).unwrap(),
        b"replacement"
    );
}

#[test]
fn a_graph_upgrade_blocks_in_flight_and_future_source_vector_writes() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let vault = Vault::init_bare(&root).unwrap();
    let graph = root.join(".keystave/graph.sqlite");
    let server = MockSourceEmbedServer::with_request_hook(0, 1, move || {
        rusqlite::Connection::open(graph)
            .unwrap()
            .execute_batch("PRAGMA user_version = 99")
            .unwrap();
    });
    write_global_plugins(&home, &server.base_url());
    opt_in_project_sources(&root);
    grant_source_index_consent(&home, &root);
    fs::write(root.join("notes.md"), "waiting for provider").unwrap();
    for _ in 0..2 {
        let err = sync_source_vectors(&root, &home, true, None, true, None).unwrap_err();
        assert!(err.to_string().contains("read-only"), "{err}");
    }
    assert!(vault.is_read_only_newer_format());
    assert_eq!(server.embedded_texts.load(Ordering::Relaxed), 1);
    let db = rusqlite::Connection::open(source_vectors_db_path(&root)).unwrap();
    let rows: i64 = db
        .query_row("SELECT count(*) FROM source_chunks", [], |row| row.get(0))
        .unwrap();
    assert_eq!(rows, 0);
}

#[test]
fn source_upload_stops_between_batches_if_another_process_revokes_consent() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let _vault = Vault::init_bare(&root).unwrap();
    let plugins = home.join("plugins.json");
    let server = MockSourceEmbedServer::with_request_hook(0, 1, move || {
        let mut state: Value = serde_json::from_slice(&fs::read(&plugins).unwrap()).unwrap();
        state["settings"][SEMANTIC_RECALL_PLUGIN_ID][keystave_core::SOURCE_INDEX_CONSENT_SETTING] =
            json!({});
        fs::write(&plugins, serde_json::to_vec(&state).unwrap()).unwrap();
    });
    write_global_plugins(&home, &server.base_url());
    opt_in_project_sources(&root);
    grant_source_index_consent(&home, &root);
    fs::write(root.join("notes.md"), "记录".repeat(35_000)).unwrap();
    let result = sync_source_vectors(&root, &home, true, None, false, None).unwrap();
    assert!(result.cancelled);
    assert_eq!(server.embedded_texts.load(Ordering::Relaxed), 32);
    assert!(
        search_source_vectors(&root, &home, true, "记录", None, None, None)
            .unwrap()
            .is_empty()
    );
    assert_eq!(server.embedded_texts.load(Ordering::Relaxed), 32);
}

#[test]
fn invalid_utf8_drops_stale_source_rows_without_blocking_other_notes() {
    let server = MockSourceEmbedServer::start(0);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let _vault = Vault::init_bare(&root).unwrap();
    write_global_plugins(&home, &server.base_url());
    opt_in_project_sources(&root);
    grant_source_index_consent(&home, &root);
    let sync = || sync_source_vectors(&root, &home, true, None, false, None).unwrap();
    let bad = root.join("bad.md");
    fs::write(&bad, "security").unwrap();
    assert_eq!(sync().embedded_now, 1);

    fs::write(&bad, [0xff, 0xfe]).unwrap();
    fs::write(root.join("good.md"), "安全审查").unwrap();
    let changed = sync();
    assert_eq!(changed.deleted_stale, 1);
    assert_eq!((changed.embedded_now, changed.indexed_chunks), (1, 1));
    let hits =
        search_source_vectors(&root, &home, true, "security", None, Some(0.9), None).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].rel_path, "sources/good.md");
    assert_eq!(fs::read(&bad).unwrap(), [0xff, 0xfe]);
    fs::write(&bad, "security").unwrap();
    assert_eq!(sync().embedded_now, 1);
}

#[test]
fn source_query_does_not_send_a_later_batch_to_a_replaced_model() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let _vault = Vault::init_bare(&root).unwrap();
    let plugins = home.join("plugins.json");
    // The first request indexes the note. Rotate the model while sending
    // the first of two query batches, before the response arrives.
    let server = MockSourceEmbedServer::with_request_hook(0, 2, move || {
        let mut state: Value = serde_json::from_slice(&fs::read(&plugins).unwrap()).unwrap();
        state["settings"][SEMANTIC_RECALL_PLUGIN_ID]["model"] = json!("changed-model");
        fs::write(&plugins, serde_json::to_vec(&state).unwrap()).unwrap();
    });
    write_global_plugins(&home, &server.base_url());
    opt_in_project_sources(&root);
    grant_source_index_consent(&home, &root);
    fs::write(root.join("notes.md"), "security").unwrap();
    sync_source_vectors(&root, &home, true, None, false, None).unwrap();
    let error = search_source_vectors(&root, &home, true, &long_query_prefix(), None, None, None)
        .unwrap_err()
        .to_string();
    assert!(error.contains("settings changed"), "{error}");
    assert_eq!(server.embedded_texts.load(Ordering::Relaxed), 1 + 32);
}

#[test]
fn legacy_source_embedding_stops_after_the_first_prompt_when_disabled() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let _vault = Vault::init_bare(&root).unwrap();
    let plugins = home.join("plugins.json");
    // Request 1 is the /api/embed 404. Request 2 is the first legacy prompt.
    let server = MockSourceEmbedServer::with_request_hook(0, 2, move || {
        let mut state: Value = serde_json::from_slice(&fs::read(&plugins).unwrap()).unwrap();
        state["enabled_map"][SEMANTIC_RECALL_PLUGIN_ID] = json!(false);
        fs::write(&plugins, serde_json::to_vec(&state).unwrap()).unwrap();
    });
    write_global_plugins(&home, &server.base_url());
    opt_in_project_sources(&root);
    grant_source_index_consent(&home, &root);
    let plugins = home.join("plugins.json");
    let mut state: Value = serde_json::from_slice(&fs::read(&plugins).unwrap()).unwrap();
    state["settings"][SEMANTIC_RECALL_PLUGIN_ID]["model"] = json!("legacy-test");
    fs::write(&plugins, serde_json::to_vec(&state).unwrap()).unwrap();
    fs::write(root.join("notes.md"), "记录".repeat(3_000)).unwrap();
    let stats = sync_source_vectors(&root, &home, true, None, false, None).unwrap();
    assert!(stats.cancelled);
    assert_eq!(stats.embedded_now, 0, "partial batch must stay uncommitted");
    assert_eq!(server.embedded_texts.load(Ordering::Relaxed), 1);
}

#[test]
fn cross_project_source_hits_keep_project_ids_and_global_score_order() {
    let server = MockSourceEmbedServer::start(0);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    write_global_plugins(&home, &server.base_url());

    let mut project_ids = Vec::new();
    for (name, text) in [("alpha", "security review"), ("beta", "security plan")] {
        let root = tmp.path().join(name);
        let _vault = Vault::init_bare(&root).unwrap();
        let summary = register_project_in_home(&home, &root).unwrap();
        project_ids.push(summary.project_id);
        opt_in_project_sources(&root);
        grant_source_index_consent(&home, &root);
        fs::write(root.join("notes.md"), text).unwrap();
        sync_source_vectors(&root, &home, true, None, false, None).unwrap();
    }
    write_mcp_tray_config_in_home(&home, "all", Some(&project_ids[0]), "default", true).unwrap();

    let mut vault = Vault::open(tmp.path().join("alpha")).unwrap();
    let response = dispatch_tool_call_with_semantic_home(
        &mut vault,
        "keystave_recall",
        json!({"cross_project": true, "query": "security"}),
        "mcp",
        Some(&home),
    )
    .unwrap();
    let hits = response["source_hits"].as_array().unwrap();
    assert_eq!(
        hits.len(),
        2,
        "ids: {project_ids:?}, registry: {}, response: {response}",
        fs::read_to_string(home.join("projects.json")).unwrap_or_default()
    );
    assert!(hits.iter().all(|hit| {
        hit["project_id"]
            .as_str()
            .is_some_and(|id| project_ids.iter().any(|expected| expected == id))
    }));
    assert!(hits[0]["score"].as_f64().unwrap() > hits[1]["score"].as_f64().unwrap());
    for pair in hits.windows(2) {
        assert!(pair[0]["score"].as_f64().unwrap() >= pair[1]["score"].as_f64().unwrap());
    }
}
