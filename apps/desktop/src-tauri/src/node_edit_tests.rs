//! Edit through the actual inspector and step IPC payloads, then check Markdown,
//! projected state, replay and the history entry independently of the UI.
use super::TauriHostBridge;
use keystave_core::{parse_case_markdown, parse_what_if_markdown, AstNode, Vault};
use serde_json::json;
use std::fs;
use tempfile::TempDir;

const MAIN: &str = ".keystave/cases/edit.md";
const DELTA: &str = ".keystave/what-if/alt.md";
const BRANCH: &str = "what-if/alt";
const BLOCK: &str = "- [fact] #root @2026-08-05T08:57:00Z @Alice @[Team Blue] (folded, settled, recorded @2026-08-06) initial
  - <- causes: #base, #hidden
  - <- supports: #base
  - <- depends_on: #base
  - -> links: #hidden
  - ! falsifies: #other
  - ! supersedes: #former
  - @source: sources/log.md#L3
  - ordinary note
- [fact] #stale-child child
  - <- causes: #root
- [fact] #reviewed reviewed
  - <- supports: #root
";

fn project(branch: bool) -> (TempDir, TauriHostBridge) {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let mut main = "---\ncase_id: edit\ntitle: Edit\n---\n- [fact] #base Base\n- [fact] #hidden (folded) Hidden\n".to_string();
    if branch {
        fs::write(tmp.path().join(DELTA), format!(
            "---\nbranch: what-if/alt\nparent: main\ncase_id: edit\npivot: base\ntitle: Alt\n---\n{BLOCK}"
        )).unwrap();
    } else {
        main.push_str(BLOCK);
    }
    fs::write(tmp.path().join(MAIN), main).unwrap();
    vault.sync_all().unwrap();
    drop(vault);
    let bridge = TauriHostBridge::open_or_init(tmp.path(), 640, 360).unwrap();
    (tmp, bridge)
}

fn read_nodes(md: &str, sandbox: bool) -> Vec<AstNode> {
    if sandbox {
        parse_what_if_markdown(md).unwrap().nodes
    } else {
        parse_case_markdown(md).unwrap().nodes
    }
}

#[test]
fn text_edits_preserve_lifecycle_and_metadata_through_rebuild_and_undo() {
    for sandbox in [false, true] {
        let (tmp, bridge) = project(sandbox);
        let branch = if sandbox { BRANCH } else { "main" };
        let file = tmp.path().join(if sandbox { DELTA } else { MAIN });
        let before = fs::read_to_string(&file).unwrap();
        let main = fs::read(tmp.path().join(MAIN)).unwrap();
        let send = |command, args| bridge.dispatch_current(command, args).unwrap();
        send(
            "invalidate_node",
            json!({
                "case_id":"edit", "branch_id":branch, "target_node_id":"root",
                "invalidated_at":"2026-09-30"
            }),
        );
        let invalidated = fs::read_to_string(&file).unwrap();
        send(
            "revalidate_stale_node",
            json!({
                "case_id":"edit", "branch_id":branch, "node_id":"reviewed",
                "revalidated_at":"2026-10-01"
            }),
        );
        let reviewed = fs::read_to_string(&file).unwrap();
        assert!(reviewed.contains("revalidated @2026-10-01"));
        let mut changes = Vec::new();
        for id in ["root", "stale-child", "reviewed"] {
            let prior = fs::read_to_string(&file).unwrap();
            let changed = if sandbox {
                let mut payload = json!({
                    "branch_id":branch, "node_id":id, "content":"changed", "require_existing":true
                });
                if id == "root" {
                    payload["target_node_id"] = json!("#base");
                    payload["relation"] = json!("causes");
                }
                send("upsert_what_if_node", payload)
            } else {
                send(
                    "upsert_structured_node",
                    json!({
                        "case_id":"edit", "branch_id":branch, "create_only":false,
                        "node":{"id":id,"kind":"fact","content":"changed"}
                    }),
                )
            };
            let mut expected = read_nodes(&prior, sandbox);
            expected.iter_mut().find(|n| n.id == id).unwrap().content = "changed".into();
            let actual = read_nodes(&fs::read_to_string(&file).unwrap(), sandbox);
            assert_eq!(actual, expected);
            assert!(fs::read_to_string(&file)
                .unwrap()
                .contains("  - ordinary note\n"));
            if sandbox {
                let root = changed["snapshot"]["scene"]["nodes"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|n| n["branch_id"] == branch && n["node_id"] == "root")
                    .unwrap();
                assert_eq!(root["is_folded"], true);
                assert_eq!(root["entities"], json!(["Alice", "Team Blue"]));
                assert_eq!(root["sources"], json!(["sources/log.md#L3"]));
                assert_eq!(fs::read(tmp.path().join(MAIN)).unwrap(), main);
            }
            changes.push(prior);
        }
        let mut vault = Vault::open(tmp.path()).unwrap();
        for rebuild in [false, true] {
            if rebuild {
                vault.rebuild().unwrap();
            }
            for (id, status, invalidated_at, revalidated_at) in [
                ("root", "falsified", Some("2026-09-30"), None),
                ("stale-child", "stale", None, None),
                ("reviewed", "active", None, Some("2026-10-01")),
            ] {
                let state: (String, Option<String>, Option<String>) = vault.db().connection().query_row(
                    "SELECT status, invalidated_at, revalidated_at FROM nodes WHERE branch_id=?1 AND id=?2",
                    [branch, id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                ).unwrap();
                assert_eq!(
                    state,
                    (
                        status.into(),
                        invalidated_at.map(String::from),
                        revalidated_at.map(String::from)
                    )
                );
            }
        }
        for expected in changes.into_iter().rev().chain([invalidated, before]) {
            vault.undo().unwrap();
            assert_eq!(fs::read_to_string(&file).unwrap(), expected);
        }
    }
}

#[test]
fn editing_one_step_edge_twice_keeps_the_other_edges_and_allows_explicit_clears() {
    let (tmp, bridge) = project(true);
    let file = tmp.path().join(DELTA);
    let change = |from, to| {
        bridge.dispatch_current(
            "upsert_what_if_node",
            json!({
                "branch_id": BRANCH, "node_id": "root", "require_existing": true,
                "content": "revised", "previous_target_node_id": "#base",
                "previous_relation": from, "target_node_id": "#base", "relation": to,
                "entities": [], "event_time": "", "sources": []
            }),
        )
    };
    let before = fs::read(&file).unwrap();
    change("causes", "links").unwrap();
    let first = fs::read(&file).unwrap();
    assert!(
        change("causes", "falsifies").is_err(),
        "refuse a stale edge edit"
    );
    assert_eq!(fs::read(&file).unwrap(), first);
    change("links", "causes").unwrap();
    let root = read_nodes(&fs::read_to_string(&file).unwrap(), true)[0].to_upsert_node_input();
    assert_eq!(root.causes, ["#hidden", "#base"]);
    assert_eq!(root.links, ["#hidden"]);
    assert_eq!(root.supports, ["#base"]);
    assert_eq!(root.depends_on, ["#base"]);
    assert_eq!(root.falsifies, ["#other"]);
    assert_eq!(root.supersedes, ["#former"]);
    assert!(root.entities.is_empty() && root.sources.is_empty() && root.event_time.is_none());
    let mut vault = Vault::open(tmp.path()).unwrap();
    for expected in [first, before] {
        vault.undo().unwrap();
        assert_eq!(fs::read(&file).unwrap(), expected);
    }
}

#[test]
fn inspector_clears_only_selected_fields_and_keeps_edges_to_hidden_nodes() {
    for sandbox in [false, true] {
        let (tmp, bridge) = project(sandbox);
        let file = tmp.path().join(if sandbox { DELTA } else { MAIN });
        let branch = if sandbox { BRANCH } else { "main" };
        let before = fs::read(&file).unwrap();
        bridge
            .dispatch_current(
                "upsert_structured_node",
                json!({
                    "case_id": "edit", "branch_id": branch, "create_only": false,
                    "remove_edges": ["causes:base", "supports:#base"],
                    "node": {
                        "id": "root", "kind": "fact", "content": "updated",
                        "is_folded": false, "event_time": null, "entities": [], "sources": [],
                        "links": ["#base"], "invalidated_at": "2026-07-12"
                    }
                }),
            )
            .unwrap();
        let nodes = read_nodes(&fs::read_to_string(&file).unwrap(), sandbox);
        let root = nodes
            .iter()
            .find(|n| n.id == "root")
            .unwrap()
            .to_upsert_node_input();
        assert_eq!(root.causes, ["#hidden"]);
        assert_eq!(root.links, ["#hidden", "#base"]);
        assert!(root.supports.is_empty() && root.entities.is_empty() && root.sources.is_empty());
        assert_eq!(root.is_folded, Some(false));
        assert_eq!(root.event_time, None);
        assert_eq!(root.invalidated_at, None);
        Vault::open(tmp.path()).unwrap().undo().unwrap();
        assert_eq!(fs::read(&file).unwrap(), before);
    }
}

#[test]
fn default_empty_relation_arrays_never_authorize_removing_existing_edges() {
    for sandbox in [false, true] {
        let (tmp, bridge) = project(sandbox);
        let file = tmp.path().join(if sandbox { DELTA } else { MAIN });
        let branch = if sandbox { BRANCH } else { "main" };
        let previous = read_nodes(&fs::read_to_string(&file).unwrap(), sandbox);
        bridge
            .dispatch_current(
                "upsert_structured_node",
                json!({
                    "case_id": "edit", "branch_id": branch,
                    "node": {
                        "id": "root", "kind": "fact", "content": "reworded",
                        "causes": [], "supports": [], "depends_on": [],
                        "links": [], "falsifies": [], "supersedes": []
                    }
                }),
            )
            .unwrap();
        let current = read_nodes(&fs::read_to_string(&file).unwrap(), sandbox);
        let edges = |nodes: &[AstNode]| {
            nodes
                .iter()
                .find(|n| n.id == "root")
                .unwrap()
                .edge_groups
                .clone()
        };
        assert_eq!(edges(&current), edges(&previous));
    }
}

#[test]
fn stale_inspector_and_step_dialog_cannot_restore_old_content_or_kind() {
    for sandbox in [false, true] {
        for field in ["initial", "[fact]"] {
            let (tmp, bridge) = project(sandbox);
            let file = tmp.path().join(if sandbox { DELTA } else { MAIN });
            let current = fs::read_to_string(&file).unwrap().replace(
                field,
                if field == "initial" {
                    "outside"
                } else {
                    "[decision]"
                },
            );
            fs::write(&file, &current).unwrap();
            let branch = if sandbox { BRANCH } else { "main" };
            let args = json!({
                "case_id":"edit","branch_id":branch,"create_only":false,
                "expected_content":"initial","expected_kind":"fact",
                "node":{"id":"root","kind":"fact","content":"initial","maturity":"draft"}
            });
            let stale = bridge
                .dispatch_current("upsert_structured_node", args)
                .unwrap_err();
            assert!(stale.to_string().contains("Write conflict"), "{stale}");
            if sandbox {
                let stale=bridge.dispatch_current("upsert_what_if_node",json!({
                    "case_id":"edit","branch_id":branch,"node_id":"root","require_existing":true,
                    "expected_content":"initial","expected_kind":"fact","kind":"fact","content":"revised"
                })).unwrap_err();
                assert!(stale.to_string().contains("Write conflict"), "{stale}");
            }
            assert_eq!(fs::read_to_string(file).unwrap(), current);
        }
    }
}
