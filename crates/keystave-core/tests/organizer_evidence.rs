//! Replay protection follows the cited passages, including in evolving notes.
use keystave_core::{
    vault::{organizer_revision, OrganizerProposal},
    Vault,
};
use serde_json::json;
use std::fs;
const PATH: &str = "sources/pump.md";
const NOTE: &str = "阀门堵塞导致水压下降。\n水压下降触发停机保护。";
fn proposal() -> OrganizerProposal {
    serde_json::from_value(json!({"nodes":[
        {"key":"x","kind":"fact","content":"阀门堵塞","line_start":1,"line_end":1},
        {"key":"a","kind":"fact","content":"水压下降","line_start":1,"line_end":1,"edges":[{"relation":"causes","target":"x"}]},
        {"key":"b","kind":"fact","content":"停机保护","line_start":2,"line_end":2,"edges":[{"relation":"causes","target":"a"}]}
    ]})).unwrap()
}
fn fixture() -> (tempfile::TempDir, Vault) {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    vault.create_source_document(PATH, NOTE).unwrap();
    (tmp, vault)
}
#[test]
fn unrelated_edits_can_add_new_facts_without_weakening_verified_hops() {
    for drop_step in [false, true] {
        let (tmp, mut vault) = fixture();
        let old = vault
            .apply_organizer(PATH, NOTE, &Default::default(), proposal())
            .unwrap();
        let text = format!("下周开会。\n{NOTE}\n新工位已验收。");
        fs::write(tmp.path().join("pump.md"), &text).unwrap();
        let mut p = proposal();
        for n in &mut p.nodes {
            n.line_start += 1;
            n.line_end += 1;
        }
        if drop_step {
            p.nodes.remove(1);
            p.nodes[1].edges.clear();
        } else {
            p.nodes[2].edges[0].relation = "supports".into();
        }
        p.nodes.push(serde_json::from_value(json!({"key":"other","kind":"fact","content":"新工位已验收","line_start":4,"line_end":4})).unwrap());
        let updated = vault
            .apply_organizer(PATH, &text, &old.state, p.clone())
            .unwrap();
        assert!(updated.review.contains(&old.aliases["a"]));
        assert!(updated.review.contains(&old.aliases["b"]));
        assert!(updated.aliases.contains_key("other"));
        let graph = vault.organizer_graph().unwrap();
        assert_eq!(graph.len(), 4);
        for (effect, cause, line) in [("a", "x", 2), ("b", "a", 3)] {
            let n = graph.iter().find(|n| n.id == old.aliases[effect]).unwrap();
            assert_eq!(n.sources, [format!("{PATH}#L{line}")]);
            assert_eq!(n.edges.len(), 1);
            assert_eq!(n.edges[0].target, old.aliases[cause]);
            assert_eq!(n.edges[0].relation, "causes");
        }
        let replay = vault
            .apply_organizer(PATH, &text, &updated.state, p)
            .unwrap();
        assert!(replay.mutation_id.is_none() && replay.preserve_evidence);
        assert_eq!(updated.state, replay.state);
        vault.undo_mutation(updated.mutation_id.as_deref()).unwrap();
        assert_eq!(vault.organizer_graph().unwrap().len(), 3);
    }
}
#[test]
fn changed_evidence_can_correct_one_relationship_while_another_is_protected() {
    let (tmp, mut vault) = fixture();
    let old = vault
        .apply_organizer(PATH, NOTE, &Default::default(), proposal())
        .unwrap();
    let text = "阀门堵塞导致水压下降。\n复测发现，停机保护与水压下降没有因果关系。";
    fs::write(tmp.path().join("pump.md"), text).unwrap();
    let mut p = proposal();
    p.nodes[1].edges.clear();
    p.nodes[2].edges.clear();
    let result = vault.apply_organizer(PATH, text, &old.state, p).unwrap();
    assert_eq!(result.review.len(), 2);
    let graph = vault.organizer_graph().unwrap();
    let id = |key: &str| graph.iter().find(|n| n.id == old.aliases[key]).unwrap();
    assert_eq!(id("a").edges[0].target, old.aliases["x"]);
    assert!(id("b").edges.is_empty());
}
#[test]
fn rewording_only_carries_the_old_revision_when_the_cited_passage_still_matches() {
    let (tmp, mut vault) = fixture();
    let old = vault
        .apply_organizer(PATH, NOTE, &Default::default(), proposal())
        .unwrap();
    let old_graph = vault.organizer_graph().unwrap();
    let mut p = proposal();
    for n in &mut p.nodes {
        n.key = old.aliases[&n.key].clone();
        for e in &mut n.edges {
            e.target = old.aliases[&e.target].clone();
        }
    }
    p.nodes[0].content = "阀门出现堵塞".into();
    p.nodes[2].content = "停机保护已解除".into();
    let text = "阀门堵塞导致水压下降。\n停机保护已解除。";
    fs::write(tmp.path().join("pump.md"), text).unwrap();
    let result = vault.apply_organizer(PATH, text, &old.state, p).unwrap();
    assert_eq!(result.unchanged_evidence.len(), 1);
    let x = &old.aliases["x"];
    assert_eq!(
        result.unchanged_evidence[x],
        organizer_revision(old_graph.iter().find(|n| &n.id == x).unwrap())
    );
}

#[test]
fn reusing_the_pair_of_ids_cannot_swap_merge_or_substitute_the_events() {
    let (tmp, mut vault) = fixture();
    let old = vault
        .apply_organizer(PATH, NOTE, &Default::default(), proposal())
        .unwrap();
    let before = vault.db().project_revision().unwrap();
    let edited = format!("{NOTE}\n第三行补充信息。");
    for (a, b) in [
        ("水压下降", "阀门堵塞"),
        ("阀门堵塞", "阀门堵塞"),
        ("水压", "水压下降"),
        ("堵塞", "阀门堵塞"),
    ] {
        for text in [NOTE, &edited] {
            fs::write(tmp.path().join("pump.md"), text).unwrap();
            let mut p = proposal();
            for n in &mut p.nodes {
                n.key = old.aliases[&n.key].clone();
                for e in &mut n.edges {
                    e.target = old.aliases[&e.target].clone();
                }
            }
            p.nodes[0].content = a.into();
            p.nodes[1].content = b.into();
            let result = vault.apply_organizer(PATH, text, &old.state, p).unwrap();
            assert!(result.mutation_id.is_none(), "{a} -> {b}");
            assert!(result.review.contains(&old.aliases["x"]));
            assert!(result.review.contains(&old.aliases["a"]));
            assert_eq!(vault.db().project_revision().unwrap(), before);
        }
    }
}

#[test]
fn accepted_replays_do_not_move_a_point_onto_unrelated_text() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let original = format!("区间调整。\n{NOTE}");
    vault.create_source_document(PATH, &original).unwrap();
    let mut input = proposal();
    for n in &mut input.nodes {
        n.line_start += 1;
        n.line_end += 1;
    }
    let old = vault
        .apply_organizer(PATH, &original, &Default::default(), input.clone())
        .unwrap();
    for suffix in ["", "\n新事项。"] {
        let shifted = format!("\n{original}{suffix}");
        fs::write(tmp.path().join("pump.md"), &shifted).unwrap();
        let accepted = vault
            .apply_organizer(PATH, &shifted, &old.state, input.clone())
            .unwrap();
        assert!(accepted.review.is_empty() && !accepted.preserve_evidence);
        let graph = vault.organizer_graph().unwrap();
        for (key, line) in [("x", 3), ("a", 3), ("b", 4)] {
            let n = graph.iter().find(|n| n.id == old.aliases[key]).unwrap();
            assert_eq!(n.sources, [format!("{PATH}#L{line}")]);
        }
        // A later replay of the same stale proposal cannot move the
        // already corrected anchor back to its former line.
        let repeated = vault
            .apply_organizer(PATH, &shifted, &accepted.state, input.clone())
            .unwrap();
        assert!(repeated.mutation_id.is_none());
        assert_eq!(repeated.state, accepted.state);
        vault
            .undo_mutation(accepted.mutation_id.as_deref())
            .unwrap();
    }
}

#[test]
fn older_checkpoints_also_recognize_whitespace_at_the_end_of_the_note() {
    for (old_end, new_end) in [
        ("\n\n", "\n"),
        ("\n\n", "\n\n\n"),
        (" \n", "  \n"),
        ("\r\n\r\n", "\n"),
    ] {
        let (tmp, mut vault) = fixture();
        let prior = format!("{NOTE}{old_end}");
        fs::write(tmp.path().join("pump.md"), &prior).unwrap();
        let old = vault
            .apply_organizer(PATH, &prior, &Default::default(), proposal())
            .unwrap();
        let mut state = serde_json::to_value(old.state).unwrap();
        state.as_object_mut().unwrap().remove("evidence");
        let legacy = serde_json::from_value(state).unwrap();
        let current = format!("{NOTE}{new_end}");
        fs::write(tmp.path().join("pump.md"), &current).unwrap();
        let mut p = proposal();
        p.nodes[1].edges.clear();
        let held = vault.apply_organizer(PATH, &current, &legacy, p).unwrap();
        assert!(
            held.preserve_evidence && held.mutation_id.is_none(),
            "{old_end:?} -> {new_end:?}"
        );
        assert_eq!(held.review.len(), 2);
    }
}

#[test]
fn a_shared_equipment_prefix_does_not_allow_a_different_unit_or_action() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let original = "1 号水泵水压下降导致停机保护触发。";
    vault.create_source_document(PATH, original).unwrap();
    let mut p = proposal();
    p.nodes.remove(0);
    p.nodes[0].content = "1 号水泵水压下降".into();
    p.nodes[0].edges.clear();
    p.nodes[1].content = "1 号水泵停机保护触发".into();
    p.nodes[1].line_start = 1;
    p.nodes[1].line_end = 1;
    let old = vault
        .apply_organizer(PATH, original, &Default::default(), p.clone())
        .unwrap();
    for node in &mut p.nodes {
        node.key = old.aliases[&node.key].clone();
        for edge in &mut node.edges {
            edge.target = old.aliases[&edge.target].clone();
        }
    }
    for change in [
        "2 号水泵停机保护触发",
        "1 号水泵停机保护解除",
        "1 号水泵停机保护未触发",
    ] {
        p.nodes[1].content = change.into();
        let held = vault
            .apply_organizer(PATH, original, &old.state, p.clone())
            .unwrap();
        assert!(held.mutation_id.is_none() && held.review.contains(&old.aliases["b"]));
    }
    p.nodes[1].content = "1号水泵触发了停机保护".into();
    let rewritten = vault
        .apply_organizer(PATH, original, &old.state, p)
        .unwrap();
    assert!(rewritten.review.is_empty() && rewritten.mutation_id.is_some());
}
