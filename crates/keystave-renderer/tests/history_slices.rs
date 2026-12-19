use std::collections::BTreeMap;
use std::fs;

use keystave_core::{RecallRequest, Vault};
use keystave_renderer::SceneView;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Fixture {
    nodes: BTreeMap<String, Value>,
    slices: Vec<Slice>,
}

#[derive(Deserialize)]
struct Slice {
    at: Option<String>,
    visible: BTreeMap<String, String>,
}

#[test]
fn recall_scene_and_host_scrubber_match_the_canvas_history_slices() {
    let fixture: Fixture =
        serde_json::from_str(include_str!("../../../tests/history-slices.json")).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let cases = tmp.path().join(".keystave/cases");
    fs::write(
        cases.join("evidence.md"),
        r#"---
case_id: evidence
title: Evidence
---
- [fact] #fact @2026-01-01 (falsified @2026-01-10T23:50:00-10:00) Original fact
- [fact] #morning @2026-01-03T07:00:00+14:00 (recorded @2026-01-03T09:30:00+14:00) Local morning
  - -> links: #fact
- [claim] #bridge @2026-01-01 (folded, recorded @2026-01-14T23:00:00Z) Late alternate path
  - <- causes: #fact
"#,
    )
    .unwrap();
    fs::write(cases.join("actions.md"), r#"---
case_id: actions
title: Actions
---
- [decision] #decision @2026-01-02 Decision
  - <- depends_on: #fact
- [decision] #review @2026-01-02 (recorded @2026-01-04T23:55:00Z, revalidated @2026-01-12T18:30:00Z) Reviewed
  - <- supports: #decision
- [outcome] #outcome @2026-01-05T09:00:00Z (recorded @2026-01-04) Outcome
  - <- causes: #review, #bridge
"#).unwrap();
    vault.rebuild().unwrap();

    // Match the actual serialized scene that TypeScript reads, including omission of empty lists.
    let scene = vault.compute_layout(false, false).unwrap();
    assert_eq!(scene.nodes.len(), fixture.nodes.len());
    for node in &scene.nodes {
        let expected = &fixture.nodes[&node.node_id];
        let actual = serde_json::to_value(node).unwrap();
        for key in [
            "status",
            "recorded_at",
            "event_time",
            "invalidated_at",
            "status_changes",
        ] {
            assert_eq!(actual.get(key), expected.get(key), "{} {key}", node.node_id);
        }
    }
    let mut view = SceneView::new(640, 360);
    for Slice { at, visible } in fixture.slices {
        let recall = vault
            .recall(&RecallRequest {
                case_ids: vec!["evidence".into(), "actions".into()],
                as_of_time: at.clone(),
                ..Default::default()
            })
            .unwrap();
        let recalled: BTreeMap<_, _> = recall
            .nodes
            .into_iter()
            .filter(|node| !node.is_folded)
            .map(|node| (node.id, node.status))
            .collect();
        assert_eq!(recalled, visible, "recall {at:?}");
        let projected: BTreeMap<_, _> = scene
            .nodes
            .iter()
            .filter(|node| node.is_visible_at_time(at.as_deref()))
            .map(|node| {
                (
                    node.node_id.clone(),
                    node.status_at(at.as_deref()).to_owned(),
                )
            })
            .collect();
        assert_eq!(projected, visible, "scene {at:?}");
        view.set_scrubber_timestamp(at.clone());
        let frame = view.step(&scene, 0.0);
        assert_eq!(
            frame.active_visible_nodes_at_scrubber,
            visible.len(),
            "host {at:?}"
        );
        assert_eq!(
            frame.restored_falsified_nodes_at_scrubber,
            usize::from(visible["fact"] == "active"),
            "host {at:?}"
        );
    }
}
