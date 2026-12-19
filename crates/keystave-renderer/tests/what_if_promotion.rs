use std::fs;

use keystave_core::{parse_case_markdown, parse_what_if_markdown, UpsertNodeInput, Vault};
use keystave_renderer::WorkbenchController;
use tempfile::TempDir;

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
