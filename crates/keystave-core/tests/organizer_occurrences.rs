//! Reconcile repeated causes and possible handoffs across separate sources.
use keystave_core::{
    vault::{OrganizerEdge, OrganizerNode, OrganizerProposal, OrganizerResult},
    Vault,
};

const BEFORE: &str = "接触器焊死";
const FUSE: &str = "保险丝熔断";
const AFTER: &str = "PLC断电";
const ALARM: &str = "声光报警";

fn add(vault: &mut Vault, number: usize, labels: &[&str]) -> OrganizerResult {
    let path = format!("sources/case-{number}.md");
    let text = labels.join("导致");
    vault.create_source_document(&path, &text).unwrap();
    vault
        .apply_organizer(&path, &text, &Default::default(), proposal(number, labels))
        .unwrap()
}

fn proposal(number: usize, labels: &[&str]) -> OrganizerProposal {
    let mut nodes: Vec<_> = labels
        .iter()
        .enumerate()
        .map(|(i, &label)| OrganizerNode {
            key: format!("n{i}"),
            kind: "fact".into(),
            topic: "设施故障".into(),
            content: label.to_owned(),
            line_start: 1,
            line_end: 1,
            edges: i
                .checked_sub(1)
                .map(|j| OrganizerEdge {
                    relation: "causes".into(),
                    target: format!("n{j}"),
                })
                .into_iter()
                .collect(),
        })
        .collect();
    if number % 2 == 1 {
        nodes.reverse();
    }
    OrganizerProposal { nodes }
}

#[test]
fn local_keys_at_either_end_of_a_split_chain_surface_the_crossing_for_review() {
    for reverse in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let first = &[BEFORE, FUSE][..];
        let second = &[FUSE, AFTER, ALARM][..];
        let (a, b) = if reverse {
            (second, first)
        } else {
            (first, second)
        };
        let old = add(&mut vault, 0, a);
        let new = add(&mut vault, 1, b);
        let (result, cause) = if reverse {
            (&old.aliases["n1"], &new.aliases["n1"])
        } else {
            (&new.aliases["n1"], &old.aliases["n1"])
        };
        let expected = if reverse {
            (cause.clone(), result.clone())
        } else {
            (result.clone(), cause.clone())
        };
        assert_eq!(new.junctions.into_iter().collect::<Vec<_>>(), [expected]);
        assert!(new.review.contains(result) && new.review.contains(cause));
        assert!(new.candidates.is_empty());
        let graph = vault.organizer_graph().unwrap();
        assert_eq!(graph.len(), 5);
        assert_eq!(graph.iter().map(|n| n.edges.len()).sum::<usize>(), 3);
        for (number, ids) in [(0, old.aliases), (1, new.aliases)] {
            for id in ids.values() {
                let item = graph.iter().find(|n| n.id == *id).unwrap();
                assert_eq!(item.sources, [format!("sources/case-{number}.md#L1")]);
            }
        }
    }
}

#[test]
fn a_shared_path_with_distinct_ends_nominates_only_the_missing_continuation() {
    for reverse in [false, true] {
        for steps in [2, 3] {
            let tmp = tempfile::tempdir().unwrap();
            let mut vault = Vault::init_bare(tmp.path()).unwrap();
            let chain = [BEFORE, FUSE, AFTER, ALARM, "机组停机"];
            let left = &chain[..=steps];
            let right = &chain[1..=steps + 1];
            let (a, b) = if reverse {
                (right, left)
            } else {
                (left, right)
            };
            let old = add(&mut vault, 0, a);
            let new = add(&mut vault, 1, b);
            let key = format!("n{}", if reverse { 0 } else { steps });
            let pair = (new.aliases[&key].clone(), old.aliases[&key].clone());
            assert_eq!(new.junctions, [pair.clone()].into());
            assert_eq!(new.review.len(), 2);
            assert!(new.review.contains(&pair.0) && new.review.contains(&pair.1));
            assert!(new.candidates.is_empty());
            assert_eq!(new.edges, steps);
            assert_eq!(vault.organizer_graph().unwrap().len(), 2 * (steps + 1));
            let copy = add(&mut vault, 2, b);
            assert!(copy.mutation_id.is_none() && copy.junctions.is_empty());
        }
    }
}

#[test]
fn the_visible_boundary_still_matters_after_its_neighbor_leaves_the_recent_set() {
    for reverse in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let left = ["Contactor jammed", "Fuse tripped"];
        let right = ["Fuse tripped", "PLC unpowered"];
        let (a, b) = if reverse {
            (right, left)
        } else {
            (left, right)
        };
        let old = add(&mut vault, 0, &a);
        for i in 1..=12 {
            add(&mut vault, i, &[&format!("Factory weather record {i}")]);
        }
        let path = "sources/incident.md";
        let text = b.join(" led to ");
        vault.create_source_document(path, &text).unwrap();
        let context = vault.organizer_context(path, &Default::default()).unwrap();
        let key = if reverse { "n0" } else { "n1" };
        let boundary = &old.aliases[key];
        assert!(context.iter().any(|n| n.id == *boundary));
        let hidden = &old.aliases[if reverse { "n1" } else { "n0" }];
        assert!(!context.iter().any(|n| n.id == *hidden));
        let saved = vault
            .apply_organizer(path, &text, &Default::default(), proposal(13, &b))
            .unwrap();
        assert_eq!(
            saved.junctions,
            [(saved.aliases[key].clone(), boundary.clone())].into()
        );
        assert_eq!(saved.review.len(), 2);
        assert!(!saved.review.contains(hidden) && saved.candidates.is_empty());
    }
}

#[test]
fn two_independent_chains_sharing_an_entire_hop_do_not_create_a_junction() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    add(&mut vault, 0, &["甲厂短路", FUSE, AFTER, "甲厂停机"]);
    let new = add(&mut vault, 1, &["乙厂短路", FUSE, AFTER, "乙厂停机"]);
    assert_eq!((new.node_ids.len(), new.edges), (4, 3));
    assert!(new.junctions.is_empty() && new.review.is_empty());
}

#[test]
fn two_possible_predecessors_of_a_shared_path_only_surface_a_manual_review() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let first = add(&mut vault, 0, &["甲厂短路", FUSE, AFTER]);
    let second = add(&mut vault, 1, &["乙厂短路", FUSE, AFTER]);
    let new = add(&mut vault, 2, &[FUSE, AFTER, ALARM]);
    assert!(new.junctions.is_empty() && new.candidates.is_empty());
    assert_eq!(new.review.len(), 3);
    for item in [&first, &second, &new] {
        assert!(new.review.contains(&item.aliases["n2"]));
    }
}

#[test]
fn duplicate_lookup_uses_connected_ids_even_if_the_first_text_match_is_another_report() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let first = add(&mut vault, 0, &[BEFORE, FUSE]);
    let other = add(&mut vault, 1, &[FUSE, AFTER]);
    assert_ne!(first.aliases["n1"], other.aliases["n0"]);
    for i in 2..=30 {
        let copy = add(&mut vault, i, &[FUSE, AFTER]);
        assert!(copy.mutation_id.is_none() && copy.node_ids.is_empty());
        assert!(copy.junctions.is_empty());
        assert_eq!(copy.review.len(), 2);
        assert!(other.aliases.values().all(|id| copy.review.contains(id)));
    }
    assert_eq!(vault.organizer_graph().unwrap().len(), 4);
}

#[test]
fn two_unconnected_fragments_do_not_hide_a_new_complete_chain() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    add(&mut vault, 0, &[BEFORE, FUSE]);
    add(&mut vault, 1, &[FUSE, AFTER]);
    let full = add(&mut vault, 2, &[BEFORE, FUSE, AFTER]);
    assert_eq!((full.node_ids.len(), full.edges), (3, 2));
    assert!(full.junctions.is_empty() && full.review.is_empty());
    let copy = add(&mut vault, 3, &[BEFORE, FUSE, AFTER]);
    assert!(copy.mutation_id.is_none());
    assert!(full.aliases.values().all(|id| copy.review.contains(id)));
}

#[test]
fn independent_events_sharing_a_middle_step_do_not_create_junctions() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let one = add(&mut vault, 0, &["甲厂短路", FUSE, "甲厂停机"]);
    let two = add(&mut vault, 1, &["乙厂短路", FUSE, "乙厂停机"]);
    assert_ne!(one.aliases["n1"], two.aliases["n1"]);
    assert_eq!((two.node_ids.len(), two.edges), (3, 2));
    assert!(two.junctions.is_empty() && two.review.is_empty());
}

#[test]
fn a_bare_junction_uses_only_compatible_predecessors_and_never_guesses_between_them() {
    for both_incoming in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let first = if both_incoming {
            add(&mut vault, 0, &["线路短路", FUSE])
        } else {
            add(&mut vault, 0, &[FUSE, ALARM])
        };
        let second = add(&mut vault, 1, &[BEFORE, FUSE]);
        let new = add(&mut vault, 2, &[FUSE, AFTER]);
        assert!(new.review.contains(&second.aliases["n1"]));
        assert!(new.review.contains(&new.aliases["n1"]));
        if both_incoming {
            assert!(new.review.contains(&first.aliases["n1"]));
            assert!(new.junctions.is_empty());
        } else {
            assert!(new
                .junctions
                .contains(&(new.aliases["n1"].clone(), second.aliases["n1"].clone())));
            assert_eq!(new.review.len(), 2);
        }
    }
}

#[test]
fn a_single_line_cannot_conflate_two_incidents_but_adjacent_coreference_can_join() {
    for same_event in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let name = if same_event {
            "甲厂1号柜保险丝熔断"
        } else {
            FUSE
        };
        let result = if same_event {
            "甲厂PLC断电"
        } else {
            "乙厂PLC断电"
        };
        let x = "甲厂接触器焊死";
        add(&mut vault, 0, &[x, name]);
        let note = if same_event {
            "甲厂记录：甲厂接触器焊死导致甲厂1号柜保险丝熔断。\n同次事故中，甲厂1号柜保险丝熔断导致甲厂PLC断电。"
        } else {
            "甲厂记录：甲厂接触器焊死导致保险丝熔断。另一起独立事故中，乙厂记录：保险丝熔断导致乙厂PLC断电。"
        };
        let path = "sources/log.md";
        vault.create_source_document(path, note).unwrap();
        let mut p = proposal(2, &[x, name, name, result]);
        p.nodes[2].edges.clear();
        if same_event {
            for n in &mut p.nodes[2..] {
                n.line_start = 2;
                n.line_end = 2;
            }
        }
        let fresh = vault
            .apply_organizer(path, note, &Default::default(), p.clone())
            .unwrap();
        assert_eq!(fresh.aliases["n1"] == fresh.aliases["n2"], same_event);
        let downstream = vault
            .db()
            .find_downstream_dependent_nodes("main", &fresh.aliases["n0"])
            .unwrap();
        assert_eq!(downstream.contains(&fresh.aliases["n3"]), same_event);
        p.nodes.reverse();
        let replay = vault.apply_organizer(path, note, &fresh.state, p).unwrap();
        assert_eq!(fresh.aliases, replay.aliases);
        assert!(replay.mutation_id.is_none());
    }
}

#[test]
fn incident_evidence_survives_restarts_without_copying_prose_or_treating_topic_changes_as_conflicts(
) {
    for (initial, later, conflict) in [
        ("甲厂", "乙厂", true),
        ("甲厂事故 125", "乙厂独立事故 310，与甲厂无关", true),
        ("事故 125", "事故 310", true),
        ("1 号水泵", "2 号水泵", true),
        ("甲厂事故 125", "甲厂事故 125 补录", false),
        ("Plant A", "Plant B", true),
        ("2026年3月9日", "2026-03-09", false),
        ("2026年3月9日", "2026/3/10", true),
        ("前半段", "接下来的观察", false),
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let mut save = |i: usize, scope: &str, labels: &[&str]| {
            let path = format!("sources/incident{i}.md");
            let raw = format!("{scope}：{}。", labels.join("导致"));
            let mut p = proposal(i, labels);
            for n in &mut p.nodes {
                n.topic = format!("部门{}", i);
            }
            vault.create_source_document(&path, &raw).unwrap();
            vault
                .apply_organizer(&path, &raw, &Default::default(), p)
                .unwrap()
        };
        let a = save(0, initial, &[BEFORE, FUSE, AFTER]);
        let b = save(1, later, &[FUSE, AFTER, ALARM]);
        let (effect, cause) = b.junctions.first().unwrap();
        let record = serde_json::to_string(&a.state).unwrap();
        assert!(!record.contains(initial));
        let prior: keystave_core::vault::OrganizerState = serde_json::from_str(&record).unwrap();
        assert_eq!(b.state.conflicts(effect, &prior, cause), conflict);
    }
}

#[test]
fn two_same_line_chains_with_the_same_middle_role_remain_disjoint_on_replay() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let path = "sources/events.md";
    let note = "甲厂短路导致保险丝熔断，随后甲厂停机。乙厂漏水导致保险丝熔断，随后乙厂停机。";
    vault.create_source_document(path, note).unwrap();
    let mut p = proposal(
        0,
        &["甲厂短路", FUSE, "甲厂停机", "乙厂漏水", FUSE, "乙厂停机"],
    );
    p.nodes[3].edges.clear();
    let fresh = vault
        .apply_organizer(path, note, &Default::default(), p.clone())
        .unwrap();
    assert_eq!((fresh.node_ids.len(), fresh.edges), (6, 4));
    assert_ne!(fresh.aliases["n1"], fresh.aliases["n4"]);
    for (cause, result) in [("n0", "n5"), ("n3", "n2")] {
        let downstream = vault
            .db()
            .find_downstream_dependent_nodes("main", &fresh.aliases[cause])
            .unwrap();
        assert!(!downstream.contains(&fresh.aliases[result]));
    }
    p.nodes.reverse();
    let again = vault.apply_organizer(path, note, &fresh.state, p).unwrap();
    assert_eq!(fresh.aliases, again.aliases);
    assert!(again.mutation_id.is_none());
}

#[test]
fn an_identical_full_hop_cannot_deduplicate_across_incompatible_reports() {
    use keystave_core::vault::OrganizerEvidence;
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let mut states = std::collections::BTreeMap::new();
    let mut ids = vec![];
    for (number, site) in ["甲厂", "乙厂", "甲厂", "乙厂"].into_iter().enumerate() {
        let path = format!("sources/report{number}.md");
        let note = format!("{site}：保险丝熔断导致PLC断电。");
        vault.create_source_document(&path, &note).unwrap();
        let next = vault
            .apply_organizer_evidence(
                &path,
                &note,
                &Default::default(),
                proposal(number, &[FUSE, AFTER]),
                OrganizerEvidence {
                    matches: &Default::default(),
                    corrections: &[],
                    peer: &|name| states.get(name),
                },
            )
            .unwrap();
        if number < 2 {
            assert_eq!((next.node_ids.len(), next.edges), (2, 1));
            ids.push(next.node_ids);
            states.insert(path, next.state);
        } else {
            assert!(next.mutation_id.is_none());
            assert_eq!(next.review.len(), 2);
            assert!(ids[number - 2].iter().all(|id| next.review.contains(id)));
        }
    }
}

#[test]
fn an_explicit_separate_incident_distinguishes_repeated_labels_in_one_paragraph() {
    for (prefix, shared) in [("随后", true), ("另一起事故中", false)] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let path = "sources/one.md";
        let raw = format!("短路导致保险丝熔断。{prefix}，保险丝熔断导致停机。");
        vault.create_source_document(path, &raw).unwrap();
        let mut p = proposal(0, &["短路", FUSE, FUSE, "停机"]);
        p.nodes[2].edges.clear();
        let saved = vault
            .apply_organizer(path, &raw, &Default::default(), p)
            .unwrap();
        assert_eq!(saved.aliases["n1"] == saved.aliases["n2"], shared);
    }
}

#[test]
fn an_independent_occurrence_cannot_split_the_other_incident_or_steal_its_id() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let path = "sources/events.md";
    let note = "甲厂事故125：接触器焊死导致保险丝熔断。\n甲厂事故125：保险丝熔断导致PLC断电。\n乙厂事故310：雷击导致保险丝熔断。";
    vault.create_source_document(path, note).unwrap();
    let mut p = proposal(0, &[BEFORE, FUSE, FUSE, AFTER, "雷击", FUSE]);
    for (i, n) in p.nodes.iter_mut().enumerate() {
        n.line_start = i / 2 + 1;
        n.line_end = n.line_start;
        if i % 2 == 0 {
            n.edges.clear();
        }
    }
    let saved = vault
        .apply_organizer(path, note, &Default::default(), p.clone())
        .unwrap();
    assert_eq!((saved.node_ids.len(), saved.edges), (5, 3));
    assert_eq!(saved.aliases["n1"], saved.aliases["n2"]);
    assert_ne!(saved.aliases["n1"], saved.aliases["n5"]);
    for (key, connected) in [("n0", true), ("n4", false)] {
        let downstream = vault
            .db()
            .find_downstream_dependent_nodes("main", &saved.aliases[key])
            .unwrap();
        assert_eq!(downstream.contains(&saved.aliases["n3"]), connected);
    }
    p.nodes.reverse();
    let replay = vault.apply_organizer(path, note, &saved.state, p).unwrap();
    assert_eq!(saved.aliases, replay.aliases);
    assert!(replay.mutation_id.is_none());
}

#[test]
fn a_denied_reference_is_not_a_positive_event_identity() {
    for (prefix, shared) in [
        ("两处并非同一事故", false),
        ("not the same incident", false),
        ("同一事故中", true),
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let path = "sources/events.md";
        let note = format!("接触器焊死导致保险丝熔断。\n{prefix}，保险丝熔断导致PLC断电。");
        vault.create_source_document(path, &note).unwrap();
        let mut p = proposal(0, &[BEFORE, FUSE, FUSE, AFTER]);
        p.nodes[2].edges.clear();
        for n in &mut p.nodes[2..] {
            n.line_start = 2;
            n.line_end = 2;
        }
        let result = vault
            .apply_organizer(path, &note, &Default::default(), p)
            .unwrap();
        assert_eq!(result.aliases["n1"] == result.aliases["n2"], shared);
    }
}

#[test]
fn a_report_qualifier_above_the_citation_is_checked_for_whole_path_reuse() {
    use keystave_core::vault::OrganizerEvidence;
    for (caption, independent) in [
        ("乙厂独立事故310，与甲厂无关。", true),
        ("甲厂另一起独立事故，和前次事故无关。", true),
        ("甲厂事故125 补录：", false),
        ("## 乙厂事故310\n", true),
        ("## 乙厂\n### 事故310\n2026 年值班纪要", true),
        ("## 乙厂事故310\n## 甲厂事故125\n", false),
        ("并非同一事故：", true),
        ("Not the same incident:", true),
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let first = add(&mut vault, 0, &["甲厂事故125：接触器焊死", FUSE, AFTER]);
        let path = "sources/again.md";
        let note = format!("{caption}\n保险丝熔断导致PLC断电。");
        vault.create_source_document(path, &note).unwrap();
        let mut p = proposal(2, &[FUSE, AFTER]);
        for n in &mut p.nodes {
            n.line_start = note.lines().count();
            n.line_end = n.line_start;
        }
        let fresh = vault
            .apply_organizer_evidence(
                path,
                &note,
                &Default::default(),
                p,
                OrganizerEvidence {
                    matches: &Default::default(),
                    corrections: &[],
                    peer: &|name| (name == first.state.path()).then_some(&first.state),
                },
            )
            .unwrap();
        assert_eq!(fresh.edges, usize::from(independent));
        if independent {
            assert_ne!(fresh.aliases["n0"], first.aliases["n1"]);
        } else {
            assert!(fresh.node_ids.is_empty() && fresh.review.contains(&first.aliases["n1"]));
        }
    }
}

#[test]
fn changing_only_the_other_occurrence_pauses_the_handoff_without_extraction() {
    use keystave_core::vault::{organizer_revision, OrganizerLink};
    for (reverse, adjacent) in [(false, true), (true, true), (false, false), (true, false)] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let (left, right) = if adjacent {
            (
                "接触器焊死。\n甲厂事故125：接触器焊死导致保险丝熔断。",
                "甲厂事故125：保险丝熔断。\n保险丝熔断导致PLC断电。",
            )
        } else {
            (
                "甲厂事故125：接触器焊死导致保险丝熔断。",
                "甲厂事故125：保险丝熔断导致PLC断电。",
            )
        };
        let mut extract = |path, note, labels: &[&str]| {
            vault.create_source_document(path, note).unwrap();
            let mut p = proposal(0, labels);
            if adjacent {
                p.nodes[1].line_start = 2;
                p.nodes[1].line_end = 2;
            }
            vault
                .apply_organizer(path, note, &Default::default(), p)
                .unwrap()
        };
        let a = extract("sources/a.md", left, &[BEFORE, FUSE]);
        let b = extract("sources/b.md", right, &[FUSE, AFTER]);
        let (effect, cause, via, path, text) = if reverse {
            (
                &b.aliases["n0"],
                &a.aliases["n0"],
                &a.aliases["n1"],
                "a.md",
                left,
            )
        } else {
            (
                &b.aliases["n1"],
                &a.aliases["n1"],
                &b.aliases["n0"],
                "b.md",
                right,
            )
        };
        let expected = vault
            .organizer_graph()
            .unwrap()
            .iter()
            .map(|node| (node.id.clone(), organizer_revision(node)))
            .collect();
        let states = [
            ("sources/a.md".into(), a.state),
            ("sources/b.md".into(), b.state),
        ]
        .into();
        vault
            .resolve_organizer_links_with_witnesses(
                &states,
                &expected,
                &[OrganizerLink {
                    from: effect.clone(),
                    target: cause.clone(),
                    relation: "causes".into(),
                }],
                &[],
                &[],
                [((effect.clone(), cause.clone()), via.clone())].into(),
            )
            .unwrap();
        let connected = |v: &Vault| {
            v.db()
                .find_downstream_dependent_nodes("main", cause)
                .unwrap()
                .contains(effect)
        };
        vault.rebuild().unwrap();
        assert!(connected(&vault));
        std::fs::write(
            tmp.path().join(path),
            text.replace("甲厂事故125", "乙厂事故310"),
        )
        .unwrap();
        vault
            .sync_causal_sources(&[format!("sources/{path}")])
            .unwrap();
        assert!(!connected(&vault));
        vault.rebuild().unwrap();
        assert!(!connected(&vault));
    }
}
