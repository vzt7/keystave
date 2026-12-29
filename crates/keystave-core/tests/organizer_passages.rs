//! Evidence must follow the cited passage without borrowing another event's words.
use std::fs;

use keystave_core::{
    vault::{organizer_revision, OrganizerEdge, OrganizerNode, OrganizerProposal},
    Vault,
};

const NOTE: &str = "sources/log.md";

fn pair(site: &str, start: usize, end: usize, linked: bool) -> Vec<OrganizerNode> {
    let node = |part: &str| OrganizerNode {
        key: format!("{site}-{part}"),
        topic: String::new(),
        kind: "fact".into(),
        content: format!("{site} {part}"),
        line_start: start,
        line_end: end,
        edges: vec![],
    };
    let valve = node("valve");
    let mut pressure = node("pressure");
    if linked {
        pressure.edges.push(OrganizerEdge {
            relation: "causes".into(),
            target: valve.key.clone(),
        });
    }
    vec![valve, pressure]
}

#[test]
fn a_correction_does_not_move_an_event_to_the_surviving_copy() {
    let original =
        "Plant A\nValve blockage reduced pressure.\nPlant B\nValve blockage reduced pressure.";
    let corrected = "Plant A\nPressure was unrelated to valve blockage.\nPlant B\nValve blockage reduced pressure.";
    for (include_b, legacy) in [(true, false), (false, false), (true, true)] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        vault.create_source_document(NOTE, original).unwrap();
        let proposal = |linked| {
            let mut nodes = pair("A", 2, 2, linked);
            if include_b {
                nodes.extend(pair("B", 4, 4, true));
            }
            OrganizerProposal { nodes }
        };
        let old = vault
            .apply_organizer(NOTE, original, &Default::default(), proposal(true))
            .unwrap();
        let mut checkpoint = serde_json::to_value(old.state).unwrap();
        if legacy {
            for stamp in checkpoint["evidence"]["passages"]
                .as_object_mut()
                .unwrap()
                .values_mut()
            {
                stamp.as_object_mut().unwrap().remove("unique");
            }
        }
        let state = serde_json::from_value(checkpoint).unwrap();
        fs::write(tmp.path().join("log.md"), corrected).unwrap();
        let result = vault
            .apply_organizer(NOTE, corrected, &state, proposal(false))
            .unwrap();
        let graph = vault.organizer_graph().unwrap();
        for node in &graph {
            let is_a = node.content.starts_with('A');
            let line = if is_a { 2 } else { 4 };
            assert_eq!(node.sources, [format!("{NOTE}#L{line}")]);
            assert_eq!(node.edges.len(), usize::from(node.content == "B pressure"));
        }
        assert!(result.review.is_empty());
        assert_eq!(result.aliases, old.aliases);
    }
}

#[test]
fn a_repeated_heading_does_not_hide_a_unique_moved_passage() {
    let original = "Log\nValve blockage reduced pressure.\nLog\nTemperature rose.";
    let shifted = "New work.\nLog\n\nValve blockage reduced pressure.\nLog\nTemperature rose.";
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    vault.create_source_document(NOTE, original).unwrap();
    let old = vault
        .apply_organizer(
            NOTE,
            original,
            &Default::default(),
            OrganizerProposal {
                nodes: pair("A", 1, 2, true),
            },
        )
        .unwrap();
    fs::write(tmp.path().join("log.md"), shifted).unwrap();
    let mut state = old.state;
    for _ in 0..2 {
        let updated = vault
            .apply_organizer(
                NOTE,
                shifted,
                &state,
                OrganizerProposal {
                    nodes: pair("A", 2, 4, false),
                },
            )
            .unwrap();
        assert_eq!(updated.review.len(), 2);
        let graph = vault.organizer_graph().unwrap();
        assert_eq!(graph.len(), 2);
        for node in &graph {
            assert_eq!(node.sources, [format!("{NOTE}#L2-L4")]);
            if node.id == old.aliases["A-pressure"] {
                assert_eq!(node.edges[0].target, old.aliases["A-valve"]);
                assert_eq!(node.edges[0].relation, "causes");
            }
        }
        state = updated.state;
    }
}

#[test]
fn only_an_equivalent_sentence_split_can_carry_a_reworded_endpoint_revision() {
    let original = "压力降至 0.8，触发停机保护。";
    for (edited, equivalent) in [
        ("压力降至 0.8。触发停机保护。", true),
        ("压力降至 0.8？触发停机保护。", false),
        ("压力降至 08，触发停机保护。", false),
        ("压力降至 0.8，未触发停机保护。", false),
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        vault.create_source_document(NOTE, original).unwrap();
        let mut point = pair("A", 1, 1, false).pop().unwrap();
        point.content = "压力降至 0.8".into();
        let old = vault
            .apply_organizer(
                NOTE,
                original,
                &Default::default(),
                OrganizerProposal {
                    nodes: vec![point.clone()],
                },
            )
            .unwrap();
        let previous = vault.organizer_graph().unwrap().pop().unwrap();
        point.key = previous.id.clone();
        point.content = "压力下降至 0.8".into();
        fs::write(tmp.path().join("log.md"), edited).unwrap();
        let updated = vault
            .apply_organizer(
                NOTE,
                edited,
                &old.state,
                OrganizerProposal { nodes: vec![point] },
            )
            .unwrap();
        assert_eq!(
            updated.unchanged_evidence.get(&previous.id).cloned(),
            equivalent.then(|| organizer_revision(&previous)),
            "{edited}"
        );
    }
}
