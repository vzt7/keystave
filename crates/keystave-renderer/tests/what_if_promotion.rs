use std::fs;

use keystave_core::{parse_case_markdown, parse_what_if_markdown, UpsertNodeInput, Vault};
use keystave_renderer::WorkbenchController;
use tempfile::TempDir;

#[test]
fn only_an_omitted_pivot_can_default_to_the_open_case_first_node() {
    let tmp = TempDir::new().unwrap();
    let vault = Vault::init_bare(tmp.path()).unwrap();
    let mut wb = WorkbenchController::new(vault, 800, 600).unwrap();
    wb.create_markdown_file("base", "Base").unwrap();
    for (target, pivot) in [(None, "#"), (None, "#unknown"), (Some("other"), "#f-001")] {
        assert!(wb
            .create_what_if_branch(
                "first",
                target.map(str::to_owned),
                Some(pivot.into()),
                "first",
                "premise",
                None,
                Some("falsifies"),
            )
            .is_err());
        assert!(!tmp.path().join(".keystave/what-if/first.md").exists());
    }
    let (_, receipt) = wb
        .create_what_if_branch_with_result("first", None, None, "first", "premise", None, None)
        .unwrap();
    assert_eq!(receipt.pivot_node_id, "f-001");
}

#[test]
fn adding_a_step_from_a_stale_scene_preserves_a_concurrent_writers_step() {
    let tmp = TempDir::new().unwrap();
    let vault = Vault::init_bare(tmp.path()).unwrap();
    let mut wb = WorkbenchController::new(vault, 800, 600).unwrap();
    wb.create_markdown_file("base", "Base").unwrap();
    wb.create_what_if_branch(
        "first",
        Some("base".into()),
        None,
        "first",
        "premise",
        None,
        None,
    )
    .unwrap();
    let mut other = Vault::open(tmp.path()).unwrap();
    other
        .upsert_what_if_node(
            "first",
            None,
            UpsertNodeInput {
                id: "w-evt-01".into(),
                kind: "fact".into(),
                content: "other writer".into(),
                ..Default::default()
            },
        )
        .unwrap();
    wb.upsert_what_if_node(
        "first", None, None, "fact", "new idea", "f-001", "supports", None,
    )
    .unwrap();
    let raw = fs::read_to_string(tmp.path().join(".keystave/what-if/first.md")).unwrap();
    let steps = parse_what_if_markdown(&raw).unwrap().nodes;
    assert_eq!(steps.len(), 3);
    assert_eq!(steps[1].content, "other writer");
    assert_eq!(steps[2].content, "new idea");
}

#[test]
fn two_scenarios_keep_both_decision_chains_in_either_promotion_order() {
    for order in [["first", "second"], ["second", "first"]] {
        let tmp = TempDir::new().unwrap();
        let vault = Vault::init_bare(tmp.path()).unwrap();
        let mut wb = WorkbenchController::new(vault, 800, 600).unwrap();
        wb.create_markdown_file("base", "Base").unwrap();
        let case = tmp.path().join(".keystave/cases/base.md");
        let original = fs::read(&case).unwrap();
        for slug in ["first", "second"] {
            wb.create_what_if_branch(
                slug,
                Some("base".into()),
                Some("f-001".into()),
                slug,
                &format!("premise {slug}"),
                Some(&format!("decision {slug}")),
                None,
            )
            .unwrap();
        }
        assert_eq!(fs::read(&case).unwrap(), original);
        wb.promote_what_if_branch(order[0], None).unwrap();
        let after_one = fs::read(&case).unwrap();
        let second_path = tmp
            .path()
            .join(format!(".keystave/what-if/{}.md", order[1]));
        let second_before = fs::read(&second_path).unwrap();
        wb.promote_what_if_branch(order[1], None).unwrap();

        let doc = parse_case_markdown(&fs::read_to_string(&case).unwrap()).unwrap();
        assert_eq!(doc.nodes.len(), 5);
        for slug in order {
            let find = |label: &str| {
                doc.nodes
                    .iter()
                    .find(|n| n.content == format!("{label} {slug}"))
                    .unwrap()
            };
            let premise = find("premise");
            let decision = find("decision");
            let heading = format!("Promoted from what-if/{slug}");
            assert_eq!(premise.section_heading.as_ref(), Some(&heading));
            assert_eq!(decision.section_heading.as_ref(), Some(&heading));
            assert_eq!(premise.to_upsert_node_input().causes, ["#f-001"]);
            assert_eq!(
                decision.to_upsert_node_input().causes,
                [format!("#{}", premise.id)]
            );
        }

        wb.undo_last_mutation(None).unwrap();
        assert_eq!(fs::read(&case).unwrap(), after_one);
        assert_eq!(fs::read(&second_path).unwrap(), second_before);
        wb.undo_last_mutation(None).unwrap();
        assert_eq!(fs::read(&case).unwrap(), original);
    }
}

#[test]
fn cloned_steps_keep_their_canvas_identity_and_preview_the_exact_append_in_either_order() {
    for order in [["first", "copy"], ["copy", "first"]] {
        let tmp = TempDir::new().unwrap();
        let vault = Vault::init_bare(tmp.path()).unwrap();
        let mut wb = WorkbenchController::new(vault, 800, 600).unwrap();
        wb.create_markdown_file("base", "Base").unwrap();
        wb.create_what_if_branch(
            "first",
            Some("base".into()),
            Some("f-001".into()),
            "first",
            "shared premise",
            Some("first decision"),
            None,
        )
        .unwrap();
        let cloned = wb
            .clone_what_if_branch("first", Some("copy"), None, None)
            .unwrap();
        let steps = &cloned.scene.what_if_steps["what-if/copy"];
        let mut snap = wb
            .upsert_what_if_node(
                "copy",
                None,
                Some(steps[1].node_id.clone()),
                "decision",
                "copy decision",
                &steps[0].node_id,
                "causes",
                None,
            )
            .unwrap();

        let case = tmp.path().join(".keystave/cases/base.md");
        for (idx, slug) in order.iter().enumerate() {
            let branch = format!("what-if/{slug}");
            let preview = &snap.scene.what_if_steps[&branch];
            let detail = snap
                .overview
                .what_if_details
                .iter()
                .find(|d| d.branch_id == branch)
                .unwrap();
            assert_eq!(detail.node_count, 2);
            assert_eq!(preview.len(), 2);
            assert_eq!(preview[0].content, "shared premise");
            assert_eq!(preview[1].content, format!("{slug} decision"));
            assert_eq!(preview[0].references[0].target_id, "f-001");
            assert_eq!(preview[1].references[0].target_id, preview[0].node_id);
            assert_eq!(preview[1].references[0].relation, "CAUSES");
            for step in preview {
                assert_eq!(step.promoted_id == step.node_id, idx == 0);
                let on_canvas = snap
                    .scene
                    .nodes
                    .iter()
                    .find(|node| node.branch_id == branch && node.node_id == step.node_id)
                    .unwrap();
                assert!(on_canvas.is_branch_step);
                assert_eq!(on_canvas.content, step.content);
            }
            assert!(snap
                .scene
                .nodes
                .iter()
                .any(|n| n.branch_id == branch && n.node_id == "f-001" && !n.is_branch_step));
            assert!(snap
                .scene
                .nodes
                .iter()
                .filter(|n| n.branch_id == "main")
                .all(|n| !n.is_branch_step));
            let next = wb.promote_what_if_branch(&branch, None).unwrap();
            let doc = parse_case_markdown(&fs::read_to_string(&case).unwrap()).unwrap();
            let added = &doc.nodes[1 + 2 * idx..];
            assert_eq!(added.len(), preview.len());
            for (actual, expected) in added.iter().zip(preview) {
                assert_eq!(actual.id, expected.promoted_id);
                assert_eq!(actual.content, expected.content);
                assert_eq!(actual.kind, expected.kind);
            }
            assert_eq!(added[0].to_upsert_node_input().causes, ["#f-001"]);
            assert_eq!(
                added[1].to_upsert_node_input().causes,
                [format!("#{}", preview[0].promoted_id)]
            );
            snap = next;
        }
    }
}

#[test]
fn hidden_overlay_and_folded_step_still_preview_and_promote_to_the_branch_case() {
    let tmp = TempDir::new().unwrap();
    let vault = Vault::init_bare(tmp.path()).unwrap();
    let mut wb = WorkbenchController::new(vault, 800, 600).unwrap();
    wb.create_markdown_file("base", "Base").unwrap();
    wb.create_what_if_branch(
        "first",
        Some("base".into()),
        Some("f-001".into()),
        "first",
        "visible",
        None,
        None,
    )
    .unwrap();
    let mut other = Vault::open(tmp.path()).unwrap();
    other
        .upsert_what_if_node(
            "first",
            None,
            UpsertNodeInput {
                id: "folded".into(),
                kind: "fact".into(),
                content: "hidden".into(),
                is_folded: Some(true),
                links: vec!["#missing".into()],
                ..Default::default()
            },
        )
        .unwrap();
    wb.set_active_branch("main".into(), false).unwrap();
    wb.create_markdown_file("other", "Other").unwrap();
    let other_case = tmp.path().join(".keystave/cases/other.md");
    let untouched = fs::read(&other_case).unwrap();
    wb.set_active_branch("main".into(), false).unwrap();
    let snap = wb.snapshot_state().unwrap();
    assert!(snap.scene.nodes.iter().all(|n| n.branch_id == "main"));
    let preview = &snap.scene.what_if_steps["what-if/first"];
    assert_eq!(preview.len(), 2);
    assert_eq!(preview[1].node_id, "folded");
    assert_eq!(preview[1].references[0].target_id, "missing");
    wb.promote_what_if_branch("first", None).unwrap();
    assert_eq!(fs::read(other_case).unwrap(), untouched);
    let case = tmp.path().join(".keystave/cases/base.md");
    let doc = parse_case_markdown(&fs::read_to_string(case).unwrap()).unwrap();
    assert_eq!(doc.nodes.len(), 3);
    assert_eq!(doc.nodes[2].id, preview[1].promoted_id);
    assert!(doc.nodes[2].is_folded);
}
