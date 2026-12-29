//! Suspending a source-backed hop must also retract its derived cascade.
use keystave_core::{
    vault::{organizer_revision, OrganizerEdge, OrganizerLink, OrganizerNode, OrganizerProposal},
    InvalidateRequest, Vault,
};
use std::fs;

fn status(v: &Vault, id: &str) -> String {
    v.db()
        .connection()
        .query_row(
            "SELECT status FROM nodes WHERE branch_id='main' AND id=?1",
            [id],
            |r| r.get(0),
        )
        .unwrap()
}

#[test]
fn correcting_one_note_retracts_only_stale_without_another_basis() {
    let first = "阀门堵塞导致水压下降。";
    let second = "水压下降触发停机保护。\n停机保护触发声光报警。";
    let corrected = "停机保护因值班员按下急停按钮启动。\n停机保护触发声光报警。";
    for separate_cases in [true, false] {
        let tmp = tempfile::tempdir().unwrap();
        let mut v = Vault::init_bare(tmp.path()).unwrap();
        let point = |key: &str, content: &str, line: usize, cause: Option<&str>| OrganizerNode {
            key: key.into(),
            topic: if separate_cases && key != "a" {
                "报警记录"
            } else {
                ""
            }
            .into(),
            kind: "fact".into(),
            content: content.into(),
            line_start: line,
            line_end: line,
            edges: cause
                .into_iter()
                .map(|id| OrganizerEdge {
                    relation: "causes".into(),
                    target: id.into(),
                })
                .collect(),
        };
        let mut extract = |path: &str, text: &str, nodes| {
            v.create_source_document(path, text).unwrap();
            v.apply_organizer(path, text, &Default::default(), OrganizerProposal { nodes })
                .unwrap()
        };
        let left = extract("sources/a.md", first, vec![point("a", "水压下降", 1, None)]);
        let right = extract(
            "sources/b.md",
            second,
            vec![
                point("b", "停机保护", 1, None),
                point("c", "声光报警", 2, Some("b")),
            ],
        );
        let root = &left.aliases["a"];
        let stop = &right.aliases["b"];
        let alarm = &right.aliases["c"];
        let versions = v
            .organizer_graph()
            .unwrap()
            .iter()
            .map(|p| (p.id.clone(), organizer_revision(p)))
            .collect();
        v.apply_organizer_links(
            &[
                ("sources/a.md".into(), left.state),
                ("sources/b.md".into(), right.state),
            ]
            .into(),
            &versions,
            &[OrganizerLink {
                from: stop.clone(),
                target: root.clone(),
                relation: "causes".into(),
            }],
        )
        .unwrap();
        // Two descendants of the alarm have independent reasons to stay stale.
        let path = tmp.path().join(".keystave/cases/manual.md");
        fs::write(
            &path,
            format!(
                "---
case_id: manual
title: Manual
---

- [fact] #other (falsified @2026-01-01) Other
- [idea] #manual (stale) Explicit
  - <- supports: #{alarm}
- [idea] #shared Shared
  - <- supports: #{alarm}, #other
- [idea] #dependent Derived
  - <- depends_on: #{alarm}
"
            ),
        )
        .unwrap();
        v.sync_file(&path).unwrap();
        let case_id = v
            .db()
            .connection()
            .query_row("SELECT case_id FROM nodes WHERE id=?1", [root], |r| {
                r.get(0)
            })
            .unwrap();
        v.invalidate(
            &InvalidateRequest {
                case_id,
                branch_id: "main".into(),
                target_node_id: root.clone(),
                falsified_by_node_id: None,
                invalidated_at: None,
            },
            "gui",
        )
        .unwrap();
        let check = |v: &Vault, suspended: bool| {
            let expected = if suspended && separate_cases {
                "active"
            } else {
                "stale"
            };
            assert_eq!(
                status(v, "dependent"),
                if suspended { "active" } else { "stale" }
            );
            assert_eq!(status(v, root), "falsified");
            for id in [stop.as_str(), alarm.as_str()] {
                assert_eq!(status(v, id), expected, "{id}, separate={separate_cases}");
            }
            assert_eq!(status(v, "manual"), "stale");
            assert_eq!(status(v, "shared"), "stale");
        };
        check(&v, false);
        let edit = v
            .save_source_document("sources/b.md", corrected, Some(second), "editor-cm6")
            .unwrap();
        check(&v, true);
        drop(v);
        let mut v = Vault::open(tmp.path()).unwrap();
        check(&v, true);
        v.rebuild().unwrap();
        check(&v, true);
        v.undo_mutation(Some(&edit)).unwrap();
        check(&v, false);
    }
}

#[test]
fn upgrading_old_stale_rows_recovers_only_authored_status_and_respects_revalidation() {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    let dir = tmp.path().join(".keystave/cases");
    let root = dir.join("root.md");
    fs::write(
        &root,
        "---\ncase_id: root\ntitle: Root\n---\n\n- [fact] #r (falsified @2026-01-01) Root\n",
    )
    .unwrap();
    let text = "---
case_id: chain
title: Chain
---

- [idea] #given (stale) Authored
  - <- causes: #r
- [fact] #x First
  - <- causes: #r, #y
- [fact] #y Second
  - <- supports: #x
- [fact] #verified (revalidated @2026-02-01) Revalidated
  - <- causes: #y
- [fact] #safe Behind the firewall
  - <- causes: #verified
";
    let path = dir.join("chain.md");
    fs::write(&path, text).unwrap();
    v.sync_all().unwrap();
    assert_eq!(status(&v, "y"), "stale");
    v.db()
        .connection()
        .execute_batch(
            "DROP INDEX idx_edges_negative; ALTER TABLE nodes DROP COLUMN cascade_stale;",
        )
        .unwrap();
    drop(v);
    let mut v = Vault::open(tmp.path()).unwrap();
    assert_eq!(status(&v, "y"), "stale");
    assert_eq!(status(&v, "safe"), "active");
    fs::remove_file(root).unwrap();
    v.sync_all().unwrap();
    assert_eq!(status(&v, "given"), "stale");
    assert_eq!(status(&v, "x"), "active");
    assert_eq!(status(&v, "y"), "active");
    assert_eq!(fs::read_to_string(path).unwrap(), text);
}
