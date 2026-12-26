//! Exercise the CLI and the desktop HTTP prefetch/dispatch path with the same
//! project and the real, local multilingual E5 model.
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use keystave_core::{
    fixtures::{init_with_e5_recall_sample, E5_RECALL_QUERY},
    load_semantic_config, prefetch_mcp_recall_seeds, register_project_in_home,
    source_vectors_db_path, sync_project_vectors, vectors_db_path, RecallResponse,
    MCP_PROTOCOL_VERSION, SEMANTIC_RECALL_PLUGIN_ID,
};
use keystave_renderer::WorkbenchController;
use serde_json::{json, Value};
use tempfile::TempDir;

fn recall(query: &str) -> Value {
    json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {
            "name": "keystave_recall", "arguments": { "query": query },
            "_meta": {
                "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION,
                "io.modelcontextprotocol/clientCapabilities": {}
            }
        }
    })
}

fn result(reply: Value) -> RecallResponse {
    assert!(
        reply.get("error").is_none() && reply["result"]["isError"] != true,
        "{reply}"
    );
    serde_json::from_value(reply["result"]["structuredContent"].clone()).unwrap()
}

fn stdio(root: &Path, home: &Path, rpc: &Value) -> RecallResponse {
    let mut child = Command::new(env!("CARGO_BIN_EXE_keystave"))
        .env("KEYSTAVE_HOME", home)
        .args(["mcp", "--vault"])
        .arg(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    writeln!(child.stdin.take().unwrap(), "{rpc}").unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    result(serde_json::from_slice(&output.stdout).unwrap())
}

#[test]
fn default_e5_recalls_translations_and_consented_sources_over_both_mcp_paths() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("project");
    let home = tmp.path().join("home");
    let vault = init_with_e5_recall_sample(&home, &root).unwrap();
    register_project_in_home(&home, &root).unwrap();
    let rpc = recall(E5_RECALL_QUERY);

    // No English words in either document or node id. Plain keyword lookup
    // still works when the plugin is off, without building any vector index.
    let disabled = stdio(&root, &home, &rpc);
    assert!(disabled.nodes.is_empty() && disabled.source_hits.is_empty());
    assert_eq!(stdio(&root, &home, &recall("轻轨")).nodes[0].id, "n-002");
    assert!(prefetch_mcp_recall_seeds(&home, Some(&root), &rpc)
        .0
        .is_none());
    assert!(!vectors_db_path(&root).exists());

    let plugins = home.join("plugins.json");
    let mut state = json!({
        "version": 1, "enabled_map": { SEMANTIC_RECALL_PLUGIN_ID: true }
    });
    fs::write(&plugins, state.to_string()).unwrap();
    let config = load_semantic_config(&home, Some(&root));
    assert_eq!(config.provider.as_str(), "builtin");
    assert!(!config.index_sources);
    // Older installations may only have MiniLM. Enabling the plugin,
    // reading a project or polling MCP cannot opt them into E5 downloads.
    let models = home.join("models");
    let current = models.join(keystave_core::embedding::MODEL);
    let previous = models.join("minilm-l12-v2-w4a8-mean-v1");
    fs::rename(&current, &previous).unwrap();
    assert!(!config.can_auto_index(&home));
    assert!(prefetch_mcp_recall_seeds(&home, Some(&root), &rpc)
        .1
        .is_empty());
    assert!(stdio(&root, &home, &rpc).nodes.is_empty());
    assert_eq!(stdio(&root, &home, &recall("轻轨")).nodes[0].id, "n-002");
    assert!(sync_project_vectors(&root, &home, None, false, None).is_err());
    assert!(!current.exists());
    assert!(!vectors_db_path(&root).exists());
    fs::rename(previous, current).unwrap();
    assert!(config.can_auto_index(&home));
    let stats = sync_project_vectors(&root, &home, None, false, None).unwrap();
    assert_eq!((stats.indexed_nodes, stats.dims), (2, 384));
    assert!(!source_vectors_db_path(&root).exists());

    fs::write(
        root.join(".keystave/plugin-state.json"),
        json!({
            "settings": { SEMANTIC_RECALL_PLUGIN_ID: { "indexLocalSources": true } }
        })
        .to_string(),
    )
    .unwrap();
    assert!(!load_semantic_config(&home, Some(&root)).index_sources);
    let key = root.canonicalize().unwrap().to_string_lossy().into_owned();
    state["settings"][SEMANTIC_RECALL_PLUGIN_ID]["indexSourcesLocalConsent"][key] = json!(true);
    fs::write(&plugins, state.to_string()).unwrap();
    let stats = sync_project_vectors(&root, &home, None, false, None).unwrap();
    assert_eq!(stats.embedded_now, 0);
    assert_eq!(stats.source.unwrap().indexed_chunks, 1);

    let (prefetched, background) = prefetch_mcp_recall_seeds(&home, Some(&root), &rpc);
    let prefetched = prefetched.unwrap();
    assert!(background.is_empty());
    assert_eq!(
        prefetched.seeds_for_root(&root).unwrap()[0].node_id,
        "n-002"
    );
    let mut wb = WorkbenchController::new_with_home(home.clone(), Some(vault), 640, 360).unwrap();
    let http = wb
        .dispatch_builtin_mcp_rpc_with_semantic(rpc.clone(), None, Some(&prefetched), false)
        .unwrap();
    for response in [result(http.rpc_response), stdio(&root, &home, &rpc)] {
        assert_eq!(response.nodes[0].id, "n-002");
        let hit = &response.source_hits[0];
        assert_eq!(hit.rel_path, "sources/timetable.md");
        assert_eq!((hit.line_start, hit.line_end), (1, 1));
    }

    // Disabling must also suppress already indexed data.
    state["enabled_map"][SEMANTIC_RECALL_PLUGIN_ID] = json!(false);
    fs::write(&plugins, state.to_string()).unwrap();
    let disabled = stdio(&root, &home, &rpc);
    assert!(disabled.nodes.is_empty() && disabled.source_hits.is_empty());
    assert!(prefetch_mcp_recall_seeds(&home, Some(&root), &rpc)
        .0
        .is_none());
}

#[test]
fn http_prefetch_repairs_an_inactive_source_only_index_without_inline_downloads() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let active = tmp.path().join("active");
    drop(init_with_e5_recall_sample(&home, &active).unwrap());
    let root = tmp.path().join("notes");
    drop(keystave_core::Vault::init_bare(&root).unwrap());
    let root = root.canonicalize().unwrap();
    let project = register_project_in_home(&home, &root).unwrap();
    let mut rpc = recall(E5_RECALL_QUERY);
    rpc["params"]["arguments"]["project_id"] = json!(project.project_id);
    let prefetch = || prefetch_mcp_recall_seeds(&home, Some(&active), &rpc);
    let refresh = vec![(root.clone(), false)];
    fs::write(root.join("note.md"), "轻轨每晚十一点后停止运行。").unwrap();
    fs::write(
        root.join(".keystave/plugin-state.json"),
        json!({"settings": {SEMANTIC_RECALL_PLUGIN_ID: {
            "indexLocalSources": true, "indexSources": true
        }}})
        .to_string(),
    )
    .unwrap();
    let configure = |provider: &str, auto: bool, external: bool| {
        let key = root.to_string_lossy().into_owned();
        fs::write(
            home.join("plugins.json"),
            json!({
                "enabled_map": {SEMANTIC_RECALL_PLUGIN_ID: true},
                "settings": {SEMANTIC_RECALL_PLUGIN_ID: {
                    "provider": provider, "baseUrl": "http://127.0.0.1:9", "autoIndex": auto,
                    "indexSourcesLocalConsent": {(key.as_str()): true},
                    "indexSourcesConsent": {(key.as_str()): external}
                }}
            })
            .to_string(),
        )
        .unwrap();
    };
    configure("builtin", true, false);
    assert_eq!(prefetch().1, refresh);
    let sync = || sync_project_vectors(&root, &home, None, false, None).unwrap();
    let stats = sync();
    assert_eq!(stats.total_nodes, 0);
    assert_eq!(stats.source.unwrap().indexed_chunks, 1);
    let (results, background) = prefetch();
    assert!(background.is_empty());
    assert_eq!(
        results.unwrap().source_hits_for_root(&root).unwrap().len(),
        1
    );

    // Only authorized, automatic provider changes can queue replacement rows.
    configure("ollama", true, false);
    assert!(prefetch().1.is_empty());
    configure("ollama", false, true);
    assert!(prefetch().1.is_empty());
    configure("ollama", true, true);
    assert_eq!(prefetch().1, refresh);

    // An intact index never grants download permission for a missing model.
    configure("builtin", true, false);
    let models = home.join("models");
    fs::rename(&models, home.join("offline")).unwrap();
    assert!(prefetch().1.is_empty());
    assert!(!models.exists());
    keystave_core::embedding::set_local_model_download_allowed(&home, true).unwrap();
    assert_eq!(prefetch().1, refresh);
    assert!(!models.exists());
    keystave_core::embedding::set_local_model_download_allowed(&home, false).unwrap();
    fs::remove_file(root.join("note.md")).unwrap();
    assert_eq!(sync().source.unwrap().total_chunks, 0);
    assert!(prefetch().1.is_empty());
}
