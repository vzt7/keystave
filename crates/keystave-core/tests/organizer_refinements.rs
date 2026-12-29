//! Directed refinements, feedback and shared intermediate steps.
use keystave_core::{
    vault::{OrganizerEdge, OrganizerNode, OrganizerProposal},
    Vault,
};

const FILE: &str = "sources/alarms.md";

fn point(key: &str, parents: &[&str]) -> OrganizerNode {
    OrganizerNode {
        key: key.into(),
        topic: "Monitoring".into(),
        kind: "fact".into(),
        content: format!("Signal {key}"),
        line_start: 1,
        line_end: 1,
        edges: parents
            .iter()
            .map(|key| OrganizerEdge {
                target: key.to_string(),
                relation: "causes".into(),
            })
            .collect(),
    }
}

#[test]
fn a_new_feedback_loop_cannot_replace_a_direct_cause() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let text = "Valve closure reduced pressure, triggering shutdown. The alarm sounded.";
    vault.create_source_document(FILE, text).unwrap();
    let prior = vault
        .apply_organizer(
            FILE,
            text,
            &Default::default(),
            OrganizerProposal {
                nodes: vec![point("valve", &[]), point("shutdown", &["valve"])],
            },
        )
        .unwrap();
    let revision = vault.db().project_revision().unwrap();
    for reverse in ["pressure", "alarm"] {
        let saved = vault
            .apply_organizer(
                FILE,
                text,
                &prior.state,
                OrganizerProposal {
                    nodes: vec![
                        point("shutdown", &["pressure"]),
                        point("pressure", &["valve"]),
                        point("valve", &[reverse]),
                        point("alarm", &["shutdown"]),
                    ],
                },
            )
            .unwrap();
        assert!(
            saved.mutation_id.is_none() && saved.preserve_evidence,
            "{reverse}"
        );
        assert_eq!(saved.review.len(), 2);
        assert_eq!(vault.db().project_revision().unwrap(), revision);
    }
    // Feedback that is independent of this explanation is still allowed.
    let saved = vault
        .apply_organizer(
            FILE,
            text,
            &prior.state,
            OrganizerProposal {
                nodes: vec![
                    point("valve", &[]),
                    point("pressure", &["valve"]),
                    point("shutdown", &["pressure"]),
                    point("alarm", &["monitor"]),
                    point("monitor", &["alarm"]),
                ],
            },
        )
        .unwrap();
    assert!(saved.mutation_id.is_some() && saved.review.is_empty());
    assert_eq!(saved.edges, 4);
}

#[test]
fn shared_intermediate_steps_keep_distinct_sources_and_independent_paths() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let text = "A set of pressure switches controls independent alarms through a relay.";
    vault.create_source_document(FILE, text).unwrap();
    let mut old = Vec::new();
    let mut new = Vec::new();
    let inputs: Vec<_> = (0..130).map(|i| format!("switch{i}")).collect();
    for (i, cause) in inputs.iter().enumerate() {
        let result = format!("alarm{i}");
        old.extend([point(cause, &[]), point(&result, &[cause])]);
        new.extend([point(cause, &[]), point(&result, &["relay"])]);
    }
    let prior = vault
        .apply_organizer(
            FILE,
            text,
            &Default::default(),
            OrganizerProposal { nodes: old },
        )
        .unwrap();
    let mut parents: Vec<_> = inputs.iter().map(String::as_str).collect();
    new.push(point("relay", &parents));
    new.reverse();
    let mut broken = new.clone();
    parents.remove(64);
    broken[0] = point("relay", &parents);
    let held = vault
        .apply_organizer(
            FILE,
            text,
            &prior.state,
            OrganizerProposal { nodes: broken },
        )
        .unwrap();
    assert!(held.preserve_evidence && held.mutation_id.is_none());
    assert_eq!(held.review.len(), 2);
    assert!(held.review.contains(&prior.aliases["alarm64"]));
    assert!(held.review.contains(&prior.aliases["switch64"]));
    let refined = vault
        .apply_organizer(FILE, text, &prior.state, OrganizerProposal { nodes: new })
        .unwrap();
    assert!(refined.review.is_empty());
    assert_eq!((refined.node_ids.len(), refined.edges), (261, 260));
    for (key, id) in prior.aliases {
        assert_eq!(refined.aliases[&key], id);
    }
    vault.undo_mutation(refined.mutation_id.as_deref()).unwrap();
    assert_eq!(vault.organizer_graph().unwrap().len(), 260);
}

#[test]
fn unchanged_hops_also_count_when_a_new_refinement_closes_a_loop() {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    let text = "Valve blockage reduced pressure, triggering shutdown and then an alarm.";
    v.create_source_document(FILE, text).unwrap();
    let old = v
        .apply_organizer(
            FILE,
            text,
            &Default::default(),
            OrganizerProposal {
                nodes: vec![
                    point("valve", &[]),
                    point("shutdown", &["valve"]),
                    point("alarm", &["shutdown"]),
                ],
            },
        )
        .unwrap();
    let held = v
        .apply_organizer(
            FILE,
            text,
            &old.state,
            OrganizerProposal {
                nodes: vec![
                    point("valve", &["alarm"]),
                    point("pressure", &["valve"]),
                    point("shutdown", &["pressure"]),
                    point("alarm", &["shutdown"]),
                ],
            },
        )
        .unwrap();
    assert!(held.preserve_evidence && held.mutation_id.is_none());
    assert_eq!(held.review.len(), 2);
}

#[test]
fn an_independent_feedback_loop_can_feed_the_same_effect() {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    let text="Low pressure caused shutdown. Motor current and heat affect each other. Heat also caused shutdown.";
    v.create_source_document(FILE, text).unwrap();
    let old = v
        .apply_organizer(
            FILE,
            text,
            &Default::default(),
            OrganizerProposal {
                nodes: vec![point("pressure", &[]), point("shutdown", &["pressure"])],
            },
        )
        .unwrap();
    let saved = v
        .apply_organizer(
            FILE,
            text,
            &old.state,
            OrganizerProposal {
                nodes: vec![
                    point("pressure", &[]),
                    point("alarm", &["pressure"]),
                    point("shutdown", &["alarm", "heat"]),
                    point("heat", &["current"]),
                    point("current", &["heat"]),
                ],
            },
        )
        .unwrap();
    assert!(saved.review.is_empty() && saved.mutation_id.is_some());
    assert_eq!(saved.edges, 5);
    let graph = v.organizer_graph().unwrap();
    let stop = graph
        .iter()
        .find(|n| n.id == old.aliases["shutdown"])
        .unwrap();
    assert_eq!(stop.edges.len(), 2);
    assert!(!stop
        .edges
        .iter()
        .any(|e| e.target == old.aliases["pressure"]));
}
