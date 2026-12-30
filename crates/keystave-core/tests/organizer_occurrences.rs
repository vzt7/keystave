//! Reconcile repeated causes and possible handoffs across separate sources.
use keystave_core::{
    vault::{
        organizer_revision, CorrectionDecision, OrganizerCauseReview, OrganizerEdge,
        OrganizerEvidence, OrganizerHistory, OrganizerLink, OrganizerNode, OrganizerProposal,
        OrganizerResult, OrganizerState,
    },
    Vault,
};
use std::collections::BTreeMap;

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
fn a_cross_note_claim_has_one_owner_even_when_repeated_as_part_of_a_longer_chain() {
    let statement = "甲厂事故125：保险丝熔断导致PLC断电。";
    for state in ["live", "suspended", "withdrawn"] {
        let tmp = tempfile::tempdir().unwrap();
        let mut v = Vault::init_bare(tmp.path()).unwrap();
        let mut states = BTreeMap::new();
        let mut ids = Vec::new();
        let disputed = format!("{statement}\n甲厂事故125：保险丝熔断与PLC断电无关。");
        for (path, text, label) in [
            ("sources/a.md", "甲厂事故125：保险丝熔断。", FUSE),
            (
                "sources/b.md",
                if state == "live" {
                    statement
                } else {
                    &disputed
                },
                AFTER,
            ),
        ] {
            v.create_source_document(path, text).unwrap();
            let r = v
                .apply_organizer(path, text, &Default::default(), proposal(0, &[label]))
                .unwrap();
            ids.extend(r.node_ids);
            states.insert(path.to_owned(), r.state);
        }
        let versions = v
            .organizer_graph()
            .unwrap()
            .iter()
            .map(|n| (n.id.clone(), organizer_revision(n)))
            .collect();
        let claim = OrganizerLink {
            from: ids[1].clone(),
            target: ids[0].clone(),
            relation: "causes".into(),
        };
        let (states, _) = v
            .resolve_organizer_links_with_witnesses(
                &states,
                &versions,
                &[claim],
                &[],
                BTreeMap::new(),
            )
            .unwrap();
        if state != "live" {
            assert_eq!(v.organizer_projected_review_count().unwrap(), 1);
        }
        if state == "withdrawn" {
            let review = v.organizer_projected_reviews().unwrap().pop().unwrap().1;
            v.resolve_organizer_links(&states, &versions, &[], &[], &[(review, false)])
                .unwrap();
        }
        v.rebuild().unwrap();
        // No peer checkpoint or permission to attach a supplemental report.
        // The registered step must still be protected independently of recall.
        let repeat = "sources/third.md";
        let extended = format!("{statement}PLC断电导致声光报警。");
        v.create_source_document(repeat, &extended).unwrap();
        let r = v
            .apply_organizer(
                repeat,
                &extended,
                &Default::default(),
                proposal(1, &[FUSE, AFTER, ALARM]),
            )
            .unwrap();
        assert_eq!((r.node_ids.len(), r.edges), (2, 1), "{state}");
        assert!(v
            .db()
            .find_downstream_dependent_nodes("main", &r.aliases["n1"])
            .unwrap()
            .contains(&r.aliases["n2"]));
        let other = "sources/other.md";
        let text = statement.replace("125", "126");
        v.create_source_document(other, &text).unwrap();
        let r = v
            .apply_organizer(
                other,
                &text,
                &Default::default(),
                proposal(0, &[FUSE, AFTER]),
            )
            .unwrap();
        assert_eq!((r.node_ids.len(), r.edges), (2, 1), "{state}");
        v.rebuild().unwrap();
        assert_eq!(
            v.organizer_graph()
                .unwrap()
                .iter()
                .flat_map(|n| &n.edges)
                .count(),
            2 + usize::from(state == "live"),
            "{state}"
        );
        assert_eq!(
            v.organizer_projected_review_count().unwrap(),
            usize::from(state == "suspended")
        );
    }
}

const OWNERS: [&str; 2] = ["sources/a.md", "sources/b.md"];
const STEP: [&str; 2] = [FUSE, AFTER];
const EXCERPTS: [&str; 2] = ["主保险丝熔断", "控制柜PLC断电"];
const STATEMENT: &str = "甲厂事故125：保险丝熔断导致PLC断电。";

fn observation(side: usize) -> String {
    let mut note = format!("甲厂事故125：{}。", EXCERPTS[side]);
    if side == 1 {
        note.push('\n');
        note.push_str(STATEMENT);
    }
    note
}

fn cross_note_review(
    v: &mut Vault,
    decision: &str,
) -> (BTreeMap<String, OrganizerState>, OrganizerCauseReview) {
    let mut states = BTreeMap::new();
    let [cause, effect] = [0, 1].map(|side| {
        let text = observation(side);
        let owner = OWNERS[side];
        v.create_source_document(owner, &text).unwrap();
        let r = v
            .apply_organizer(
                owner,
                &text,
                &Default::default(),
                proposal(0, &[STEP[side]]),
            )
            .unwrap();
        states.insert(owner.to_owned(), r.state);
        r.aliases["n0"].clone()
    });
    let claim = OrganizerCauseReview {
        cause,
        effect,
        suspended: false,
        deferred: false,
        decision: CorrectionDecision::Confirm,
        line_start: 2,
        line_end: 2,
        revision: String::new(),
        incident: None,
        summary: String::new(),
    };
    if decision != "pending" {
        states = v
            .resolve_organizer_links(
                &states,
                &versions(v),
                &[],
                &[],
                &[(claim.clone(), decision == "keep")],
            )
            .unwrap();
    }
    (states, claim)
}

fn versions(v: &Vault) -> BTreeMap<String, String> {
    v.organizer_graph()
        .unwrap()
        .iter()
        .map(|n| (n.id.clone(), organizer_revision(n)))
        .collect()
}

#[test]
fn a_stale_review_cannot_compete_with_the_original_pending_or_saved_claim() {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    let (mut states, first) = cross_note_review(&mut v, "pending");
    let path = "sources/copy.md";
    v.create_source_document(path, STATEMENT).unwrap();
    let other = v
        .apply_organizer(
            path,
            STATEMENT,
            &Default::default(),
            proposal(0, &["PLC 断电"]),
        )
        .unwrap();
    states.insert(path.into(), other.state);
    let copy = OrganizerCauseReview {
        effect: other.node_ids[0].clone(),
        line_start: 1,
        line_end: 1,
        ..first.clone()
    };
    assert_ne!(first.effect, copy.effect);
    // Each statement is valid alone. Only the original can win a batch or
    // consume its own pending question, even if a stale client offers both.
    let check = |claims: Vec<_>| v.organizer_nominations(claims.into_iter(), None).unwrap();
    assert_eq!(check(vec![&copy]).len(), 1);
    let batch = check(vec![&first, &copy]);
    assert_eq!(batch.len(), 1);
    assert!(batch.contains_key(&(first.effect.clone(), first.cause.clone())));
    let pending = |p: &str| {
        if OWNERS.contains(&p) {
            vec![&first]
        } else {
            vec![]
        }
    };
    assert!(v
        .resolve_organizer_review(&states, &versions(&v), (copy.clone(), true), &pending)
        .is_err());
    let mut stale = first.clone();
    stale.revision.push_str("prior");
    assert!(v
        .resolve_organizer_review(&states, &versions(&v), (stale, true), &pending)
        .is_err());
    states = v
        .resolve_organizer_review(&states, &versions(&v), (first.clone(), true), &pending)
        .unwrap();
    v.rebuild().unwrap();
    assert!(v
        .resolve_organizer_review(&states, &versions(&v), (copy, true), &|_| vec![])
        .is_err());
    let live = v
        .db()
        .find_downstream_dependent_nodes("main", &first.cause)
        .unwrap();
    assert_eq!(live, vec![first.effect]);
}

#[test]
fn reextracting_either_endpoint_cannot_discard_a_cross_note_decision() {
    for (side, path) in OWNERS.into_iter().enumerate() {
        let edit = observation(side);
        for decision in ["pending", "withdraw", "keep"] {
            let tmp = tempfile::tempdir().unwrap();
            let mut v = Vault::init_bare(tmp.path()).unwrap();
            let (mut states, claim) = cross_note_review(&mut v, decision);
            let id = [&claim.cause, &claim.effect][side];
            let apply =
                |v: &mut Vault, name: &str, text: &str, states: &BTreeMap<String, _>, plan| {
                    v.apply_organizer_with_history(
                        name,
                        text,
                        states.get(name).unwrap_or(&Default::default()),
                        plan,
                        OrganizerEvidence {
                            matches: &Default::default(),
                            corrections: &[],
                            peer: &|p| states.get(p),
                        },
                        OrganizerHistory {
                            recorded: &|p| states.get(p),
                            deferred: &[],
                            pending: &|p| {
                                if decision == "pending" && OWNERS.contains(&p) {
                                    vec![&claim]
                                } else {
                                    vec![]
                                }
                            },
                        },
                    )
                    .unwrap()
                };
            for (index, text) in [
                format!("{edit}\n\n交接记录已补齐。"),
                format!("\n{edit}"),
                format!(
                    "\n{}",
                    edit.replacen(EXCERPTS[side], &format!("现场{}", EXCERPTS[side]), 1)
                ),
            ]
            .into_iter()
            .enumerate()
            {
                v.save_source_document(path, &text, None, "editor-cm6")
                    .unwrap();
                let mut plan = proposal(0, &[EXCERPTS[side]]);
                let point = &mut plan.nodes[0];
                point.key = id.clone();
                point.line_start = 1 + usize::from(index > 0);
                point.line_end = point.line_start;
                if index == 2 {
                    point.content.insert_str(0, "现场");
                }
                let result = apply(&mut v, path, &text, &states, plan);
                states.insert(path.to_owned(), result.state);
                let old = v.organizer_candidate(id).unwrap().unwrap();
                assert_eq!(old.content, STEP[side], "{decision} {path} {index}");
                if index == 1 {
                    assert_eq!(old.sources, [format!("{path}#L2")]);
                }
                v.rebuild().unwrap();
                let copy = format!("sources/again-{index}.md");
                v.create_source_document(&copy, STATEMENT).unwrap();
                let r = apply(&mut v, &copy, STATEMENT, &states, proposal(0, &STEP));
                assert!(r.node_ids.is_empty(), "{decision} {path} {index}");
                assert_eq!(r.edges, 0);
            }
            let other = "sources/other.md";
            let independent = STATEMENT.replace("125", "126");
            v.create_source_document(other, &independent).unwrap();
            let r = apply(&mut v, other, &independent, &states, proposal(0, &STEP));
            assert_eq!((r.node_ids.len(), r.edges), (2, 1));
        }
    }
}

#[test]
fn a_missing_incident_number_cannot_release_a_withdrawn_endpoint() {
    for (side, owner) in OWNERS.into_iter().enumerate() {
        for independent in [true, false] {
            let tmp = tempfile::tempdir().unwrap();
            let mut v = Vault::init_bare(tmp.path()).unwrap();
            let (mut states, claim) = cross_note_review(&mut v, "withdraw");
            let mut ids = [claim.cause, claim.effect];
            let alternate = ["保险丝 熔断", "PLC 断电"];
            // One numbered statement supplies both labels. The other note
            // has either a new observation of incident 126 or an original ID
            // whose note stopped naming the withdrawn incident 125.
            let mut apply = |path: &str, text: &str, side: usize| {
                let mut p = proposal(0, &[alternate[side]]);
                if states.contains_key(path) {
                    v.save_source_document(path, text, None, "editor-cm6")
                        .unwrap();
                    p.nodes[0].key.clone_from(&ids[side]);
                    p.nodes[0].content = STEP[side].into();
                } else {
                    v.create_source_document(path, text).unwrap();
                }
                let r = v
                    .apply_organizer(
                        path,
                        text,
                        states.get(path).unwrap_or(&Default::default()),
                        p,
                    )
                    .unwrap();
                ids[side] = r.node_ids[0].clone();
                states.insert(path.into(), r.state);
            };
            if independent {
                apply(
                    "sources/new.md",
                    &format!("甲厂事故126：{}。", STEP[side]),
                    side,
                );
                apply(
                    "sources/third.md",
                    &STATEMENT.replace("125", "126"),
                    1 - side,
                );
            } else {
                apply(owner, STEP[side], side);
                apply("sources/third.md", STATEMENT, 1 - side);
            }
            let [cause, effect] = ids;
            v.rebuild().unwrap();
            let link = OrganizerLink {
                from: effect.clone(),
                target: cause.clone(),
                relation: "causes".into(),
            };
            let (_, skipped) = v
                .resolve_organizer_links_with_witnesses(
                    &states,
                    &versions(&v),
                    &[link],
                    &[],
                    BTreeMap::new(),
                )
                .unwrap();
            assert_eq!(
                skipped.is_empty(),
                independent,
                "{owner} independent={independent}"
            );
            v.rebuild().unwrap();
            assert_eq!(
                v.db()
                    .find_downstream_dependent_nodes("main", &cause)
                    .unwrap()
                    .contains(&effect),
                independent
            );
        }
    }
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
        ("事故 2026/125", "事故 2026/126", true),
        ("事故 125.1", "事故 125.2", true),
        ("事故 125Ａ", "事故 125Ｂ", true),
        ("事故 125 A", "事故 125 B", true),
        ("事故 125（上海）", "事故 125（深圳）", true),
        ("事故编号 125-甲", "事故编号 125-乙", true),
        ("事故 125甲", "事故 125乙", true),
        ("事故 125#1", "事故 125#2", true),
        ("事故 125[01]", "事故 125[02]", true),
        ("事故 125 Alpha", "事故 125 Beta", true),
        ("甲厂东区事故125", "甲厂西区事故125", true),
        ("甲厂事故 125 东区", "甲厂事故 125 西区", true),
        ("复核甲厂事故 125", "甲厂事故 125（情况说明）", false),
        ("事故 125-甲", "事故 125-甲补录", false),
        ("事故 125（上海 1）", "事故 125（深圳 2）", true),
        ("事故 125（上海 1）", "事故 125（上海 2）", true),
        ("事故 125（上海 1）", "事故 125 (上海1)（备注）", false),
        ("事故 125（上海记录）", "事故 125（深圳记录）", true),
        ("事故 125（备注）（上海）", "事故 125（备注）（深圳）", true),
        ("事故 2026/125.1", "事故 2026/125.1 补录", false),
        ("1 号水泵", "2 号水泵", true),
        ("03号泵", "泵3号", false),
        ("水泵1号", "水泵2号", true),
        ("泵P-1", "泵P-2", true),
        ("上海工厂事故125", "杭州工厂事故125", true),
        ("上海厂事故125", "杭州厂事故125", true),
        ("上海仓库事故125", "杭州仓库事故125", true),
        ("地点：上海仓库，事故125", "地点：杭州仓库，事故125", true),
        ("事故125，上海仓库记录", "事故125，杭州仓库补录", true),
        ("上海1厂事故125", "杭州1厂事故125", true),
        ("上海A厂事故125", "杭州A厂事故125", true),
        ("上海分店事故125", "杭州分店事故125", true),
        ("地点：上海，事故125", "地点：杭州，事故125", true),
        (
            "甲厂事故125（地点：上海）",
            "甲厂事故125（地点：深圳）",
            true,
        ),
        ("本次甲厂事故125", "甲厂事故125", false),
        ("确认属于乙厂事故125", "乙厂事故125", false),
        ("上海仓库事故125", "上海仓库，事故125", false),
        ("上海仓库事故125", "关于上海仓库事故125 的补录", false),
        ("事故125", "本次事故125", false),
        ("事故125", "关于事故125 的补录", false),
        ("上海仓库3号柜事故125", "杭州仓库3号柜事故125", true),
        (
            "上海仓库2026年10月8日事故125",
            "杭州仓库2026年10月8日事故125",
            true,
        ),
        (
            "2026年10月8日上海仓库事故125",
            "2026-10-08 上海仓库事故125",
            false,
        ),
        (
            "上海仓库 2026-10-08 事故125",
            "杭州仓库 2026-10-08 事故125",
            true,
        ),
        ("上海仓库3号柜事故125", "3号柜事故125", true),
        ("上海仓库事故125", "上海仓库事故125 补录", false),
        ("甲厂事故125", "事故125", true),
        ("甲厂3号柜事故125", "甲厂事故125", true),
        ("甲厂 P-1 事故125", "甲厂 P-2 事故125", true),
        ("甲厂事故125", "甲厂事故125，和上篇并非同一事故", true),
        ("甲厂事故125", "甲厂事故125，非另一起事故", false),
        ("甲厂事故125", "甲厂事故125，not a separate incident", false),
        ("甲厂事故125", "甲厂事故126，非另一起事故", true),
        ("甲厂事故125", "甲厂事故125，非另一起事故。另一起事故", true),
        ("甲厂事故 125", "甲厂事故 125 补录", false),
        ("Plant A", "Plant B", true),
        ("2026年3月9日", "2026-03-09", false),
        ("2026年3月9日", "2026/3/10", true),
        ("2026年2月29日", "2026/3/10", false),
        ("2024年2月29日", "2024/3/10", true),
        ("11月13日", "11月29日", true),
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
fn a_denial_without_a_separator_still_addresses_the_same_numbered_report() {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    let path = "sources/incident.md";
    let note = "甲厂事故125保险丝熔断导致PLC断电。";
    v.create_source_document(path, note).unwrap();
    v.apply_organizer(path, note, &Default::default(), proposal(0, &[FUSE, AFTER]))
        .unwrap();
    assert_eq!(v.organizer_projected_review_count().unwrap(), 0);
    v.save_source_document(
        path,
        &format!("{note}\n甲厂事故125保险丝熔断与PLC断电无关。"),
        None,
        "editor-cm6",
    )
    .unwrap();
    assert_eq!(v.organizer_projected_review_count().unwrap(), 1);
}

#[test]
fn a_report_caption_does_not_change_an_incident_or_attach_another_incidents_denial() {
    use keystave_core::vault::OrganizerEvidence;
    for (local, other) in [
        ("125-甲", "125-乙"),
        ("125（上海 1）", "125（深圳 2）"),
        ("125 西区", "125 东区"),
        ("125 A区", "125 B区"),
        ("125 一车间", "125 二车间"),
        ("125 Pump-1", "125 Pump-2"),
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let mut v = Vault::init_bare(tmp.path()).unwrap();
        let a = "sources/a.md";
        let b = "sources/b.md";
        let note = format!("甲厂事故编号 {local} 记录：{BEFORE}导致{FUSE}，{FUSE}导致{AFTER}。");
        let report = format!("甲厂事故编号 {other} 补录：{FUSE}导致{AFTER}。");
        v.create_source_document(a, &note).unwrap();
        v.create_source_document(b, &report).unwrap();
        let first = v
            .apply_organizer(
                a,
                &note,
                &Default::default(),
                proposal(0, &[BEFORE, FUSE, AFTER]),
            )
            .unwrap();
        let second = v
            .apply_organizer_evidence(
                b,
                &report,
                &Default::default(),
                proposal(1, &[FUSE, AFTER]),
                OrganizerEvidence {
                    matches: &Default::default(),
                    corrections: &[],
                    peer: &|p| (p == a).then_some(&first.state),
                },
            )
            .unwrap();
        assert_eq!(second.node_ids.len(), 2);
        assert_eq!(v.organizer_graph().unwrap().len(), 5);
        let count = |v: &Vault| {
            v.db()
                .find_downstream_dependent_nodes("main", &first.aliases["n0"])
                .unwrap()
                .len()
        };
        v.save_source_document(
            b,
            &report.replace("导致PLC断电", "与PLC断电无关"),
            None,
            "editor-cm6",
        )
        .unwrap();
        for caption in ["（详细说明）", "（备注）", "(原始记录)", "（补充报告）"]
        {
            v.save_source_document(a, &note.replace(" 记录", caption), None, "editor-cm6")
                .unwrap();
            assert_eq!(count(&v), 2, "{local} {caption}");
        }
        v.rebuild().unwrap();
        assert_eq!(count(&v), 2);
        v.save_source_document(b, &report, None, "editor-cm6")
            .unwrap();
        v.save_source_document(
            a,
            &note.replace("，保险丝熔断导致PLC断电", ""),
            None,
            "editor-cm6",
        )
        .unwrap();
        assert_eq!(count(&v), 1);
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
    for (number, site) in ["甲厂", "乙厂", "甲厂", "乙厂", "无编号"]
        .into_iter()
        .enumerate()
    {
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
        // Without a qualifier the two old paths remain indistinguishable.
        if number < 2 || number == 4 {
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
        ("- **同一事故中**", true),
        ("- **并非同一事故**", false),
        ("> 同一事故中", false),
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
        ("乙厂事故310\n----------\n", true),
        ("**乙厂事故310**\n", true),
        ("乙厂事故125 补录。\n", true),
        ("事故125", true),
        ("事故补录：", true),
        ("甲厂补录：", true),
        ("2026-10-08 甲厂事故125 补录：", true),
        ("无关记录：3号泵检修完毕。\n甲厂事故125 补录：", false),
        ("3号泵检修完毕。\n\n甲厂事故125 补录：", false),
        ("甲厂3号柜事故125", true),
        ("甲厂事故125，和上篇并非同一事故。", true),
        ("## 另一件事", true),
        ("乙厂事故310，现场确认。", true),
        ("甲厂事故125，现场确认。", false),
        ("## 甲厂事故125\n\n> 乙厂事故310\n", false),
        ("## 甲厂事故125\n\n~~~\n## 乙厂事故310\n~~~\n", false),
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
        let citations = vault
            .organizer_supporting_sources(&first.aliases["n2"], &first.aliases["n1"])
            .unwrap();
        if independent {
            assert_ne!(fresh.aliases["n0"], first.aliases["n1"]);
            assert!(citations.is_empty());
        } else {
            assert!(fresh.node_ids.is_empty() && fresh.review.is_empty());
            assert_eq!(citations, [format!("{path}#L{}", note.lines().count())]);
        }
    }
}

#[test]
fn a_third_report_competes_for_a_continuation_only_while_compatible() {
    use keystave_core::vault::{OrganizerContinuation, OrganizerEvidence, OrganizerJunctions};
    use std::collections::BTreeMap;

    for (third, longer, unique) in [
        ("乙厂事故310", false, true),
        ("乙厂事故310", true, true),
        ("事故125", false, true),
        ("甲厂事故125", false, false),
        ("巡检记录", false, true),
        ("2026-10-08 甲厂事故125", false, true),
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let mut states = BTreeMap::new();
        let mut owners = BTreeMap::new();
        let mut save = |number: usize, title: &str, labels: &[&str]| {
            let path = format!("sources/report{number}.md");
            let raw = format!("## {title}\n\n{}。", labels.join("导致"));
            vault.create_source_document(&path, &raw).unwrap();
            let mut p = proposal(number, labels);
            for n in &mut p.nodes {
                n.line_start = 3;
                n.line_end = 3;
            }
            let result = vault
                .apply_organizer_evidence(
                    &path,
                    &raw,
                    &Default::default(),
                    p,
                    OrganizerEvidence {
                        matches: &Default::default(),
                        corrections: &[],
                        peer: &|name| states.get(name),
                    },
                )
                .unwrap();
            for id in result.aliases.values() {
                owners.insert(id.clone(), path.clone());
            }
            states.insert(path, result.state.clone());
            result
        };
        let (first, other, end, via) = if longer {
            // Only the unrelated incident also mentions PLC power loss.
            (
                save(0, "甲厂事故125", &[BEFORE, FUSE]),
                save(1, third, &["电池损坏", FUSE, AFTER]),
                "n1",
                "n0",
            )
        } else {
            (
                save(0, "甲厂事故125", &[BEFORE, FUSE, AFTER]),
                save(1, third, &["电池损坏", AFTER]),
                "n2",
                "n1",
            )
        };
        let next = save(2, "甲厂事故125", &[FUSE, AFTER, ALARM]);
        let (cause, effect) = (&first.aliases[end], &next.aliases[end]);
        assert_eq!(next.review.contains(&other.aliases["n1"]), !unique);
        assert_eq!(
            next.junctions.contains(&(effect.clone(), cause.clone())),
            unique
        );
        let writable = vault.organizer_writable_nodes(&states).unwrap();
        let mut nodes = vault.organizer_graph().unwrap();
        for n in &mut nodes {
            n.owned = writable.contains(&n.id);
        }
        let by_id = nodes
            .iter()
            .map(|n| (n.id.as_str(), n))
            .collect::<BTreeMap<_, _>>();
        let index = OrganizerJunctions::index(&by_id, &owners, |name| states.get(name));
        let expected = if unique {
            OrganizerContinuation::Unique {
                cause,
                effect,
                point: cause,
                via: &next.aliases[via],
            }
        } else {
            OrganizerContinuation::Ambiguous
        };
        assert_eq!(
            index.classify(by_id[cause.as_str()], by_id[effect.as_str()]),
            expected
        );
    }
}

#[test]
fn only_same_incident_blank_lines_can_extend_a_local_witness() {
    use keystave_core::vault::{organizer_revision, OrganizerLink};
    for (heading, gap, allowed) in [
        ("## 甲厂事故125", "   \n\n", true),
        ("## 甲厂事故125", "另行调查。\n", false),
        ("## 甲厂事故125", "## 乙厂事故310\n", false),
        ("## 甲厂", "\n", false),
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let a = add(&mut vault, 0, &[BEFORE, FUSE]);
        let path = "sources/b.md";
        let raw = format!("{heading}\n\n- 保险丝熔断。\n{gap}- 保险丝熔断导致PLC断电。");
        vault.create_source_document(path, &raw).unwrap();
        let mut p = proposal(0, &[FUSE, AFTER]);
        for (node, line) in p.nodes.iter_mut().zip([3, raw.lines().count()]) {
            node.line_start = line;
            node.line_end = line;
        }
        let b = vault
            .apply_organizer(path, &raw, &Default::default(), p)
            .unwrap();
        let expected = vault
            .organizer_graph()
            .unwrap()
            .iter()
            .map(|node| (node.id.clone(), organizer_revision(node)))
            .collect();
        let states = [
            (a.state.path().to_owned(), a.state),
            (path.to_owned(), b.state),
        ]
        .into();
        let (effect, cause) = (&b.aliases["n1"], &a.aliases["n1"]);
        let saved = vault.resolve_organizer_links_with_witnesses(
            &states,
            &expected,
            &[OrganizerLink {
                from: effect.clone(),
                target: cause.clone(),
                relation: "causes".into(),
            }],
            &[],
            [((effect.clone(), cause.clone()), b.aliases["n0"].clone())].into(),
        );
        assert_eq!(saved.is_ok(), allowed, "{raw}: {saved:?}");
        vault.rebuild().unwrap();
        let active = vault
            .db()
            .find_downstream_dependent_nodes("main", cause)
            .unwrap();
        assert_eq!(active.contains(effect), allowed, "{raw}");
    }
}

#[test]
fn changing_only_the_other_occurrence_pauses_the_handoff_without_extraction() {
    use keystave_core::vault::{organizer_revision, OrganizerLink};
    for (reverse, adjacent, outer, replacement) in [
        (false, true, "", "乙厂事故310"),
        (true, true, "", "乙厂事故310"),
        (false, false, "", "乙厂事故310"),
        (true, false, "", "乙厂事故310"),
        (false, false, "## 甲厂事故125\n\n> ", "乙厂事故125"),
        (false, false, "## 甲厂事故125\n\n> ", "已作废"),
        (false, false, "- 甲厂事故125\n  - ", "乙厂事故125"),
        (false, false, "- 甲厂事故125\n  - ", "已作废"),
    ] {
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
        let formatted;
        let right = if outer.is_empty() {
            right
        } else {
            formatted = format!("{outer}保险丝熔断导致PLC断电。");
            &formatted
        };
        let mut extract = |path, note: &str, labels: &[&str]| {
            vault.create_source_document(path, note).unwrap();
            let mut p = proposal(0, labels);
            if adjacent {
                p.nodes[1].line_start = 2;
                p.nodes[1].line_end = 2;
            } else {
                let row = note.lines().count();
                for n in &mut p.nodes {
                    n.line_start = row;
                    n.line_end = row;
                }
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
            text.replace("甲厂事故125", replacement),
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

#[test]
fn a_second_verified_account_supports_just_its_own_step() {
    use keystave_core::vault::{organizer_revision, OrganizerEvidence};
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    let a = "sources/first.md";
    let b = "sources/second report.md";
    let original = "甲厂事故125：接触器焊死导致保险丝熔断，保险丝熔断导致PLC断电。";
    let repeat = "甲厂事故125补录：保险丝熔断导致PLC断电。";
    v.create_source_document(a, original).unwrap();
    v.create_source_document(b, repeat).unwrap();
    let first = v
        .apply_organizer(
            a,
            original,
            &Default::default(),
            proposal(0, &[BEFORE, FUSE, AFTER]),
        )
        .unwrap();
    let before = v
        .organizer_candidate(&first.aliases["n2"])
        .unwrap()
        .unwrap();
    let more = v
        .apply_organizer_evidence(
            b,
            repeat,
            &Default::default(),
            proposal(1, &[FUSE, AFTER]),
            OrganizerEvidence {
                matches: &Default::default(),
                corrections: &[],
                peer: &|p| (p == a).then_some(&first.state),
            },
        )
        .unwrap();
    assert!(more.aliases.is_empty()); // No additional write ownership.
    assert!(more.node_ids.is_empty());
    let again = v
        .apply_organizer_evidence(
            b,
            repeat,
            &more.state,
            proposal(1, &[FUSE, AFTER]),
            OrganizerEvidence {
                matches: &Default::default(),
                corrections: &[],
                peer: &|p| more.related_states.get(p),
            },
        )
        .unwrap();
    assert!(again.review.is_empty(), "{:?}", again.review);
    assert!(again.related_states.is_empty());
    let after = v.organizer_candidate(&before.id).unwrap().unwrap();
    assert_eq!(organizer_revision(&before), organizer_revision(&after));
    assert_eq!(after.sources, [format!("{a}#L1"), format!("{b}#L1")]);
    let check = |v: &Vault, expected: bool| {
        let down = v
            .db()
            .find_downstream_dependent_nodes("main", &first.aliases["n0"])
            .unwrap();
        assert!(down.contains(&first.aliases["n1"]));
        assert_eq!(down.contains(&before.id), expected);
    };
    let denied = "甲厂事故125：保险丝熔断与PLC断电无关。";
    for path in [b, a] {
        let edit = v
            .save_source_document(path, denied, None, "editor-cm6")
            .unwrap();
        assert!(!v.organizer_projected_reviews().unwrap().is_empty());
        v.rebuild().unwrap();
        assert!(!v
            .db()
            .find_downstream_dependent_nodes("main", &first.aliases["n1"])
            .unwrap()
            .contains(&before.id));
        v.undo_mutation(Some(&edit)).unwrap();
        check(&v, true);
    }
    let reduced = "甲厂事故125：接触器焊死导致保险丝熔断。";
    v.save_source_document(a, reduced, None, "editor-cm6")
        .unwrap();
    check(&v, true);
    let result = v
        .apply_organizer(
            a,
            reduced,
            &more.related_states[a],
            proposal(0, &[BEFORE, FUSE]),
        )
        .unwrap();
    assert!(result.cause_reviews.is_empty());
    check(&v, true);
    drop(v);
    let mut v = Vault::open(tmp.path()).unwrap();
    v.rebuild().unwrap();
    check(&v, true);
    let removed = v
        .save_source_document(
            b,
            "乙厂事故310：保险丝熔断导致PLC断电。",
            None,
            "editor-cm6",
        )
        .unwrap();
    check(&v, false);
    v.undo_mutation(Some(&removed)).unwrap();
    check(&v, true);

    // Keeping the pair removes the last disputed source, including its
    // empty group, so Markdown and the in-memory AST still round-trip.
    v.save_source_document(b, denied, None, "editor-cm6")
        .unwrap();
    let supplement = v
        .apply_organizer(b, denied, &more.state, OrganizerProposal { nodes: vec![] })
        .unwrap();
    let (_, claim) = v.organizer_projected_reviews().unwrap().pop().unwrap();
    let expected = v
        .organizer_graph()
        .unwrap()
        .iter()
        .map(|n| (n.id.clone(), organizer_revision(n)))
        .collect();
    v.resolve_organizer_links(
        &[
            (a.to_owned(), result.state),
            (b.to_owned(), supplement.state),
        ]
        .into(),
        &expected,
        &[],
        &[],
        &[(claim, true)],
    )
    .unwrap();
    v.rebuild().unwrap();
    check(&v, true);
    assert!(v
        .organizer_supporting_sources(&before.id, &first.aliases["n1"])
        .unwrap()
        .is_empty());
}
