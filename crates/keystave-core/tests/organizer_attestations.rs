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
        let result = v
            .apply_organizer_evidence(
                path,
                REPEAT,
                &Default::default(),
                plan(&keys, &LABELS[1..]),
                OrganizerEvidence {
                    matches: &Default::default(),
                    corrections: &[],
                    peer: &|p| states.get(p),
                },
            )
            .unwrap();
        assert!(result.node_ids.is_empty());
        states.extend(result.related_states);
        states.insert(path.into(), result.state);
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
