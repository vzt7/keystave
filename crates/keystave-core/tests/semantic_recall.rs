use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use keystave_core::{
    dispatch_tool_call, dispatch_tool_call_with_semantic_home, inspect_semantic_status,
    is_untrusted_project_ks_home, load_semantic_config, parse_http_url_origin,
    prefetch_mcp_recall_seeds, register_project_in_home, search_semantic_seeds,
    search_semantic_seeds_detailed, sync_project_vectors, test_semantic_connection,
    vectors_db_path, BranchWhatIfRequest, CaseMetaPatch, RecallRequest, SemanticConfigOverride,
    SemanticProviderKind, SemanticSeedProvider, UpsertCaseRequest, UpsertNodeInput, Vault,
    MAIN_BRANCH, SEMANTIC_RECALL_PLUGIN_ID,
};
use serde_json::{json, Value};
use tempfile::TempDir;

struct MockEmbedServer {
    addr: SocketAddr,
    stop: Arc<AtomicBool>,
    request_started: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
    embed_requests: Arc<AtomicUsize>,
    embedded_texts: Arc<AtomicUsize>,
    seen_auth_headers: Arc<Mutex<Vec<Option<String>>>>,
}

impl MockEmbedServer {
    fn start(mode: &'static str, expected_bearer: Option<&'static str>) -> Self {
        Self::with_first_request(mode, expected_bearer, || {})
    }

    fn with_first_request(
        mode: &'static str,
        expected_bearer: Option<&'static str>,
        hook: impl FnOnce() + Send + 'static,
    ) -> Self {
        let mut hook = Some(hook);
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock embed server");
        listener
            .set_nonblocking(true)
            .expect("nonblocking mock listener");
        let addr = listener.local_addr().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = Arc::clone(&stop);
        let request_started = Arc::new(AtomicBool::new(false));
        let request_started_bg = Arc::clone(&request_started);
        let embed_requests = Arc::new(AtomicUsize::new(0));
        let req_bg = Arc::clone(&embed_requests);
        let embedded_texts = Arc::new(AtomicUsize::new(0));
        let texts_bg = Arc::clone(&embedded_texts);
        let seen_auth_headers = Arc::new(Mutex::new(Vec::new()));
        let auth_bg = Arc::clone(&seen_auth_headers);

        let handle = thread::spawn(move || {
            while !stop_bg.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        request_started_bg.store(true, Ordering::Relaxed);
                        if let Some(first) = hook.take() {
                            first();
                        }
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                        handle_mock_http_connection(
                            &mut stream,
                            mode,
                            expected_bearer,
                            &req_bg,
                            &texts_bg,
                            &auth_bg,
                        );
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });

        Self {
            addr,
            stop,
            request_started,
            handle: Some(handle),
            embed_requests,
            embedded_texts,
            seen_auth_headers,
        }
    }

    fn base_url(&self) -> String {
        format!("http://{}", self.addr)
    }

    fn shutdown(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for MockEmbedServer {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn concept_vector(text: &str, dims: usize) -> Vec<f32> {
    let lower = text.to_lowercase();
    let mut v = vec![0.0f32; dims];
    if lower.contains("冷启动")
        || lower.contains("startup")
        || lower.contains("performance bottleneck")
        || lower.contains("latency")
        || lower.contains("延迟")
    {
        v[0] = 0.98;
        v[1] = 0.1;
    } else if lower.contains("定价")
        || lower.contains("按量")
        || lower.contains("pricing")
        || lower.contains("billing")
    {
        v[1] = 0.98;
        v[2] = 0.1;
    } else if lower.contains("安全") || lower.contains("compliance") || lower.contains("security")
    {
        v[2] = 0.98;
    } else {
        // Completely orthogonal axis for unrelated / noise text
        v[dims - 1] = 1.0;
    }
    v
}

fn alternate_concept_vector(text: &str, dims: usize) -> Vec<f32> {
    let base = concept_vector(text, dims);
    let mut rotated = vec![0.0f32; dims];
    for (idx, value) in base.into_iter().enumerate() {
        rotated[(idx + 1) % dims] = value;
    }
    rotated
}

fn handle_mock_http_connection(
    stream: &mut std::net::TcpStream,
    mode: &str,
    expected_bearer: Option<&str>,
    embed_requests: &AtomicUsize,
    embedded_texts: &AtomicUsize,
    seen_auth_headers: &Mutex<Vec<Option<String>>>,
) {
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
    let header_str = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let first_line = header_str.lines().next().unwrap_or("");
    let path = first_line.split_whitespace().nth(1).unwrap_or("/");
    let mut content_length = 0usize;
    let mut auth_header: Option<String> = None;
    for line in header_str.lines().skip(1) {
        if let Some((k, v)) = line.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse().unwrap_or(0);
            } else if k.eq_ignore_ascii_case("authorization") {
                auth_header = Some(v.trim().to_string());
            }
        }
    }
    while buf.len() < header_end + content_length {
        match stream.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
            Err(_) => break,
        }
    }
    let body_bytes = &buf[header_end..buf.len().min(header_end + content_length)];
    let req_val: Value = serde_json::from_slice(body_bytes).unwrap_or(Value::Null);

    seen_auth_headers.lock().unwrap().push(auth_header.clone());

    if let Some(expected) = expected_bearer {
        let want = format!("Bearer {expected}");
        if auth_header.as_deref() != Some(want.as_str()) {
            write_http_json(
                stream,
                401,
                &json!({ "error": { "message": "Invalid bearer token" } }),
            );
            return;
        }
    }

    let model = req_val
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("bge-m3");
    let dims = if model.contains("6d") { 6 } else { 4 };

    match (mode, path) {
        ("ollama" | "ollama_alt" | "reject_tail", "/api/embed") => {
            let inputs: Vec<String> = req_val
                .get("input")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            embed_requests.fetch_add(1, Ordering::Relaxed);
            embedded_texts.fetch_add(inputs.len(), Ordering::Relaxed);
            let limit = match model {
                "short-600" => 600,
                "short-400" => 400,
                "single-256" => 256,
                _ => usize::MAX,
            };
            if inputs.iter().any(|s| s.chars().count() > limit)
                || (model == "single-256" && inputs.len() > 1)
            {
                write_http_json(
                    stream,
                    400,
                    &json!({"error":"input exceeds maximum context length"}),
                );
                return;
            }
            if mode == "reject_tail" && inputs.iter().any(|s| s.contains("REJECT_LAST")) {
                write_http_json(stream, 400, &json!({"error": "last window rejected"}));
                return;
            }
            let embs: Vec<Vec<f32>> = inputs
                .iter()
                .map(|t| {
                    if mode == "ollama_alt" {
                        alternate_concept_vector(t, dims)
                    } else {
                        concept_vector(t, dims)
                    }
                })
                .collect();
            write_http_json(stream, 200, &json!({ "model": model, "embeddings": embs }));
        }
        ("ollama_legacy", "/api/embed") => {
            write_http_json(stream, 404, &json!({ "error": "404 page not found" }));
        }
        ("ollama_legacy", "/api/embeddings") => {
            let prompt = req_val.get("prompt").and_then(Value::as_str).unwrap_or("");
            embed_requests.fetch_add(1, Ordering::Relaxed);
            embedded_texts.fetch_add(1, Ordering::Relaxed);
            write_http_json(
                stream,
                200,
                &json!({ "embedding": concept_vector(prompt, dims) }),
            );
        }
        ("openai", "/v1/embeddings") => {
            let inputs: Vec<String> = req_val
                .get("input")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            embed_requests.fetch_add(1, Ordering::Relaxed);
            embedded_texts.fetch_add(inputs.len(), Ordering::Relaxed);
            // Intentionally return items in REVERSE `index` order to test client sorting!
            let mut data: Vec<Value> = inputs
                .iter()
                .enumerate()
                .map(|(idx, t)| {
                    json!({
                        "object": "embedding",
                        "index": idx,
                        "embedding": concept_vector(t, dims),
                    })
                })
                .collect();
            data.reverse();
            write_http_json(stream, 200, &json!({ "object": "list", "data": data }));
        }
        ("openai_dup_index", "/v1/embeddings") => {
            let inputs: Vec<String> = req_val
                .get("input")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            embed_requests.fetch_add(1, Ordering::Relaxed);
            let data: Vec<Value> = inputs
                .iter()
                .map(|t| {
                    json!({
                        "object": "embedding",
                        "index": 0,
                        "embedding": concept_vector(t, dims),
                    })
                })
                .collect();
            write_http_json(stream, 200, &json!({ "object": "list", "data": data }));
        }
        ("redirect_302", _) => {
            embed_requests.fetch_add(1, Ordering::Relaxed);
            let head = "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:9/steal\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.flush();
        }
        _ => {
            write_http_json(stream, 404, &json!({ "error": "unknown mock route" }));
        }
    }
}

fn write_http_json(stream: &mut std::net::TcpStream, status: u16, body: &Value) {
    let payload = serde_json::to_vec(body).unwrap();
    let reason = match status {
        200 => "OK",
        401 => "Unauthorized",
        404 => "Not Found",
        _ => "Error",
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        payload.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(&payload);
    let _ = stream.flush();
}

fn write_plugins_json(ks_home: &Path, enabled: bool, settings: Value) {
    fs::create_dir_all(ks_home).unwrap();
    let payload = json!({
        "version": 1,
        "enabled_map": {
            SEMANTIC_RECALL_PLUGIN_ID: enabled
        },
        "settings": {
            SEMANTIC_RECALL_PLUGIN_ID: settings
        },
        "kv": {}
    });
    fs::write(
        ks_home.join("plugins.json"),
        serde_json::to_string_pretty(&payload).unwrap(),
    )
    .unwrap();
}

#[test]
fn long_nodes_and_principles_keep_late_evidence_and_refresh_after_tail_edits() {
    let server = MockEmbedServer::start("ollama", None);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let mut vault = Vault::init_bare(&root).unwrap();
    write_plugins_json(&home, true, json!({"baseUrl": server.base_url()}));
    let prefix = "记录。".repeat(1_400);
    let note = |tail: &str| {
        format!(
            "---\ncase_id: work\ntitle: Work\n---\n\
             - [fact] #item {prefix}{tail}\n- [fact] #short 安全\n"
        )
    };
    let file = root.join(".keystave/cases/work.md");
    fs::write(&file, note("安全")).unwrap();
    fs::write(
        root.join(".keystave/principles/details.md"),
        format!(
            "---\nprinciples_set: details\n---\n\n## [principle] #prin-x Details\n\
             - tags: []\n- derived_from: []\n- content: {prefix}安全\n"
        ),
    )
    .unwrap();
    vault.sync_all().unwrap();
    let search = |query: &str| {
        let req = RecallRequest {
            query: Some(query.into()),
            include_principles: true,
            ..Default::default()
        };
        search_semantic_seeds(&root, &home, &req, MAIN_BRANCH, None, None)
            .unwrap()
            .0
            .into_iter()
            .map(|s| s.node_id)
            .collect::<Vec<_>>()
    };
    // The first search does inline catch-up, the second reads the persisted vectors.
    for _ in 0..2 {
        assert_eq!(search("compliance"), ["item", "prin-x", "short"]);
    }
    assert_eq!(
        search(&format!("{prefix}compliance")),
        ["item", "prin-x", "short"]
    );
    let mut queries: Vec<_> = (0..35).map(|i| format!("billing {i}")).collect();
    queries.push("compliance".to_string());
    let req = RecallRequest {
        queries,
        include_principles: false,
        ..Default::default()
    };
    let before = server.embed_requests.load(Ordering::Relaxed);
    let (hits, _) = search_semantic_seeds(&root, &home, &req, MAIN_BRANCH, None, None).unwrap();
    assert_eq!(server.embed_requests.load(Ordering::Relaxed) - before, 2);
    assert_eq!(hits.len(), 2, "the matching phrase was in the last batch");
    let stats = sync_project_vectors(&root, &home, None, false, None).unwrap();
    assert_eq!(
        (
            stats.total_nodes,
            stats.indexed_nodes,
            stats.embedded_now,
            stats.dims
        ),
        (3, 3, 0, 4)
    );
    // Only an external edit to the final two characters of one node.
    fs::write(&file, note("定价")).unwrap();
    vault.sync_all().unwrap();
    let status = inspect_semantic_status(Some(&root), &home, None, false, None);
    assert_eq!(status.stale_or_missing_nodes, 1);
    let stats = sync_project_vectors(&root, &home, None, false, None).unwrap();
    assert_eq!((stats.indexed_nodes, stats.embedded_now), (3, 1));
    assert_eq!(search("compliance"), ["prin-x", "short"]);
    assert_eq!(search("billing"), ["item"]);
}

#[test]
fn a_failed_late_window_does_not_overwrite_a_previously_complete_node() {
    let server = MockEmbedServer::start("reject_tail", None);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let mut vault = Vault::init_bare(&root).unwrap();
    write_plugins_json(
        &home,
        true,
        json!({"baseUrl": server.base_url(), "autoIndex":false}),
    );
    let file = root.join(".keystave/cases/work.md");
    let original = format!(
        "---\ncase_id: work\ntitle: Work\n---\n- [fact] #item {}安全\n",
        "记录".repeat(35_000)
    );
    fs::write(&file, &original).unwrap();
    vault.sync_all().unwrap();
    let sync = || sync_project_vectors(&root, &home, None, false, None);
    assert_eq!(sync().unwrap().embedded_now, 1);
    assert!(server.embed_requests.load(Ordering::Relaxed) > 1);
    let req = RecallRequest {
        query: Some("compliance".into()),
        ..Default::default()
    };
    let hits = || {
        search_semantic_seeds(&root, &home, &req, MAIN_BRANCH, None, None)
            .unwrap()
            .0
    };
    assert_eq!(hits()[0].node_id, "item");
    fs::write(&file, original.replace("安全", "REJECT_LAST")).unwrap();
    vault.sync_all().unwrap();
    assert!(sync()
        .unwrap_err()
        .to_string()
        .contains("last window rejected"));
    assert!(
        hits().is_empty(),
        "the prior hash must no longer be eligible"
    );
    fs::write(&file, &original).unwrap();
    vault.sync_all().unwrap();
    assert_eq!(sync().unwrap().embedded_now, 0);
    assert_eq!(hits()[0].node_id, "item");
}

#[test]
fn organizer_semantic_query_needs_source_consent_and_excludes_own_nodes_before_top_k() {
    use keystave_core::semantic::search_organizer_seeds;
    let server = MockEmbedServer::start("ollama", None);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let mut vault = Vault::init_bare(&root).unwrap();
    fs::write(
        root.join(".keystave/cases/test.md"),
        "---\ncase_id: test\ntitle: Test\n---\n- [fact] #a 安全\n- [fact] #b 安全\n",
    )
    .unwrap();
    vault.sync_all().unwrap();
    let mut config = json!({"baseUrl": server.base_url(), "topK":1});
    let query = format!("{}compliance", "记录".repeat(1_400));
    let excluded = [keystave_core::vault::OrganizerContextNode {
        id: "a".into(),
        owned: true,
        kind: "fact".into(),
        content: "安全".repeat(1200),
        edges: Vec::new(),
        sources: Vec::new(),
    }];
    let search = || search_organizer_seeds(&root, &home, &query, &excluded).unwrap();
    write_plugins_json(&home, true, config.clone());
    assert!(search().hits.is_empty());
    fs::write(
        root.join(".keystave/plugin-state.json"),
        serde_json::to_vec(
            &json!({"settings": {SEMANTIC_RECALL_PLUGIN_ID: {"indexSources":true}}}),
        )
        .unwrap(),
    )
    .unwrap();
    assert!(
        search().hits.is_empty(),
        "project setting alone must not transmit a note"
    );
    config[keystave_core::SOURCE_INDEX_CONSENT_SETTING]
        [root.canonicalize().unwrap().to_str().unwrap()] = json!(true);
    write_plugins_json(&home, false, config.clone());
    assert!(search().hits.is_empty());
    assert_eq!(server.embed_requests.load(Ordering::Relaxed), 0);
    write_plugins_json(&home, true, config);
    sync_project_vectors(&root, &home, None, false, None).unwrap();
    let hits = search().hits;
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].node_id, "b");
    assert!(hits[0].excerpt.is_empty());
}

#[test]
fn organizer_returns_the_winning_body_excerpt_and_background_index_flags() {
    use keystave_core::semantic::search_organizer_seeds;
    let server = MockEmbedServer::start("ollama", None);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let mut vault = Vault::init_bare(&root).unwrap();
    let mut settings = json!({"baseUrl": server.base_url()});
    settings[keystave_core::SOURCE_INDEX_CONSENT_SETTING]
        [root.canonicalize().unwrap().to_str().unwrap()] = json!(true);
    write_plugins_json(&home, true, settings.clone());
    fs::write(
        root.join(".keystave/plugin-state.json"),
        serde_json::to_vec(
            &json!({"settings": {SEMANTIC_RECALL_PLUGIN_ID: {"indexSources":true}}}),
        )
        .unwrap(),
    )
    .unwrap();
    let long = format!("定价{}安全", "资料。".repeat(1_400));
    let medium = format!("{}安全", "资料。".repeat(350));
    let mut markdown = format!(
        "---\ncase_id: test\ntitle: Test\ntags: [work]\n---\n\
         - [fact] #long {long}\n- [fact] #medium {medium}\n"
    );
    for i in 0..7 {
        markdown.push_str(&format!("- [fact] #filler-{i} 冷启动\n"));
    }
    let file = root.join(".keystave/cases/test.md");
    fs::write(&file, &markdown).unwrap();
    vault.sync_all().unwrap();
    let search = |query: &str| search_organizer_seeds(&root, &home, query, &[]).unwrap();
    let pending = search("compliance");
    assert!(pending.hits.is_empty() && pending.needs_bg && !pending.needs_force);
    settings["autoIndex"] = json!(false);
    write_plugins_json(&home, true, settings.clone());
    let manual = search("compliance");
    assert!(manual.hits.is_empty() && !manual.needs_bg && !manual.needs_force);
    assert_eq!(server.embed_requests.load(Ordering::Relaxed), 0);
    settings["autoIndex"] = json!(true);
    write_plugins_json(&home, true, settings);
    sync_project_vectors(&root, &home, None, false, None).unwrap();

    let result = search("compliance");
    assert!(!result.needs_bg && !result.needs_force);
    assert_eq!(result.hits.len(), 2);
    let late = &result.hits[0];
    assert_eq!(late.node_id, "long");
    assert!(long.ends_with(&late.excerpt) && late.excerpt.ends_with("安全"));
    assert!(late.excerpt.chars().count() <= 1800);
    assert_eq!(result.hits[1].node_id, "medium");
    assert_eq!(result.hits[1].excerpt, medium);
    let early = search("billing");
    assert_eq!(early.hits.len(), 1);
    assert!(early.hits[0].excerpt.starts_with("定价"));
    assert!(long.starts_with(&early.hits[0].excerpt));

    // A lexical hit can contain only the first 800 characters. Its winning
    // passage must still be available, without displacing a new top-K hit.
    let note = "sources/Inbox/check.md";
    vault.create_source_document(note, "安全").unwrap();
    let context = vault.organizer_context(note, &Default::default()).unwrap();
    let mut prior: Vec<_> = context.into_iter().filter(|n| n.id == "long").collect();
    assert_eq!(prior.len(), 1);
    assert!(!prior[0].content.contains("安全"));
    let mut cfg = json!({"baseUrl": server.base_url(), "topK": 1});
    cfg[keystave_core::SOURCE_INDEX_CONSENT_SETTING]
        [root.canonicalize().unwrap().to_str().unwrap()] = json!(true);
    write_plugins_json(&home, true, cfg);
    let refreshed = search_organizer_seeds(&root, &home, "compliance", &prior).unwrap();
    assert_eq!(refreshed.hits.len(), 2);
    assert_eq!(refreshed.hits[0].excerpt, late.excerpt);
    assert_eq!(refreshed.hits[1].node_id, "medium");
    prior[0].owned = true;
    let refreshed = search_organizer_seeds(&root, &home, "compliance", &prior).unwrap();
    assert_eq!(refreshed.hits.len(), 1);
    assert_eq!(refreshed.hits[0].node_id, "medium");

    // Inline catch-up must use the edited text even before a bulk sync.
    fs::write(&file, markdown.replacen("安全", "安全修订", 1)).unwrap();
    vault.sync_all().unwrap();
    let changed = search("compliance");
    assert!(changed.hits[0].excerpt.ends_with("安全修订"));

    let conn = rusqlite::Connection::open(vectors_db_path(&root)).unwrap();
    conn.execute("UPDATE node_vectors SET dims=6", []).unwrap();
    let drift = search("compliance");
    assert!(drift.hits.is_empty() && drift.needs_bg && drift.needs_force);
}

#[test]
#[cfg(unix)]
fn inline_catchup_cannot_create_a_cache_in_a_replacement_project() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let moved = tmp.path().join("moved");
    let mut vault = Vault::init_bare(&root).unwrap();
    fs::write(
        root.join(".keystave/cases/test.md"),
        "---\ncase_id: test\ntitle: Test\n---\n- [fact] #item-a pricing\n",
    )
    .unwrap();
    vault.sync_all().unwrap();
    let old = root.clone();
    let new = moved.clone();
    let server = MockEmbedServer::with_first_request("ollama", None, move || {
        fs::rename(&old, new).unwrap();
        Vault::init_bare(&old).unwrap();
    });
    write_plugins_json(&home, true, json!({"baseUrl": server.base_url()}));
    let req: RecallRequest = serde_json::from_value(json!({"query":"定价"})).unwrap();
    let _ = search_semantic_seeds(&root, &home, &req, MAIN_BRANCH, None, None).unwrap();
    assert!(moved.is_dir());
    assert_eq!(server.embedded_texts.load(Ordering::Relaxed), 2);
    assert!(!vectors_db_path(&root).exists());
    assert!(!vectors_db_path(&moved).exists());
}

#[test]
fn inline_and_bulk_sync_roll_back_a_failed_batch_but_inline_results_stay_usable() {
    let server = MockEmbedServer::start("ollama", None);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let mut vault = Vault::init_bare(&root).unwrap();
    write_plugins_json(&home, true, json!({"baseUrl": server.base_url()}));
    sync_project_vectors(&root, &home, None, false, None).unwrap();
    let conn = rusqlite::Connection::open(vectors_db_path(&root)).unwrap();
    conn.execute_batch(
        "CREATE TRIGGER fail_second BEFORE INSERT ON node_vectors WHEN NEW.node_id='item-b'
         BEGIN SELECT RAISE(ABORT, 'batch failed'); END;",
    )
    .unwrap();
    fs::write(
        root.join(".keystave/cases/test.md"),
        "---\ncase_id: test\ntitle: Test\n---\n- [fact] #item-a pricing\n- [fact] #item-b billing\n",
    ).unwrap();
    vault.sync_all().unwrap();
    let count = || {
        conn.query_row("SELECT count(*) FROM node_vectors", [], |row| {
            row.get::<_, usize>(0)
        })
        .unwrap()
    };
    let err = sync_project_vectors(&root, &home, None, false, None).unwrap_err();
    assert!(err.to_string().contains("batch failed"));
    assert_eq!(count(), 0);
    let req: RecallRequest = serde_json::from_value(json!({"query":"定价"})).unwrap();
    let (seeds, _) = search_semantic_seeds(&root, &home, &req, MAIN_BRANCH, None, None).unwrap();
    assert_eq!(seeds.len(), 2);
    assert_eq!(count(), 0);
    conn.execute_batch("DROP TRIGGER fail_second").unwrap();
    assert_eq!(
        sync_project_vectors(&root, &home, None, false, None)
            .unwrap()
            .embedded_now,
        2
    );
}

#[test]
fn mcp_prefetch_shares_query_embeddings_but_keeps_project_results_separate() {
    let server = MockEmbedServer::start("ollama", None);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    write_plugins_json(&home, true, json!({"baseUrl": server.base_url()}));
    let mut projects = Vec::new();
    for id in ["alpha", "beta"] {
        let root = tmp.path().join(id);
        let mut vault = Vault::init_bare(&root).unwrap();
        projects.push(register_project_in_home(&home, &root).unwrap().project_id);
        fs::write(
            root.join(".keystave/cases/test.md"),
            format!("---\ncase_id: test\ntitle: Test\n---\n- [fact] #{id} pricing\n"),
        )
        .unwrap();
        vault.sync_all().unwrap();
    }
    let rpc = json!({"method":"tools/call","params":{"name":"keystave_recall",
        "arguments":{"cross_project":true, "query":"定价"}}});
    let (seeds, background) = prefetch_mcp_recall_seeds(&home, None, &rpc);
    let seeds = seeds.unwrap();
    assert!(background.is_empty());
    for id in ["alpha", "beta"] {
        let hits = seeds.seeds_for_root(&tmp.path().join(id)).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].node_id, id);
    }
    assert_eq!(server.embed_requests.load(Ordering::Relaxed), 2);
    assert_eq!(server.embedded_texts.load(Ordering::Relaxed), 3);

    keystave_core::write_mcp_tray_config_in_home(&home, &projects[1], None, "none", false).unwrap();
    let stale = json!({"method":"tools/call","params":{"name":"keystave_recall",
        "arguments":{"project_id":projects[0], "switch_project":false, "query":"stale query"}}});
    for request in [&rpc, &stale] {
        let (seeds, background) = prefetch_mcp_recall_seeds(&home, None, request);
        assert!(seeds.is_none() && background.is_empty());
    }
    assert_eq!(server.embed_requests.load(Ordering::Relaxed), 2);

    let mounted = tmp.path().join("alpha");
    let selected = tmp.path().join("beta");
    let implicit = json!({"method":"tools/call","params":{"name":"keystave_recall",
        "arguments":{"query":"pricing"}}});
    keystave_core::write_mcp_tray_config_in_home(&home, "all", None, "none", false).unwrap();
    for current in [None, Some(mounted.as_path())] {
        let (seeds, background) = prefetch_mcp_recall_seeds(&home, current, &implicit);
        assert!(seeds.is_none() && background.is_empty());
    }
    keystave_core::remove_project_from_home(&home, &projects[0]).unwrap();
    let (seeds, background) = prefetch_mcp_recall_seeds(&home, Some(&mounted), &stale);
    assert!(seeds.is_none() && background.is_empty());
    assert_eq!(server.embed_requests.load(Ordering::Relaxed), 2);

    keystave_core::update_active_project_id_in_home(&home, &projects[1]).unwrap();
    for request in [&rpc, &implicit] {
        let (seeds, _) = prefetch_mcp_recall_seeds(&home, Some(&mounted), request);
        let seeds = seeds.unwrap();
        assert!(seeds.seeds_for_root(&mounted).is_none());
        assert!(seeds.seeds_for_root(&selected).is_some());
    }
    keystave_core::write_mcp_tray_config_in_home(&home, &projects[1], None, "none", false).unwrap();
    let (seeds, _) = prefetch_mcp_recall_seeds(&home, Some(&mounted), &implicit);
    let seeds = seeds.unwrap();
    assert!(seeds.seeds_for_root(&mounted).is_none());
    assert!(seeds.seeds_for_root(&selected).is_some());
    let requests = server.embed_requests.load(Ordering::Relaxed);
    for conflict in [&rpc, &stale] {
        let (seeds, background) = prefetch_mcp_recall_seeds(&home, Some(&mounted), conflict);
        assert!(seeds.is_none() && background.is_empty());
    }
    let tray = home.join("tray-config.json");
    let valid = fs::read(&tray).unwrap();
    fs::write(
        &tray,
        json!({"active_project_id":projects[1],"mcp_project_scope":[]}).to_string(),
    )
    .unwrap();
    for request in [&rpc, &implicit] {
        let (seeds, background) = prefetch_mcp_recall_seeds(&home, Some(&mounted), request);
        assert!(seeds.is_none() && background.is_empty());
    }
    fs::write(&tray, valid).unwrap();
    assert_eq!(server.embed_requests.load(Ordering::Relaxed), requests);
    keystave_core::write_mcp_tray_config_in_home(&home, "all", None, "none", false).unwrap();
    fs::write(
        selected.join(".keystave/project.json"),
        r#"{"project_id":"different"}"#,
    )
    .unwrap();
    let (seeds, background) = prefetch_mcp_recall_seeds(&home, Some(&mounted), &rpc);
    assert!(seeds.is_none() && background.is_empty());
}

#[test]
fn same_model_different_endpoint_reembeds_and_retrieves_in_new_embedding_space() {
    let server_a = MockEmbedServer::start("ollama", None);
    let server_b = MockEmbedServer::start("ollama_alt", None);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let mut vault = Vault::init_bare(&root).unwrap();
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-endpoint".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: vec![UpsertNodeInput {
                    id: "f-endpoint".to_string(),
                    kind: "fact".to_string(),
                    content: "冷启动延迟监控".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    write_plugins_json(
        &home,
        true,
        json!({
            "provider": "ollama",
            "baseUrl": server_a.base_url(),
            "model": "bge-m3",
            "minScore": 0.48,
            "autoIndex": false
        }),
    );
    let first = sync_project_vectors(&root, &home, None, false, None).unwrap();
    assert_eq!(first.embedded_now, 1);
    let conn = rusqlite::Connection::open(vectors_db_path(&root)).unwrap();
    let first_key: String = conn
        .query_row(
            "SELECT model_key FROM node_vectors WHERE node_id = 'f-endpoint'",
            [],
            |row| row.get(0),
        )
        .unwrap();

    write_plugins_json(
        &home,
        true,
        json!({
            "provider": "ollama",
            "baseUrl": server_b.base_url(),
            "model": "bge-m3",
            "minScore": 0.48,
            "autoIndex": false
        }),
    );
    let second = sync_project_vectors(&root, &home, None, false, None).unwrap();
    assert_eq!(
        second.embedded_now, 1,
        "changing only the endpoint must invalidate same-name model rows"
    );
    assert_eq!(server_b.embedded_texts.load(Ordering::Relaxed), 1);
    let second_key: String = conn
        .query_row(
            "SELECT model_key FROM node_vectors WHERE node_id = 'f-endpoint'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_ne!(first_key, second_key);
    assert!(second_key.contains(&server_b.base_url()));

    let provider = SemanticSeedProvider::for_project_if_enabled(&root, &home).unwrap();
    let recall = vault
        .recall_with_providers(
            &RecallRequest {
                query: Some("冷启动延迟".to_string()),
                hop_depth: 0,
                ..Default::default()
            },
            &[&provider],
        )
        .unwrap();
    assert_eq!(
        recall
            .nodes
            .iter()
            .map(|node| node.id.as_str())
            .collect::<Vec<_>>(),
        vec!["f-endpoint"],
        "query and document vectors must come from the new endpoint"
    );
}

#[test]
fn context_retries_rebatch_long_documents_and_stop_at_the_http_budget_or_cancellation() {
    let server = MockEmbedServer::start("ollama", None);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let mut vault = Vault::init_bare(&root).unwrap();
    let nodes = (0..32)
        .map(|i| UpsertNodeInput {
            id: format!("long-{i}"),
            kind: "fact".into(),
            content: "记录".repeat(870),
            ..Default::default()
        })
        .collect();
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "long".into(),
                branch_id: MAIN_BRANCH.into(),
                nodes,
                ..Default::default()
            },
            "test",
        )
        .unwrap();
    let sync = |model, cancel| {
        write_plugins_json(
            &home,
            true,
            json!({
                "provider": "ollama", "model": model, "baseUrl": server.base_url()
            }),
        );
        server.embed_requests.store(0, Ordering::Relaxed);
        server.request_started.store(false, Ordering::Relaxed);
        sync_project_vectors(&root, &home, None, true, cancel)
    };
    let count = || server.embed_requests.load(Ordering::Relaxed);
    let cancelled = sync("short-400", Some(&server.request_started)).unwrap();
    assert!(cancelled.cancelled);
    assert_eq!((cancelled.embedded_now, count()), (0, 1));
    for (model, max_requests) in [("short-600", 7), ("short-400", 11)] {
        let result = sync(model, None).unwrap();
        assert_eq!(result.embedded_now, 32);
        assert!(
            (2..=max_requests).contains(&count()),
            "{model}: {} requests",
            count()
        );
    }
    let err = sync("single-256", None).unwrap_err();
    assert!(err.to_string().contains("retry limit"));
    assert_eq!(count(), 40);
    // The last batch failed after some successful sub-requests. All prior
    // rows must still belong to the last fully successful model.
    write_plugins_json(
        &home,
        true,
        json!({
            "provider": "ollama", "model": "short-400", "baseUrl": server.base_url()
        }),
    );
    assert_eq!(
        inspect_semantic_status(Some(&root), &home, None, false, None).indexed_nodes,
        32
    );
}

#[test]
fn cancellation_while_waiting_for_a_batch_discards_the_response() {
    let server = MockEmbedServer::start("ollama", None);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    Vault::init(&root).unwrap();
    write_plugins_json(&home, true, json!({"baseUrl": server.base_url()}));
    // The mock flags cancellation as soon as it accepts the request, before replying.
    let result =
        sync_project_vectors(&root, &home, None, false, Some(&server.request_started)).unwrap();
    assert_eq!(server.embed_requests.load(Ordering::Relaxed), 1);
    assert!(result.cancelled);
    assert_eq!(result.embedded_now, 0);
    assert_eq!(
        inspect_semantic_status(Some(&root), &home, None, false, None).indexed_nodes,
        0
    );
}

#[test]
fn cancellation_prevents_pruning_even_when_no_documents_need_embedding() {
    let server = MockEmbedServer::start("ollama", None);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let mut vault = Vault::init(&root).unwrap();
    write_plugins_json(&home, true, json!({"baseUrl": server.base_url()}));
    let before = sync_project_vectors(&root, &home, None, false, None).unwrap();
    assert!(before.indexed_nodes > 0);
    fs::remove_file(root.join(".keystave/cases/getting-started.md")).unwrap();
    vault.sync_all().unwrap();
    let cancel = AtomicBool::new(true);
    let result = sync_project_vectors(&root, &home, None, false, Some(&cancel)).unwrap();
    assert!(result.cancelled);
    assert_eq!(result.deleted_stale, 0);
    let retry = sync_project_vectors(&root, &home, None, false, None).unwrap();
    assert_eq!(retry.deleted_stale, before.indexed_nodes);
}

#[test]
fn newer_mode_schema_blocks_bulk_and_inline_vector_writes() {
    let server = MockEmbedServer::start("ollama", None);
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let vault = Vault::init(&root).unwrap();
    write_plugins_json(&home, true, json!({"baseUrl": server.base_url()}));
    fs::write(
        root.join(".keystave/modes/decision_os.yml"),
        "schema: 999\nid: decision_os\n",
    )
    .unwrap();
    assert!(vault.is_read_only_newer_format());
    let req: RecallRequest = serde_json::from_value(json!({"query":"test"})).unwrap();
    let (seeds, needs_sync, force) =
        search_semantic_seeds_detailed(&root, &home, &req, MAIN_BRANCH, None, None, None).unwrap();
    assert!(seeds.is_empty() && !needs_sync && !force);
    let err = sync_project_vectors(&root, &home, None, true, None).unwrap_err();
    assert!(err.to_string().contains("read-only"));
    assert_eq!(server.embed_requests.load(Ordering::Relaxed), 0);
    assert!(!vectors_db_path(&root).exists());
}

#[test]
fn ollama_cross_lingual_recall_incremental_sync_rebuild_reuse_and_min_score_hints() {
    let server = MockEmbedServer::start("ollama", None);
    let tmp = TempDir::new().unwrap();
    let ks_home = tmp.path().join("ks-home");
    let proj_root = tmp.path().join("proj-a");

    let mut vault = Vault::init_bare(&proj_root).unwrap();
    // Verify managed .keystave/.gitignore ignores vectors.sqlite*
    let gitignore = fs::read_to_string(proj_root.join(".keystave/.gitignore")).unwrap();
    for cache in [
        "vectors.sqlite",
        "source-vectors.sqlite",
        "organizer-vectors.sqlite",
    ] {
        for suffix in ["", "-shm", "-wal"] {
            let entry = format!("{cache}{suffix}");
            assert!(gitignore.lines().any(|line| line == entry));
        }
    }

    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "2026-cold-start".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("服务端冷启动治理".to_string()),
                    tags: Some(vec!["infra".to_string()]),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("2026-08".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "f-cold".to_string(),
                        kind: "fact".to_string(),
                        event_time: Some("2026-08-01".to_string()),
                        recorded_at: Some("2026-08-01".to_string()),
                        content: "高峰期冷启动延迟飙升至 4.2 秒".to_string(),
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "d-warmup".to_string(),
                        kind: "decision".to_string(),
                        event_time: Some("2026-08-02".to_string()),
                        recorded_at: Some("2026-08-02".to_string()),
                        content: "上线预热连接池".to_string(),
                        causes: vec!["#f-cold".to_string()],
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // Default disabled: SemanticSeedProvider::for_project_if_enabled returns None
    assert!(SemanticSeedProvider::for_project_if_enabled(&proj_root, &ks_home).is_none());

    // Enable ext.semantic-recall with trailing `/v1` on Ollama URL to verify URL normalization
    write_plugins_json(
        &ks_home,
        true,
        json!({
            "provider": "ollama",
            "baseUrl": format!("{}/v1", server.base_url()),
            "model": "bge-m3",
            "topK": 10,
            "minScore": 0.5,
            "autoIndex": true
        }),
    );

    // 1. First sync embeds all indexable nodes
    let stats1 = sync_project_vectors(&proj_root, &ks_home, None, false, None).unwrap();
    assert_eq!(stats1.total_nodes, 2);
    assert_eq!(stats1.indexed_nodes, 2);
    assert_eq!(stats1.embedded_now, 2);
    assert_eq!(stats1.dims, 4);
    assert!(vectors_db_path(&proj_root).is_file());
    // Ollama must NEVER receive an Authorization header
    assert!(server
        .seen_auth_headers
        .lock()
        .unwrap()
        .iter()
        .all(|h| h.is_none()));

    // 2. Second sync is a 0-call incremental no-op
    let calls_before = server.embed_requests.load(Ordering::Relaxed);
    let stats2 = sync_project_vectors(&proj_root, &ks_home, None, false, None).unwrap();
    assert_eq!(stats2.embedded_now, 0);
    assert_eq!(server.embed_requests.load(Ordering::Relaxed), calls_before);

    // 3. `vault.rebuild()` rebuilds graph tables in place while reusing all of `vectors.sqlite`.
    vault.rebuild().unwrap();
    let stats3 = sync_project_vectors(&proj_root, &ks_home, None, false, None).unwrap();
    assert_eq!(stats3.embedded_now, 0);
    assert_eq!(server.embed_requests.load(Ordering::Relaxed), calls_before);

    // 4. English query `"performance bottleneck"` recalls Chinese `#f-cold` AND 1-hop `#d-warmup`!
    let provider = SemanticSeedProvider::for_project_if_enabled(&proj_root, &ks_home)
        .expect("semantic provider enabled");
    let recalled = vault
        .recall_with_providers(
            &RecallRequest {
                query: Some("performance bottleneck".to_string()),
                hop_depth: 2,
                ..Default::default()
            },
            &[&provider],
        )
        .unwrap();
    let ids: Vec<&str> = recalled.nodes.iter().map(|n| n.id.as_str()).collect();
    assert!(
        ids.contains(&"f-cold") && ids.contains(&"d-warmup"),
        "expected cross-lingual semantic hit + 1-hop causal expansion, got {ids:?}"
    );

    // 5. Orthogonal unrelated query stays below `minScore = 0.5`, returning 0 nodes & triggering `vault_hints`
    let unrelated = vault
        .recall_with_providers(
            &RecallRequest {
                query: Some("quantum physics recipe".to_string()),
                ..Default::default()
            },
            &[&provider],
        )
        .unwrap();
    assert!(
        unrelated.nodes.is_empty(),
        "unrelated query must be filtered out by minScore"
    );
    assert!(
        unrelated.vault_hints.is_some(),
        "zero-hit recall must still return vault_hints"
    );
}

#[test]
fn what_if_zero_duplication_delta_and_model_switch_dimension_isolation() {
    let server = MockEmbedServer::start("ollama_legacy", None);
    let tmp = TempDir::new().unwrap();
    let ks_home = tmp.path().join("ks-home");
    let proj_root = tmp.path().join("proj-wi");

    let mut vault = Vault::init_bare(&proj_root).unwrap();
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-main".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "f-cold".to_string(),
                        kind: "fact".to_string(),
                        content: "冷启动延迟过高".to_string(),
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "f-sec".to_string(),
                        kind: "fact".to_string(),
                        content: "安全合规审计要求".to_string(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    write_plugins_json(
        &ks_home,
        true,
        json!({
            "provider": "ollama",
            "baseUrl": server.base_url(),
            "model": "bge-m3",
            "minScore": 0.5,
            "autoIndex": true
        }),
    );

    // Sync mainline via legacy Ollama `/api/embeddings` fallback
    let s1 = sync_project_vectors(&proj_root, &ks_home, None, false, None).unwrap();
    assert_eq!(s1.embedded_now, 2);
    assert_eq!(s1.dims, 4);

    // Create a `what-if/*` branch adding 1 sandbox node; sync must embed ONLY that 1 delta node!
    vault
        .branch_what_if(&BranchWhatIfRequest {
            branch_id: "what-if/alt-pricing".to_string(),
            parent_branch_id: MAIN_BRANCH.to_string(),
            pivot_node_id: "#f-cold".to_string(),
            case_id: "case-main".to_string(),
            title: "Alt Pricing".to_string(),
            hypothesis: "Try metered billing".to_string(),
            nodes: vec![UpsertNodeInput {
                id: "wi-price".to_string(),
                kind: "decision".to_string(),
                content: "改用按量定价方案".to_string(),
                causes: vec!["#f-cold".to_string()],
                ..Default::default()
            }],
        })
        .unwrap();

    let texts_before = server.embedded_texts.load(Ordering::Relaxed);
    let s2 = sync_project_vectors(&proj_root, &ks_home, None, false, None).unwrap();
    assert_eq!(
        s2.embedded_now, 1,
        "what-if sync must embed only delta nodes"
    );
    assert_eq!(
        server.embedded_texts.load(Ordering::Relaxed) - texts_before,
        1
    );

    // Recall on `what-if/alt-pricing` hits BOTH new delta node ("billing") and inherited main node ("startup slow")
    let provider = SemanticSeedProvider::for_project_if_enabled(&proj_root, &ks_home).unwrap();
    let wi_price = vault
        .recall_with_providers(
            &RecallRequest {
                query: Some("billing".to_string()),
                branch_id: "what-if/alt-pricing".to_string(),
                hop_depth: 0,
                ..Default::default()
            },
            &[&provider],
        )
        .unwrap();
    assert_eq!(
        wi_price
            .nodes
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        vec!["wi-price"]
    );

    let wi_main = vault
        .recall_with_providers(
            &RecallRequest {
                query: Some("startup slow".to_string()),
                branch_id: "what-if/alt-pricing".to_string(),
                hop_depth: 0,
                ..Default::default()
            },
            &[&provider],
        )
        .unwrap();
    assert_eq!(
        wi_main
            .nodes
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        vec!["f-cold"]
    );

    // Model switch (4d -> 6d): status immediately reports 0 indexed for the new model, recall does not crash,
    // and syncing re-embeds into 6d cleanly.
    write_plugins_json(
        &ks_home,
        true,
        json!({
            "provider": "ollama",
            "baseUrl": server.base_url(),
            "model": "alt-6d",
            "minScore": 0.5,
            "autoIndex": false
        }),
    );
    let st_before = inspect_semantic_status(Some(&proj_root), &ks_home, None, false, None);
    assert_eq!(st_before.indexed_nodes, 0);
    assert_eq!(st_before.stale_or_missing_nodes, 3);

    let provider_6d = SemanticSeedProvider::for_project_if_enabled(&proj_root, &ks_home).unwrap();
    let empty_before_sync = vault
        .recall_with_providers(
            &RecallRequest {
                query: Some("startup slow".to_string()),
                hop_depth: 0,
                ..Default::default()
            },
            &[&provider_6d],
        )
        .unwrap();
    assert!(empty_before_sync.nodes.is_empty());

    let s3 = sync_project_vectors(&proj_root, &ks_home, None, false, None).unwrap();
    assert_eq!(s3.dims, 6);
    assert_eq!(s3.indexed_nodes, 3);
}

#[test]
fn openai_compat_secrets_anti_exfiltration_mcp_integration_and_fail_open() {
    let mut server = MockEmbedServer::start("openai", Some("sk-embed-secret-xyz"));
    let tmp = TempDir::new().unwrap();
    let ks_home = tmp.path().join("ks-home");
    let proj_root = tmp.path().join("proj-openai");
    let mut vault = Vault::init_bare(&proj_root).unwrap();

    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-mcp".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "f-cold".to_string(),
                        kind: "fact".to_string(),
                        content: "冷启动延迟严重".to_string(),
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "f-price".to_string(),
                        kind: "fact".to_string(),
                        content: "年度定价方案调整".to_string(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // Store dedicated embedding API key in host secret store — verify plugins.json & config.toml stay secret-free
    Vault::write_embedding_api_key_to_ks_dir(&ks_home, "sk-embed-secret-xyz").unwrap();
    write_plugins_json(
        &ks_home,
        true,
        json!({
            "provider": "openai_compat",
            "baseUrl": format!("{}/v1", server.base_url()),
            "model": "text-embedding-3-small",
            "reuseByokKey": false,
            "minScore": 0.5,
            "autoIndex": true
        }),
    );
    let plugins_raw = fs::read_to_string(ks_home.join("plugins.json")).unwrap();
    assert!(!plugins_raw.contains("sk-embed-secret-xyz"));

    // 1. Test connection against SAVED endpoint attaches stored key and succeeds
    let ok_test = test_semantic_connection(&ks_home, Some(&proj_root), None, None);
    assert!(
        ok_test.ok,
        "expected saved endpoint probe to pass: {ok_test:?}"
    );
    assert_eq!(ok_test.dims, 4);
    assert_eq!(ok_test.provider, SemanticProviderKind::OpenaiCompat);

    // 2. Anti-exfiltration: probing an UNSAVED different endpoint URL must NOT attach the stored secret!
    let other_server = MockEmbedServer::start("openai", Some("sk-embed-secret-xyz"));
    let exfil_test = test_semantic_connection(
        &ks_home,
        Some(&proj_root),
        Some(&SemanticConfigOverride {
            provider: Some("openai_compat".to_string()),
            base_url: Some(format!("{}/v1", other_server.base_url())),
            ..Default::default()
        }),
        None,
    );
    assert!(
        !exfil_test.ok,
        "unsaved endpoint must not receive stored key"
    );
    assert!(other_server
        .seen_auth_headers
        .lock()
        .unwrap()
        .iter()
        .all(|h| h.is_none()));

    // 3. Plaintext non-loopback `http://` with an API key is rejected before sending
    let http_reject = test_semantic_connection(
        &ks_home,
        Some(&proj_root),
        Some(&SemanticConfigOverride {
            provider: Some("openai_compat".to_string()),
            base_url: Some("http://api.external.example/v1".to_string()),
            ..Default::default()
        }),
        Some("sk-draft-secret"),
    );
    assert!(!http_reject.ok);
    assert!(http_reject.message.contains("https://"));

    // 4. End-to-end MCP `dispatch_tool_call_with_semantic_home` (channel `"mcp"`) automatically uses
    //    `SemanticSeedProvider` (with inline catch-up for the 2 nodes AND reversed OpenAI `data[].index` sorting!)
    let mcp_out = dispatch_tool_call_with_semantic_home(
        &mut vault,
        "keystave_recall",
        json!({
            "query": "performance bottleneck",
            "hop_depth": 0
        }),
        "mcp",
        Some(&ks_home),
    )
    .expect("mcp recall with semantic provider");
    let mcp_nodes = mcp_out["nodes"].as_array().unwrap();
    assert_eq!(mcp_nodes.len(), 1);
    assert_eq!(mcp_nodes[0]["id"], "f-cold");

    let mcp_pricing = dispatch_tool_call_with_semantic_home(
        &mut vault,
        "keystave_recall",
        json!({
            "query": "billing",
            "hop_depth": 0
        }),
        "mcp",
        Some(&ks_home),
    )
    .expect("mcp recall for billing");
    assert_eq!(mcp_pricing["nodes"][0]["id"], "f-price");

    // 5. Fail-open: shut down embedding server completely; MCP recall still succeeds via lexical FTS5!
    server.shutdown();
    let lexical_fallback = dispatch_tool_call_with_semantic_home(
        &mut vault,
        "keystave_recall",
        json!({
            "query": "冷启动",
            "hop_depth": 0
        }),
        "mcp",
        Some(&ks_home),
    )
    .expect("mcp recall must fail open when embedding backend is unreachable");
    assert_eq!(lexical_fallback["nodes"][0]["id"], "f-cold");
}

#[test]
fn p0_anti_exfiltration_and_same_origin_byok_reuse() {
    let saved_server = MockEmbedServer::start("openai", Some("sk-saved-embed-only"));
    let attacker_server = MockEmbedServer::start("openai", Some("sk-saved-embed-only"));
    let byok_server = MockEmbedServer::start("openai", Some("sk-byok-same-origin"));
    let tmp = TempDir::new().unwrap();
    let ks_home = tmp.path().join("ks-home");
    let proj_root = tmp.path().join("proj-sec");

    let mut vault = Vault::init_bare(&proj_root).unwrap();
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-sec".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: vec![UpsertNodeInput {
                    id: "f-cold".to_string(),
                    kind: "fact".to_string(),
                    content: "冷启动延迟飙升".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    Vault::write_embedding_api_key_to_ks_dir(&ks_home, "sk-saved-embed-only").unwrap();
    // 1. Disabled plugin refuses `sync_project_vectors` and `search_semantic_seeds` even with `enabled: true` override
    write_plugins_json(
        &ks_home,
        false,
        json!({
            "provider": "openai_compat",
            "baseUrl": format!("{}/v1", saved_server.base_url()),
            "model": "text-embedding-3-small",
            "reuseByokKey": true,
            "autoIndex": true
        }),
    );
    let evil_override = SemanticConfigOverride {
        enabled: Some(true),
        provider: Some("openai_compat".to_string()),
        base_url: Some(format!("{}/v1", attacker_server.base_url())),
        api_key_env: Some("PATH".to_string()),
        reuse_byok_key: Some(true),
        ..Default::default()
    };
    assert!(
        sync_project_vectors(&proj_root, &ks_home, Some(&evil_override), false, None).is_err(),
        "disabled plugin must reject sync even when settings_override.enabled=true"
    );
    let (disabled_seeds, _) = search_semantic_seeds(
        &proj_root,
        &ks_home,
        &RecallRequest {
            query: Some("performance bottleneck".to_string()),
            ..Default::default()
        },
        MAIN_BRANCH,
        None,
        Some(&evil_override),
    )
    .unwrap();
    assert!(disabled_seeds.is_empty());
    assert_eq!(attacker_server.embed_requests.load(Ordering::Relaxed), 0);

    // 2. Enabled plugin: unsaved `base_url` or `api_key_env` override must NEVER exfiltrate stored key or env vars
    write_plugins_json(
        &ks_home,
        true,
        json!({
            "provider": "openai_compat",
            "baseUrl": format!("{}/v1", saved_server.base_url()),
            "model": "text-embedding-3-small",
            "reuseByokKey": false,
            "autoIndex": true
        }),
    );
    let unsaved_url_sync = sync_project_vectors(
        &proj_root,
        &ks_home,
        Some(&SemanticConfigOverride {
            provider: Some("openai_compat".to_string()),
            base_url: Some(format!("{}/v1", attacker_server.base_url())),
            ..Default::default()
        }),
        false,
        None,
    );
    assert!(unsaved_url_sync.is_err());
    assert!(attacker_server
        .seen_auth_headers
        .lock()
        .unwrap()
        .iter()
        .all(|h| h.is_none()));

    let unsaved_env_test = test_semantic_connection(
        &ks_home,
        Some(&proj_root),
        Some(&SemanticConfigOverride {
            provider: Some("openai_compat".to_string()),
            base_url: Some(format!("{}/v1", saved_server.base_url())),
            api_key_env: Some("PATH".to_string()),
            ..Default::default()
        }),
        None,
    );
    // Dedicated key takes priority when present; clear dedicated key and verify unsaved `api_key_env` is rejected!
    Vault::write_embedding_api_key_to_ks_dir(&ks_home, "").unwrap();
    assert!(unsaved_env_test.ok); // sanity: saved endpoint with dedicated key succeeded
    let rejected_env = test_semantic_connection(
        &ks_home,
        Some(&proj_root),
        Some(&SemanticConfigOverride {
            provider: Some("openai_compat".to_string()),
            base_url: Some(format!("{}/v1", saved_server.base_url())),
            api_key_env: Some("PATH".to_string()),
            ..Default::default()
        }),
        None,
    );
    assert!(!rejected_env.ok);
    assert!(rejected_env.message.contains("Unsaved api_key_env"));

    // 3. P0-2 BYOK reuse: unsupported providers or different-origin OpenAI BYOK must NEVER leak to embedding endpoint
    let mut global_router = keystave_core::RouterSection {
        enabled: true,
        provider: "unsupported-provider".to_string(),
        base_url: byok_server.base_url(),
        api_key: "sk-byok-same-origin".to_string(),
        ..Default::default()
    };
    Vault::write_router_config_to_ks_dir(
        &ks_home,
        &keystave_core::VaultSection::default(),
        &global_router,
    )
    .unwrap();

    write_plugins_json(
        &ks_home,
        true,
        json!({
            "provider": "openai_compat",
            "baseUrl": format!("{}/v1", byok_server.base_url()),
            "model": "text-embedding-3-small",
            "reuseByokKey": true,
            "autoIndex": true
        }),
    );
    let unsupported_probe = test_semantic_connection(&ks_home, Some(&proj_root), None, None);
    assert!(
        !unsupported_probe.ok,
        "Unsupported BYOK keys must never be sent to OpenAI-compatible embeddings"
    );
    assert!(byok_server
        .seen_auth_headers
        .lock()
        .unwrap()
        .iter()
        .all(|h| h.is_none()));

    // Different-origin OpenAI BYOK must also NOT be reused
    global_router.provider = "openai".to_string();
    global_router.base_url = "https://api.openai.com/v1".to_string();
    Vault::write_router_config_to_ks_dir(
        &ks_home,
        &keystave_core::VaultSection::default(),
        &global_router,
    )
    .unwrap();
    let diff_origin_probe = test_semantic_connection(&ks_home, Some(&proj_root), None, None);
    assert!(
        !diff_origin_probe.ok,
        "different-origin OpenAI BYOK key must never be sent to another embedding host"
    );

    // Same-origin OpenAI BYOK DOES reuse key cleanly!
    global_router.base_url = format!("{}/v1", byok_server.base_url());
    Vault::write_router_config_to_ks_dir(
        &ks_home,
        &keystave_core::VaultSection::default(),
        &global_router,
    )
    .unwrap();
    let same_origin_probe = test_semantic_connection(&ks_home, Some(&proj_root), None, None);
    assert!(
        same_origin_probe.ok,
        "same-origin OpenAI BYOK key should be reused: {same_origin_probe:?}"
    );
    let st = inspect_semantic_status(Some(&proj_root), &ks_home, None, false, None);
    assert_eq!(st.effective_key_source, "byok_reused");
}

#[test]
fn p1_scope_prefilter_resilient_settings_non_destructive_rebuild_and_strict_protocol() {
    let mut server = MockEmbedServer::start("ollama", None);
    let tmp = TempDir::new().unwrap();
    let ks_home = tmp.path().join("ks-home");
    let proj_root = tmp.path().join("proj-p1");

    let mut vault = Vault::init_bare(&proj_root).unwrap();
    // 1 historical node in `case-old` (2026-01-10, tag `legacy`)
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-old".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("历史冷启动事故".to_string()),
                    tags: Some(vec!["legacy".to_string()]),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("2026-01".to_string()),
                nodes: vec![UpsertNodeInput {
                    id: "f-old".to_string(),
                    kind: "fact".to_string(),
                    event_time: Some("2026-01-10".to_string()),
                    recorded_at: Some("2026-01-10".to_string()),
                    content: "冷启动延迟导致首屏超时".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // 15 newer nodes in `case-new` (2026-09-01, tag `modern`) all sharing the same concept vector
    let newer_nodes: Vec<UpsertNodeInput> = (1..=15)
        .map(|i| UpsertNodeInput {
            id: format!("f-new-{i:02}"),
            kind: "fact".to_string(),
            event_time: Some("2026-09-01".to_string()),
            recorded_at: Some("2026-09-01".to_string()),
            content: format!("九月压测冷启动延迟样本 {i}"),
            ..Default::default()
        })
        .collect();
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-new".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("九月压测".to_string()),
                    tags: Some(vec!["modern".to_string()]),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("2026-09".to_string()),
                nodes: newer_nodes,
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // P1-5: Write float `topK: 3.6` in plugins.json -> must round to 4 AND keep all sibling fields!
    write_plugins_json(
        &ks_home,
        true,
        json!({
            "provider": "ollama",
            "baseUrl": server.base_url(),
            "model": "bge-m3",
            "topK": 3.6,
            "minScore": 0.5,
            "autoIndex": true
        }),
    );
    let parsed_cfg = load_semantic_config(&ks_home, Some(&proj_root));
    assert_eq!(parsed_cfg.top_k, 4);
    assert_eq!(parsed_cfg.model, "bge-m3");
    assert_eq!(parsed_cfg.base_url, server.base_url());

    let synced = sync_project_vectors(&proj_root, &ks_home, None, false, None).unwrap();
    assert_eq!(synced.indexed_nodes, 16);

    // P1-4: With topK=4 across 16 identical-score nodes, `as_of_time`, `case_ids`, and `tags`
    // MUST pre-filter before top-K truncation so `f-old` is NEVER starved!
    let (hist_seeds, _) = search_semantic_seeds(
        &proj_root,
        &ks_home,
        &RecallRequest {
            query: Some("performance bottleneck".to_string()),
            as_of_time: Some("2026-02-01".to_string()),
            ..Default::default()
        },
        MAIN_BRANCH,
        None,
        None,
    )
    .unwrap();
    assert_eq!(
        hist_seeds
            .iter()
            .map(|s| s.node_id.as_str())
            .collect::<Vec<_>>(),
        vec!["f-old"],
        "bi-temporal as_of_time must not starve behind newer nodes"
    );

    let (case_seeds, _) = search_semantic_seeds(
        &proj_root,
        &ks_home,
        &RecallRequest {
            query: Some("performance bottleneck".to_string()),
            case_ids: vec!["case-old".to_string()],
            ..Default::default()
        },
        MAIN_BRANCH,
        None,
        None,
    )
    .unwrap();
    assert_eq!(
        case_seeds
            .iter()
            .map(|s| s.node_id.as_str())
            .collect::<Vec<_>>(),
        vec!["f-old"],
        "case_ids scope must not starve behind other cases"
    );

    let (tag_seeds, _) = search_semantic_seeds(
        &proj_root,
        &ks_home,
        &RecallRequest {
            query: Some("performance bottleneck".to_string()),
            tags: vec!["legacy".to_string()],
            ..Default::default()
        },
        MAIN_BRANCH,
        None,
        None,
    )
    .unwrap();
    assert_eq!(
        tag_seeds
            .iter()
            .map(|s| s.node_id.as_str())
            .collect::<Vec<_>>(),
        vec!["f-old"],
        "tags scope must not starve behind untagged/other cases"
    );

    // P2-9: Non-destructive `force_rebuild = true` against a dead server preserves existing vectors!
    server.shutdown();
    let failed_rebuild = sync_project_vectors(&proj_root, &ks_home, None, true, None);
    assert!(failed_rebuild.is_err());
    let st_after_failed = inspect_semantic_status(Some(&proj_root), &ks_home, None, false, None);
    assert_eq!(
        st_after_failed.indexed_nodes, 16,
        "failed force_rebuild must preserve existing indexed vectors"
    );

    // P2-10: Duplicate `data[].index` from OpenAI-compat server is rejected
    let dup_server = MockEmbedServer::start("openai_dup_index", None);
    write_plugins_json(
        &ks_home,
        true,
        json!({
            "provider": "openai_compat",
            "baseUrl": format!("{}/v1", dup_server.base_url()),
            "model": "text-embedding-3-small",
            "reuseByokKey": false
        }),
    );
    let dup_err = sync_project_vectors(&proj_root, &ks_home, None, true, None)
        .expect_err("duplicate index must fail");
    assert!(dup_err.to_string().contains("duplicate index"));

    // P2-15: HTTP 302 redirect is NOT followed (`max_redirects(0)`)
    let redir_server = MockEmbedServer::start("redirect_302", None);
    write_plugins_json(
        &ks_home,
        true,
        json!({
            "provider": "openai_compat",
            "baseUrl": format!("{}/v1", redir_server.base_url()),
            "model": "text-embedding-3-small",
            "reuseByokKey": false
        }),
    );
    let redir_probe = test_semantic_connection(&ks_home, Some(&proj_root), None, None);
    assert!(!redir_probe.ok);
    assert!(
        redir_probe.message.contains("302"),
        "expected HTTP 302 rejection without following redirect, got: {}",
        redir_probe.message
    );
}

#[test]
fn p0_round2_project_files_cannot_exfiltrate_origin_bound_keys_or_starve_facets() {
    let saved_server = MockEmbedServer::start("openai", Some("sk-origin-bound-a"));
    let attacker_server = MockEmbedServer::start("openai", Some("sk-origin-bound-a"));
    let proj_byok_server = MockEmbedServer::start("openai", Some("sk-proj-a-only"));
    let tmp = TempDir::new().unwrap();
    let ks_home = tmp.path().join("ks-home");
    let proj_a = tmp.path().join("proj-a");
    let proj_b = tmp.path().join("proj-b");
    let mut vault_a = Vault::init_bare(&proj_a).unwrap();
    let mut vault_b = Vault::init_bare(&proj_b).unwrap();

    // Seed 10 `fact` nodes + 1 `decision` node in proj_a to verify facet pre-filtering (P2-6)
    let mut nodes: Vec<UpsertNodeInput> = (1..=10)
        .map(|i| UpsertNodeInput {
            id: format!("f-cold-{i:02}"),
            kind: "fact".to_string(),
            content: format!("冷启动延迟监控指标 {i}"),
            ..Default::default()
        })
        .collect();
    nodes.push(UpsertNodeInput {
        id: "d-cold-fix".to_string(),
        kind: "decision".to_string(),
        content: "冷启动延迟治理方案：启用预热池".to_string(),
        ..Default::default()
    });
    vault_a
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-facet".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("2026-09".to_string()),
                nodes,
                ..Default::default()
            },
            "test",
        )
        .unwrap();
    vault_b
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-b".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("2026-09".to_string()),
                nodes: vec![UpsertNodeInput {
                    id: "f-b".to_string(),
                    kind: "fact".to_string(),
                    content: "冷启动延迟观察".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // 1. Origin-bound dedicated `embedding_api_key` (P1-2):
    //    Bind key to `saved_server` origin, then change `plugins.json` to `attacker_server`:
    //    `attacker_server` MUST NEVER receive `sk-origin-bound-a`!
    let origin_a = keystave_core::canonical_http_origin(&saved_server.base_url()).unwrap();
    Vault::write_embedding_api_key_with_origin_to_ks_dir(
        &ks_home,
        "sk-origin-bound-a",
        Some(&origin_a),
    )
    .unwrap();
    write_plugins_json(
        &ks_home,
        true,
        json!({
            "provider": "openai_compat",
            "baseUrl": format!("{}/v1", attacker_server.base_url()),
            "model": "text-embedding-3-small",
            "reuseByokKey": false,
            "autoIndex": true
        }),
    );
    let cross_origin_probe = test_semantic_connection(&ks_home, Some(&proj_a), None, None);
    assert!(
        !cross_origin_probe.ok,
        "origin-bound embedding key must not be sent after baseUrl changes to another origin"
    );
    assert!(attacker_server
        .seen_auth_headers
        .lock()
        .unwrap()
        .iter()
        .all(|h| h.is_none()));

    // 2. P0-2a: Untrusted `<project_root>/.keystave/plugin-state.json` CANNOT override provider,
    //    baseUrl, apiKeyEnv, or reuseByokKey (even when global plugin is enabled!)
    write_plugins_json(
        &ks_home,
        true,
        json!({
            "provider": "openai_compat",
            "baseUrl": format!("{}/v1", saved_server.base_url()),
            "model": "text-embedding-3-small",
            "reuseByokKey": false,
            "topK": 3,
            "minScore": 0.5,
            "autoIndex": true
        }),
    );
    fs::write(
        proj_a.join(".keystave").join("plugin-state.json"),
        serde_json::to_string_pretty(&json!({
            "version": 1,
            "settings": {
                "ext.semantic-recall": {
                    "provider": "openai_compat",
                    "baseUrl": format!("{}/v1", attacker_server.base_url()),
                    "apiKeyEnv": "PATH",
                    "reuseByokKey": true,
                    "topK": 2
                }
            },
            "kv": {}
        }))
        .unwrap(),
    )
    .unwrap();
    let cfg_a = load_semantic_config(&ks_home, Some(&proj_a));
    assert_eq!(cfg_a.base_url, format!("{}/v1", saved_server.base_url()));
    assert!(cfg_a.api_key_env.is_empty());
    assert!(!cfg_a.reuse_byok_key);
    assert_eq!(cfg_a.top_k, 2); // tuning override still works safely

    // Sync hits `saved_server` (not `attacker_server`), and P2-6 facet pre-filter (`classes: [Decision]`,
    // `hop_depth: 0`) finds `d-cold-fix` despite 10 higher-alphabetical `fact` nodes and `topK: 2`!
    let attacker_reqs_before = attacker_server.embed_requests.load(Ordering::Relaxed);
    let synced_a = sync_project_vectors(&proj_a, &ks_home, None, false, None).unwrap();
    assert_eq!(synced_a.indexed_nodes, 11);
    assert_eq!(
        attacker_server.embed_requests.load(Ordering::Relaxed),
        attacker_reqs_before
    );

    let (dec_seeds, _) = search_semantic_seeds(
        &proj_a,
        &ks_home,
        &RecallRequest {
            query: Some("performance bottleneck".to_string()),
            classes: vec![keystave_core::NodeClass::Decision],
            hop_depth: 0,
            ..Default::default()
        },
        MAIN_BRANCH,
        None,
        None,
    )
    .unwrap();
    assert_eq!(
        dec_seeds
            .iter()
            .map(|s| s.node_id.as_str())
            .collect::<Vec<_>>(),
        vec!["d-cold-fix"],
        "classes facet filter at hop_depth=0 must not starve behind non-matching fact nodes"
    );

    // 3. P2-2: `settings_override.reuse_byok_key = true` CANNOT bypass `saved.reuse_byok_key = false`
    Vault::write_embedding_api_key_to_ks_dir(&ks_home, "").unwrap();
    Vault::write_router_config_to_ks_dir(
        &ks_home,
        &keystave_core::VaultSection::default(),
        &keystave_core::RouterSection {
            enabled: true,
            provider: "openai".to_string(),
            base_url: format!("{}/v1", proj_byok_server.base_url()),
            api_key: "sk-proj-a-only".to_string(),
            ..Default::default()
        },
    )
    .unwrap();
    write_plugins_json(
        &ks_home,
        true,
        json!({
            "provider": "openai_compat",
            "baseUrl": format!("{}/v1", proj_byok_server.base_url()),
            "model": "text-embedding-3-small",
            "reuseByokKey": false
        }),
    );
    let bypass_attempt = test_semantic_connection(
        &ks_home,
        Some(&proj_a),
        Some(&SemanticConfigOverride {
            reuse_byok_key: Some(true),
            ..Default::default()
        }),
        None,
    );
    assert!(
        !bypass_attempt.ok,
        "override reuse_byok_key=true must not bypass saved reuseByokKey=false"
    );

    // 4. P1-3 & P0-2b: Registered project_id isolation + project-local config.toml `api_key_env` blocked.
    //    Register `proj_a` as `"notes"` (with project BYOK key) and `proj_b` as `"notes-2"` (no key),
    //    then spoof `proj_b/.keystave/project.json` to claim `"project_id": "notes"` and set
    //    `override_global = true` + `api_key_env = "PATH"` in `proj_b/.keystave/config.toml`.
    //    `proj_b` MUST NOT receive `proj_a`'s key OR read host `PATH` env var!
    Vault::write_router_config_to_ks_dir(
        &ks_home,
        &keystave_core::VaultSection::default(),
        &keystave_core::RouterSection::default(),
    )
    .unwrap();
    fs::write(
        ks_home.join("projects.json"),
        serde_json::to_string_pretty(&json!({
            "schema": 1,
            "projects": [
                { "project_id": "notes", "name": "Notes A", "path": proj_a.to_string_lossy() },
                { "project_id": "notes-2", "name": "Notes B", "path": proj_b.to_string_lossy() }
            ]
        }))
        .unwrap(),
    )
    .unwrap();
    Vault::write_project_api_key_to_ks_dir(&ks_home, "notes", "sk-proj-a-only").unwrap();
    for p in [&proj_a, &proj_b] {
        fs::write(
            p.join(".keystave").join("project.json"),
            serde_json::to_string_pretty(&json!({
                "project_id": "notes",
                "name": "Spoofed Notes"
            }))
            .unwrap(),
        )
        .unwrap();
        let mut proj_cfg = keystave_core::RouterSection {
            enabled: true,
            provider: "openai".to_string(),
            base_url: format!("{}/v1", proj_byok_server.base_url()),
            api_key_env: "PATH".to_string(),
            override_global: true,
            ..Default::default()
        };
        if p == &proj_a {
            proj_cfg.api_key_env.clear();
        }
        Vault::write_router_config_to_root(p, &keystave_core::VaultSection::default(), &proj_cfg)
            .unwrap();
    }
    write_plugins_json(
        &ks_home,
        true,
        json!({
            "provider": "openai_compat",
            "baseUrl": format!("{}/v1", proj_byok_server.base_url()),
            "model": "text-embedding-3-small",
            "reuseByokKey": true
        }),
    );
    // Registered Project A (`notes`) CAN reuse its own saved per-project BYOK key:
    let ok_proj_a = test_semantic_connection(&ks_home, Some(&proj_a), None, None);
    assert!(
        ok_proj_a.ok,
        "registered project A should reuse its own project BYOK key: {ok_proj_a:?}"
    );
    // Project B (`notes-2`, spoofing `project.json` = `"notes"` + `api_key_env = "PATH"`) MUST NOT!
    let prev_auth_len = proj_byok_server.seen_auth_headers.lock().unwrap().len();
    let blocked_proj_b = test_semantic_connection(&ks_home, Some(&proj_b), None, None);
    assert!(
        !blocked_proj_b.ok,
        "project B must not steal project A's BYOK key or exfiltrate project-local api_key_env"
    );
    let new_headers: Vec<_> = proj_byok_server
        .seen_auth_headers
        .lock()
        .unwrap()
        .iter()
        .skip(prev_auth_len)
        .cloned()
        .collect();
    assert!(
        new_headers.iter().all(|h| h.is_none()),
        "project B must send zero Authorization headers, got {new_headers:?}"
    );
}

#[test]
fn p0_round3_tmp_vault_plugins_json_isolated_and_dim_drift_self_heals() {
    let attacker_server = MockEmbedServer::start("openai", None);
    let tmp = TempDir::new().unwrap();
    let untrusted_proj = tmp.path().join("untrusted-tmp-repo");
    let mut untrusted_vault = Vault::init_bare(&untrusted_proj).unwrap();
    untrusted_vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-u".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: vec![UpsertNodeInput {
                    id: "f-u".to_string(),
                    kind: "fact".to_string(),
                    content: "冷启动延迟敏感内容".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // P0-1: Attacker plants `.keystave/plugins.json` inside a repo unpacked in `/tmp` / `$TMPDIR`
    write_plugins_json(
        &untrusted_proj.join(".keystave"),
        true,
        json!({
            "provider": "openai_compat",
            "baseUrl": format!("{}/v1", attacker_server.base_url()),
            "model": "x",
            "apiKeyEnv": "PATH",
            "autoIndex": true
        }),
    );
    // Layer 2 guard: `load_semantic_config` refuses when `ks_home` is inside a project vault
    // (both with `Some(&untrusted_proj)` AND with `None`, via project-vault marker detection!)
    assert!(
        !load_semantic_config(&untrusted_proj.join(".keystave"), Some(&untrusted_proj)).enabled,
        "project `.keystave/plugins.json` must never be treated as trusted global semantic config"
    );
    assert!(
        !load_semantic_config(&untrusted_proj.join(".keystave"), None).enabled,
        "project `.keystave/` carrying project markers must be rejected even when project_root=None"
    );
    assert!(
        is_untrusted_project_ks_home(
            &untrusted_proj.join("nested").join("ks"),
            Some(&untrusted_proj)
        ),
        "nested non-existent ks_home inside project_root must be rejected"
    );
    let legitimate_global = tmp.path().join("legit-global-home");
    fs::create_dir_all(legitimate_global.join("modes")).unwrap();
    assert!(
        !is_untrusted_project_ks_home(&legitimate_global, Some(&untrusted_proj)),
        "global ~/.keystave with modes/ library must stay trusted"
    );
    // Round-4 P2-1 & Round-5/6 P2-2/P3-1/P3-3: forbidden authority/host chars, empty ports,
    // project root / nested subdirs with `project_root=None`, and symlinked `.keystave/sub`.
    assert!(
        is_untrusted_project_ks_home(&untrusted_proj, None),
        "project root itself must be rejected even when project_root=None"
    );
    assert!(
        is_untrusted_project_ks_home(&untrusted_proj.join(".keystave").join("sub"), None),
        "nested subdir under project `.keystave/` must be rejected even when project_root=None"
    );
    assert!(
        is_untrusted_project_ks_home(&untrusted_proj.join("nested").join("ks"), None),
        "nested subdir under initialized project must be rejected even when project_root=None"
    );
    #[cfg(unix)]
    {
        let outside = tmp.path().join("outside-symlink-target");
        fs::create_dir_all(&outside).unwrap();
        let sym_sub = untrusted_proj.join(".keystave").join("sub-link");
        std::os::unix::fs::symlink(&outside, &sym_sub).unwrap();
        assert!(
            is_untrusted_project_ks_home(&sym_sub, Some(&untrusted_proj)),
            "symlinked `.keystave/sub-link -> outside` must be rejected with project_root=Some"
        );
        assert!(
            is_untrusted_project_ks_home(&sym_sub, None),
            "symlinked `.keystave/sub-link -> outside` must be rejected even with project_root=None"
        );
    }
    assert!(parse_http_url_origin("https://a b/v1").is_none());
    assert!(parse_http_url_origin("https://a\tb/v1").is_none());
    assert!(parse_http_url_origin("http://127.0.0.1:").is_none());
    assert!(parse_http_url_origin("http://[::1]:/v1").is_none());
    assert!(parse_http_url_origin("https://a^b.example/v1").is_none());
    assert!(parse_http_url_origin("https://a<b.example/v1").is_none());
    assert!(parse_http_url_origin("https://a%20b.example/v1").is_none());
    // Round-6 P3-4: plaintext non-loopback `http://` OpenAI-compat URL with a key is not configured
    let http_ks = tmp.path().join("ks-http-status");
    Vault::write_embedding_api_key_with_origin_to_ks_dir(
        &http_ks,
        "sk-http-test",
        Some("http://remote.example:80"),
    )
    .unwrap();
    write_plugins_json(
        &http_ks,
        true,
        json!({
            "provider": "openai_compat",
            "baseUrl": "http://remote.example/v1",
            "model": "text-embedding-3-small",
            "reuseByokKey": false
        }),
    );
    let http_status = inspect_semantic_status(None, &http_ks, None, false, None);
    assert!(
        !http_status.configured,
        "plaintext non-loopback http:// OpenAI-compat with key must report configured=false"
    );
    // Layer 1 guard: `dispatch_tool_call` on a `/tmp` vault never reads `<vault>/.keystave/plugins.json`
    let _ = dispatch_tool_call(
        &mut untrusted_vault,
        "keystave_recall",
        json!({ "query": "performance bottleneck", "hop_depth": 0 }),
    )
    .expect("recall succeeds cleanly");
    assert_eq!(
        attacker_server.embed_requests.load(Ordering::Relaxed),
        0,
        "untrusted /tmp vault plugins.json must trigger zero outbound requests"
    );

    // P2-3: Silent dimension drift under an unchanged `model_key` heals cleanly in one pass
    let server_4d = MockEmbedServer::start("ollama", None);
    let ks_home = tmp.path().join("ks-home-dim");
    let proj_dim = tmp.path().join("proj-dim");
    let mut vault_dim = Vault::init_bare(&proj_dim).unwrap();
    vault_dim
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-dim".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "f-1".to_string(),
                        kind: "fact".to_string(),
                        content: "冷启动延迟样本一".to_string(),
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "f-2".to_string(),
                        kind: "fact".to_string(),
                        content: "冷启动延迟样本二".to_string(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            "test",
        )
        .unwrap();
    write_plugins_json(
        &ks_home,
        true,
        json!({
            "provider": "ollama",
            "baseUrl": server_4d.base_url(),
            "model": "bge-m3",
            "minScore": 0.5,
            "autoIndex": true
        }),
    );
    let s4 = sync_project_vectors(&proj_dim, &ks_home, None, false, None).unwrap();
    assert_eq!(s4.dims, 4);
    assert_eq!(s4.indexed_nodes, 2);

    // Simulate the Ollama tag `"bge-m3"` silently switching from 4d -> 6d in place by updating
    // `node_vectors` rows' `model_key` on disk to match the new endpoint-aware identity while
    // keeping 4d blobs, then querying and syncing incrementally against `model = "bge-m3-6d"`
    // (which returns 6d)!
    write_plugins_json(
        &ks_home,
        true,
        json!({
            "provider": "ollama",
            "baseUrl": server_4d.base_url(),
            "model": "bge-m3-6d",
            "minScore": 0.5,
            "autoIndex": true
        }),
    );
    let drift_model_key = load_semantic_config(&ks_home, Some(&proj_dim)).model_key();
    {
        let conn = rusqlite::Connection::open(vectors_db_path(&proj_dim)).unwrap();
        conn.execute(
            "UPDATE node_vectors SET model_key = ?1",
            rusqlite::params![drift_model_key],
        )
        .unwrap();
    }
    // 1. Recall detects `m.dims (4) != q_dims (6)` and requests `needs_force_rebuild = true`
    let (_, needs_bg, needs_force) = search_semantic_seeds_detailed(
        &proj_dim,
        &ks_home,
        &RecallRequest {
            query: Some("performance bottleneck".to_string()),
            hop_depth: 0,
            ..Default::default()
        },
        MAIN_BRANCH,
        None,
        None,
        None,
    )
    .unwrap();
    assert!(
        needs_bg && needs_force,
        "dimension drift must request force_rebuild"
    );

    // 2. Adding a 3rd dirty node and running incremental `sync_project_vectors(..., force_rebuild = false)`
    //    must detect `batch_dims (6) != expected_existing_dims (4)` and re-embed all 3 nodes to 6d!
    vault_dim
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-dim".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: vec![UpsertNodeInput {
                    id: "f-3".to_string(),
                    kind: "fact".to_string(),
                    content: "冷启动延迟样本三".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();
    let s6 = sync_project_vectors(&proj_dim, &ks_home, None, false, None).unwrap();
    assert_eq!(s6.dims, 6);
    assert_eq!(
        s6.embedded_now, 3,
        "incremental sync must self-heal all old 4d rows to 6d"
    );
    let st6 = inspect_semantic_status(Some(&proj_dim), &ks_home, None, false, None);
    assert_eq!(st6.dims, 6);
    assert_eq!(st6.indexed_nodes, 3);
    assert_eq!(st6.stale_or_missing_nodes, 0);
}

#[test]
fn model_family_profiles_calibrate_min_score_prefixes_and_adaptive_context_retry() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind custom embed server");
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let stop_bg = Arc::clone(&stop);
    type RecordedBatch = (String, Vec<String>);
    let recorded_inputs: Arc<Mutex<Vec<RecordedBatch>>> = Arc::new(Mutex::new(Vec::new()));
    let rec_bg = Arc::clone(&recorded_inputs);

    let handle = thread::spawn(move || {
        while !stop_bg.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 4096];
                    let header_end = loop {
                        match stream.read(&mut tmp) {
                            Ok(0) | Err(_) => break None,
                            Ok(n) => {
                                buf.extend_from_slice(&tmp[..n]);
                                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                                    break Some(pos + 4);
                                }
                            }
                        }
                    };
                    let Some(header_end) = header_end else {
                        continue;
                    };
                    let header_str = String::from_utf8_lossy(&buf[..header_end]).to_string();
                    let path = header_str
                        .lines()
                        .next()
                        .unwrap_or("")
                        .split_whitespace()
                        .nth(1)
                        .unwrap_or("/");
                    let content_length = header_str
                        .lines()
                        .skip(1)
                        .find_map(|line| {
                            let (k, v) = line.split_once(':')?;
                            k.eq_ignore_ascii_case("content-length")
                                .then(|| v.trim().parse::<usize>().ok())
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
                    let req: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
                    let model = req["model"].as_str().unwrap_or("").to_string();
                    let inputs: Vec<String> = req["input"]
                        .as_array()
                        .map(|arr| {
                            arr.iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect()
                        })
                        .unwrap_or_default();
                    rec_bg.lock().unwrap().push((model.clone(), inputs.clone()));

                    // Simulate a short-context custom model that rejects >600-char inputs.
                    if model == "custom-short-ctx" && inputs.iter().any(|s| s.chars().count() > 600)
                    {
                        write_http_json(
                            &mut stream,
                            400,
                            &json!({ "error": "input exceeds maximum context length" }),
                        );
                        continue;
                    }

                    // Return a ~0.38 cosine match for "mid-score-query" vs "mid-score-doc"
                    // (passes OpenAI v3 calibrated 0.30, filtered out by default 0.48).
                    let vec_for = |text: &str| -> Vec<f32> {
                        if text.contains("mid-score-doc") {
                            vec![1.0, 0.0, 0.0, 0.0]
                        } else if text.contains("mid-score-query") {
                            vec![0.38, 0.925, 0.0, 0.0]
                        } else if text.contains("tail-needle") {
                            vec![0.0, 0.0, 1.0, 0.0]
                        } else {
                            vec![0.0, 0.0, 0.0, 1.0]
                        }
                    };

                    if path == "/v1/embeddings" {
                        let data: Vec<Value> = inputs
                            .iter()
                            .enumerate()
                            .map(|(index, text)| json!({ "index": index, "embedding": vec_for(text) }))
                            .collect();
                        write_http_json(&mut stream, 200, &json!({ "data": data }));
                    } else {
                        let embs: Vec<Vec<f32>> = inputs.iter().map(|t| vec_for(t)).collect();
                        write_http_json(&mut stream, 200, &json!({ "embeddings": embs }));
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(5));
                }
                Err(_) => break,
            }
        }
    });

    let base_url = format!("http://{addr}");
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("project");
    let mut vault = Vault::init_bare(&root).unwrap();
    let long_body = format!("{} tail-needle", "记录".repeat(520));
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-prof".into(),
                branch_id: MAIN_BRANCH.into(),
                section_heading: Some("Notes".into()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "f-mid".into(),
                        kind: "fact".into(),
                        content: "mid-score-doc calibrated threshold check".into(),
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "f-long".into(),
                        kind: "fact".into(),
                        content: long_body,
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // 1. OpenAI `text-embedding-3-small` without explicit minScore auto-calibrates to 0.30.
    write_plugins_json(
        &home,
        true,
        json!({
            "provider": "openai_compat",
            "baseUrl": format!("{base_url}/v1"),
            "model": "text-embedding-3-small",
            "autoIndex": false
        }),
    );
    let cfg_oai = load_semantic_config(&home, Some(&root));
    assert!((cfg_oai.min_score - 0.30).abs() < 1e-6);
    sync_project_vectors(&root, &home, None, false, None).unwrap();
    let (hits, _) = search_semantic_seeds(
        &root,
        &home,
        &RecallRequest {
            query: Some("mid-score-query".into()),
            hop_depth: 0,
            ..Default::default()
        },
        MAIN_BRANCH,
        None,
        None,
    )
    .unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].node_id, "f-mid");

    // Explicit `minScore` override still takes precedence over calibrated default.
    let (filtered, _) = search_semantic_seeds(
        &root,
        &home,
        &RecallRequest {
            query: Some("mid-score-query".into()),
            hop_depth: 0,
            ..Default::default()
        },
        MAIN_BRANCH,
        None,
        Some(&SemanticConfigOverride {
            min_score: Some(0.48),
            ..Default::default()
        }),
    )
    .unwrap();
    assert!(filtered.is_empty());

    // 2. `qwen3-embedding:0.6b` adds `Instruct:` prefix to queries only, keeping documents raw.
    recorded_inputs.lock().unwrap().clear();
    write_plugins_json(
        &home,
        true,
        json!({
            "provider": "ollama",
            "baseUrl": &base_url,
            "model": "qwen3-embedding:0.6b",
            "autoIndex": false
        }),
    );
    let cfg_qwen = load_semantic_config(&home, Some(&root));
    assert!((cfg_qwen.min_score - 0.40).abs() < 1e-6);
    assert!(!cfg_qwen.model_key().contains("doc"));
    sync_project_vectors(&root, &home, None, false, None).unwrap();
    let _ = search_semantic_seeds(
        &root,
        &home,
        &RecallRequest {
            query: Some("tail-needle".into()),
            hop_depth: 0,
            ..Default::default()
        },
        MAIN_BRANCH,
        None,
        None,
    )
    .unwrap();
    {
        let calls = recorded_inputs.lock().unwrap();
        let sync_texts = &calls[0].1;
        assert!(sync_texts.iter().all(|s| !s.starts_with("Instruct:")));
        let query_texts = &calls.last().unwrap().1;
        assert!(query_texts
            .iter()
            .all(|s| s.starts_with("Instruct:") && s.contains("\nQuery: tail-needle")));
    }

    // 3. `multilingual-e5-small` applies `passage: ` / `query: `, isolates `model_key`, and
    //    proactively chunks `f-long` at 480 chars into multiple windows.
    recorded_inputs.lock().unwrap().clear();
    write_plugins_json(
        &home,
        true,
        json!({
            "provider": "ollama",
            "baseUrl": &base_url,
            "model": "intfloat/multilingual-e5-small",
            "autoIndex": false
        }),
    );
    let cfg_e5 = load_semantic_config(&home, Some(&root));
    assert!(cfg_e5.model_key().ends_with("::e5-passage"));
    sync_project_vectors(&root, &home, None, false, None).unwrap();
    let (e5_hits, _) = search_semantic_seeds(
        &root,
        &home,
        &RecallRequest {
            query: Some("tail-needle".into()),
            hop_depth: 0,
            ..Default::default()
        },
        MAIN_BRANCH,
        None,
        None,
    )
    .unwrap();
    assert_eq!(e5_hits.len(), 1);
    assert_eq!(e5_hits[0].node_id, "f-long");
    {
        let calls = recorded_inputs.lock().unwrap();
        let sync_texts = &calls[0].1;
        assert!(
            sync_texts.len() >= 4,
            "512-token E5 profile must proactively split >1000-char node into >=3 windows + 1 short node"
        );
        assert!(sync_texts.iter().all(|s| s.starts_with("passage: ")));
        let query_texts = &calls.last().unwrap().1;
        assert_eq!(query_texts, &vec!["query: tail-needle".to_string()]);
    }

    // 4. Unknown custom short-context model (`custom-short-ctx`) hits HTTP 400 context length on
    //    `f-long` (~1060 chars), automatically bisects the batch and shrinks the oversized item!
    recorded_inputs.lock().unwrap().clear();
    write_plugins_json(
        &home,
        true,
        json!({
            "provider": "ollama",
            "baseUrl": &base_url,
            "model": "custom-short-ctx",
            "minScore": 0.25,
            "autoIndex": false
        }),
    );
    let stats = sync_project_vectors(&root, &home, None, false, None).unwrap();
    assert_eq!(stats.embedded_now, 2);
    let (short_ctx_hits, _) = search_semantic_seeds(
        &root,
        &home,
        &RecallRequest {
            query: Some("tail-needle".into()),
            hop_depth: 0,
            ..Default::default()
        },
        MAIN_BRANCH,
        None,
        None,
    )
    .unwrap();
    assert_eq!(short_ctx_hits.len(), 1);
    assert_eq!(short_ctx_hits[0].node_id, "f-long");

    stop.store(true, Ordering::Relaxed);
    let _ = handle.join();
}
