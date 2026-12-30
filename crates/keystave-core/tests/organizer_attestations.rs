//! A second account witnesses one directed statement, never the node IDs alone.
use keystave_core::{
    vault::{
        organizer_revision, OrganizerEdge, OrganizerEvidence, OrganizerNode, OrganizerProposal,
        OrganizerState,
    },
    Vault,
};
use std::collections::BTreeMap;

const OWNER: &str = "sources/first.md";
const SECOND: &str = "sources/second report.md";
const FIRST: &str = "甲厂事故125：接触器焊死导致保险丝熔断，保险丝熔断导致PLC断电。";
const REPEAT: &str = "甲厂事故125补录：保险丝熔断导致PLC断电。";
const DENIAL: &str = "甲厂事故125：保险丝熔断与PLC断电无关。";
const REDUCED: &str = "甲厂事故125：接触器焊死导致保险丝熔断。";
const LABELS: [&str; 3] = ["接触器焊死", "保险丝熔断", "PLC断电"];

fn plan(keys: &[&str], labels: &[&str]) -> OrganizerProposal {
    let nodes = labels
        .iter()
        .enumerate()
        .map(|(i, content)| OrganizerNode {
            key: keys[i].into(),
            content: (*content).into(),
            kind: "fact".into(),
            topic: "设施故障".into(),
            line_start: 1,
            line_end: 1,
            edges: i
                .checked_sub(1)
                .map(|j| OrganizerEdge {
                    relation: "causes".into(),
                    target: keys[j].into(),
                })
                .into_iter()
                .collect(),
        })
        .collect();
    OrganizerProposal { nodes }
}

type States = BTreeMap<String, OrganizerState>;

fn accounts(v: &mut Vault, reports: &[&str]) -> ([String; 3], States) {
    v.create_source_document(OWNER, FIRST).unwrap();
    let keys = ["n0", "n1", "n2"];
    let first = v
        .apply_organizer(OWNER, FIRST, &Default::default(), plan(&keys, &LABELS))
        .unwrap();
    let ids = keys.map(|k| first.aliases[k].clone());
    let mut states = States::from([(OWNER.into(), first.state)]);
    for &path in reports {
        v.create_source_document(path, REPEAT).unwrap();
        assert_eq!(report(v, &mut states, path, REPEAT), 0);
    }
    assert_eq!(
        v.organizer_supporting_sources(&ids[2], &ids[1])
            .unwrap()
            .len(),
        reports.len()
    );
    (ids, states)
}

fn connected(v: &Vault, ids: &[String; 3]) -> bool {
    v.db()
        .find_downstream_dependent_nodes("main", &ids[1])
        .unwrap()
        .contains(&ids[2])
}

fn decide(v: &mut Vault, states: &mut States, keep: bool) {
    let mut rows = v.organizer_projected_reviews().unwrap();
    assert_eq!(rows.len(), 1);
    decide_claim(v, states, keep, rows.pop().unwrap().1);
}

fn decide_claim(
    v: &mut Vault,
    states: &mut States,
    keep: bool,
    claim: keystave_core::vault::OrganizerCauseReview,
) {
    let expected = v
        .organizer_graph()
        .unwrap()
        .iter()
        .map(|n| (n.id.clone(), organizer_revision(n)))
        .collect();
    *states = v
        .resolve_organizer_links(states, &expected, &[], &[], &[(claim, keep)])
        .unwrap();
}

#[test]
fn a_report_cannot_reopen_the_owners_adjudicated_denial() {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    let (ids, mut states) = accounts(&mut v, &[SECOND]);
    let owner = format!("{FIRST}\n{DENIAL}");
    let mut proposal = plan(&ids.each_ref().map(String::as_str), &LABELS);
    v.save_source_document(OWNER, &owner, None, "editor-cm6")
        .unwrap();
    states.insert(
        OWNER.into(),
        v.apply_organizer(OWNER, &owner, &states[OWNER], proposal.clone())
            .unwrap()
            .state,
    );
    decide(&mut v, &mut states, true);
    assert!(connected(&v, &ids));
    v.save_source_document(
        OWNER,
        &format!("{FIRST}\n说明：{DENIAL}"),
        None,
        "editor-cm6",
    )
    .unwrap();
    assert!(connected(&v, &ids));
    v.save_source_document(SECOND, DENIAL, None, "editor-cm6")
        .unwrap();
    let note = format!("{owner}\n\n整理说明。");
    v.save_source_document(OWNER, &note, None, "editor-cm6")
        .unwrap();
    proposal.nodes[2].edges.clear();
    let result = v
        .apply_organizer(OWNER, &note, &states[OWNER], proposal)
        .unwrap();
    assert!(result.mutation_id.is_none());
    assert_eq!(v.organizer_projected_review_count().unwrap(), 1);
    v.save_source_document(SECOND, REPEAT, None, "editor-cm6")
        .unwrap();
    v.rebuild().unwrap();
    assert!(connected(&v, &ids));
}

fn report(v: &mut Vault, states: &mut States, path: &str, text: &str) -> usize {
    let result = v
        .apply_organizer_evidence(
            path,
            text,
            &states.get(path).cloned().unwrap_or_default(),
            plan(&["b", "c"], &LABELS[1..]),
            OrganizerEvidence {
                matches: &Default::default(),
                corrections: &[],
                peer: &|p| states.get(p),
            },
        )
        .unwrap();
    states.extend(result.related_states);
    states.insert(path.into(), result.state);
    result.node_ids.len()
}

#[test]
fn a_local_replay_cannot_reverse_or_retype_a_withdrawn_pair() {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    let (ids, mut states) = accounts(&mut v, &[SECOND]);
    v.save_source_document(SECOND, DENIAL, None, "editor-cm6")
        .unwrap();
    report(&mut v, &mut states, SECOND, DENIAL);
    decide(&mut v, &mut states, false);
    for relation in ["causes", "links", "supports", "depends_on"] {
        let mut proposal = plan(&ids.each_ref().map(String::as_str), &LABELS);
        proposal.nodes[1].edges.push(OrganizerEdge {
            relation: relation.into(),
            target: ids[2].clone(),
        });
        let result = v
            .apply_organizer(OWNER, FIRST, &states[OWNER], proposal)
            .unwrap();
        assert!(result.mutation_id.is_none(), "{relation}");
        assert!(!connected(&v, &ids));
        assert!(!v
            .db()
            .find_downstream_dependent_nodes("main", &ids[2])
            .unwrap()
            .contains(&ids[1]));
    }
}

#[test]
fn replaying_a_report_cannot_clone_a_disputed_or_withdrawn_hop() {
    for withdraw in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let mut v = Vault::init_bare(tmp.path()).unwrap();
        let (ids, mut states) = accounts(&mut v, &[SECOND]);
        let disputed = format!("{REPEAT}\n{DENIAL}");
        v.save_source_document(SECOND, &disputed, None, "editor-cm6")
            .unwrap();
        assert_eq!(report(&mut v, &mut states, SECOND, &disputed), 0);
        assert_eq!(v.organizer_projected_review_count().unwrap(), 1);
        if withdraw {
            decide(&mut v, &mut states, false);
        }
        v.save_source_document(SECOND, REPEAT, None, "editor-cm6")
            .unwrap();
        assert_eq!(report(&mut v, &mut states, SECOND, REPEAT), 0);
        v.rebuild().unwrap();
        assert_eq!(v.organizer_graph().unwrap().len(), 3);
        assert_eq!(connected(&v, &ids), !withdraw);
        if withdraw {
            let other = REPEAT.replace("甲厂事故125", "乙厂事故125");
            v.save_source_document(SECOND, &other, None, "editor-cm6")
                .unwrap();
            assert_eq!(report(&mut v, &mut states, SECOND, &other), 2);
            assert!(!connected(&v, &ids));
        }
    }
}

#[test]
fn a_new_source_cannot_bypass_a_held_or_withdrawn_claim() {
    let third = "sources/third.md";
    for status in ["active", "held", "withdrawn"] {
        for extend in [false, true] {
            let tmp = tempfile::tempdir().unwrap();
            let mut v = Vault::init_bare(tmp.path()).unwrap();
            let (ids, mut states) = accounts(&mut v, &[SECOND]);
            if status != "active" {
                v.save_source_document(SECOND, DENIAL, None, "editor-cm6")
                    .unwrap();
                assert_eq!(report(&mut v, &mut states, SECOND, DENIAL), 0);
                if status == "withdrawn" {
                    decide(&mut v, &mut states, false);
                }
            }
            let (note, proposal) = if extend {
                (
                    REPEAT.replace("。", "，PLC断电导致声光报警。"),
                    plan(&["b", "c", "d"], &["保险丝熔断", "PLC断电", "声光报警"]),
                )
            } else {
                (FIRST.to_owned(), plan(&["a", "b", "c"], &LABELS))
            };
            v.create_source_document(third, &note).unwrap();
            let result = v
                .apply_organizer_evidence(
                    third,
                    &note,
                    &Default::default(),
                    proposal,
                    OrganizerEvidence {
                        matches: &Default::default(),
                        corrections: &[],
                        peer: &|p| states.get(p),
                    },
                )
                .unwrap();
            assert_eq!(result.node_ids.len(), if extend { 2 } else { 0 });
            assert_eq!(
                result.junctions.len(),
                usize::from(extend && status != "withdrawn")
            );
            v.rebuild().unwrap();
            assert_eq!(connected(&v, &ids), status == "active");
            assert_eq!(
                v.organizer_graph()
                    .unwrap()
                    .iter()
                    .flat_map(|n| &n.edges)
                    .count(),
                1 + usize::from(extend) + usize::from(status == "active")
            );
        }
    }
}

#[test]
fn replaying_a_scoped_correction_cannot_override_a_manual_keep() {
    for (explicit, legacy) in [(false, false), (true, false), (false, true), (true, true)] {
        let tmp = tempfile::tempdir().unwrap();
        let mut v = Vault::init_bare(tmp.path()).unwrap();
        let (ids, mut states) = accounts(&mut v, &[SECOND]);
        let mut p = plan(&ids.each_ref().map(String::as_str), &LABELS);
        let correction = |first| {
            [serde_json::from_value(serde_json::json!({
                "from": ids[2], "target": ids[1], "line_start":first, "line_end":2,
                "decision":"withdraw", "summary":"保险丝熔断与PLC断电无关"
            }))
            .unwrap()]
        };
        for (i, note) in [
            format!("{FIRST}\n{DENIAL}"),
            format!("{FIRST}\n**{DENIAL}**\n\n整理说明。"),
        ]
        .iter()
        .enumerate()
        {
            v.save_source_document(OWNER, note, None, "editor-cm6")
                .unwrap();
            if i == 1 {
                p.nodes[2].edges.clear();
            }
            let correction = correction(if i == 0 { 2 } else { 1 });
            let r = v
                .apply_organizer_evidence(
                    OWNER,
                    note,
                    &states[OWNER],
                    p.clone(),
                    OrganizerEvidence {
                        matches: &Default::default(),
                        corrections: if explicit || i == 1 { &correction } else { &[] },
                        peer: &|p| states.get(p),
                    },
                )
                .unwrap();
            states.insert(OWNER.to_owned(), r.state);
            if i == 0 {
                if let Some(claim) = r.cause_reviews.into_iter().next() {
                    decide_claim(&mut v, &mut states, true, claim);
                } else {
                    decide(&mut v, &mut states, true);
                }
                if legacy {
                    let mut old = serde_json::to_value(&states[OWNER]).unwrap();
                    let text = if explicit {
                        format!("{}{}{DENIAL}", ids[2], ids[1])
                    } else {
                        DENIAL.trim_end_matches('。').to_ascii_lowercase()
                    };
                    old["denials"] =
                        serde_json::json!([blake3::hash(text.as_bytes()).to_hex().as_str()]);
                    states.insert(OWNER.to_owned(), serde_json::from_value(old).unwrap());
                }
            } else {
                assert!(
                    r.mutation_id.is_none() && r.cause_reviews.is_empty(),
                    "explicit={explicit} legacy={legacy}, got {:?}, {:?}",
                    r.mutation_id,
                    r.cause_reviews
                );
                v.rebuild().unwrap();
            }
            assert!(connected(&v, &ids));
        }
        v.save_source_document(
            OWNER,
            &format!("{FIRST}\n{DENIAL}\n甲厂事故125：保险丝熔断并未导致PLC断电。"),
            None,
            "editor-cm6",
        )
        .unwrap();
        assert!(!connected(&v, &ids));
    }
}

#[test]
fn an_extended_report_keeps_its_local_tail_without_copying_the_registered_hop() {
    for withdraw in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let mut v = Vault::init_bare(tmp.path()).unwrap();
        let (ids, mut states) = accounts(&mut v, &[SECOND]);
        let extended = REPEAT.replace("。", "，PLC断电导致声光报警。");
        let disputed = format!("{extended}\n{DENIAL}");
        v.save_source_document(SECOND, &disputed, None, "editor-cm6")
            .unwrap();
        if withdraw {
            assert_eq!(report(&mut v, &mut states, SECOND, &disputed), 0);
            decide(&mut v, &mut states, false);
        }
        for text in [&disputed, &extended] {
            if text == &extended {
                v.save_source_document(SECOND, text, None, "editor-cm6")
                    .unwrap();
            }
            let r = v
                .apply_organizer_evidence(
                    SECOND,
                    text,
                    &states[SECOND],
                    plan(&["b", "c", "d"], &["保险丝熔断", "PLC断电", "声光报警"]),
                    OrganizerEvidence {
                        matches: &Default::default(),
                        corrections: &[],
                        peer: &|p| states.get(p),
                    },
                )
                .unwrap();
            assert_eq!(
                r.junctions
                    .contains(&(r.aliases["d"].clone(), ids[2].clone())),
                !withdraw,
                "a hold preserves the candidate, a withdrawal cannot nominate it"
            );
            assert_eq!(r.node_ids.len(), 2);
            assert!(v
                .db()
                .find_downstream_dependent_nodes("main", &r.aliases["c"])
                .unwrap()
                .contains(&r.aliases["d"]));
            assert_eq!(
                v.organizer_projected_review_count().unwrap(),
                usize::from(!withdraw && text == &disputed)
            );
            assert_eq!(connected(&v, &ids), !withdraw && text == &extended);
            states.insert(SECOND.into(), r.state);
            states.extend(r.related_states);
        }
        v.save_source_document(OWNER, REDUCED, None, "editor-cm6")
            .unwrap();
        assert_eq!(connected(&v, &ids), !withdraw);
    }
}

#[test]
fn a_disputed_report_cannot_authorize_an_omission_in_the_unchanged_owner() {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    let (ids, states) = accounts(&mut v, &[SECOND]);
    v.save_source_document(SECOND, DENIAL, None, "editor-cm6")
        .unwrap();
    let mut p = plan(&ids.each_ref().map(String::as_str), &LABELS);
    p.nodes[2].edges.clear();
    let result = v.apply_organizer(OWNER, FIRST, &states[OWNER], p).unwrap();
    assert!(result.mutation_id.is_none());
    assert!(!connected(&v, &ids));
    assert_eq!(v.organizer_projected_reviews().unwrap().len(), 1);
    v.save_source_document(SECOND, REPEAT, None, "editor-cm6")
        .unwrap();
    assert!(connected(&v, &ids));
}

#[test]
fn reindexing_a_topic_preserves_the_live_line_of_a_disputed_report() {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    let (ids, states) = accounts(&mut v, &[SECOND]);
    let text = format!("普通说明。\n{DENIAL}");
    v.save_source_document(SECOND, &text, None, "editor-cm6")
        .unwrap();
    let mut p = plan(&["n2"], &["保险丝熔断与PLC断电无关"]);
    p.nodes[0].line_start = 2;
    p.nodes[0].line_end = 2;
    let result = v
        .apply_organizer(SECOND, &text, &states[SECOND], p)
        .unwrap();
    assert!(result.mutation_id.is_some());
    for rebuild in [false, true] {
        if rebuild {
            v.rebuild().unwrap();
        }
        assert!(!connected(&v, &ids));
        assert_eq!(
            v.organizer_supporting_sources(&ids[2], &ids[1]).unwrap(),
            [format!("{SECOND}#L2")]
        );
    }
}

#[test]
fn replacing_either_endpoint_never_transfers_the_witness() {
    for (i, replacement) in [(1, "断路器跳闸"), (2, "电机过热")] {
        let tmp = tempfile::tempdir().unwrap();
        let mut v = Vault::init_bare(tmp.path()).unwrap();
        let (ids, states) = accounts(&mut v, &[SECOND]);
        let mut labels = LABELS;
        let corrected = FIRST.replace(labels[i], replacement);
        labels[i] = replacement;
        v.save_source_document(OWNER, &corrected, None, "editor-cm6")
            .unwrap();
        let keys = ids.each_ref().map(String::as_str);
        v.apply_organizer(OWNER, &corrected, &states[OWNER], plan(&keys, &labels))
            .unwrap();
        assert_eq!(
            v.organizer_candidate(&ids[i]).unwrap().unwrap().content,
            replacement
        );
        assert!(v
            .organizer_supporting_sources(&ids[2], &ids[1])
            .unwrap()
            .is_empty());
        assert!(
            connected(&v, &ids),
            "new primary evidence for {replacement}"
        );
        v.save_source_document(OWNER, REDUCED, None, "editor-cm6")
            .unwrap();
        assert!(!connected(&v, &ids));
        v.rebuild().unwrap();
        assert!(!connected(&v, &ids));
    }
}

#[test]
fn suspension_preserves_a_separate_account_until_an_authorized_decision() {
    for (omit, keep) in [(false, true), (true, true), (true, false)] {
        let tmp = tempfile::tempdir().unwrap();
        let mut v = Vault::init_bare(tmp.path()).unwrap();
        let (ids, mut states) = accounts(&mut v, &[SECOND]);
        let corrected = format!("{FIRST}\n{DENIAL}");
        v.save_source_document(OWNER, &corrected, None, "editor-cm6")
            .unwrap();
        let mut p = plan(&ids.each_ref().map(String::as_str), &LABELS);
        if omit {
            p.nodes[2].edges.clear();
        }
        let result = v
            .apply_organizer(OWNER, &corrected, &states[OWNER], p)
            .unwrap();
        states.insert(OWNER.into(), result.state);
        v.rebuild().unwrap();
        assert!(!connected(&v, &ids));
        assert_eq!(
            v.organizer_supporting_sources(&ids[2], &ids[1]).unwrap(),
            [format!("{SECOND}#L1")]
        );
        let claim = result
            .cause_reviews
            .into_iter()
            .chain(
                v.organizer_projected_reviews()
                    .unwrap()
                    .into_iter()
                    .map(|(_, c)| c),
            )
            .find(|c| c.effect == ids[2] && c.cause == ids[1])
            .unwrap();
        let expected = v
            .organizer_graph()
            .unwrap()
            .iter()
            .map(|n| (n.id.clone(), organizer_revision(n)))
            .collect();
        let decisions = [(claim, keep)];
        let missing = states.remove(SECOND).unwrap();
        assert!(v
            .resolve_organizer_links(&states, &expected, &[], &[], &decisions)
            .is_err());
        states.insert(SECOND.into(), missing);
        v.resolve_organizer_links(&states, &expected, &[], &[], &decisions)
            .unwrap();
        v.save_source_document(OWNER, REDUCED, None, "editor-cm6")
            .unwrap();
        assert_eq!(connected(&v, &ids), keep);
        v.rebuild().unwrap();
        assert_eq!(connected(&v, &ids), keep);
        assert_eq!(
            v.organizer_supporting_sources(&ids[2], &ids[1])
                .unwrap()
                .is_empty(),
            !keep
        );
    }
}

#[test]
fn a_superseded_account_cannot_veto_a_correction() {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    let (ids, states) = accounts(&mut v, &[SECOND]);
    v.save_source_document(SECOND, "补录已撤回。", None, "editor-cm6")
        .unwrap();
    let corrected = format!("{FIRST}\n{DENIAL}");
    v.save_source_document(OWNER, &corrected, None, "editor-cm6")
        .unwrap();
    let mut p = plan(&ids.each_ref().map(String::as_str), &LABELS);
    p.nodes[2].edges.clear();
    let result = v
        .apply_organizer(OWNER, &corrected, &states[OWNER], p)
        .unwrap();
    assert!(result.cause_reviews.iter().all(|c| c.effect != ids[2]));
    v.save_source_document(SECOND, REPEAT, None, "editor-cm6")
        .unwrap();
    v.rebuild().unwrap();
    assert!(!connected(&v, &ids));
    assert!(v
        .organizer_supporting_sources(&ids[2], &ids[1])
        .unwrap()
        .is_empty());
}

#[test]
fn missing_account_cannot_block_a_decision_or_mask_a_new_correction() {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    let third = "sources/third.md";
    let (ids, mut states) = accounts(&mut v, &[SECOND, third]);
    let file = tmp.path().join("third.md");
    std::fs::remove_file(&file).unwrap();
    states.remove(third);
    v.save_source_document(SECOND, DENIAL, None, "editor-cm6")
        .unwrap();
    let updated = v
        .apply_organizer(
            SECOND,
            DENIAL,
            &states[SECOND],
            OrganizerProposal { nodes: vec![] },
        )
        .unwrap();
    states.insert(SECOND.into(), updated.state);
    assert!(!connected(&v, &ids));
    assert_eq!(
        v.organizer_supporting_sources(&ids[2], &ids[1]).unwrap(),
        [format!("{SECOND}#L1")]
    );
    let (_, claim) = v.organizer_projected_reviews().unwrap().pop().unwrap();
    let expected = v
        .organizer_graph()
        .unwrap()
        .iter()
        .map(|n| (n.id.clone(), organizer_revision(n)))
        .collect();
    let decisions = [(claim, true)];
    // Reappearance before confirmation requires its current checkpoint.
    std::fs::write(&file, REPEAT).unwrap();
    assert!(v
        .resolve_organizer_links(&states, &expected, &[], &[], &decisions)
        .is_err());
    std::fs::remove_file(&file).unwrap();
    v.resolve_organizer_links(&states, &expected, &[], &[], &decisions)
        .unwrap();
    v.rebuild().unwrap();
    assert!(connected(&v, &ids));
    assert!(v
        .organizer_supporting_sources(&ids[2], &ids[1])
        .unwrap()
        .is_empty());
    let removal = v
        .save_source_document(OWNER, REDUCED, None, "editor-cm6")
        .unwrap();
    assert!(!connected(&v, &ids));
    v.undo_mutation(Some(&removal)).unwrap();
    assert!(connected(&v, &ids));
    let changed = "甲厂事故125：电源故障导致PLC断电，与保险丝熔断无关。";
    v.save_source_document(SECOND, changed, None, "editor-cm6")
        .unwrap();
    assert!(!connected(&v, &ids));
    v.rebuild().unwrap();
    assert!(!connected(&v, &ids));
}

#[test]
fn only_the_original_incident_can_support_or_dispute_a_claim() {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    let (ids, _) = accounts(&mut v, &[SECOND]);
    let other = DENIAL.replace("甲厂事故125", "乙厂事故310");
    for (text, live, line) in [
        (other.clone(), true, None),
        (format!("普通说明。\n{DENIAL}"), false, Some(2)),
        (format!("{other}\n\n{REPEAT}"), true, Some(3)),
        (format!("{DENIAL}\n\n{other}"), false, Some(1)),
        (format!("{other}\n\n{DENIAL}"), false, Some(3)),
    ] {
        v.save_source_document(SECOND, &text, None, "editor-cm6")
            .unwrap();
        for rebuild in [false, true] {
            if rebuild {
                v.rebuild().unwrap();
            }
            assert_eq!(connected(&v, &ids), live, "{text}");
            let sources = v.organizer_supporting_sources(&ids[2], &ids[1]).unwrap();
            assert_eq!(
                sources,
                line.map(|n| format!("{SECOND}#L{n}"))
                    .into_iter()
                    .collect::<Vec<_>>(),
                "{text}"
            );
        }
    }
}

proptest::proptest! {
    #![proptest_config(proptest::test_runner::Config::with_cases(20))]
    #[test]
    fn stale_report_replays_preserve_one_pair_across_decisions(
        ops in proptest::collection::vec(0u8..5, 1..9)
    ) {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let (ids, mut states) = accounts(&mut vault, &[SECOND]);
        let disputed = format!("{REPEAT}\n{DENIAL}");
        let mut text = REPEAT;
        let mut withdrawn = false;
        for op in ops {
            match op {
                0 => { vault.rebuild().unwrap(); }
                1 => {
                    text = if text == REPEAT { &disputed } else { REPEAT };
                    vault.save_source_document(SECOND, text, None, "editor-cm6").unwrap();
                }
                _ => {
                    proptest::prop_assert_eq!(report(&mut vault, &mut states, SECOND, text), 0);
                    if op >= 3 && vault.organizer_projected_review_count().unwrap() != 0 {
                        decide(&mut vault, &mut states, op == 3);
                        withdrawn |= op == 4;
                    }
                }
            }
            proptest::prop_assert_eq!(vault.organizer_graph().unwrap().len(), 3);
            proptest::prop_assert!(vault.organizer_projected_review_count().unwrap() <= 1);
            if withdrawn || text == REPEAT {
                proptest::prop_assert_eq!(connected(&vault, &ids), !withdrawn);
            }
        }
    }

    #[test]
    fn evidence_depends_on_the_reports_not_edit_order(
        ops in proptest::collection::vec((0u8..5, 0usize..3, proptest::bool::ANY, proptest::bool::ANY), 1..8)
    ) {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let (ids, _) = accounts(&mut vault, &[SECOND]);
        let mut supplied = true;
        let mut primary = true;
        let mut disputed = false;
        let mut prior = REPEAT.to_owned();
        for (step, offset, bold, undo) in ops {
            match step {
                0 => { vault.rebuild().unwrap(); }
                1 => {
                    primary = !primary;
                    let text = if primary { FIRST } else { REDUCED };
                    vault.save_source_document(OWNER, text, None, "editor-cm6").unwrap();
                }
                _ => {
                    let mut text = match step {
                        2 => REPEAT.to_owned(),
                        3 => DENIAL.to_owned(),
                        _ => DENIAL.replace("甲厂事故125", "乙厂事故310"),
                    };
                    if bold {
                        text = text.replace("保险丝熔断", "**保险丝熔断**");
                    }
                    let text = format!("{}{text}", ["", "普通说明。\n", "## 周报\n\n"][offset]);
                    if prior != text {
                        let id = vault.save_source_document(SECOND, &text, Some(&prior), "editor-cm6").unwrap();
                        if undo {
                            vault.undo_mutation(Some(&id)).unwrap();
                        } else {
                            prior = text;
                            supplied = step == 2;
                            disputed = step == 3;
                        }
                    }
                }
            }
            proptest::prop_assert_eq!(connected(&vault, &ids), (primary || supplied) && !disputed);
        }
    }
}

fn defer_report(v: &mut Vault, states: &mut States, text: &str) {
    let mut proposal = plan(&["b", "c"], &LABELS[1..]);
    for n in &mut proposal.nodes {
        n.line_start = text.lines().count();
        n.line_end = n.line_start;
    }
    let result = v
        .apply_organizer_with_history(
            SECOND,
            text,
            &states.get(SECOND).cloned().unwrap_or_default(),
            proposal,
            OrganizerEvidence {
                matches: &Default::default(),
                corrections: &[],
                peer: &|_| None,
            },
            keystave_core::vault::OrganizerHistory {
                recorded: &|p| states.get(p),
                deferred: &[],
            },
        )
        .unwrap();
    assert!(result.state.has_deferred_reports());
    assert!(result.mutation_id.is_none() && result.related_states.is_empty());
    states.insert(SECOND.into(), result.state);
    v.verify_organizer_history(states.values()).unwrap();
}

#[test]
fn a_failed_author_does_not_lose_a_report_or_grant_a_write() {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    let (ids, mut states) = accounts(&mut v, &[]);
    let blocked = format!("{FIRST}\n{DENIAL}");
    v.save_source_document(OWNER, &blocked, None, "editor-cm6")
        .unwrap();
    v.create_source_document(SECOND, REPEAT).unwrap();
    defer_report(&mut v, &mut states, REPEAT);
    assert!(!connected(&v, &ids));

    // No further extraction. The second account stands on its own.
    v.save_source_document(OWNER, FIRST, None, "editor-cm6")
        .unwrap();
    v.save_source_document(OWNER, REDUCED, None, "editor-cm6")
        .unwrap();
    assert!(connected(&v, &ids));
    v.rebuild().unwrap();
    v.verify_organizer_history([&states[SECOND]].into_iter())
        .unwrap();
    assert!(!connected(&v, &ids));
    v.verify_organizer_history(states.values()).unwrap();
    assert!(connected(&v, &ids));
    for (text, live) in [
        (DENIAL, false),
        ("乙厂事故125：保险丝熔断导致PLC断电。", false),
        (REPEAT, true),
    ] {
        v.save_source_document(SECOND, text, None, "editor-cm6")
            .unwrap();
        assert_eq!(connected(&v, &ids), live);
    }

    // Replaying the reporter's checkpoint cannot undo a withdrawal.
    v.save_source_document(OWNER, &blocked, None, "editor-cm6")
        .unwrap();
    let proposal = plan(&ids.each_ref().map(String::as_str), &LABELS);
    let owner = v
        .apply_organizer(OWNER, &blocked, &states[OWNER], proposal)
        .unwrap();
    states.insert(OWNER.into(), owner.state);
    v.verify_organizer_history(states.values()).unwrap();
    decide(&mut v, &mut states, false);
    v.save_source_document(OWNER, FIRST, None, "editor-cm6")
        .unwrap();
    v.verify_organizer_history(states.values()).unwrap();
    assert!(!connected(&v, &ids));
}

#[test]
fn node_and_review_follow_the_same_report_across_moves_and_rebuild() {
    for deferred in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let mut v = Vault::init_bare(tmp.path()).unwrap();
        let (ids, mut states) = accounts(&mut v, if deferred { &[] } else { &[SECOND] });
        if deferred {
            v.save_source_document(OWNER, DENIAL, None, "editor-cm6")
                .unwrap();
            v.create_source_document(SECOND, REPEAT).unwrap();
            defer_report(&mut v, &mut states, REPEAT);
        }
        for (text, line) in [
            (format!("说明。\n\n{REPEAT}"), 3),
            (format!("补充。\n{DENIAL}"), 2),
            (REPEAT.to_owned(), 1),
        ] {
            v.save_source_document(SECOND, &text, None, "editor-cm6")
                .unwrap();
            let current = format!("{SECOND}#L{line}");
            for rebuild in [false, true] {
                if rebuild {
                    v.rebuild().unwrap();
                    v.verify_organizer_history(states.values()).unwrap();
                }
                assert_eq!(
                    v.organizer_supporting_sources(&ids[2], &ids[1]).unwrap(),
                    [current.as_str()]
                );
                assert_eq!(
                    v.organizer_candidate(&ids[2]).unwrap().unwrap().sources,
                    [format!("{OWNER}#L1"), current.clone()]
                );
            }
        }
    }
}

#[test]
fn a_revised_deferred_report_moves_to_the_case_only_when_authorized() {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    let (ids, mut states) = accounts(&mut v, &[]);
    v.save_source_document(OWNER, DENIAL, None, "editor-cm6")
        .unwrap();
    v.create_source_document(SECOND, REPEAT).unwrap();
    defer_report(&mut v, &mut states, REPEAT);
    let moved = "归档说明。\n甲厂事故125复核：保险丝熔断触发PLC断电。";
    v.save_source_document(SECOND, moved, None, "editor-cm6")
        .unwrap();
    defer_report(&mut v, &mut states, moved);
    assert!(!connected(&v, &ids));
    let effect = v.organizer_candidate(&ids[2]).unwrap().unwrap();
    assert_eq!(
        effect.sources,
        [format!("{OWNER}#L1"), format!("{SECOND}#L2")]
    );

    let restored = format!("{FIRST}\n说明。");
    v.save_source_document(OWNER, &restored, None, "editor-cm6")
        .unwrap();
    let proposal = plan(&ids.each_ref().map(String::as_str), &LABELS);
    let owner = v
        .apply_organizer(OWNER, &restored, &states[OWNER], proposal)
        .unwrap();
    states.insert(OWNER.into(), owner.state);
    v.verify_organizer_history(states.values()).unwrap();
    v.save_source_document(OWNER, REDUCED, None, "editor-cm6")
        .unwrap();
    assert!(connected(&v, &ids));

    v.save_source_document(OWNER, &restored, None, "editor-cm6")
        .unwrap();
    v.save_source_document(SECOND, REPEAT, None, "editor-cm6")
        .unwrap();
    assert_eq!(report(&mut v, &mut states, SECOND, REPEAT), 0);
    assert!(!states[SECOND].has_deferred_reports());
    v.rebuild().unwrap();
    v.save_source_document(OWNER, REDUCED, None, "editor-cm6")
        .unwrap();
    assert!(connected(&v, &ids));
    std::fs::remove_file(tmp.path().join("second report.md")).unwrap();
    v.sync_causal_sources(&[SECOND.to_owned()]).unwrap();
    assert!(!connected(&v, &ids));
}
