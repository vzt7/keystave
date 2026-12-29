//! Reconcile one note at a time with the real Markdown, writer lock and SQLite
//! graph. The provider's proposal has no authority to choose the destination.
use std::fs;

use keystave_core::{
    parse_case_markdown,
    vault::{OrganizerEdge, OrganizerNode, OrganizerProposal, OrganizerState},
    RecallRequest, Vault,
};
use serde_json::json;
use tempfile::TempDir;

const CASE: &str = ".keystave/cases/organized-notes.md";
const PATH: &str = "sources/Inbox/club.md";
const NOTE: &str = "# 夜读会\r\n三人七点下班。\r\n定在七点半。\r\n";

fn fixture() -> (TempDir, Vault) {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    vault.create_source_document(PATH, NOTE).unwrap();
    (tmp, vault)
}

fn proposal() -> OrganizerProposal {
    serde_json::from_value(json!({"nodes":[
        {"key":"meeting","kind":"decision","content":"夜读会定在七点半","line_start":3,"line_end":3,
            "edges":[{"relation":"causes","target":"reason"}]},
        {"key":"reason","kind":"fact","content":"三人七点下班","line_start":2,"line_end":2}
    ]}))
    .unwrap()
}

#[test]
fn repeated_new_points_preserve_evidence_and_prefer_direct_relations_in_either_order() {
    let note = "周五夜读会定在七点半。\n三人七点下班。\n因此周五夜读会定在七点半。\n";
    for reverse in [false, true] {
        let (tmp, mut vault) = fixture();
        fs::write(tmp.path().join("Inbox/club.md"), note).unwrap();
        let mut input = proposal();
        let mut duplicate = input.nodes[0].clone();
        duplicate.key = "repeat".into();
        duplicate.edges[0].relation = "supports".into();
        input.nodes[0].line_start = 1;
        input.nodes[0].line_end = 1;
        input.nodes[0].edges[0] = OrganizerEdge {
            relation: "links".into(),
            target: duplicate.key.clone(),
        };
        input.nodes[1].edges.push(OrganizerEdge {
            relation: "links".into(),
            target: duplicate.key.clone(),
        });
        input.nodes.push(duplicate);
        if reverse {
            input.nodes.reverse();
        }
        let first = vault
            .apply_organizer(PATH, note, &Default::default(), input.clone())
            .unwrap();
        assert_eq!((first.node_ids.len(), first.edges), (2, 1));
        assert_eq!(first.aliases["meeting"], first.aliases["repeat"]);
        let context = vault.organizer_context(PATH, &first.state).unwrap();
        let decision = context.iter().find(|n| n.kind == "decision").unwrap();
        assert_eq!(decision.sources, [format!("{PATH}#L1-L3")]);
        assert_eq!(decision.edges[0].relation, "supports");
        assert_eq!(decision.edges[0].target, first.aliases["reason"]);
        let again = vault
            .apply_organizer(PATH, note, &first.state, input)
            .unwrap();
        assert_eq!(again.state, first.state);
        assert!(again.mutation_id.is_none());
    }
}

#[test]
fn new_observation_cannot_claim_the_id_of_a_correction_in_the_same_batch() {
    for reverse in [false, true] {
        let (tmp, mut vault) = fixture();
        let mut input = proposal();
        input.nodes.remove(0);
        let old = vault
            .apply_organizer(PATH, NOTE, &Default::default(), input.clone())
            .unwrap();
        let old_id = &old.node_ids[0];
        let revised = "三人八点下班。\n三人七点下班。\n";
        fs::write(tmp.path().join("Inbox/club.md"), revised).unwrap();
        let mut correction = input.nodes[0].clone();
        correction.key.clone_from(old_id);
        correction.content = "三人八点下班".into();
        correction.line_start = 1;
        correction.line_end = 1;
        input.nodes.push(correction);
        if reverse {
            input.nodes.reverse();
        }
        let next = vault
            .apply_organizer(PATH, revised, &old.state, input)
            .unwrap();
        assert_eq!(next.node_ids.len(), 2);
        let nodes = vault.organizer_context(PATH, &next.state).unwrap();
        let corrected = nodes.iter().find(|n| n.id == *old_id).unwrap();
        assert_eq!(corrected.content, "三人八点下班");
        assert_eq!(corrected.sources, [format!("{PATH}#L1")]);
        assert_ne!(next.aliases["reason"], *old_id);
    }
}

#[test]
fn a_precise_relation_does_not_erase_a_preexisting_generic_link_on_replay() {
    let (tmp, mut vault) = fixture();
    let mut legacy = proposal();
    legacy.nodes[0].edges[0].relation = "links".into();
    let old = vault
        .apply_organizer(PATH, NOTE, &Default::default(), legacy.clone())
        .unwrap();
    let original = fs::read(tmp.path().join(CASE)).unwrap();
    legacy.nodes[0].edges.push(OrganizerEdge {
        relation: "supports".into(),
        target: "reason".into(),
    });
    let both = vault
        .apply_organizer(PATH, NOTE, &old.state, legacy.clone())
        .unwrap();
    assert_eq!(both.edges, 2);
    assert_eq!(both.node_ids, old.node_ids);
    let replay = vault
        .apply_organizer(PATH, NOTE, &both.state, legacy)
        .unwrap();
    assert!(replay.mutation_id.is_none());
    vault.undo_mutation(both.mutation_id.as_deref()).unwrap();
    assert_eq!(fs::read(tmp.path().join(CASE)).unwrap(), original);
}

#[test]
fn similar_reports_with_different_values_and_negations_keep_their_own_sources() {
    let (tmp, mut vault) = fixture();
    let mut original = proposal();
    original.nodes.remove(0);
    original.nodes[0].content = "三人七点下班".into();
    let old = vault
        .apply_organizer(PATH, NOTE, &Default::default(), original.clone())
        .unwrap();
    let before = fs::read(tmp.path().join(CASE)).unwrap();
    let other = "sources/Inbox/update.md";
    let note = "三人七点下班\n另有三人七点未下班\n另有三人八点下班\n";
    vault.create_source_document(other, note).unwrap();
    let mut input = OrganizerProposal { nodes: vec![] };
    for (i, text) in note.lines().enumerate() {
        let mut point = original.nodes[0].clone();
        point.key = format!("p{i}");
        point.line_start = i + 1;
        point.line_end = i + 1;
        point.content = text.to_owned();
        point.topic = "排班".into();
        input.nodes.push(point);
    }
    let next = vault
        .apply_organizer(other, note, &Default::default(), input)
        .unwrap();
    assert_eq!(next.review, old.node_ids);
    assert_eq!(next.node_ids.len(), 2);
    assert_eq!(fs::read(tmp.path().join(CASE)).unwrap(), before);
    let context = vault.organizer_context(other, &next.state).unwrap();
    for (i, text) in note.lines().enumerate().skip(1) {
        let point = context.iter().find(|p| p.content == text).unwrap();
        assert!(point.owned);
        assert_eq!(point.sources, [format!("{other}#L{}", i + 1)]);
    }
}

#[test]
fn large_note_keeps_all_points_edges_and_absolute_line_numbers() {
    let (tmp, mut vault) = fixture();
    let path = "sources/Inbox/report.md";
    let mut source = "\n".repeat(65_536);
    let mut nodes = Vec::new();
    let mut links = Vec::new();
    for i in 0..65 {
        let line = 65_537 + i;
        let key = format!("observation_{i}");
        let content = format!("Observation {i} in the report");
        source.push_str(&content);
        source.push('\n');
        links.push(OrganizerEdge {
            target: key.clone(),
            relation: "supports".into(),
        });
        nodes.push(OrganizerNode {
            topic: String::new(),
            key,
            kind: "fact".into(),
            content,
            line_start: line,
            line_end: line,
            edges: vec![],
        });
    }
    let conclusion = "研究报告的结论".repeat(150);
    source.push_str(&conclusion);
    nodes.push(OrganizerNode {
        topic: String::new(),
        key: "summary".repeat(10),
        kind: "decision".into(),
        content: conclusion.clone(),
        line_start: 65_602,
        line_end: 65_602,
        edges: links,
    });
    vault.create_source_document(path, &source).unwrap();
    let proposal = OrganizerProposal { nodes };
    let first = vault
        .apply_organizer(path, &source, &OrganizerState::default(), proposal.clone())
        .unwrap();
    assert_eq!((first.node_ids.len(), first.edges), (66, 65));
    let context = vault.organizer_context(path, &first.state).unwrap();
    let summary = context.iter().find(|n| n.kind == "decision").unwrap();
    assert!(summary.owned);
    assert_eq!(summary.content, conclusion);
    assert_eq!(summary.edges.len(), 65);
    assert_eq!(summary.sources, [format!("{path}#L65602")]);
    let again = vault
        .apply_organizer(path, &source, &first.state, proposal)
        .unwrap();
    assert_eq!(again.state, first.state);
    assert!(again.mutation_id.is_none());
    assert_eq!(
        fs::read_to_string(tmp.path().join("Inbox/report.md")).unwrap(),
        source
    );
}

#[test]
fn long_points_match_only_by_full_text_even_when_the_model_receives_a_summary() {
    let (_tmp, mut vault) = fixture();
    let prefix = "甲".repeat(801);
    let full = format!("{prefix}乙");
    let save = |vault: &mut Vault, path: &str, text: &str| {
        vault.create_source_document(path, text).unwrap();
        let mut point = proposal().nodes.pop().unwrap();
        point.content = text.to_owned();
        point.line_start = 1;
        point.line_end = 1;
        vault
            .apply_organizer(
                path,
                text,
                &OrganizerState::default(),
                OrganizerProposal { nodes: vec![point] },
            )
            .unwrap()
    };
    let original = save(&mut vault, "sources/first.md", &full);
    let context = vault
        .organizer_context(PATH, &OrganizerState::default())
        .unwrap();
    let summary = context
        .iter()
        .find(|n| n.id == original.node_ids[0])
        .unwrap();
    assert!(!summary.owned && summary.content.ends_with('…'));
    let distinct = save(&mut vault, "sources/prefix.md", &prefix);
    assert!(distinct.mutation_id.is_some());
    assert_ne!(distinct.node_ids, original.node_ids);
    let literal = save(&mut vault, "sources/ellipsis.md", &summary.content);
    assert!(literal.mutation_id.is_some());
    assert_ne!(literal.node_ids, original.node_ids);
    let repeated = save(&mut vault, "sources/equal.md", &full);
    assert!(repeated.mutation_id.is_none());
    assert_eq!(repeated.review, original.node_ids);
}

#[test]
fn same_note_repeated_then_revised_keeps_ids_provenance_and_undo() {
    let (tmp, mut vault) = fixture();
    let file = tmp.path().join(CASE);
    let first = vault
        .apply_organizer(PATH, NOTE, &OrganizerState::default(), proposal())
        .unwrap();
    assert!(first.review.is_empty());
    assert_eq!((first.node_ids.len(), first.edges), (2, 1));
    let before = fs::read_to_string(&file).unwrap();
    let parsed = parse_case_markdown(&before).unwrap();
    let edge = &parsed.nodes[0].resolved_edges()[0];
    assert_eq!(edge.target_id, first.node_ids[0]);
    assert_eq!(edge.source_id, first.node_ids[1]);
    assert_eq!(parsed.nodes[1].sources, [format!("{PATH}#L2")]);
    assert_eq!(
        fs::read_to_string(tmp.path().join("Inbox/club.md")).unwrap(),
        NOTE
    );

    vault.rebuild().unwrap();
    let snapshot = vault.db().project_revision().unwrap();
    let repeated = vault
        .apply_organizer(PATH, NOTE, &first.state, proposal())
        .unwrap();
    assert_eq!(repeated.state, first.state);
    assert!(repeated.mutation_id.is_none());
    assert_eq!(vault.db().project_revision().unwrap(), snapshot);

    let next = format!("\r\n{}", NOTE.replace("七点半", "八点"));
    fs::write(tmp.path().join("Inbox/club.md"), &next).unwrap();
    let mut update = proposal();
    update.nodes[0].key = first.node_ids[0].clone();
    update.nodes[0].content = "夜读会定在八点".into();
    update.nodes[0].edges[0].relation = "supports".into();
    for n in &mut update.nodes {
        n.line_start += 1;
        n.line_end += 1;
    }
    let changed = vault
        .apply_organizer(PATH, &next, &first.state, update)
        .unwrap();
    assert_eq!(changed.node_ids, first.node_ids);
    assert_eq!(changed.review, Vec::<String>::new());
    let after = fs::read_to_string(&file).unwrap();
    let new = parse_case_markdown(&after).unwrap();
    assert_eq!(new.nodes[0].event_time, parsed.nodes[0].event_time);
    assert_eq!(new.nodes[0].recorded_at, parsed.nodes[0].recorded_at);
    assert_eq!(new.nodes[0].sources, [format!("{PATH}#L4")]);
    assert!(after.contains("夜读会定在八点") && after.contains("<- supports:"));
    assert!(!after.contains("七点半") && !after.contains("<- causes:"));
    vault.undo_mutation(changed.mutation_id.as_deref()).unwrap();
    assert_eq!(fs::read_to_string(file).unwrap(), before);
    assert_eq!(
        fs::read_to_string(tmp.path().join("Inbox/club.md")).unwrap(),
        next
    );
    let after_undo = vault
        .apply_organizer(PATH, &next, &changed.state, proposal())
        .unwrap();
    assert!(after_undo.mutation_id.is_none() && !after_undo.review.is_empty());
}

#[test]
fn same_line_chain_survives_replays_that_drop_reverse_or_compress_a_hop() {
    let (tmp, mut vault) = fixture();
    let note = "阀门堵塞导致水压下降。\n水压下降触发停机保护。\n";
    fs::write(tmp.path().join("Inbox/club.md"), note).unwrap();
    let chain: OrganizerProposal = serde_json::from_value(json!({"nodes":[
        {"key":"stop","kind":"fact","content":"停机保护触发","line_start":2,"line_end":2,
            "edges":[{"relation":"causes","target":"pressure"}]},
        {"key":"pressure","kind":"fact","content":"水压下降","line_start":1,"line_end":2,
            "edges":[{"relation":"causes","target":"valve"}]},
        {"key":"valve","kind":"fact","content":"阀门堵塞","line_start":1,"line_end":1}
    ]}))
    .unwrap();
    let saved = vault
        .apply_organizer(PATH, note, &Default::default(), chain.clone())
        .unwrap();
    let original = fs::read_to_string(tmp.path().join(CASE)).unwrap();
    let parsed = parse_case_markdown(&original).unwrap();
    for (i, (cause, effect, anchor)) in [("pressure", "stop", "L2"), ("valve", "pressure", "L1-L2")]
        .iter()
        .enumerate()
    {
        let edge = &parsed.nodes[i].resolved_edges()[0];
        assert_eq!(edge.source_id, saved.aliases[*cause]);
        assert_eq!(edge.target_id, saved.aliases[*effect]);
        assert_eq!(parsed.nodes[i].sources, [format!("{PATH}#{anchor}")]);
    }
    let revision = vault.db().project_revision().unwrap();
    for variant in ["missing", "supports", "links", "reversed", "shortcut"] {
        let mut weaker = chain.clone();
        let nodes = &mut weaker.nodes;
        nodes[0].edges.clear();
        match variant {
            "missing" => (),
            "reversed" => nodes[1].edges.push(OrganizerEdge {
                relation: "causes".into(),
                target: "stop".into(),
            }),
            "shortcut" => {
                nodes.remove(1);
                nodes[0].content = "水压下降触发停机保护".into();
                nodes[0].edges.push(OrganizerEdge {
                    relation: "causes".into(),
                    target: "valve".into(),
                });
            }
            relation => nodes[0].edges.push(OrganizerEdge {
                relation: relation.into(),
                target: "pressure".into(),
            }),
        }
        let result = vault
            .apply_organizer(PATH, note, &saved.state, weaker)
            .unwrap();
        assert!(result.review.contains(&saved.aliases["pressure"]));
        assert!(result.review.contains(&saved.aliases["stop"]));
        assert!(result.mutation_id.is_none() && result.aliases.is_empty());
        assert!(result.preserve_evidence);
        assert_eq!(result.state, saved.state);
        assert_eq!(fs::read_to_string(tmp.path().join(CASE)).unwrap(), original);
        assert_eq!(vault.db().project_revision().unwrap(), revision);
    }
    let mut reordered = chain;
    reordered.nodes.reverse();
    let repeated = vault
        .apply_organizer(PATH, note, &saved.state, reordered)
        .unwrap();
    assert!(repeated.review.is_empty() && repeated.mutation_id.is_none());
    assert_eq!(repeated.edges, 2);
}

#[test]
fn an_omitted_explanation_does_not_block_replaying_the_revised_note() {
    let (tmp, mut vault) = fixture();
    let initial = vault
        .apply_organizer(PATH, NOTE, &Default::default(), proposal())
        .unwrap();
    let revised = "下周分享会地点待定。";
    fs::write(tmp.path().join("Inbox/club.md"), revised).unwrap();
    let input = serde_json::from_value::<OrganizerProposal>(json!({"nodes":[
        {"key":"place","kind":"fact","content":revised,"line_start":1,"line_end":1}
    ]}))
    .unwrap();
    let saved = vault
        .apply_organizer(PATH, revised, &initial.state, input.clone())
        .unwrap();
    assert_eq!(saved.review.len(), 2);
    let replay = vault
        .apply_organizer(PATH, revised, &saved.state, input)
        .unwrap();
    assert_eq!(replay.node_ids, saved.node_ids);
    assert_eq!(replay.state, saved.state);
    assert!(!replay.preserve_evidence);
    assert!(replay.mutation_id.is_none());
}

#[test]
fn same_result_with_a_new_local_explanation_keeps_the_new_chain_and_leaves_the_old_one_alone() {
    let (tmp, mut vault) = fixture();
    let initial = vault
        .apply_organizer(PATH, NOTE, &Default::default(), proposal())
        .unwrap();
    let original = fs::read(tmp.path().join(CASE)).unwrap();
    let path = "sources/next.md";
    let note = "场地七点半才开放，因此夜读会定在七点半。";
    vault.create_source_document(path, note).unwrap();
    let mut input = proposal();
    input.nodes[1].content = "场地七点半才开放".into();
    for node in &mut input.nodes {
        node.line_start = 1;
        node.line_end = 1;
        node.topic = "新场地".into();
    }
    let saved = vault
        .apply_organizer(path, note, &Default::default(), input.clone())
        .unwrap();
    assert_eq!((saved.node_ids.len(), saved.edges), (2, 1));
    assert!(saved.review.is_empty() && saved.candidates.is_empty());
    assert_ne!(saved.aliases["meeting"], initial.aliases["meeting"]);
    let context = vault.organizer_context(path, &saved.state).unwrap();
    let result = context
        .iter()
        .find(|n| n.id == saved.aliases["meeting"])
        .unwrap();
    assert_eq!(result.sources, [format!("{path}#L1")]);
    assert_eq!(result.edges[0].relation, "causes");
    assert_eq!(result.edges[0].target, saved.aliases["reason"]);
    input.nodes.reverse();
    let replay = vault
        .apply_organizer(path, note, &saved.state, input)
        .unwrap();
    assert_eq!(replay.aliases, saved.aliases);
    assert!(replay.mutation_id.is_none());
    assert_eq!(fs::read(tmp.path().join(CASE)).unwrap(), original);
}

#[test]
fn another_note_can_link_to_an_existing_decision_without_acquiring_ownership() {
    let (tmp, mut vault) = fixture();
    let first = vault
        .apply_organizer(PATH, NOTE, &OrganizerState::default(), proposal())
        .unwrap();
    let bus = "sources/Bus.md";
    let text = "末班车晚上九点开走，夜读会八点半结束。";
    vault.create_source_document(bus, text).unwrap();
    let context = vault
        .organizer_context(bus, &OrganizerState::default())
        .unwrap();
    assert!(context
        .iter()
        .any(|n| !n.owned && n.id == first.node_ids[0]));
    assert!(context.iter().all(|n| n.edges.is_empty()));
    let mut note = proposal();
    note.nodes.truncate(1);
    let node = &mut note.nodes[0];
    node.line_start = 1;
    node.line_end = 1;
    node.content = text.into();
    node.edges[0].relation = "links".into();
    node.edges[0].target = first.node_ids[0].clone();
    let next = vault
        .apply_organizer(bus, text, &OrganizerState::default(), note.clone())
        .unwrap();
    assert_eq!((next.node_ids.len(), next.edges), (1, 0));
    assert_eq!(next.candidates.len(), 1);
    let (from, target) = next.candidates.first().unwrap();
    assert_eq!((from, target), (&next.node_ids[0], &first.node_ids[0]));
    assert_eq!(
        vault.recall(&RecallRequest::default()).unwrap().edges.len(),
        1
    );
    let states = std::collections::BTreeMap::from([
        (bus.to_owned(), next.state.clone()),
        (PATH.to_owned(), first.state.clone()),
    ]);
    let expected = vault
        .organizer_graph()
        .unwrap()
        .iter()
        .map(|n| (n.id.clone(), keystave_core::vault::organizer_revision(n)))
        .collect();
    let updated = vault
        .apply_organizer_links(
            &states,
            &expected,
            &[keystave_core::vault::OrganizerLink {
                from: from.clone(),
                target: target.clone(),
                relation: "links".into(),
            }],
        )
        .unwrap();
    // The same record may already be in recent captures or recall.
    let context = vault.organizer_context(PATH, &first.state).unwrap();
    let related: Vec<_> = context.iter().filter(|n| !n.owned).collect();
    assert_eq!(related.len(), 1);
    assert_eq!(related[0].id, next.node_ids[0]);
    assert_eq!(related[0].edges.len(), 1);
    assert_eq!(related[0].edges[0].target, first.node_ids[0]);
    let graph = vault.recall(&RecallRequest::default()).unwrap();
    assert_eq!(graph.nodes.len(), 3);
    assert_eq!(graph.edges.len(), 2);
    let before = fs::read(tmp.path().join(CASE)).unwrap();
    note.nodes[0].key = first.node_ids[1].clone();
    assert!(vault
        .apply_organizer(bus, text, &updated[bus], note)
        .is_err());
    assert!(vault
        .apply_organizer(bus, text, &first.state, proposal())
        .is_err());
    assert_eq!(fs::read(tmp.path().join(CASE)).unwrap(), before);

    // A second source repeating the same facts does not create twins.
    vault
        .create_source_document("sources/copy.md", NOTE)
        .unwrap();
    let reuse = vault
        .apply_organizer(
            "sources/copy.md",
            NOTE,
            &OrganizerState::default(),
            proposal(),
        )
        .unwrap();
    assert!(reuse.mutation_id.is_none());
    assert_eq!(reuse.review.len(), 2);
    assert_eq!(fs::read(tmp.path().join(CASE)).unwrap(), before);
}

#[test]
fn revising_a_note_exposes_only_incoming_positive_references_for_review() {
    let (tmp, mut vault) = fixture();
    let club = vault
        .apply_organizer(PATH, NOTE, &OrganizerState::default(), proposal())
        .unwrap();
    let meeting = &club.aliases["meeting"];
    let reason = &club.aliases["reason"];
    let file = tmp.path().join(".keystave/cases/manual.md");
    let manual = format!(
        "---
case_id: manual
title: Manual
---
- [fact] #other Unrelated
- [decision] #outside {}
  - <- causes: #{reason}, #other
  - <- supports: #{meeting}
  - <- depends_on: #{reason}
  - -> links: #{meeting}, #other
  - @source: sources/a.md
  - @source: sources/b.md
  - @source: sources/c.md
  - @source: sources/d.md
  - @source: sources/e.md
- [fact] #hidden (folded) Secret
  - -> links: #{meeting}
",
        "大".repeat(900)
    );
    fs::write(&file, &manual).unwrap();
    let revised = NOTE.replace("七点半", "八点");
    fs::write(tmp.path().join("Inbox/club.md"), &revised).unwrap();

    let context = vault.organizer_context(PATH, &club.state).unwrap();
    assert_eq!(context.len(), 3);
    let outside = context.iter().find(|n| !n.owned).unwrap();
    assert_eq!(outside.id, "outside");
    assert_eq!(outside.content, format!("{}…", "大".repeat(800)));
    assert_eq!(outside.sources.len(), 4);
    let references: Vec<_> = outside
        .edges
        .iter()
        .map(|e| (e.relation.as_str(), &e.target))
        .collect();
    assert_eq!(
        references,
        [
            ("causes", reason),
            ("depends_on", reason),
            ("links", meeting),
            ("supports", meeting),
        ]
    );
    let decision = context.iter().find(|n| n.id == *meeting).unwrap();
    assert_eq!(decision.edges.len(), 1);
    assert_eq!(&decision.edges[0].target, reason);

    let mut edit = proposal();
    edit.nodes[0].key = meeting.clone();
    edit.nodes[0].content = "夜读会定在八点".into();
    for (relation, target) in [("supports", "outside"), ("links", "other")] {
        let mut bad = edit.clone();
        bad.nodes[0].edges.push(OrganizerEdge {
            relation: relation.into(),
            target: target.into(),
        });
        assert!(vault
            .apply_organizer(PATH, &revised, &club.state, bad)
            .is_err());
    }
    edit.nodes[0].edges.push(OrganizerEdge {
        relation: "links".into(),
        target: "outside".into(),
    });
    let saved = vault
        .apply_organizer(PATH, &revised, &club.state, edit)
        .unwrap();
    assert_eq!(saved.node_ids, club.node_ids);
    assert_eq!(saved.state.node_ids(), club.state.node_ids());
    assert_eq!(saved.edges, 1);
    assert!(saved.mutation_id.is_some());
    assert!(!fs::read_to_string(tmp.path().join(CASE))
        .unwrap()
        .contains("outside"));
    assert_eq!(fs::read_to_string(&file).unwrap(), manual);

    // A negative reference also changes the graph's live status, so add
    // it separately after verifying the positive references above.
    fs::write(
        &file,
        format!("{manual}- [fact] #negative Rejected\n  - ! falsifies: #{meeting}\n"),
    )
    .unwrap();
    let context = vault.organizer_context(PATH, &saved.state).unwrap();
    assert!(!context.iter().any(|n| n.id == "negative"));
}

#[test]
fn a_rejected_replay_after_an_external_move_only_updates_the_source_path() {
    let (tmp, mut vault) = fixture();
    let first = vault
        .apply_organizer(PATH, NOTE, &Default::default(), proposal())
        .unwrap();
    let original = fs::read_to_string(tmp.path().join(CASE)).unwrap();
    let path = "sources/moved.md";
    fs::rename(
        tmp.path().join("Inbox/club.md"),
        tmp.path().join("moved.md"),
    )
    .unwrap();
    let mut weaker = proposal();
    weaker.nodes[0].edges.clear();
    weaker.nodes[0].content = "不应写入的改述".into();
    let moved = vault
        .apply_organizer(path, NOTE, &first.state, weaker)
        .unwrap();
    assert!(moved.preserve_evidence);
    assert_eq!(moved.state.path(), path);
    assert_eq!(
        fs::read_to_string(tmp.path().join(CASE)).unwrap(),
        original.replace(PATH, path)
    );
    let again = vault
        .apply_organizer(path, NOTE, &moved.state, proposal())
        .unwrap();
    assert_eq!(again.node_ids, first.node_ids);
    assert!(again.review.is_empty() && again.mutation_id.is_none());
}

#[test]
fn source_rename_works_for_both_external_and_desktop_moves() {
    let (tmp, mut vault) = fixture();
    let first = vault
        .apply_organizer(PATH, NOTE, &OrganizerState::default(), proposal())
        .unwrap();
    fs::rename(
        tmp.path().join("Inbox/club.md"),
        tmp.path().join("外部重命名.md"),
    )
    .unwrap();
    let external = "sources/外部重命名.md";
    let moved = vault
        .apply_organizer(external, NOTE, &first.state, proposal())
        .unwrap();
    assert_eq!(moved.node_ids, first.node_ids);
    assert_eq!(moved.state.path(), external);
    assert!(!fs::read_to_string(tmp.path().join(CASE))
        .unwrap()
        .contains(PATH));
    let renamed = "sources/New title.md";
    vault.move_source(external, renamed, false).unwrap();
    let updated = vault
        .apply_organizer(renamed, NOTE, &moved.state, proposal())
        .unwrap();
    assert!(updated.mutation_id.is_none() && updated.review.is_empty());
    assert_eq!(updated.node_ids, first.node_ids);
    assert!(fs::read_to_string(tmp.path().join(CASE))
        .unwrap()
        .contains("sources/New title.md#L3"));
}

#[test]
fn review_preserves_manual_edits_missing_checkpoints_and_omitted_nodes() {
    let (tmp, mut vault) = fixture();
    let initial = vault
        .apply_organizer(PATH, NOTE, &OrganizerState::default(), proposal())
        .unwrap();
    let file = tmp.path().join(CASE);
    let raw = fs::read_to_string(&file).unwrap();
    let lost = vault
        .apply_organizer(PATH, NOTE, &OrganizerState::default(), proposal())
        .unwrap();
    assert_eq!(lost.review.len(), 2);
    assert!(lost.mutation_id.is_none());
    let omitted = vault
        .apply_organizer(
            PATH,
            NOTE,
            &initial.state,
            OrganizerProposal { nodes: Vec::new() },
        )
        .unwrap();
    assert_eq!(omitted.review.len(), 2);
    assert_eq!(omitted.state, initial.state);
    assert_eq!(fs::read_to_string(&file).unwrap(), raw);
    let manual = raw.replace(
        "  - <- causes:",
        "  - -> links: #external-001\n  - <- causes:",
    );
    fs::write(&file, &manual).unwrap();
    let conflict = vault
        .apply_organizer(PATH, NOTE, &initial.state, proposal())
        .unwrap();
    assert_eq!(conflict.review, [initial.node_ids[0].clone()]);
    assert!(conflict.mutation_id.is_none());
    assert_eq!(fs::read_to_string(file).unwrap(), manual);
}

#[test]
fn manual_sources_are_context_and_never_automatic_edit_targets() {
    let (tmp, mut vault) = fixture();
    let file = tmp.path().join(".keystave/cases/manual.md");
    let mut manual = "---\ncase_id: manual\ntitle: Manual\n---\n".to_owned();
    let ids: Vec<_> = (1..=35).map(|i| format!("human-{i:02}")).collect();
    for id in &ids {
        manual += &format!("- [fact] #{id} No overlap {id}\n  - @source: {PATH}#L3 \"Club\"\n");
    }
    fs::write(&file, &manual).unwrap();
    let context = vault
        .organizer_context(PATH, &OrganizerState::default())
        .unwrap();
    assert!(ids
        .iter()
        .all(|id| context.iter().any(|n| !n.owned && &n.id == id)));
    let result = vault
        .apply_organizer(PATH, NOTE, &OrganizerState::default(), proposal())
        .unwrap();
    assert_eq!(result.review, ids);
    assert_eq!(fs::read_to_string(file).unwrap(), manual);
}

#[test]
fn validation_is_atomic_and_never_hijacks_an_existing_document() {
    let (tmp, mut vault) = fixture();
    let mut invalids = Vec::new();
    for relation in ["falsifies", "supersedes", "unknown"] {
        let mut bad = proposal();
        bad.nodes[0].edges[0].relation = relation.into();
        invalids.push(bad);
    }
    for target in ["missing", "meeting"] {
        let mut bad = proposal();
        bad.nodes[0].edges[0].target = target.into();
        invalids.push(bad);
    }
    let mut multiline = proposal();
    multiline.nodes[1].content = "one\n- [fact] #extra two".into();
    invalids.push(multiline);
    let mut out_of_range = proposal();
    out_of_range.nodes[1].line_end = 30;
    invalids.push(out_of_range);
    let mut duplicate = proposal();
    duplicate.nodes[1].key = "meeting".into();
    invalids.push(duplicate);
    assert!(serde_json::from_value::<OrganizerProposal>(
        json!({"nodes":[], "case_id":"arbitrary"})
    )
    .is_err());
    for bad in invalids {
        assert!(vault
            .apply_organizer(PATH, NOTE, &OrganizerState::default(), bad)
            .is_err());
    }
    assert!(vault
        .apply_organizer(PATH, "stale bytes", &OrganizerState::default(), proposal())
        .is_err());
    let file = tmp.path().join(CASE);
    assert!(!file.exists());
    let user = "---\ncase_id: organized-notes\ntitle: My notes\n---\nLocal-only content\n";
    fs::write(&file, user).unwrap();
    assert!(vault
        .apply_organizer(PATH, NOTE, &OrganizerState::default(), proposal())
        .is_err());
    assert_eq!(fs::read_to_string(file).unwrap(), user);
}

#[test]
fn a_semantic_hit_is_a_read_only_target_bound_to_the_full_current_node() {
    use keystave_core::semantic::OrganizerHit;
    let (tmp, mut vault) = fixture();
    let file = tmp.path().join(".keystave/cases/manual.md");
    let prefix = "甲".repeat(2200);
    let save = |suffix: &str| {
        fs::write(
            &file,
            format!("---\ncase_id: manual\ntitle: Manual\n---\n- [fact] #prior {prefix}{suffix}\n"),
        )
        .unwrap();
    };
    save("住宅区晚间禁止喧哗");
    let state = OrganizerState::default();
    let regular = vault.organizer_context(PATH, &state).unwrap();
    assert!(regular.iter().all(|n| n.id != "prior"));
    let hit = OrganizerHit {
        node_id: "prior".into(),
        excerpt: "住宅区晚间禁止喧哗".into(),
    };
    let (context, matches) = vault.organizer_matches(&[hit]).unwrap();
    assert_eq!(context.len(), 1);
    assert_eq!(context[0].content, "住宅区晚间禁止喧哗");
    assert!(!context[0].owned);

    let mut linked = proposal();
    linked.nodes[0].edges.push(OrganizerEdge {
        relation: "links".into(),
        target: "prior".into(),
    });
    assert!(vault
        .apply_organizer(PATH, NOTE, &state, linked.clone())
        .is_err());
    let mut overwrite = linked.clone();
    overwrite.nodes[0].key = "prior".into();
    assert!(vault
        .apply_organizer_with_matches(PATH, NOTE, &state, overwrite, &matches)
        .is_err());

    // A simultaneous external edit may leave the entire prefix intact.
    save("住宅区暂停开放");
    assert!(vault
        .apply_organizer_with_matches(PATH, NOTE, &state, linked.clone(), &matches)
        .is_err());
    assert!(!tmp.path().join(CASE).exists());
    let unchanged = fs::read(&file).unwrap();
    let first = vault
        .apply_organizer_with_matches(PATH, NOTE, &state, proposal(), &matches)
        .unwrap();
    assert_eq!(
        first.edges, 1,
        "unused stale candidates must not block a save"
    );
    let (_, fresh) = vault
        .organizer_matches(&[OrganizerHit {
            node_id: "prior".into(),
            excerpt: String::new(),
        }])
        .unwrap();
    let saved = vault
        .apply_organizer_with_matches(PATH, NOTE, &first.state, linked, &fresh)
        .unwrap();
    assert_eq!(saved.edges, 1);
    assert!(saved
        .candidates
        .contains(&(saved.aliases["meeting"].clone(), "prior".into())));
    assert!(!fs::read_to_string(tmp.path().join(CASE))
        .unwrap()
        .contains("-> links: #prior"));
    assert_eq!(fs::read(file).unwrap(), unchanged);
}

mod link_review {
    use super::*;
    use keystave_core::vault::{organizer_revision, OrganizerLink};
    use std::collections::BTreeMap;

    fn link(from: &str, target: &str, relation: &str) -> OrganizerLink {
        OrganizerLink {
            from: from.into(),
            target: target.into(),
            relation: relation.into(),
        }
    }

    fn revisions(vault: &Vault) -> BTreeMap<String, String> {
        vault
            .organizer_graph()
            .unwrap()
            .iter()
            .map(|node| (node.id.clone(), organizer_revision(node)))
            .collect()
    }

    fn history(vault: &Vault) -> i64 {
        vault
            .db()
            .connection()
            .query_row("SELECT count(*) FROM mutation_log", [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn backfill_merges_once_across_notes_and_keeps_both_checkpoints_for_undo() {
        let (tmp, mut vault) = fixture();
        let manual = tmp.path().join(".keystave/cases/manual.md");
        let external = "---\ncase_id: manual\ntitle: Manual\n---\n- [fact] #hours 借阅室八点开门\n- [fact] #draft (folded) 隐藏\n- [fact] #retired (falsified @2026-01-03) 作废\n";
        fs::write(&manual, external).unwrap();
        let club = vault
            .apply_organizer(PATH, NOTE, &OrganizerState::default(), proposal())
            .unwrap();
        let meeting = &club.aliases["meeting"];
        let reason = &club.aliases["reason"];
        let path = "sources/Inbox/last-bus.md";
        let text = "晚班车九点收班。";
        vault.create_source_document(path, text).unwrap();
        let mut bus = proposal();
        bus.nodes.truncate(1);
        bus.nodes[0].line_start = 1;
        bus.nodes[0].line_end = 1;
        bus.nodes[0].content = text.into();
        bus.nodes[0].edges.clear();
        let last = vault
            .apply_organizer(path, text, &OrganizerState::default(), bus)
            .unwrap();
        let bus_id = &last.node_ids[0];
        let states = BTreeMap::from([(PATH.to_owned(), club.state), (path.to_owned(), last.state)]);
        let graph = vault.organizer_graph().unwrap();
        assert_eq!(graph.len(), 4);
        assert!(graph.iter().all(|n| !n.owned));
        let node = graph.iter().find(|n| n.id == *meeting).unwrap();
        assert_eq!(node.edges[0].relation, "causes");
        assert_eq!(&node.edges[0].target, reason);
        let mut reordered = node.clone();
        reordered.edges.clear();
        reordered.sources = vec![format!("{PATH}#L12-L13")];
        reordered.owned = true;
        assert_eq!(organizer_revision(node), organizer_revision(&reordered));
        reordered.sources = vec![format!("{path}#L12")];
        assert_ne!(organizer_revision(node), organizer_revision(&reordered));
        let expected = revisions(&vault);
        let before = fs::read(tmp.path().join(CASE)).unwrap();
        let count = history(&vault);
        let links = [
            link(bus_id, meeting, "links"),
            link(bus_id, meeting, "links"),
            link(meeting, bus_id, "links"),
            link(meeting, "hours", "depends_on"),
            link(meeting, reason, "links"),
        ];
        let updated = vault
            .apply_organizer_links(&states, &expected, &links)
            .unwrap();
        assert_ne!(states[PATH], updated[PATH]);
        assert_ne!(states[path], updated[path]);
        assert_eq!(vault.organizer_writable_nodes(&updated).unwrap().len(), 3);
        assert_eq!(history(&vault), count + 1);
        let written = fs::read_to_string(tmp.path().join(CASE)).unwrap();
        assert!(written.contains(&format!("<- causes: #{reason}")));
        assert!(written.contains(&format!("-> links: #{meeting}")));
        assert!(written.contains("<- depends_on: #hours"));
        assert_eq!(written.matches("-> links:").count(), 1);
        assert_eq!(fs::read_to_string(&manual).unwrap(), external);
        assert_eq!(
            fs::read_to_string(tmp.path().join("Inbox/club.md")).unwrap(),
            NOTE
        );
        assert_eq!(revisions(&vault), expected);
        assert_eq!(
            vault
                .apply_organizer_links(&updated, &expected, &links)
                .unwrap(),
            updated
        );
        assert_eq!(
            vault
                .apply_organizer_links(&updated, &expected, &[])
                .unwrap(),
            updated
        );

        // Re-extracting the other end must not add a matching reverse edge.
        let mut again = proposal();
        again.nodes[0].edges.extend([
            OrganizerEdge {
                target: bus_id.clone(),
                relation: "links".into(),
            },
            OrganizerEdge {
                target: "hours".into(),
                relation: "depends_on".into(),
            },
        ]);
        let result = vault
            .apply_organizer(PATH, NOTE, &updated[PATH], again)
            .unwrap();
        assert!(result.mutation_id.is_none());
        assert_eq!(result.edges, 2);
        assert_eq!(history(&vault), count + 1);
        vault.undo_mutation(None).unwrap();
        assert_eq!(fs::read(tmp.path().join(CASE)).unwrap(), before);
        assert!(vault
            .apply_organizer_links(&updated, &expected, &links)
            .is_err());
    }

    #[test]
    fn link_review_can_replace_and_retire_only_the_leased_managed_edge() {
        let (tmp, mut vault) = fixture();
        let file = tmp.path().join(CASE);
        let manual = tmp.path().join(".keystave/cases/manual.md");
        let external =
            "---\ncase_id: manual\ntitle: Manual\n---\n- [fact] #hours Available until nine\n";
        fs::write(&manual, external).unwrap();
        let club = vault
            .apply_organizer(PATH, NOTE, &OrganizerState::default(), proposal())
            .unwrap();
        let meeting = &club.aliases["meeting"];
        let reason = &club.aliases["reason"];
        let states = BTreeMap::from([(PATH.into(), club.state)]);
        let original = fs::read_to_string(&file).unwrap();
        let expected = revisions(&vault);
        let related = link(meeting, "hours", "links");
        let dependency = link(meeting, "hours", "depends_on");
        let accepted = vault
            .apply_organizer_links(&states, &expected, std::slice::from_ref(&related))
            .unwrap();
        let written = fs::read_to_string(&file).unwrap();
        // An omitted cross-note edge survives the extraction stage.
        let saved = vault
            .apply_organizer(PATH, NOTE, &accepted[PATH], proposal())
            .unwrap();
        assert!(saved.mutation_id.is_none());
        for invalid in [
            link(meeting, "hours", "supports"),
            link("hours", meeting, "links"),
            link(meeting, reason, "causes"),
        ] {
            assert!(vault
                .reconcile_organizer_links(&accepted, &expected, &[], &[invalid])
                .is_err());
            assert_eq!(fs::read_to_string(&file).unwrap(), written);
        }
        let changed = vault
            .reconcile_organizer_links(
                &accepted,
                &expected,
                std::slice::from_ref(&dependency),
                &[related],
            )
            .unwrap();
        let revised = fs::read_to_string(&file).unwrap();
        assert!(revised.contains("<- depends_on: #hours"));
        assert!(!revised.contains("-> links: #hours"));
        assert!(revised.contains(&format!("<- causes: #{reason}")));
        vault
            .reconcile_organizer_links(&changed, &expected, &[], &[dependency])
            .unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), original);
        assert_eq!(fs::read_to_string(&manual).unwrap(), external);
        vault.undo_mutation(None).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), revised);
    }

    #[test]
    fn link_review_rejects_stale_evidence_untrusted_targets_and_manual_changes_atomically() {
        let (tmp, mut vault) = fixture();
        let manual = tmp.path().join(".keystave/cases/manual.md");
        let external = "---\ncase_id: manual\ntitle: Manual\n---\n- [fact] #hours 开放至夜间九点\n";
        fs::write(&manual, external).unwrap();
        let club = vault
            .apply_organizer(PATH, NOTE, &OrganizerState::default(), proposal())
            .unwrap();
        let meeting = &club.aliases["meeting"];
        let states = BTreeMap::from([(PATH.into(), club.state)]);
        let expected = revisions(&vault);
        let count = history(&vault);
        let main = tmp.path().join(CASE);
        let before = fs::read_to_string(&main).unwrap();
        let valid = link(meeting, "hours", "supports");
        for bad in [
            link("hours", meeting, "links"),
            link(meeting, "ghost", "links"),
            link(meeting, meeting, "links"),
            link(meeting, "hours", "falsifies"),
        ] {
            assert!(vault
                .apply_organizer_links(&states, &expected, &[valid.clone(), bad])
                .is_err());
        }
        let source = tmp.path().join("Inbox/club.md");
        fs::write(&source, NOTE.replace("七点半", "九点半")).unwrap();
        assert!(vault
            .apply_organizer_links(&states, &expected, &[])
            .is_err());
        fs::write(&source, NOTE).unwrap();
        fs::write(&manual, external.replace("九点", "十点")).unwrap();
        assert!(vault
            .apply_organizer_links(&states, &expected, &[])
            .is_err());
        assert_eq!(fs::read_to_string(&main).unwrap(), before);
        fs::write(&manual, external).unwrap();

        // Edge-only changes preserve the content revision, but retire ownership.
        let edited = before.replace("<- causes:", "<- supports:");
        fs::write(&main, &edited).unwrap();
        assert!(!vault
            .organizer_writable_nodes(&states)
            .unwrap()
            .contains(meeting));
        assert!(vault
            .apply_organizer_links(&states, &expected, &[valid])
            .is_err());
        assert_eq!(fs::read_to_string(main).unwrap(), edited);
        assert_eq!(history(&vault), count);
    }

    #[test]
    fn opposite_alias_links_are_one_edge_and_read_only_aliases_do_not_escape() {
        let (_tmp, mut vault) = fixture();
        let mut both = proposal();
        both.nodes[0].edges[0].relation = "links".into();
        both.nodes[1].edges.push(OrganizerEdge {
            target: "meeting".into(),
            relation: "links".into(),
        });
        let first = vault
            .apply_organizer(PATH, NOTE, &OrganizerState::default(), both.clone())
            .unwrap();
        assert_eq!(first.edges, 1);
        assert_eq!(first.aliases.len(), 2);
        assert_eq!(
            vault
                .organizer_graph()
                .unwrap()
                .iter()
                .map(|n| n.edges.len())
                .sum::<usize>(),
            1
        );
        let second = "sources/Inbox/second.md";
        vault.create_source_document(second, NOTE).unwrap();
        let copied = vault
            .apply_organizer(second, NOTE, &OrganizerState::default(), both)
            .unwrap();
        assert!(copied.aliases.is_empty());
    }
}

mod topics {
    use super::*;
    use keystave_core::vault::{organizer_revision, OrganizerLink};
    use std::collections::BTreeMap;

    fn split() -> OrganizerProposal {
        let mut p = proposal();
        p.nodes[0].topic = "夜读会".into();
        p.nodes[1].topic = "Work hours".into();
        p
    }

    fn files(tmp: &TempDir) -> BTreeMap<String, String> {
        fs::read_dir(tmp.path().join(".keystave/cases"))
            .unwrap()
            .map(|entry| {
                let path = entry.unwrap().path();
                let raw = fs::read_to_string(&path).unwrap();
                let doc = parse_case_markdown(&raw).unwrap();
                assert_eq!(path.file_stem().unwrap(), doc.frontmatter.case_id.as_str());
                (doc.frontmatter.title, raw)
            })
            .collect()
    }

    #[test]
    fn one_note_has_stable_topics_forward_references_and_atomic_undo() {
        let (tmp, mut vault) = fixture();
        let saved = vault
            .apply_organizer(PATH, NOTE, &OrganizerState::default(), split())
            .unwrap();
        assert_eq!(saved.topics, ["Work hours", "夜读会"]);
        assert_eq!(vault.organizer_topics().unwrap(), saved.topics);
        assert!(!tmp.path().join(CASE).exists());
        let first = files(&tmp);
        assert_eq!(first.len(), 2);
        let club = parse_case_markdown(&first["夜读会"]).unwrap();
        assert!(club.frontmatter.case_id.starts_with("topic-夜读会-"));
        assert_eq!(club.nodes.len(), 1);
        assert_eq!(club.nodes[0].sources, [format!("{PATH}#L3")]);
        assert_eq!(
            club.nodes[0].resolved_edges()[0].source_id,
            saved.aliases["reason"]
        );
        assert!(first["Work hours"].contains(&saved.aliases["reason"]));
        vault.rebuild().unwrap();
        assert_eq!(
            vault.recall(&RecallRequest::default()).unwrap().edges.len(),
            1
        );
        assert_eq!(
            vault
                .organizer_context(PATH, &saved.state)
                .unwrap()
                .iter()
                .filter(|n| n.owned)
                .count(),
            2
        );
        let lost = vault
            .apply_organizer(PATH, NOTE, &OrganizerState::default(), split())
            .unwrap();
        assert_eq!(lost.review.len(), 2);
        assert!(lost.mutation_id.is_none());

        // Model topic drift cannot move old nodes. Both edits share one undo.
        let mut update = split();
        for node in &mut update.nodes {
            node.key = saved.aliases[&node.key].clone();
            for edge in &mut node.edges {
                edge.target = saved.aliases[&edge.target].clone();
            }
            node.topic = "Different suggestion".into();
        }
        let replay = vault
            .apply_organizer(PATH, NOTE, &saved.state, update.clone())
            .unwrap();
        assert_eq!(replay.state, saved.state);
        assert!(replay.mutation_id.is_none());
        update.nodes[0].content = "夜读会时间定为七点半".into();
        update.nodes[1].content = "三名成员七点下班".into();
        let edited = vault
            .apply_organizer(PATH, NOTE, &saved.state, update)
            .unwrap();
        assert_eq!(edited.topics, saved.topics);
        assert_eq!(edited.node_ids, saved.node_ids);
        let second = files(&tmp);
        assert!(second["夜读会"].contains("夜读会时间定为七点半"));
        assert!(second["Work hours"].contains("三名成员七点下班"));
        vault.undo_mutation(edited.mutation_id.as_deref()).unwrap();
        assert_eq!(files(&tmp), first);
        vault.undo_mutation(saved.mutation_id.as_deref()).unwrap();
        assert!(files(&tmp).is_empty());
        assert!(vault.organizer_topics().unwrap().is_empty());
        assert_eq!(
            fs::read_to_string(tmp.path().join("Inbox/club.md")).unwrap(),
            NOTE
        );
    }

    #[test]
    fn a_manual_move_between_topic_files_retires_write_access() {
        let (tmp, mut vault) = fixture();
        let saved = vault
            .apply_organizer(PATH, NOTE, &OrganizerState::default(), split())
            .unwrap();
        let before = files(&tmp);
        let path = |title: &str| {
            let id = parse_case_markdown(&before[title])
                .unwrap()
                .frontmatter
                .case_id;
            tmp.path().join(format!(".keystave/cases/{id}.md"))
        };
        let (remaining, moved) = before["Work hours"].split_once("- [fact]").unwrap();
        fs::write(path("Work hours"), remaining).unwrap();
        fs::write(
            path("夜读会"),
            format!("{}\n- [fact]{moved}", before["夜读会"]),
        )
        .unwrap();
        let manual = files(&tmp);
        vault.rebuild().unwrap();
        let result = vault
            .apply_organizer(PATH, NOTE, &saved.state, split())
            .unwrap();
        assert_eq!(result.review, [saved.aliases["reason"].clone()]);
        assert!(result.mutation_id.is_none());
        assert_eq!(files(&tmp), manual);
        let states = BTreeMap::from([(PATH.into(), saved.state)]);
        let writable = vault.organizer_writable_nodes(&states).unwrap();
        assert_eq!(writable.len(), 1);
        assert!(writable.contains(&saved.aliases["meeting"]));
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_cannot_redirect_topic_writes_into_the_source_folder() {
        let (tmp, mut vault) = fixture();
        let cases = tmp.path().join(".keystave/cases");
        let source_dir = tmp.path().join("Other notes");
        fs::create_dir(&source_dir).unwrap();
        fs::remove_dir(&cases).unwrap();
        std::os::unix::fs::symlink(&source_dir, &cases).unwrap();
        assert!(vault
            .apply_organizer(PATH, NOTE, &OrganizerState::default(), split())
            .is_err());
        assert_eq!(fs::read_dir(source_dir).unwrap().count(), 0);
    }

    #[test]
    fn matching_topics_reuse_one_case_and_link_review_spans_topics() {
        let (tmp, mut vault) = fixture();
        let saved = vault
            .apply_organizer(PATH, NOTE, &OrganizerState::default(), split())
            .unwrap();
        let path = "sources/second.md";
        vault.create_source_document(path, NOTE).unwrap();
        let mut another = split();
        another.nodes[1].topic = "  WORK   hours ".into();
        another.nodes[0].content = "周五讨论书单".into();
        another.nodes[1].content = "团队五点结束会议".into();
        let second = vault
            .apply_organizer(path, NOTE, &OrganizerState::default(), another)
            .unwrap();
        assert_eq!(second.topics, saved.topics);
        let before = files(&tmp);
        assert_eq!(before.len(), 2);
        for raw in before.values() {
            assert_eq!(parse_case_markdown(raw).unwrap().nodes.len(), 2);
        }
        let states = BTreeMap::from([(PATH.into(), saved.state), (path.into(), second.state)]);
        let expected = vault
            .organizer_graph()
            .unwrap()
            .iter()
            .map(|n| (n.id.clone(), organizer_revision(n)))
            .collect();
        let links = [
            OrganizerLink {
                from: saved.aliases["meeting"].clone(),
                target: second.aliases["reason"].clone(),
                relation: "supports".into(),
            },
            OrganizerLink {
                from: saved.aliases["reason"].clone(),
                target: second.aliases["meeting"].clone(),
                relation: "links".into(),
            },
        ];
        let updated = vault
            .apply_organizer_links(&states, &expected, &links)
            .unwrap();
        assert_eq!(vault.organizer_writable_nodes(&updated).unwrap().len(), 4);
        assert_eq!(vault.organizer_writable_nodes(&states).unwrap().len(), 2);
        let after = files(&tmp);
        assert!(after["夜读会"].contains("<- supports:"));
        assert!(after["Work hours"].contains("-> links:"));
        let reverted = vault
            .reconcile_organizer_links(&updated, &expected, &[], &links)
            .unwrap();
        assert_eq!(reverted, states);
        assert_eq!(files(&tmp), before);
        vault.undo().unwrap();
        assert_eq!(files(&tmp), after);
        vault.undo().unwrap();
        assert_eq!(files(&tmp), before);
        vault.undo_mutation(second.mutation_id.as_deref()).unwrap();
        assert_eq!(files(&tmp).len(), 2);
    }

    #[test]
    fn topic_labels_never_select_paths_and_collisions_block_the_whole_proposal() {
        let (tmp, mut vault) = fixture();
        let mut p = split();
        p.nodes[0].topic = "../manual".into();
        let file = tmp.path().join(".keystave/cases/manual.md");
        let manual = "---\ncase_id: manual\ntitle: Manual\n---\nMy notes\n";
        fs::write(&file, manual).unwrap();
        let saved = vault
            .apply_organizer(PATH, NOTE, &OrganizerState::default(), p.clone())
            .unwrap();
        let first = files(&tmp);
        assert_eq!(first["Manual"], manual);
        let doc = parse_case_markdown(&first["../manual"]).unwrap();
        assert!(doc.frontmatter.case_id.starts_with("topic-manual-"));
        vault.undo_mutation(saved.mutation_id.as_deref()).unwrap();

        let id = doc.frontmatter.case_id;
        let conflict = tmp.path().join(format!(".keystave/cases/{id}.md"));
        let content = format!("---\ncase_id: {id}\ntitle: Handwritten\n---\nPreserve me\n");
        fs::write(&conflict, &content).unwrap();
        assert!(vault
            .apply_organizer(PATH, NOTE, &OrganizerState::default(), p)
            .is_err());
        assert_eq!(fs::read_to_string(conflict).unwrap(), content);
        assert_eq!(files(&tmp).len(), 2);
        assert!(vault.organizer_topics().unwrap().is_empty());
        for bad in [" ", "Injected\ntags: []", &"X".repeat(81)] {
            let mut bad_topic = split();
            bad_topic.nodes[1].topic = bad.into();
            assert!(vault
                .apply_organizer(PATH, NOTE, &OrganizerState::default(), bad_topic)
                .is_err());
            assert_eq!(files(&tmp).len(), 2);
        }
    }

    #[test]
    fn legacy_checkpoint_survives_new_topic_and_second_file_failure_rolls_back_both() {
        let (tmp, mut vault) = fixture();
        let mut legacy = proposal();
        legacy.nodes.remove(0);
        let first = vault
            .apply_organizer(PATH, NOTE, &OrganizerState::default(), legacy)
            .unwrap();
        let before = files(&tmp);
        let mut update = split();
        update.nodes[1].content = "三人均在七点下班".into();
        update.nodes[1].key = first.node_ids[0].clone();
        update.nodes[0].edges[0].target = first.node_ids[0].clone();
        vault
            .db()
            .connection()
            .execute_batch(
                "CREATE TEMP TRIGGER stop_second BEFORE INSERT ON cases
             WHEN NEW.case_id LIKE 'topic-%' BEGIN SELECT RAISE(ABORT,'second'); END;",
            )
            .unwrap();
        assert!(vault
            .apply_organizer(PATH, NOTE, &first.state, update.clone())
            .is_err());
        assert_eq!(files(&tmp), before);
        assert_eq!(vault.organizer_graph().unwrap().len(), 1);
        vault
            .db()
            .connection()
            .execute_batch("DROP TRIGGER stop_second")
            .unwrap();
        let result = vault
            .apply_organizer(PATH, NOTE, &first.state, update)
            .unwrap();
        assert_eq!(result.topics, ["Organized notes", "夜读会"]);
        assert_eq!(vault.organizer_topics().unwrap(), ["夜读会"]);
        assert_eq!(files(&tmp).len(), 2);
        assert!(files(&tmp)["Organized notes"].contains("三人均在七点下班"));
        assert!(files(&tmp)["夜读会"].contains(&first.node_ids[0]));
        vault.undo_mutation(result.mutation_id.as_deref()).unwrap();
        assert_eq!(files(&tmp), before);
    }
}
