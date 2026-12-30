//! Upsert guards that protect vault invariants for every caller (MCP, desktop, assistant):
//! what-if branches never reach mainline Markdown, and a rewrite never drops a node's edges.

use std::fs;

use keystave_core::{fixtures, handle_rpc_value, Vault};
use serde_json::{json, Value};
use tempfile::TempDir;

const CASE: &str = ".keystave/cases/2025-w-partnership.md";

fn fresh_vault() -> (TempDir, Vault) {
    let tmp = TempDir::new().expect("tempdir");
    let vault = fixtures::init_with_w_partnership_sample(tmp.path()).expect("init");
    // Exercise the write guards after permission has been granted.
    Vault::write_mcp_permission_to_root(tmp.path(), "allow_writes").unwrap();
    (tmp, vault)
}

fn rpc(vault: &mut Vault, method: &str, mut params: Value) -> Value {
    params["_meta"] = json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {}
    });
    let request = json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": params });
    serde_json::to_value(handle_rpc_value(vault, &request, "mcp:test")).expect("json")
}

fn upsert_args(branch: &str) -> Value {
    json!({
        "case_id": "2025-w-partnership",
        "branch_id": branch,
        "nodes": [{ "id": "n-950", "kind": "note", "content": "外部补充", "supports": ["d-401"] }]
    })
}

#[test]
fn a_what_if_upsert_stays_in_the_sandbox() {
    let (tmp, mut vault) = fresh_vault();
    rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_branch_what_if", "arguments": { "branch_id": "what-if/keep-talking", "pivot_node_id": "d-401", "case_id": "2025-w-partnership", "title": "继续谈" } }),
    );
    let before = fs::read_to_string(tmp.path().join(CASE)).unwrap();
    let result = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_upsert", "arguments": upsert_args("what-if/keep-talking") }),
    );
    assert_eq!(result["result"]["isError"], false, "{result}");
    assert_eq!(
        result["result"]["structuredContent"]["file_path"],
        "what-if/keep-talking"
    );
    assert_eq!(
        fs::read_to_string(tmp.path().join(CASE)).unwrap(),
        before,
        "mainline Markdown untouched"
    );
}

#[test]
fn rewriting_a_node_without_its_edges_is_refused() {
    let (_tmp, mut vault) = fresh_vault();
    let first = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_upsert", "arguments": upsert_args("main") }),
    );
    assert_eq!(first["result"]["isError"], false, "{first}");
    let bare = json!({ "case_id": "2025-w-partnership", "nodes": [{ "id": "n-950", "kind": "note", "content": "改写" }] });
    let refused = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_upsert", "arguments": bare }),
    );
    assert_eq!(refused["result"]["isError"], true);
    let mut replacement = bare;
    replacement["allow_replace_edges"] = json!(true);
    let untrusted = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_upsert", "arguments": replacement }),
    );
    assert_eq!(untrusted["result"]["isError"], true, "{untrusted}");
    assert!(refused["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("already exists with 1 edge"));
}

#[test]
fn removing_any_relation_or_single_target_requires_explicit_replacement() {
    for branch in ["main", "what-if/guard"] {
        let (tmp, mut vault) = fresh_vault();
        let request = |node: Value| {
            json!({
                "case_id":"2025-w-partnership", "branch_id": branch, "nodes": [node]
            })
        };
        let mut full = json!({
            "id":"safe", "kind":"fact", "content":"initial",
            "causes":["#d-401", "#extra"], "supports":["#d-401"], "links":["#d-401"],
            "depends_on":["#d-401"], "falsifies":["#a"], "supersedes":["#b"]
        });
        let call = |vault: &mut Vault, node| {
            rpc(
                vault,
                "tools/call",
                json!({"name":"keystave_upsert", "arguments":request(node)}),
            )
        };
        let created = call(&mut vault, full.clone());
        assert_eq!(created["result"]["isError"], false, "{created}");
        let path = tmp.path().join(if branch == "main" {
            CASE
        } else {
            ".keystave/what-if/guard.md"
        });
        let before = fs::read(&path).unwrap();
        for key in [
            "causes",
            "supports",
            "links",
            "depends_on",
            "falsifies",
            "supersedes",
        ] {
            let mut incomplete = full.clone();
            incomplete[key] = if key == "causes" {
                json!(["d-401"])
            } else {
                json!([])
            };
            let refused = call(&mut vault, incomplete);
            assert_eq!(
                refused["result"]["isError"], true,
                "{branch} {key}: {refused}"
            );
            assert_eq!(fs::read(&path).unwrap(), before);
        }
        full["causes"] = json!(["extra", "d-401"]);
        full["content"] = json!("reworded");
        let accepted = call(&mut vault, full.clone());
        assert_eq!(accepted["result"]["isError"], false, "{accepted}");
        let restored = fs::read(&path).unwrap();

        full["causes"] = json!([]);
        let mut replace: keystave_core::UpsertCaseRequest =
            serde_json::from_value(request(full)).unwrap();
        replace.allow_replace_edges = true;
        let changed = vault.upsert(&replace, "test").unwrap();
        assert!(!fs::read_to_string(&path)
            .unwrap()
            .contains("<- causes: #extra"));
        vault.undo_mutation(Some(&changed.mutation_id)).unwrap();
        assert_eq!(fs::read(&path).unwrap(), restored);
    }
}

#[test]
fn a_multi_step_update_has_one_byte_exact_undo_record() {
    let (tmp, mut vault) = fresh_vault();
    let mut request: keystave_core::UpsertCaseRequest = serde_json::from_value(json!({
        "case_id":"2025-w-partnership", "branch_id":"what-if/batch",
        "nodes":[
            {"id":"first","kind":"note","content":"one"},
            {"id":"second","kind":"note","content":"two","supports":["first"]}
        ]
    }))
    .unwrap();
    let created = vault.upsert(&request, "test").unwrap();
    let path = tmp.path().join(".keystave/what-if/batch.md");
    let before = fs::read(&path).unwrap();
    request.nodes[0].content = "first edit".into();
    request.nodes[1].content = "second edit".into();
    let changed = vault.upsert(&request, "test").unwrap();
    assert_ne!(fs::read(&path).unwrap(), before);
    assert_eq!(vault.undo().unwrap().mutation_id, changed.mutation_id);
    assert_eq!(fs::read(&path).unwrap(), before);
    assert_eq!(vault.undo().unwrap().mutation_id, created.mutation_id);
    assert!(!path.exists());
}

#[test]
fn step_changes_preserve_branch_prose_and_only_remove_structured_rows() {
    use keystave_core::UpsertNodeInput;
    let (tmp, mut vault) = fresh_vault();
    let path = tmp.path().join(".keystave/what-if/prose.md");
    let header = "---\ntitle: 'Hand written'\nbranch: what-if/prose\ncase_id: 2025-w-partnership\n---\n\nIntro\n";
    let note = "  - a handwritten list item\nDo not remove this paragraph.\n";
    let old = format!("{header}- [note] #step original\n  - -> links: #outside\n\n  - @source: sources/log.md#L3\n{note}");
    fs::write(&path, &old).unwrap();
    vault.sync_all().unwrap();
    let step = |id: &str, content: &str| UpsertNodeInput {
        kind: "note".into(),
        id: id.into(),
        content: content.into(),
        ..Default::default()
    };
    vault
        .upsert_what_if_node("prose", None, step("step", "after"))
        .unwrap();
    let changed = fs::read_to_string(&path).unwrap();
    assert_eq!(changed, old.replace("original", "after"));
    let mut extra = step("added", "another");
    extra.causes.push("step".into());
    vault.upsert_what_if_node("prose", None, extra).unwrap();
    let added = fs::read_to_string(&path).unwrap();
    assert!(added.starts_with(&changed));
    assert!(added.contains("  - <- causes: #step"));
    assert!(vault.delete_what_if_node("prose", "step").unwrap());
    let deleted = fs::read_to_string(&path).unwrap();
    assert!(deleted.starts_with(header) && deleted.contains(note) && deleted.contains("#added"));
    assert!(!deleted.contains("#step") && !deleted.contains("@source"));
    vault.rebuild().unwrap();
    for expected in [added, changed, old] {
        vault.undo().unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), expected);
    }
}
