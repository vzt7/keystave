use std::fs;

use keystave_core::{parse_case_markdown, RecallRequest, Vault};
use keystave_renderer::WorkbenchController;
use tempfile::TempDir;

#[test]
fn new_case_templates_keep_distinct_owners_in_markdown_recall_and_scene_after_rebuild() {
    let tmp = TempDir::new().unwrap();
    let vault = Vault::init_bare(tmp.path()).unwrap();
    let mut wb = WorkbenchController::new(vault, 640, 360).unwrap();

    // Reverse the rebuild order so an overwrite cannot pass by coincidence.
    let cases = [
        ("zulu", "Waterfall", "f-001"),
        ("alpha", "Mountains", "f-002"),
    ];
    for (slug, title, id) in cases {
        wb.create_markdown_file(slug, title).unwrap();
        let path = tmp.path().join(format!(".keystave/cases/{slug}.md"));
        let raw = fs::read_to_string(path).unwrap();
        let doc = parse_case_markdown(&raw).unwrap();
        assert_eq!(doc.nodes.len(), 1);
        assert_eq!(doc.nodes[0].id, id);
    }

    let check = |wb: &WorkbenchController| {
        assert_eq!(wb.current_scene.nodes.len(), 2);
        for (slug, title, id) in cases {
            assert!(wb
                .current_scene
                .nodes
                .iter()
                .any(|n| n.case_id == slug && n.node_id == id));
            let result = wb
                .vault
                .as_ref()
                .unwrap()
                .recall(&RecallRequest {
                    query: Some(title.to_owned()),
                    ..Default::default()
                })
                .unwrap();
            assert_eq!(result.nodes.len(), 1);
            assert_eq!(result.nodes[0].case_id, slug);
            assert_eq!(result.nodes[0].id, id);
        }
    };
    check(&wb);
    wb.rebuild_active_vault_index().unwrap();
    check(&wb);
}
