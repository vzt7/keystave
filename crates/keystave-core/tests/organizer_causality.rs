//! Directed causal paths must survive alias resolution, replay and source edits.
use std::fs;

use keystave_core::{
    vault::{OrganizerEdge, OrganizerNode, OrganizerProposal},
    Vault,
};

const PATH: &str = "sources/pressure.md";
const NOTE: &str = "阀门堵塞导致水压下降，水压下降触发停机保护。";

fn step(key: &str, causes: &[&str]) -> OrganizerNode {
    let content = match key {
        "valve" => "阀门堵塞",
        "pressure" => "水压下降",
        "stop" => "停机保护触发",
        "alarm" => "警报响起",
        _ => panic!("unknown step"),
    };
    OrganizerNode {
        key: key.into(),
        topic: String::new(),
        kind: "fact".into(),
        content: content.into(),
        line_start: 1,
        line_end: 1,
        edges: causes
            .iter()
            .map(|target| OrganizerEdge {
                relation: "causes".into(),
                target: (*target).into(),
            })
            .collect(),
    }
}

fn chain(keys: &[&str]) -> OrganizerProposal {
    OrganizerProposal {
        nodes: keys
            .iter()
            .enumerate()
            .map(|(i, k)| step(k, &keys[i.saturating_sub(1)..i]))
            .collect(),
    }
}

// Verify the actual forward edges in the persisted graph, not just the proposal.
fn assert_path(vault: &Vault, ids: &[&str]) {
    let mut query = vault
        .db()
        .connection()
        .prepare(
            "SELECT count(*) FROM edges WHERE branch_id='main' AND relation='CAUSES'
         AND source_id=?1 AND target_id=?2",
        )
        .unwrap();
    for pair in ids.windows(2) {
        assert_eq!(
            query
                .query_row([pair[0], pair[1]], |r| r.get::<_, usize>(0))
                .unwrap(),
            1
        );
    }
}

#[test]
fn a_new_step_keeps_the_whole_overlapping_chain_with_its_own_citations() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let old_path = "sources/old.md";
    let old_note = "水压下降触发停机保护，停机保护触发后警报响起。";
    vault.create_source_document(old_path, old_note).unwrap();
    let old = vault
        .apply_organizer(
            old_path,
            old_note,
            &Default::default(),
            chain(&["pressure", "stop", "alarm"]),
        )
        .unwrap();
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let original = fs::read(&file).unwrap();
    let note = format!("{NOTE}停机保护触发后警报响起。");
    vault.create_source_document(PATH, &note).unwrap();
    let mut input = chain(&["valve", "pressure", "stop", "alarm"]);
    for node in &mut input.nodes {
        node.topic = "故障调查".into();
    }
    input.nodes.reverse();
    let saved = vault
        .apply_organizer(PATH, &note, &Default::default(), input.clone())
        .unwrap();
    assert_eq!((saved.node_ids.len(), saved.edges), (4, 3));
    assert!(saved.candidates.is_empty() && saved.review.is_empty());
    let id = &saved.aliases;
    assert_path(
        &vault,
        &[&id["valve"], &id["pressure"], &id["stop"], &id["alarm"]],
    );
    assert_path(
        &vault,
        &[
            &old.aliases["pressure"],
            &old.aliases["stop"],
            &old.aliases["alarm"],
        ],
    );
    let context = vault.organizer_context(PATH, &saved.state).unwrap();
    for key in ["pressure", "stop", "alarm"] {
        assert_ne!(id[key], old.aliases[key]);
        let node = context.iter().find(|node| node.id == id[key]).unwrap();
        assert_eq!(node.sources, [format!("{PATH}#L1")]);
    }
    input.nodes.reverse();
    let replay = vault
        .apply_organizer(PATH, &note, &saved.state, input)
        .unwrap();
    assert_eq!(replay.aliases, saved.aliases);
    assert!(replay.mutation_id.is_none());
    assert_eq!(fs::read(file).unwrap(), original);
}

#[test]
fn extending_the_end_of_a_chain_keeps_the_upstream_steps_too() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let old = "阀门堵塞导致水压下降。";
    vault.create_source_document("sources/old.md", old).unwrap();
    vault
        .apply_organizer(
            "sources/old.md",
            old,
            &Default::default(),
            chain(&["valve", "pressure"]),
        )
        .unwrap();
    vault.create_source_document(PATH, NOTE).unwrap();
    let saved = vault
        .apply_organizer(
            PATH,
            NOTE,
            &Default::default(),
            chain(&["valve", "pressure", "stop"]),
        )
        .unwrap();
    assert_eq!((saved.node_ids.len(), saved.edges), (3, 2));
    let id = &saved.aliases;
    assert_path(&vault, &[&id["valve"], &id["pressure"], &id["stop"]]);
}

#[test]
fn same_source_can_refine_a_direct_cause_without_losing_ids_or_undo() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let note = format!("{NOTE}停机保护触发后警报响起。");
    vault.create_source_document(PATH, &note).unwrap();
    let old = vault
        .apply_organizer(PATH, &note, &Default::default(), chain(&["valve", "alarm"]))
        .unwrap();
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let original = fs::read(&file).unwrap();
    let mut input = chain(&["valve", "pressure", "stop", "alarm"]);
    input.nodes.reverse();
    let saved = vault
        .apply_organizer(PATH, &note, &old.state, input.clone())
        .unwrap();
    assert!(saved.review.is_empty());
    assert_eq!(saved.edges, 3);
    let id = &saved.aliases;
    for key in ["valve", "alarm"] {
        assert_eq!(id[key], old.aliases[key]);
    }
    assert_path(
        &vault,
        &[&id["valve"], &id["pressure"], &id["stop"], &id["alarm"]],
    );
    let all = vault.organizer_context(PATH, &saved.state).unwrap();
    assert!(all.iter().all(|n| n.sources == [format!("{PATH}#L1")]));
    let replay = vault
        .apply_organizer(PATH, &note, &saved.state, input)
        .unwrap();
    assert!(replay.review.is_empty() && replay.mutation_id.is_none());
    vault
        .undo_mutation(Some(saved.mutation_id.as_deref().unwrap()))
        .unwrap();
    assert_eq!(fs::read(file).unwrap(), original);
}

#[test]
fn refinement_requires_every_original_cause_in_the_same_direction() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let note = "阀门堵塞和警报响起导致水压下降，水压下降触发停机保护。";
    vault.create_source_document(PATH, note).unwrap();
    let old = vault
        .apply_organizer(
            PATH,
            note,
            &Default::default(),
            OrganizerProposal {
                nodes: vec![
                    step("valve", &[]),
                    step("alarm", &[]),
                    step("stop", &["valve", "alarm"]),
                ],
            },
        )
        .unwrap();
    let refined = OrganizerProposal {
        nodes: vec![
            step("valve", &[]),
            step("alarm", &[]),
            step("pressure", &["valve", "alarm"]),
            step("stop", &["pressure"]),
        ],
    };
    let before = vault.db().project_revision().unwrap();
    for variant in ["missing", "weak", "reverse", "omitted"] {
        let mut input = refined.clone();
        match variant {
            "missing" => input.nodes[2].edges.truncate(1),
            "weak" => input.nodes[2].edges[0].relation = "supports".into(),
            "reverse" => input.nodes[0] = step("valve", &["stop"]),
            _ => {
                input.nodes[2].edges[0].target = old.aliases["valve"].clone();
                input.nodes.remove(0);
            }
        }
        let held = vault
            .apply_organizer(PATH, note, &old.state, input)
            .unwrap();
        assert!(
            held.preserve_evidence && held.mutation_id.is_none(),
            "{variant}"
        );
        assert_eq!(vault.db().project_revision().unwrap(), before);
    }
    let saved = vault
        .apply_organizer(PATH, note, &old.state, refined)
        .unwrap();
    assert!(saved.review.is_empty());
    for cause in ["valve", "alarm"] {
        assert_path(
            &vault,
            &[
                &old.aliases[cause],
                &saved.aliases["pressure"],
                &old.aliases["stop"],
            ],
        );
    }
}

#[test]
fn an_existing_detour_cannot_hide_the_loss_of_an_independent_direct_cause() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    vault.create_source_document(PATH, NOTE).unwrap();
    let mut original = chain(&["valve", "pressure", "stop"]);
    original.nodes[2] = step("stop", &["pressure", "valve"]);
    let old = vault
        .apply_organizer(PATH, NOTE, &Default::default(), original)
        .unwrap();
    let result = vault
        .apply_organizer(
            PATH,
            NOTE,
            &old.state,
            chain(&["valve", "pressure", "stop"]),
        )
        .unwrap();
    assert!(result.preserve_evidence && result.mutation_id.is_none());
    assert_path(&vault, &[&old.aliases["valve"], &old.aliases["stop"]]);
}

#[test]
fn formatting_never_authorizes_a_downgrade_or_weakens_freshness_checks() {
    use std::collections::BTreeMap;
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let note = "水压下降触发停机保护。";
    vault.create_source_document(PATH, note).unwrap();
    let mut input = chain(&["pressure", "stop"]);
    let old = vault
        .apply_organizer(PATH, note, &Default::default(), input.clone())
        .unwrap();
    let original = fs::read(tmp.path().join(".keystave/cases/organized-notes.md")).unwrap();
    input.nodes[1].edges[0].relation = "links".into();
    let mut state = old.state;
    for text in [
        format!("{note}\n"),
        format!("\u{feff}  {note}  \r\n\r\n"),
        format!("{note}\t"),
    ] {
        fs::write(tmp.path().join("pressure.md"), &text).unwrap();
        assert!(vault
            .apply_organizer(PATH, note, &state, input.clone())
            .is_err());
        let stale = BTreeMap::from([(PATH.to_owned(), state.clone())]);
        assert!(vault
            .apply_organizer_links(&stale, &BTreeMap::new(), &[])
            .is_err());
        let held = vault
            .apply_organizer(PATH, &text, &state, input.clone())
            .unwrap();
        assert!(held.preserve_evidence && held.mutation_id.is_none());
        assert_eq!(held.review.len(), 2);
        assert_eq!(
            fs::read(tmp.path().join(".keystave/cases/organized-notes.md")).unwrap(),
            original
        );
        state = held.state;
        let current = BTreeMap::from([(PATH.to_owned(), state.clone())]);
        vault
            .apply_organizer_links(&current, &BTreeMap::new(), &[])
            .unwrap();
    }
    let corrected = "水压下降与停机保护同时出现，尚不能确定因果。";
    fs::write(tmp.path().join("pressure.md"), corrected).unwrap();
    let changed = vault
        .apply_organizer(PATH, corrected, &state, input)
        .unwrap();
    assert!(changed.mutation_id.is_some() && changed.review.is_empty());
    assert_eq!(changed.aliases, old.aliases);
    assert_eq!(
        vault
            .organizer_context(PATH, &changed.state)
            .unwrap()
            .iter()
            .find(|n| n.id == old.aliases["stop"])
            .unwrap()
            .edges[0]
            .relation,
        "links"
    );
}

#[test]
fn legacy_checkpoints_still_protect_trailing_newline_edits() {
    for prefix in ["", "\u{feff}"] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let previous = format!("{prefix}{NOTE}");
        vault.create_source_document(PATH, &previous).unwrap();
        let mut input = chain(&["valve", "pressure", "stop"]);
        let old = vault
            .apply_organizer(PATH, &previous, &Default::default(), input.clone())
            .unwrap();
        let mut legacy = serde_json::to_value(old.state).unwrap();
        legacy.as_object_mut().unwrap().remove("evidence");
        let legacy = serde_json::from_value(legacy).unwrap();
        let text = format!("{prefix}{NOTE}\n");
        fs::write(tmp.path().join("pressure.md"), &text).unwrap();
        input.nodes[2].edges.clear();
        let held = vault.apply_organizer(PATH, &text, &legacy, input).unwrap();
        assert!(held.preserve_evidence && held.mutation_id.is_none());
        assert_path(
            &vault,
            &[
                &old.aliases["valve"],
                &old.aliases["pressure"],
                &old.aliases["stop"],
            ],
        );
    }
}

#[test]
fn moved_lines_reanchor_verified_points_even_if_proposal_drops_a_step() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let original = "阀门堵塞导致水压下降。\n\n水压下降触发停机保护。";
    let shifted = "\n\n  阀门堵塞导致水压下降。  \r\n水压下降触发停机保护。\r\n";
    vault.create_source_document(PATH, original).unwrap();
    let mut input = chain(&["valve", "pressure", "stop"]);
    input.nodes[1].line_end = 3;
    input.nodes[2].line_start = 3;
    input.nodes[2].line_end = 3;
    let old = vault
        .apply_organizer(PATH, original, &Default::default(), input.clone())
        .unwrap();
    fs::write(tmp.path().join("pressure.md"), shifted).unwrap();
    let mut broken = chain(&["valve", "stop"]);
    for n in &mut broken.nodes {
        n.line_start = 3;
        n.line_end = 3;
    }
    let held = vault
        .apply_organizer(PATH, shifted, &old.state, broken)
        .unwrap();
    assert!(held.preserve_evidence && held.mutation_id.is_some());
    let context = vault.organizer_context(PATH, &held.state).unwrap();
    for (k, start, end, anchor) in [
        ("valve", 3, 3, "L3"),
        ("pressure", 3, 4, "L3-L4"),
        ("stop", 4, 4, "L4"),
    ] {
        let node = context.iter().find(|n| n.id == old.aliases[k]).unwrap();
        assert!(node.owned);
        assert_eq!(node.sources, [format!("{PATH}#{anchor}")]);
        let row = input.nodes.iter_mut().find(|n| n.key == k).unwrap();
        row.line_start = start;
        row.line_end = end;
    }
    let next = vault
        .apply_organizer(PATH, shifted, &held.state, input)
        .unwrap();
    assert!(next.mutation_id.is_none() && next.review.is_empty());
    assert_eq!(next.aliases, old.aliases);
}

#[test]
fn removing_a_final_blank_line_cannot_leave_an_out_of_bounds_anchor() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let old_text = format!("{NOTE}\n\n");
    let new_text = format!("{NOTE}\n");
    vault.create_source_document(PATH, &old_text).unwrap();
    let mut input = chain(&["valve", "pressure", "stop"]);
    input.nodes[1].line_end = 2;
    let old = vault
        .apply_organizer(PATH, &old_text, &Default::default(), input)
        .unwrap();
    let state = serde_json::from_slice(&serde_json::to_vec(&old.state).unwrap()).unwrap();
    fs::write(tmp.path().join("pressure.md"), &new_text).unwrap();
    let held = vault
        .apply_organizer(PATH, &new_text, &state, chain(&["valve", "stop"]))
        .unwrap();
    assert!(held.preserve_evidence && held.mutation_id.is_some());
    let nodes = vault.organizer_context(PATH, &held.state).unwrap();
    assert!(nodes
        .iter()
        .all(|n| n.owned && n.sources == [format!("{PATH}#L1")]));
    assert_path(
        &vault,
        &[
            &old.aliases["valve"],
            &old.aliases["pressure"],
            &old.aliases["stop"],
        ],
    );
}
