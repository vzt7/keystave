//! Real stdio writer with an already-open desktop reader of the same SQLite WAL.
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use keystave_core::Vault;
use keystave_renderer::WorkbenchController;
use serde_json::{json, Value};
use tempfile::TempDir;

fn mcp(root: &Path, home: &Path, name: &str, arguments: Value) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_keystave"))
        .env("KEYSTAVE_HOME", home)
        .args(["mcp", "--vault"])
        .arg(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let request = json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": name, "arguments": arguments, "_meta": {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": {"name":"test", "version":"1"},
            "io.modelcontextprotocol/clientCapabilities": {}
        }}
    });
    writeln!(child.stdin.take().unwrap(), "{request}").unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    let reply: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert!(
        reply.get("result").is_some() && reply["result"]["isError"] != true,
        "{reply}"
    );
}

#[test]
fn a_watcher_batch_after_an_independent_mcp_commit_refreshes_exactly_once() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("vault");
    let home = tmp.path().join("home");
    let vault = Vault::init_bare(&root).unwrap();
    Vault::write_mcp_permission_to_ks_dir(&home, "allow_writes").unwrap();
    let mut wb = WorkbenchController::new_with_home(home.clone(), Some(vault), 640, 360).unwrap();
    let open = wb.snapshot_state().unwrap().active_file_path;
    let before = wb.revisions();
    let path = root.join(".keystave/cases/outside.md");
    mcp(
        &root,
        &home,
        "keystave_upsert",
        json!({
            "case_id":"outside", "nodes":[{"id":"shared", "kind":"fact", "content":"visible in both processes"}]
        }),
    );
    assert_eq!(
        wb.vault.as_ref().unwrap().overview().unwrap().active_nodes,
        1
    );
    assert!(wb
        .sync_external_changes(std::slice::from_ref(&path))
        .unwrap());
    let after = wb.revisions();
    assert!(
        after.scene > before.scene
            && after.files > before.files
            && after.mutations > before.mutations
    );
    let snap = wb.snapshot_state_delta(Some(before)).unwrap();
    assert_eq!(snap["scene"]["nodes"][0]["node_id"], "shared");
    assert_eq!(snap["active_file_path"], open);
    assert!(snap["vault_files"]
        .as_array()
        .unwrap()
        .iter()
        .any(|file| file["rel_path"] == "cases/outside.md"));
    assert!(!wb.sync_external_changes(&[path]).unwrap());
    assert_eq!(wb.snapshot_revisions().unwrap(), after);

    // Even without a delivered OS event, an independent branch-only commit is visible to polling.
    mcp(
        &root,
        &home,
        "keystave_branch_what_if",
        json!({
            "case_id":"outside", "branch_id":"what-if/alternative", "pivot_node_id":"shared", "title":"Alternative",
            "nodes":[{"id":"proposal", "kind":"decision", "content":"branch only"}]
        }),
    );
    let branch_rev = wb.snapshot_revisions().unwrap();
    assert!(branch_rev.scene > after.scene && branch_rev.files > after.files);
    assert!(wb
        .current_scene
        .nodes
        .iter()
        .any(|node| node.node_id == "proposal" && node.branch_id == "what-if/alternative"));
    mcp(&root, &home, "keystave_overview", json!({}));
    assert_eq!(wb.snapshot_revisions().unwrap(), branch_rev);
}
