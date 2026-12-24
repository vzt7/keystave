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
    assert_eq!((next.node_ids.len(), next.edges), (1, 1));
    let graph = vault.recall(&RecallRequest::default()).unwrap();
    assert_eq!(graph.nodes.len(), 3);
    assert_eq!(graph.edges.len(), 2);
    let before = fs::read(tmp.path().join(CASE)).unwrap();
    note.nodes[0].key = first.node_ids[1].clone();
    assert!(vault.apply_organizer(bus, text, &next.state, note).is_err());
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
    assert_eq!(saved.edges, 2);
    assert!(fs::read_to_string(tmp.path().join(CASE))
        .unwrap()
        .contains("-> links: #prior"));
    assert_eq!(fs::read(file).unwrap(), unchanged);
}
