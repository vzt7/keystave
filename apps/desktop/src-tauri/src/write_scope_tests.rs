use super::{ipc_contract_tests::scoped, TauriHostBridge};
use serde_json::{json, Value};
use std::{fs, path::Path};
use tempfile::TempDir;

fn snapshot(bridge: &TauriHostBridge) -> Value {
    bridge
        .dispatch_ipc_command("snapshot_state", json!({}))
        .unwrap()
}

fn origin(snapshot: &Value) -> Value {
    json!({
        "project_id": snapshot["active_project_id"],
        "project_root": snapshot["active_project_root"],
        "branch_id": snapshot["active_branch_id"]
    })
}

fn mcp_upsert() -> Value {
    json!({
        "jsonrpc":"2.0","id":2,"method":"tools/call",
        "params":{"name":"keystave_upsert","arguments":{
            "case_id":"same","nodes":[{"id":"inserted","node_type":"note","content":"new"}]
        }}
    })
}

// Identical ids make the other project's nodes and branch valid write targets.
fn seed(bridge: &TauriHostBridge, label: &str) -> Value {
    let send = |cmd: &str, args| bridge.dispatch_ipc_command(cmd, args).unwrap();
    let main = origin(&snapshot(bridge));
    send(
        "upsert_structured_node",
        json!({
            "_origin": main, "case_id":"same", "branch_id":"main", "create_only":true,
            "node":{"id":"shared","kind":"fact","content":label}
        }),
    );
    let fork = send(
        "create_what_if_branch",
        json!({
            "_origin": main, "expected_project_id":main["project_id"], "expected_branch_id":"main",
            "case_id":"same", "pivot_node_id":"shared", "branch_slug":"shared"
        }),
    );
    let branch = origin(&fork["snapshot"]);
    assert_eq!(branch["branch_id"], "what-if/shared");
    send(
        "upsert_what_if_node",
        json!({
            "_origin":branch, "branch_id":"what-if/shared", "case_id":"same",
            "node_id":"step", "kind":"decision", "content":format!("step-{label}")
        }),
    );
    send("set_active_branch", json!({"branch_id":"main"}));
    let current = snapshot(bridge);
    assert_eq!(origin(&current), main);
    current
}

fn files(root: &Path) -> [Vec<u8>; 2] {
    ["cases/same.md", "what-if/shared.md"]
        .map(|path| fs::read(root.join(".keystave").join(path)).unwrap())
}

fn assert_rejected(bridge: &TauriHostBridge, command: &str, args: Value) {
    let Err(error) = bridge.dispatch_ipc_command(command, args) else {
        panic!("{command} accepted an invalid write origin");
    };
    let message = error.to_string();
    assert!(
        message.contains("project or branch")
            || message.contains("another project")
            || message.contains("origin"),
        "{command} failed outside the scope guard: {message}"
    );
}

#[test]
fn stale_node_and_branch_writes_cannot_follow_an_mcp_project_switch() {
    let tmp = TempDir::new().unwrap();
    let a = tmp.path().join("a");
    let b = tmp.path().join("b");
    for root in [&a, &b] {
        fs::create_dir_all(root).unwrap();
        fs::write(root.join("same.md"), "source").unwrap();
    }
    let external = tmp.path().join("import.md");
    fs::write(&external, "import").unwrap();
    // MCP resolves the registry using the vault's home.
    let bridge = TauriHostBridge::open_or_init(&a, 640, 360).unwrap();
    let send = |cmd: &str, args| bridge.dispatch_ipc_command(cmd, args).unwrap();
    let first = seed(&bridge, "A");
    send("open_or_init_project_directory", json!({"path":b}));
    let other = seed(&bridge, "B");
    let switch_back = || {
        send(
            "switch_project",
            json!({"project_id":first["active_project_id"]}),
        )
    };
    let original = switch_back();
    let (files_a, files_b) = (files(&a), files(&b));
    send(
        "dispatch_builtin_mcp_rpc",
        json!({"rpc":{
            "jsonrpc":"2.0","id":1,"method":"tools/call",
            "params":{"name":"keystave_overview","arguments":{"project_id":other["active_project_id"]}}
        }}),
    );
    let before = snapshot(&bridge);
    assert_eq!(origin(&before), origin(&other));
    assert_ne!(original["active_project_id"], before["active_project_id"]);
    assert_eq!(original["active_branch_id"], before["active_branch_id"]);

    let node = json!({"case_id":"same","node_id":"shared","branch_id":"main"});
    for (command, mut args) in [
        (
            "upsert_structured_node",
            json!({
                "case_id":"same","branch_id":"main","create_only":false,
                "node":{"id":"shared","kind":"fact","content":"stale edit"}
            }),
        ),
        ("delete_structured_node", node.clone()),
        ("promote_node_to_principle", node.clone()),
        ("revalidate_stale_node", node),
        (
            "invalidate_node",
            json!({"case_id":"same","target_node_id":"shared"}),
        ),
        ("undo_last_mutation", json!({})),
        (
            "submit_cmd_k_dump",
            json!({"case_id":"same","raw_text":"new"}),
        ),
        ("distill_principle", json!({"content":"stale principle"})),
        (
            "create_what_if_branch",
            json!({"case_id":"same","branch_slug":"new"}),
        ),
        (
            "upsert_what_if_nodes",
            json!({"branch_id":"what-if/shared","generation_id":"old","nodes":[{"id":"","kind":"fact","content":"new"}]}),
        ),
        (
            "upsert_what_if_node",
            json!({"branch_id":"what-if/shared","kind":"fact","content":"new"}),
        ),
        (
            "upsert_what_if_node",
            json!({
                "branch_id":"what-if/shared","node_id":"step","require_existing":true,
                "kind":"decision","content":"stale edit"
            }),
        ),
        (
            "delete_what_if_node",
            json!({"branch_id":"what-if/shared","node_id":"step"}),
        ),
        (
            "update_what_if_branch_meta",
            json!({"branch_slug":"shared","title":"stale title"}),
        ),
        (
            "clone_what_if_branch",
            json!({"source_branch_id":"what-if/shared","branch_slug":"copy"}),
        ),
        (
            "promote_what_if_branch",
            json!({"branch_id":"what-if/shared","case_id":"same"}),
        ),
        ("discard_what_if_branch", json!({"branch_slug":"shared"})),
        (
            "create_source_directory",
            json!({"rel_dir":"sources/archive"}),
        ),
        (
            "move_source_entry",
            json!({"from_rel":"sources/same.md","to_rel":"sources/moved.md"}),
        ),
        (
            "import_external_paths_to_source_dir",
            json!({"external_paths":[external]}),
        ),
        ("rebuild_active_vault_index", json!({})),
        ("set_active_project_mode", json!({"mode":"decision_os"})),
        ("apply_mode_to_project", json!({"mode_id":"decision_os"})),
        (
            "classify_unclassified_kind",
            json!({"kind":"idea","target_class":"fact"}),
        ),
    ] {
        assert_rejected(&bridge, command, args.clone());
        args["_origin"] = origin(&original);
        args["_known_revisions"] = original["revisions"].clone();
        assert_rejected(&bridge, command, args);
    }
    // The caller cannot use a current origin to route a write back to A.
    for switch in [true, false] {
        let mut rpc = mcp_upsert();
        rpc["params"]["arguments"]["project_id"] = original["active_project_id"].clone();
        rpc["params"]["arguments"]["switch_project"] = json!(switch);
        assert_rejected(
            &bridge,
            "dispatch_builtin_mcp_rpc",
            json!({
                "_origin":origin(&before),"rpc":rpc
            }),
        );
    }
    let after = snapshot(&bridge);
    assert_eq!(origin(&after), origin(&before));
    assert_eq!(after["revisions"], before["revisions"]);
    assert_eq!(
        after["overview"]["recent_mutations"],
        before["overview"]["recent_mutations"]
    );
    assert_eq!(
        switch_back()["overview"]["recent_mutations"],
        original["overview"]["recent_mutations"]
    );
    assert_eq!(files(&a), files_a);
    assert_eq!(files(&b), files_b);
    for root in [&a, &b] {
        assert_eq!(fs::read_to_string(root.join("same.md")).unwrap(), "source");
        for path in [
            "moved.md",
            "archive",
            "import.md",
            ".keystave/what-if/new.md",
            ".keystave/what-if/copy.md",
        ] {
            assert!(!root.join(path).exists(), "unexpected {path}");
        }
    }
}

#[test]
fn mcp_write_requires_a_compatible_project_pin() {
    let tmp = TempDir::new().unwrap();
    let a = tmp.path().join("a");
    let b = tmp.path().join("b");
    let bridge = TauriHostBridge::open_or_init(&a, 640, 360).unwrap();
    let send = |cmd: &str, args| bridge.dispatch_ipc_command(cmd, args).unwrap();
    send("set_mcp_permission", json!({"level":"allow_writes"}));
    let first = snapshot(&bridge);
    let other = send("open_or_init_project_directory", json!({"path":b}));
    send(
        "set_mcp_project_scope",
        json!({"scope":other["active_project_id"]}),
    );
    send(
        "switch_project",
        json!({"project_id":first["active_project_id"]}),
    );
    let command = "dispatch_builtin_mcp_rpc";
    let mut rpc = mcp_upsert();
    rpc["params"]["arguments"]["project_id"] = first["active_project_id"].clone();
    let args = json!({"_origin":origin(&first), "rpc":rpc});
    assert_rejected(&bridge, command, args.clone());
    assert_eq!(origin(&snapshot(&bridge)), origin(&first));
    assert!(!a.join(".keystave/cases/same.md").exists());

    send("set_mcp_project_scope", json!({"scope":"all"}));
    let reply = send(command, args);
    assert_eq!(reply["rpc_response"]["result"]["isError"], false);
    assert!(fs::read_to_string(a.join(".keystave/cases/same.md"))
        .unwrap()
        .contains("#inserted"));
    assert!(!b.join(".keystave/cases/same.md").exists());

    // The external transport retains its own explicit, non-switching project routing.
    let mut external = mcp_upsert();
    external["params"]["arguments"]["project_id"] = other["active_project_id"].clone();
    external["params"]["arguments"]["switch_project"] = json!(false);
    external["params"]["arguments"]["nodes"][0]["content"] = json!("only in b");
    let reply = bridge.dispatch_http_mcp_rpc(external).unwrap();
    assert_eq!(reply["rpc_response"]["result"]["isError"], false);
    assert_eq!(origin(&snapshot(&bridge)), origin(&first));
    let contains_external = |root: &Path| {
        fs::read_to_string(root.join(".keystave/cases/same.md"))
            .unwrap()
            .contains("only in b")
    };
    assert!(!contains_external(&a));
    assert!(contains_external(&b));
}

#[test]
fn promotion_requires_the_complete_active_origin_independently_of_its_target() {
    let tmp = TempDir::new().unwrap();
    let bridge = TauriHostBridge::open_or_init(tmp.path(), 640, 360).unwrap();
    let before = seed(&bridge, "original");
    let main = origin(&before);
    let contents = files(tmp.path());
    let command = "promote_what_if_branch";
    let mut args = json!({"case_id":"same","branch_id":"what-if/shared"});
    assert_rejected(&bridge, command, args.clone());
    args["_origin"] = json!([main["project_id"], main["project_root"], main["branch_id"]]);
    assert_rejected(&bridge, command, args.clone());
    for (field, wrong) in [
        ("project_id", "other"),
        ("project_root", "/other"),
        // This was the active branch before returning to main, and is still the target.
        ("branch_id", "what-if/shared"),
    ] {
        args["_origin"] = main.clone();
        args["_origin"].as_object_mut().unwrap().remove(field);
        assert_rejected(&bridge, command, args.clone());
        for invalid in [json!(""), json!(false), json!(wrong)] {
            args["_origin"][field] = invalid;
            assert_rejected(&bridge, command, args.clone());
        }
    }
    let after = snapshot(&bridge);
    assert_eq!(after["revisions"], before["revisions"]);
    assert_eq!(
        after["overview"]["recent_mutations"],
        before["overview"]["recent_mutations"]
    );
    assert_eq!(files(tmp.path()), contents);

    args["_origin"] = main;
    bridge.dispatch_ipc_command(command, args).unwrap();
    let metadata = tmp.path().join(".keystave");
    assert!(fs::read_to_string(metadata.join("cases/same.md"))
        .unwrap()
        .contains("step-original"));
    assert!(!metadata.join("what-if/shared.md").exists());
}

#[test]
fn explicit_bindings_and_write_origin_must_both_match() {
    let tmp = TempDir::new().unwrap();
    let bridge = TauriHostBridge::open_or_init(tmp.path(), 640, 360).unwrap();
    let current = snapshot(&bridge);
    let scope = origin(&current);
    let mut stale = scope.clone();
    stale["branch_id"] = json!("what-if/previous");
    for (command, args) in [
        ("clear_mutation_log", json!({})),
        ("create_source_file", json!({"source_id":"memo"})),
        ("create_markdown_file", json!({"case_id":"new"})),
        (
            "save_markdown_file",
            json!({"rel_path":"sources/memo.md","expected_content":"","content":"new"}),
        ),
        ("trash_vault_entry", json!({"rel_path":"sources/memo.md"})),
        (
            "extract_from_source_to_case",
            json!({"source_path":"sources/memo.md","case_id":"new"}),
        ),
    ] {
        let mut bound = scoped(&current, args);
        assert_rejected(&bridge, command, bound.clone());
        bound["_origin"] = stale.clone();
        assert_rejected(&bridge, command, bound);
    }
    for (write_origin, binding) in [(&scope, &stale), (&stale, &scope)] {
        assert_rejected(
            &bridge,
            "create_what_if_branch",
            json!({
                "_origin":write_origin, "expected_project_id":binding["project_id"],
                "expected_branch_id":binding["branch_id"], "branch_slug":"new"
            }),
        );
    }
    assert!(!tmp.path().join("memo.md").exists());
    assert!(!tmp.path().join(".keystave/cases/new.md").exists());
    assert!(!tmp.path().join(".keystave/what-if/new.md").exists());
}

#[test]
fn tool_and_settings_writes_check_origin_even_when_other_bindings_are_current() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("project");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("same.md"), "source").unwrap();
    let bridge =
        TauriHostBridge::open_workspace(tmp.path().join("home"), Some(&root), 640, 360).unwrap();
    let send = |cmd: &str, args| bridge.dispatch_ipc_command(cmd, args).unwrap();
    let before = snapshot(&bridge);
    let mut stale = origin(&before);
    stale["branch_id"] = json!("what-if/old");
    let agent = |tool: &str, arguments: Value| {
        json!({
            "tool":tool, "arguments":arguments, "project_id":before["active_project_id"],
            "project_root":before["active_project_root"]
        })
    };
    let mcp = "dispatch_builtin_mcp_rpc";
    let rpc = mcp_upsert();
    let mut null_wrapper = rpc.clone();
    null_wrapper["rpc"] = Value::Null;
    for (command, mut args) in [
        (
            "agent_tool_call",
            agent(
                "keystave_edit_document",
                json!({"path":"sources/same.md","old_text":"source","new_text":"edit"}),
            ),
        ),
        (
            "agent_tool_call",
            agent("keystave_upsert", rpc["params"]["arguments"].clone()),
        ),
        (
            "agent_tool_call",
            agent(
                "keystave_invalidate",
                json!({"case_id":"same","target_node_id":"shared"}),
            ),
        ),
        (mcp, rpc.clone()),
        (mcp, null_wrapper),
        // The untrusted webview cannot opt into the HTTP server's dispatch path.
        (mcp, json!({"agent_name":"mcp:http-client","rpc":rpc})),
        (
            "configure_byok_provider",
            json!({"scope":"project","model":"unwanted"}),
        ),
        ("semantic_recall_sync", json!({"wait":true})),
        ("semantic_recall_set_api_key", json!({"api_key":""})),
        ("delete_canvas_theme", json!({"theme_id":"custom"})),
        (
            "rename_canvas_theme",
            json!({"theme_id":"custom","new_id":"renamed"}),
        ),
    ] {
        assert_rejected(&bridge, command, args.clone());
        args["_origin"] = stale.clone();
        assert_rejected(&bridge, command, args);
    }
    // Serde can also deserialize structs from positional arrays. The scope
    // classifier and the payload decoder must agree on the object wire format.
    assert!(bridge
        .dispatch_ipc_command(
            "configure_byok_provider",
            json!(["project", null, null, null, null, null, null, null, null]),
        )
        .is_err());
    assert_eq!(snapshot(&bridge)["revisions"], before["revisions"]);
    assert_eq!(fs::read_to_string(root.join("same.md")).unwrap(), "source");
    assert!(!root.join(".keystave/cases/same.md").exists());

    // Read paths and host-wide settings remain available without a write origin.
    send(
        "agent_tool_call",
        agent("keystave_read_document", json!({"path":"sources/same.md"})),
    );
    send("semantic_recall_status", json!({}));
    send(
        "configure_byok_provider",
        json!({"scope":"global","model":"local"}),
    );
}

#[test]
fn semantic_writes_require_an_explicit_empty_binding_without_a_project() {
    let tmp = TempDir::new().unwrap();
    let bridge = TauriHostBridge::open_workspace(tmp.path().join("home"), None, 640, 360).unwrap();
    let empty = origin(&snapshot(&bridge));
    assert_eq!(empty["project_id"], "");
    assert_eq!(empty["project_root"], "");
    // An empty workspace binding cannot authorize a project operation.
    assert_rejected(
        &bridge,
        "semantic_recall_sync",
        json!({"_origin":empty,"wait":true}),
    );
    let command = "semantic_recall_set_api_key";
    let mut args = json!({"api_key":""});
    assert_rejected(&bridge, command, args.clone());
    for field in ["project_id", "project_root", "branch_id"] {
        args["_origin"] = empty.clone();
        args["_origin"][field] = json!("stale");
        assert_rejected(&bridge, command, args.clone());
    }
    args["_origin"] = empty;
    let cleared = bridge.dispatch_ipc_command(command, args).unwrap();
    assert_eq!(cleared["result"]["has_embedding_api_key"], false);
}
