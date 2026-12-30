//! Reconcile new evidence without transferring claims between independent incidents.
use keystave_core::{
    vault::{
        organizer_revision, OrganizerEdge, OrganizerEvidence, OrganizerLink, OrganizerNode,
        OrganizerProposal, OrganizerResult,
    },
    Vault,
};
use std::fs;
const PATH: &str = "sources/pump.md";
const INIT: &str = "阀门堵塞导致水压下降。\n水压下降触发停机保护。";
fn n(k: &str, t: &str, line: usize, cause: &str) -> OrganizerNode {
    OrganizerNode {
        key: k.into(),
        content: t.into(),
        topic: "水泵".into(),
        kind: "fact".into(),
        line_start: line,
        line_end: line,
        edges: (!cause.is_empty())
            .then(|| OrganizerEdge {
                target: cause.into(),
                relation: "causes".into(),
            })
            .into_iter()
            .collect(),
    }
}
fn start(v: &mut Vault, path: &str, text: &str, nodes: Vec<OrganizerNode>) -> OrganizerResult {
    v.create_source_document(path, text).unwrap();
    v.apply_organizer(path, text, &Default::default(), OrganizerProposal { nodes })
        .unwrap()
}
fn fixture() -> (tempfile::TempDir, Vault) {
    let root = tempfile::tempdir().unwrap();
    let v = Vault::init_bare(root.path()).unwrap();
    (root, v)
}
#[test]
fn updated_times_need_the_new_directed_statement_to_renew_a_local_cause() {
    let (_tmp, mut v) = fixture();
    let mut state = Default::default();
    let mut ids: Option<(String, String)> = None;
    for (title, time, end) in [
        ("", "21:00", "20:40"),
        ("", "20:30", "20:10"),
        ("# 交通更正\n", "19:30", "19:10"),
    ] {
        let (cause, effect) = (
            format!("末班车在 {time} 发车。"),
            format!("活动必须在 {end} 前结束"),
        );
        let text = format!("{title}{effect}，因为{cause}");
        let line = text.lines().count();
        if let Some((_, ref id)) = ids {
            v.save_source_document(PATH, &text, None, "editor-cm6")
                .unwrap();
            assert!(v.db().grounds_of("main", id).unwrap().is_empty());
        } else {
            v.create_source_document(PATH, &text).unwrap();
        }
        let (a, b) = ids
            .clone()
            .unwrap_or_else(|| ("a".to_owned(), "b".to_owned()));
        let result = v
            .apply_organizer(
                PATH,
                &text,
                &state,
                OrganizerProposal {
                    nodes: vec![n(&a, &cause, line, ""), n(&b, &effect, line, &a)],
                },
            )
            .unwrap();
        let endpoints = (result.aliases[&a].clone(), result.aliases[&b].clone());
        assert_eq!(
            v.db().grounds_of("main", &endpoints.1).unwrap().len(),
            1,
            "{text}"
        );
        assert_eq!(ids.get_or_insert(endpoints.clone()), &endpoints);
        state = result.state;
    }
}

#[test]
fn an_unchanged_proposal_cannot_certify_a_denied_cause_in_an_edited_passage() {
    let (tmp, mut v) = fixture();
    let old = "甲厂\n阀门堵塞导致水压下降。\n乙厂\n阀门堵塞导致水压下降。";
    let nodes = vec![
        n("x", "甲厂阀门堵塞", 2, ""),
        n("a", "甲厂水压下降", 2, "x"),
        n("y", "乙厂阀门堵塞", 4, ""),
        n("b", "乙厂水压下降", 4, "y"),
    ];
    let first = start(&mut v, PATH, old, nodes.clone());
    let text = old
        .replacen("导致", "与", 1)
        .replacen("下降。", "下降无关。", 1);
    fs::write(tmp.path().join("pump.md"), &text).unwrap();
    let mut proposal = OrganizerProposal { nodes };
    let mut state = first.state;
    for _ in 0..2 {
        let held = v
            .apply_organizer(PATH, &text, &state, proposal.clone())
            .unwrap();
        let rows = v.organizer_projected_reviews().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].1.effect, first.aliases["a"]);
        assert_eq!(rows[0].1.cause, first.aliases["x"]);
        assert!(held.mutation_id.is_none() && held.cause_reviews.is_empty());
        assert!(v
            .db()
            .find_downstream_dependent_nodes("main", &first.aliases["x"])
            .unwrap()
            .is_empty());
        state = serde_json::from_value(serde_json::to_value(held.state).unwrap()).unwrap();
    }
    proposal.nodes[1].edges.clear();
    let corrected = v.apply_organizer(PATH, &text, &state, proposal).unwrap();
    assert!(corrected.review.is_empty());
    assert!(corrected.mutation_id.is_some());
    assert!(v.organizer_projected_reviews().unwrap().is_empty());
    for p in v.organizer_graph().unwrap() {
        assert_eq!(p.edges.len(), usize::from(p.id == first.aliases["b"]));
        assert_eq!(
            p.sources,
            [format!(
                "{PATH}#L{}",
                if p.content.starts_with('甲') { 2 } else { 4 }
            )]
        );
    }
}
#[test]
fn a_disputed_upstream_event_does_not_reopen_an_unrelated_downstream_hop() {
    let (tmp, mut v) = fixture();
    let old = "1 号水泵水压下降导致停机保护触发，停机保护导致声光报警。";
    let nodes = vec![
        n("x", "1 号水泵触发停机保护", 1, ""),
        n("a", "1 号水泵停机保护触发声光报警", 1, "x"),
    ];
    let first = start(&mut v, PATH, old, nodes.clone());
    let text = "1 号水泵停机保护是手动触发的，与水压下降无关。停机保护触发了声光报警。";
    fs::write(tmp.path().join("pump.md"), text).unwrap();
    let result = v
        .apply_organizer(PATH, text, &first.state, OrganizerProposal { nodes })
        .unwrap();
    assert!(result.review.is_empty());
}
#[test]
fn holding_a_missing_hop_does_not_freeze_a_correction_on_its_shared_endpoint() {
    for replacement in [false, true] {
        let (tmp, mut v) = fixture();
        let old = start(
            &mut v,
            PATH,
            INIT,
            vec![
                n("x", "阀门堵塞", 1, ""),
                n("a", "水压下降", 2, "x"),
                n("b", "停机保护", 2, "a"),
            ],
        );
        let (x, a, b) = (&old.aliases["x"], &old.aliases["a"], &old.aliases["b"]);
        let text = "阀门堵塞已被排除，电机过热导致水压下降。\n水压下降触发停机保护。";
        fs::write(tmp.path().join("pump.md"), text).unwrap();
        let mut proposal = OrganizerProposal {
            nodes: vec![
                n(x, "阀门堵塞已被排除", 1, ""),
                n(a, "水压下降", 2, if replacement { "c" } else { "" }),
                n(b, "停机保护", 2, ""),
                n("c", "电机过热", 1, ""),
            ],
        };
        let result = v
            .apply_organizer(PATH, text, &old.state, proposal.clone())
            .unwrap();
        assert!(result.review.contains(a) && result.review.contains(b));
        let graph = v.organizer_graph().unwrap();
        let item = |id: &str| graph.iter().find(|p| p.id == id).unwrap();
        assert_eq!(item(b).edges[0].target, *a);
        assert_eq!(item(a).edges.len(), usize::from(replacement));
        if replacement {
            assert_eq!(item(a).edges[0].target, result.aliases["c"]);
        }
        proposal.nodes[2] = n(b, "停机保护", 2, a);
        let replay = v
            .apply_organizer(PATH, text, &result.state, proposal)
            .unwrap();
        assert!(replay.review.is_empty() && replay.mutation_id.is_none());
        v.undo_mutation(result.mutation_id.as_deref()).unwrap();
        assert_eq!(v.organizer_graph().unwrap().len(), 3);
    }
}
#[test]
fn an_appended_correction_with_specific_replacement_evidence_can_change_a_cause() {
    let (tmp, mut v) = fixture();
    let old = start(
        &mut v,
        PATH,
        INIT,
        vec![
            n("x", "阀门堵塞", 1, ""),
            n("a", "水压下降", 1, "x"),
            n("b", "停机保护", 2, "a"),
        ],
    );
    let text = format!("{INIT}\n复测更正：水压下降与停机无关，停机保护由电机过热触发。");
    fs::write(tmp.path().join("pump.md"), &text).unwrap();
    let proposal = OrganizerProposal {
        nodes: vec![
            n("x", "阀门堵塞", 1, ""),
            n("a", "水压下降", 1, "x"),
            n("b", "停机保护", 3, "c"),
            n("c", "电机过热", 3, ""),
        ],
    };
    let r = v
        .apply_organizer(PATH, &text, &old.state, proposal)
        .unwrap();
    let graph = v.organizer_graph().unwrap();
    let stop = graph.iter().find(|p| p.id == old.aliases["b"]).unwrap();
    assert_eq!(stop.sources, ["sources/pump.md#L3"]);
    assert_eq!(stop.edges.len(), 1);
    assert_eq!(stop.edges[0].target, r.aliases["c"]);
}
#[test]
fn distinct_reports_cannot_share_a_middle_id_just_because_the_label_matches() {
    let (_tmp, mut v) = fixture();
    let text = "甲厂接触器焊死导致保险丝熔断。\n乙厂保险丝熔断导致乙厂PLC断电。";
    start(
        &mut v,
        "sources/earlier.md",
        "甲厂接触器焊死导致保险丝熔断。",
        vec![
            n("x", "甲厂接触器焊死", 1, ""),
            n("a", "保险丝熔断", 1, "x"),
        ],
    );
    let mut nodes = vec![
        n("x", "甲厂接触器焊死", 1, ""),
        n("a", "保险丝熔断", 1, "x"),
        n("b", "保险丝熔断", 2, ""),
        n("c", "乙厂PLC断电", 2, "b"),
    ];
    for node in &mut nodes {
        node.topic = if node.line_start == 1 {
            "甲厂"
        } else {
            "乙厂"
        }
        .into();
    }
    let old = start(&mut v, PATH, text, nodes.clone());
    assert_ne!(old.aliases.get("a"), old.aliases.get("b"));
    let graph = v.organizer_graph().unwrap();
    let plc = graph.iter().find(|p| p.content == "乙厂PLC断电").unwrap();
    let fuse = graph.iter().find(|p| p.id == plc.edges[0].target).unwrap();
    assert!(fuse.edges.is_empty());
    assert_eq!(fuse.sources, ["sources/pump.md#L2"]);
    nodes.reverse();
    let again = v
        .apply_organizer(PATH, text, &old.state, OrganizerProposal { nodes })
        .unwrap();
    assert!(again.mutation_id.is_none());
    assert_eq!(old.aliases, again.aliases);
}
#[test]
fn a_corrected_passage_reopens_an_unchanged_cross_note_summary_from_either_side() {
    for first in [false, true] {
        let (tmp, mut v) = fixture();
        let other = "sources/stop.md";
        let a = start(&mut v, PATH, "水压下降。", vec![n("a", "水压下降", 1, "")]);
        let b = start(
            &mut v,
            other,
            "水压下降导致停机。",
            vec![n("b", "停机", 1, "")],
        );
        let link = OrganizerLink {
            from: b.aliases["b"].clone(),
            target: a.aliases["a"].clone(),
            relation: "causes".into(),
        };
        let versions = v
            .organizer_graph()
            .unwrap()
            .iter()
            .map(|p| (p.id.clone(), organizer_revision(p)))
            .collect();
        let states = v
            .apply_organizer_links(
                &[(PATH.into(), a.state), (other.into(), b.state)].into(),
                &versions,
                std::slice::from_ref(&link),
            )
            .unwrap();
        let text = "停机与水压下降无关。";
        let (path, label) = if first {
            (PATH, "水压下降")
        } else {
            (other, "停机")
        };
        fs::write(
            tmp.path().join(path.strip_prefix("sources/").unwrap()),
            text,
        )
        .unwrap();
        let result = v
            .apply_organizer_evidence(
                path,
                text,
                &states[path],
                OrganizerProposal {
                    nodes: vec![n("n", label, 1, "")],
                },
                OrganizerEvidence {
                    matches: &Default::default(),
                    corrections: &[],
                    peer: &|p| states.get(p),
                },
            )
            .unwrap();
        let rows = v.organizer_projected_reviews().unwrap();
        assert_eq!(rows.len(), 1);
        let review = &rows[0].1;
        assert_eq!((&review.effect, &review.cause), (&link.from, &link.target));
        assert!(result.mutation_id.is_none() && result.cause_reviews.is_empty());
        v.rebuild().unwrap();
        assert!(v
            .db()
            .find_downstream_dependent_nodes("main", &link.target)
            .unwrap()
            .is_empty());
        assert!(v.db().grounds_of("main", &link.from).unwrap().is_empty());
        // A normal relation lease cannot override the live hold.
        let mut current = states.clone();
        current.insert(path.into(), result.state);
        current.extend(result.related_states);
        let unchanged = v
            .apply_organizer_links(&current, &versions, std::slice::from_ref(&link))
            .unwrap();
        assert_eq!(unchanged, current);
        assert!(v.db().grounds_of("main", &link.from).unwrap().is_empty());
        // Restoration needs no undo of an intermediate extraction.
        fs::write(
            tmp.path().join(path.strip_prefix("sources/").unwrap()),
            if first {
                "水压下降。"
            } else {
                "水压下降导致停机。"
            },
        )
        .unwrap();
        v.rebuild().unwrap();
        assert!(v
            .db()
            .find_downstream_dependent_nodes("main", &link.target)
            .unwrap()
            .contains(&link.from));
    }
}

#[test]
fn a_changed_event_or_negation_cannot_inherit_a_confirmed_cross_note_cause() {
    let (_tmp, mut v) = fixture();
    let other = "sources/stop.md";
    let note = "1 号水泵水压下降导致停机保护触发，停机保护导致声光报警。";
    let a = start(
        &mut v,
        PATH,
        "1 号水泵水压下降。",
        vec![n("a", "1 号水泵水压下降", 1, "")],
    );
    let b = start(
        &mut v,
        other,
        note,
        vec![n("b", "1 号水泵停机保护触发", 1, "")],
    );
    let link = OrganizerLink {
        from: b.aliases["b"].clone(),
        target: a.aliases["a"].clone(),
        relation: "causes".into(),
    };
    let versions = v
        .organizer_graph()
        .unwrap()
        .iter()
        .map(|p| (p.id.clone(), organizer_revision(p)))
        .collect();
    let states = v
        .apply_organizer_links(
            &[(PATH.into(), a.state), (other.into(), b.state)].into(),
            &versions,
            std::slice::from_ref(&link),
        )
        .unwrap();
    for proposed in ["1 号水泵停机保护未触发", "1 号水泵发生声光报警"] {
        let r = v
            .apply_organizer(
                other,
                note,
                &states[other],
                OrganizerProposal {
                    nodes: vec![n(&link.from, proposed, 1, "")],
                },
            )
            .unwrap();
        assert!(r.mutation_id.is_none() && r.review.contains(&link.from));
    }
    let accepted = v
        .apply_organizer(
            other,
            note,
            &states[other],
            OrganizerProposal {
                nodes: vec![n(&link.from, "1 号水泵触发了停机保护", 1, "")],
            },
        )
        .unwrap();
    assert!(accepted.review.is_empty() && accepted.unchanged_evidence.contains_key(&link.from));
}

#[test]
fn a_correction_can_replace_one_parent_even_if_the_other_parent_was_omitted() {
    for (append, keep_valve) in [
        (
            "复核更正，阀门堵塞与水压下降无关，实际是管道泄漏导致水压下降。",
            false,
        ),
        (
            "更正日期为周五。阀门堵塞和电机过热导致水压下降，管道泄漏也会导致水压下降。",
            true,
        ),
    ] {
        let (tmp, mut v) = fixture();
        let original = "阀门堵塞导致水压下降。\n电机过热也会导致水压下降。";
        let valve = n("x", "阀门堵塞", 1, "");
        let motor = n("m", "电机过热", 2, "");
        let mut pressure = n("p", "水压下降", 1, "x");
        pressure.line_end = 2;
        pressure.edges.push(OrganizerEdge {
            relation: "causes".into(),
            target: "m".into(),
        });
        let before = start(
            &mut v,
            PATH,
            original,
            vec![valve.clone(), motor.clone(), pressure],
        );
        let changed = format!("{original}\n{append}");
        fs::write(tmp.path().join("pump.md"), &changed).unwrap();
        let update = OrganizerProposal {
            nodes: vec![
                valve,
                motor,
                n("h", "管道泄漏", 3, ""),
                n("p", "水压下降", 3, "h"),
            ],
        };
        let after = v
            .apply_organizer(PATH, &changed, &before.state, update.clone())
            .unwrap();
        let replay = v
            .apply_organizer(PATH, &changed, &after.state, update)
            .unwrap();
        assert!(replay.mutation_id.is_none());
        let effect = v
            .organizer_graph()
            .unwrap()
            .into_iter()
            .find(|n| n.id == before.aliases["p"])
            .unwrap();
        let has = |key: &str| {
            effect
                .edges
                .iter()
                .any(|edge| edge.relation == "causes" && edge.target == after.aliases[key])
        };
        assert!(has("m") && has("h"));
        assert_eq!(has("x"), keep_valve);
    }
}

fn withdraw(effect: &str, cause: &str, line: usize) -> keystave_core::vault::OrganizerCorrection {
    serde_json::from_value(serde_json::json!({
        "from":effect,"target":cause,"decision":"withdraw",
        "line_start":line,"line_end":line,"summary":"复核排除了原来的解释。"
    }))
    .unwrap()
}

#[test]
fn a_late_directed_correction_needs_nonblank_evidence_and_is_idempotent() {
    let (tmp, mut v) = fixture();
    let nodes = vec![n("x", "阀门堵塞", 1, ""), n("a", "水压下降", 1, "x")];
    let old = start(&mut v, PATH, INIT, nodes.clone());
    let source = format!("{INIT}\n\n复核后，阀门堵塞对水压下降的影响已排除。");
    fs::write(tmp.path().join("pump.md"), &source).unwrap();
    let mut state = v
        .apply_organizer(
            PATH,
            &source,
            &old.state,
            OrganizerProposal {
                nodes: nodes.clone(),
            },
        )
        .unwrap()
        .state;
    for (line, expected) in [(1, true), (3, true), (4, false), (4, false)] {
        let r = v
            .apply_organizer_evidence(
                PATH,
                &source,
                &state,
                OrganizerProposal {
                    nodes: nodes.clone(),
                },
                OrganizerEvidence {
                    matches: &Default::default(),
                    corrections: &[withdraw("a", "x", line)],
                    peer: &|_| None,
                },
            )
            .unwrap();
        assert_eq!(
            !v.db()
                .grounds_of("main", &old.aliases["a"])
                .unwrap()
                .is_empty(),
            expected
        );
        if expected || state == r.state {
            assert!(r.mutation_id.is_none());
        }
        state = r.state;
    }
}

#[test]
fn editing_one_parent_in_place_does_not_erase_the_other_parents_clause() {
    let (tmp, mut v) = fixture();
    let original = "阀门堵塞导致水压下降。\n电机过热也会导致水压下降。";
    let updated = "阀门堵塞与水压下降无关。\n电机过热也会导致水压下降。";
    let x = n("x", "阀门堵塞", 1, "");
    let m = n("m", "电机过热", 2, "");
    let mut a = n("a", "水压下降", 1, "x");
    a.line_end = 2;
    a.edges.push(OrganizerEdge {
        relation: "causes".into(),
        target: "m".into(),
    });
    let old = start(&mut v, PATH, original, vec![x.clone(), m.clone(), a]);
    fs::write(tmp.path().join("pump.md"), updated).unwrap();
    v.apply_organizer_evidence(
        PATH,
        updated,
        &old.state,
        OrganizerProposal {
            nodes: vec![x, m, n("a", "水压下降", 2, "")],
        },
        OrganizerEvidence {
            matches: &Default::default(),
            corrections: &[withdraw("a", "x", 1)],
            peer: &|_| None,
        },
    )
    .unwrap();
    v.rebuild().unwrap();
    let parents = v.db().grounds_of("main", &old.aliases["a"]).unwrap();
    assert_eq!(parents.len(), 1);
    assert_eq!(parents[0].id, old.aliases["m"]);
}

#[test]
fn omitting_a_deleted_result_retires_only_its_hop() {
    let (tmp, mut v) = fixture();
    let mut nodes = vec![
        n("x", "阀门堵塞", 1, ""),
        n("a", "水压下降", 1, "x"),
        n("b", "停机保护", 2, "a"),
    ];
    let old = start(&mut v, PATH, INIT, nodes.clone());
    let source = INIT.lines().next().unwrap();
    fs::write(tmp.path().join("pump.md"), source).unwrap();
    nodes.pop();
    let r = v
        .apply_organizer(PATH, source, &old.state, OrganizerProposal { nodes })
        .unwrap();
    assert!(r.cause_reviews.is_empty() && r.mutation_id.is_none());
    let held = v.organizer_projected_reviews().unwrap();
    assert_eq!(held.len(), 1);
    assert_eq!(held[0].1.effect, old.aliases["b"]);
    v.rebuild().unwrap();
    assert_eq!(v.organizer_graph().unwrap().len(), 3);
    assert_eq!(
        v.db()
            .find_downstream_dependent_nodes("main", &old.aliases["x"])
            .unwrap(),
        vec![old.aliases["a"].clone()]
    );
}

#[test]
fn correction_targets_a_managed_hop_even_outside_recall_and_after_a_peer_edit() {
    let (tmp, mut v) = fixture();
    let path = "sources/stop.md";
    let first = "阀门堵塞导致水压下降。";
    let second = "水压下降触发停机保护。";
    let nodes = vec![n("x", "阀门堵塞", 1, ""), n("a", "水压下降", 1, "x")];
    let a = start(&mut v, PATH, first, nodes.clone());
    let b = start(&mut v, path, second, vec![n("b", "停机保护", 1, "")]);
    let link = OrganizerLink {
        from: b.aliases["b"].clone(),
        target: a.aliases["a"].clone(),
        relation: "causes".into(),
    };
    let versions = v
        .organizer_graph()
        .unwrap()
        .iter()
        .map(|p| (p.id.clone(), organizer_revision(p)))
        .collect();
    let states = v
        .apply_organizer_links(
            &[(PATH.into(), a.state), (path.into(), b.state)].into(),
            &versions,
            std::slice::from_ref(&link),
        )
        .unwrap();
    let noise = (0..54)
        .map(|i| format!("其他项目第{i}轮检验"))
        .collect::<Vec<_>>();
    start(
        &mut v,
        "sources/noise.md",
        &noise.join("\n"),
        noise
            .iter()
            .enumerate()
            .map(|(i, s)| n(&format!("n{i}"), s, i + 1, ""))
            .collect(),
    );
    let source = format!("{first}\n调查排除了水压下降对停机保护的影响。");
    let peer = format!("{second}\n下周开例会。");
    fs::write(tmp.path().join("pump.md"), &source).unwrap();
    fs::write(tmp.path().join("stop.md"), &peer).unwrap();
    let first = v
        .apply_organizer_evidence(
            PATH,
            &source,
            &states[PATH],
            OrganizerProposal { nodes },
            OrganizerEvidence {
                matches: &Default::default(),
                corrections: &[withdraw(&link.from, &link.target, 2)],
                peer: &|_| None,
            },
        )
        .unwrap();
    assert_eq!(first.cause_reviews.len(), 1);
    assert!(first.cause_reviews[0].deferred);
    let result = v
        .apply_organizer_with_deferred(
            path,
            &peer,
            &states[path],
            OrganizerProposal {
                nodes: vec![n(&link.from, "停机保护", 1, "")],
            },
            OrganizerEvidence {
                matches: &Default::default(),
                corrections: &[],
                peer: &|p| (p == PATH).then_some(&first.state),
            },
            &first.cause_reviews,
        )
        .unwrap();
    assert_eq!(result.cause_reviews.len(), 1);
    assert!(!result.cause_reviews[0].deferred);
    v.rebuild().unwrap();
    assert!(v.db().grounds_of("main", &link.from).unwrap().is_empty());
}

#[test]
fn editing_a_report_checks_only_the_disputed_step_before_extraction() {
    let (_tmp, mut v) = fixture();
    let text = "1 号水泵水压下降导致停机保护触发，停机保护导致声光报警。";
    let first = start(
        &mut v,
        PATH,
        text,
        vec![
            n("a", "1 号水泵水压下降", 1, ""),
            n("b", "1 号水泵触发停机保护", 1, "a"),
            n("c", "1 号水泵停机保护触发声光报警", 1, "b"),
        ],
    );
    let mut check = |edit: String, ab, bc| {
        v.save_source_document(PATH, &edit, None, "editor-cm6")
            .unwrap();
        for (from, to, live) in [("a", "b", ab), ("b", "c", bc), ("a", "c", ab && bc)] {
            let downstream = v
                .db()
                .find_downstream_dependent_nodes("main", &first.aliases[from])
                .unwrap();
            assert_eq!(
                downstream.contains(&first.aliases[to]),
                live,
                "{from} → {to}: {edit}"
            );
        }
    };
    for intro in [
        "## 水泵失效分析\n",
        "## 错误码说明\n",
        "配置错误已排除。",
        "此前有人误报。",
        "其他结论已撤回。",
        "该结论已撤回。\n",
        "现场记录：",
    ] {
        check(format!("{intro}{text}"), true, true);
    }
    for intro in [
        "已推翻：",
        "此前的结论不属实：",
        "## 以下的记录已作废\n",
        "## 该结论已撤回\n",
        "这条结论已撤回：",
        "## 未经证实\n",
        "## 非真实案例\n",
        "演练场景：",
        "## 这只是一个假设\n",
        "历史误传：",
    ] {
        check(format!("{intro}{text}"), false, false);
    }
    for change in [
        "水压下降实际未导致停机保护触发",
        "停机保护并非由水压下降引起",
        "停机保护并非由水压下降导致",
        "停机保护不是由水压下降所致",
        "停机保护不是由水压下降触发的",
        "停机保护改由人工急停触发",
        "人工急停触发了停机保护",
        "“水压下降导致停机保护触发”是错误的",
    ] {
        check(format!("{text}\n更正：1 号水泵{change}。"), false, true);
    }
    let correction = "水压下降与停机保护无关。";
    for (at, _) in correction.char_indices().skip(1) {
        check(
            format!(
                "{text}\n## 更正\n{}\n{}",
                &correction[..at],
                &correction[at..]
            ),
            false,
            true,
        );
    }
    for note in [
        "## 另一件事\n更正：水压下降与停机保护无关。",
        "更正：人工急停也会触发停机保护。",
        "更正：停机保护由水压下降触发。",
        "水压下降并非由停机保护导致。",
        "停机保护并非由水压下降的时间导致。",
        "`水压下降与停机保护无关。`  ",
    ] {
        check(format!("{text}\n{note}"), true, true);
    }
}

#[test]
fn first_extraction_cannot_turn_a_reversal_or_hypothesis_into_an_active_hop() {
    for text in [
        "保护停机导致水压下降。",
        "水压下降和保护停机仅同时发生。",
        "假设：水压下降导致保护停机。",
        "水压下降导致保护停机？",
        "撤回：水压下降导致保护停机。",
    ] {
        let (_tmp, mut v) = fixture();
        let first = start(
            &mut v,
            PATH,
            text,
            vec![n("a", "水压下降", 1, ""), n("b", "保护停机", 1, "a")],
        );
        assert!(
            v.db()
                .grounds_of("main", &first.aliases["b"])
                .unwrap()
                .is_empty(),
            "{text}"
        );
    }
}

#[test]
fn a_nested_subject_binds_both_the_observation_and_the_direct_statement() {
    let end = "sources/stop.md";
    for (title, subject, other) in [
        ("巡检记录", "北区供水站", "南区供水站"),
        ("现场记录", "生产环境", "测试环境"),
        ("说明", "一号泵", "二号泵"),
        ("记录", "A线", "B线"),
        ("巡检记录", "甲班", "乙班"),
    ] {
        let (_tmp, mut v) = fixture();
        let left = format!("{title}：{subject}：水压下降。");
        let right = left.replace('。', "导致保护停机。");
        let a = start(&mut v, PATH, &left, vec![n("a", "水压下降", 1, "")]);
        let b = start(&mut v, end, &right, vec![n("b", "保护停机", 1, "")]);
        let versions = v
            .organizer_graph()
            .unwrap()
            .iter()
            .map(|p| (p.id.clone(), organizer_revision(p)))
            .collect();
        let link = OrganizerLink {
            from: b.aliases["b"].clone(),
            target: a.aliases["a"].clone(),
            relation: "causes".into(),
        };
        v.resolve_organizer_links_with_witnesses(
            &[(PATH.into(), a.state), (end.into(), b.state)].into(),
            &versions,
            std::slice::from_ref(&link),
            &[],
            Default::default(),
        )
        .unwrap();
        for (path, raw) in [(PATH, &left), (end, &right)] {
            for (text, live) in [
                (format!("说明：{raw}"), true),
                (raw.replace(subject, other), false),
                (raw.replace(&format!("{subject}："), ""), false),
                (raw.clone(), true),
            ] {
                v.save_source_document(path, &text, None, "editor-cm6")
                    .unwrap();
                for rebuilt in [false, true] {
                    if rebuilt {
                        v.rebuild().unwrap();
                    }
                    assert_eq!(
                        v.db().grounds_of("main", &link.from).unwrap().len(),
                        usize::from(live),
                        "{path} {text}"
                    );
                }
            }
        }
    }
}

type States = std::collections::BTreeMap<String, keystave_core::vault::OrganizerState>;

fn accept_statement(
    v: &mut Vault,
    first: &str,
    source: &str,
    line: usize,
) -> (String, String, States) {
    use keystave_core::vault::{CorrectionDecision, OrganizerCauseReview};

    let path = "sources/stop.md";
    let a = start(v, PATH, first, vec![n("a", "水压下降", 1, "")]);
    let b = start(v, path, source, vec![n("b", "保护停机", 1, "")]);
    let (cause, effect) = (&a.aliases["a"], &b.aliases["b"]);
    let claim = OrganizerCauseReview {
        cause: cause.clone(),
        effect: effect.clone(),
        suspended: false,
        deferred: false,
        decision: CorrectionDecision::Confirm,
        line_start: line,
        line_end: line,
        revision: String::new(),
        incident: None,
        summary: String::new(),
    };
    let versions = v
        .organizer_graph()
        .unwrap()
        .iter()
        .map(|p| (p.id.clone(), organizer_revision(p)))
        .collect();
    let states = v
        .resolve_organizer_links(
            &[(PATH.into(), a.state), (path.into(), b.state)].into(),
            &versions,
            &[],
            &[],
            &[(claim, true)],
        )
        .unwrap();
    (cause.clone(), effect.clone(), states)
}

#[test]
fn early_v5_needs_the_archived_observation_and_original_claim_to_bind() {
    let (tmp, mut v) = fixture();
    let path = "sources/stop.md";
    let first = "甲厂事故 125：北区供水站：水压下降。";
    let observation = "甲厂事故 125：北区供水站：保护停机。";
    let claim = "甲厂事故 125：北区供水站：水压下降导致保护停机。";
    let source = format!("{observation}\n{claim}");
    let (cause, effect, mut states) = accept_statement(&mut v, first, &source, 2);
    // Recreate the old single-stamp case and its matching host checkpoint.
    let case: String = v
        .db()
        .connection()
        .query_row(
            "SELECT case_id FROM cause_points WHERE id=?1",
            [&effect],
            |r| r.get(0),
        )
        .unwrap();
    let file = tmp.path().join(format!(".keystave/cases/{case}.md"));
    let raw = fs::read_to_string(&file).unwrap();
    let mut node = keystave_core::parse_case_markdown(&raw)
        .unwrap()
        .nodes
        .into_iter()
        .find(|n| n.id == effect)
        .unwrap();
    let full = node.cause_proofs[&cause][1].clone();
    let (old, _) = full.split_once('+').unwrap();
    let legacy = raw.replace(&full, old);
    fs::write(&file, &legacy).unwrap();
    v.rebuild().unwrap();
    assert!(v.needs_organizer_history().unwrap());
    assert!(v.db().grounds_of("main", &effect).unwrap().is_empty());
    assert!(
        !v.organizer_review_evidence(&effect, &cause, None, |p| {
            Some(if p == PATH { first } else { &source })
        })
        .unwrap()
        .complete
    );
    // A checkpoint for a different case revision must never authorize it.
    assert!(!v.verify_organizer_history(states.values()).unwrap());
    node.cause_proofs.get_mut(&cause).unwrap()[1] = old.to_owned();
    node.line_number = 0;
    node.sources[0] = "#L1".into();
    let mut checkpoint = serde_json::to_value(&states[path]).unwrap();
    checkpoint["fingerprints"][&effect] = blake3::hash(&serde_json::to_vec(&(case, node)).unwrap())
        .to_hex()
        .to_string()
        .into();
    states.insert(
        path.to_owned(),
        serde_json::from_value(checkpoint.clone()).unwrap(),
    );
    let reextract = |v: &mut Vault, states: &mut States, text: &str| {
        let updated = v
            .apply_organizer(
                path,
                text,
                &states[path],
                OrganizerProposal {
                    nodes: vec![n(&effect, "保护停机", 1, "")],
                },
            )
            .unwrap();
        let persisted = serde_json::to_vec(&updated.state).unwrap();
        states.insert(path.into(), serde_json::from_slice(&persisted).unwrap());
        v.rebuild().unwrap();
        v.verify_organizer_history(states.values()).unwrap()
    };
    // Old hosts discarded the decision checkpoint on the next extraction.
    // A matching current observation or the last cached digest alone does
    // not establish which passage the reviewer saw.
    let mut recent = states.clone();
    let mut latest = checkpoint.clone();
    latest["pending_undo"] = serde_json::json!({});
    latest["undo_nominations"] = serde_json::json!({});
    recent.insert(path.into(), serde_json::from_value(latest).unwrap());
    assert!(!v.verify_organizer_history(recent.values()).unwrap());
    for _ in 0..2 {
        assert!(!reextract(&mut v, &mut recent, &source));
        assert!(v.db().grounds_of("main", &effect).unwrap().is_empty());
    }
    // A new extraction cannot manufacture the missing original.
    let mut missing = states.clone();
    checkpoint["evidence"] = serde_json::Value::Null;
    missing.insert(path.into(), serde_json::from_value(checkpoint).unwrap());
    assert!(!reextract(&mut v, &mut missing, &source));
    for altered in [
        source.replacen("保护停机", "没有发生保护停机", 1),
        source.replacen("保护停机", "水泵异响", 1),
        source.replace("水压下降导致", "温度升高导致"),
    ] {
        v.save_source_document(path, &altered, None, "editor-cm6")
            .unwrap();
        assert!(
            !v.verify_organizer_history(states.values()).unwrap(),
            "{altered}"
        );
        assert!(v.needs_organizer_history().unwrap());
        assert!(v.db().grounds_of("main", &effect).unwrap().is_empty());
        assert!(
            !reextract(&mut v, &mut states.clone(), &altered),
            "{altered}"
        );
    }
    let moved = format!("附注。\n{claim}\n{observation}");
    v.save_source_document(path, &moved, None, "editor-cm6")
        .unwrap();
    assert!(v.verify_organizer_history(states.values()).unwrap());
    assert!(!v.needs_organizer_history().unwrap());
    assert_eq!(v.db().grounds_of("main", &effect).unwrap().len(), 1);
    assert_eq!(
        v.organizer_candidate(&effect).unwrap().unwrap().sources,
        [format!("{path}#L3")]
    );
    let binding: String = v
        .db()
        .connection()
        .query_row(
            "SELECT bound_rhs FROM cause_proofs WHERE effect=?1",
            [&effect],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(binding.split_once(':').unwrap().0, full);
    // Rebuilding with a new denial must preserve the reviewable original
    // without treating that denial as part of the earlier approval.
    let denial = "甲厂事故 125：北区供水站：水压下降与保护停机无关。";
    for (file, text) in [(path, source.as_str()), (PATH, first)] {
        let corrected = format!("{text}\n{denial}");
        v.save_source_document(file, &corrected, None, "editor-cm6")
            .unwrap();
        v.rebuild().unwrap();
        v.verify_organizer_history(states.values()).unwrap();
        let detail = v
            .organizer_review_evidence(&effect, &cause, None, |p| {
                Some(if p == file {
                    corrected.as_str()
                } else if p == PATH {
                    first
                } else {
                    source.as_str()
                })
            })
            .unwrap();
        assert!(detail.complete, "{file}");
        assert!(!detail.changes.is_empty());
        assert!(v.db().grounds_of("main", &effect).unwrap().is_empty());
        v.save_source_document(file, text, None, "editor-cm6")
            .unwrap();
    }
    let altered = source.replacen("保护停机", "水泵异响", 1);
    v.save_source_document(path, &altered, None, "editor-cm6")
        .unwrap();
    assert!(v.db().grounds_of("main", &effect).unwrap().is_empty());
    v.rebuild().unwrap();
    for (text, restored) in [(&altered, false), (&altered, false), (&source, true)] {
        v.save_source_document(path, text, None, "editor-cm6")
            .unwrap();
        assert_eq!(reextract(&mut v, &mut states, text), restored, "{text}");
        assert_eq!(
            v.db().grounds_of("main", &effect).unwrap().len(),
            usize::from(restored)
        );
    }
    assert_eq!(fs::read_to_string(file).unwrap(), legacy);
}

#[test]
fn a_reviewed_statement_moves_independently_of_its_observation() {
    let (_tmp, mut v) = fixture();
    let path = "sources/stop.md";
    let first = "甲厂事故 125：水压下降。";
    let last = "甲厂事故 125：保护停机。";
    let support = "甲厂事故 125：水压下降导致保护停机。";
    let source = format!("{last}\n{support}");
    let (cause, effect, _) = &accept_statement(&mut v, first, &source, 2);
    let denial = "甲厂事故 125：水压下降与保护停机无关。";
    let changed = format!("{last}\n{}", support.replace("125", "126"));
    for (text, statement, live) in [
        (source.clone(), Some(2), true),
        (format!("{last}\n其他说明。\n{support}"), Some(3), true),
        (format!("{source}\n{denial}"), Some(2), false),
        (format!("{changed}\n{denial}"), None, false),
        (changed, None, false),
        (
            format!("{}\n{support}", last.replace("125", "126")),
            None,
            false,
        ),
        (last.to_owned(), None, false),
        (source, Some(2), true),
    ] {
        v.save_source_document(path, &text, None, "editor-cm6")
            .unwrap();
        for rebuilt in [false, true] {
            if rebuilt {
                v.rebuild().unwrap();
            }
            let node = v.organizer_candidate(effect).unwrap().unwrap();
            assert_eq!(node.sources, [format!("{path}#L1")], "{text}");
            let proof = v
                .organizer_review_evidence(effect, cause, None, |p| {
                    Some(if p == PATH { first } else { text.as_str() })
                })
                .unwrap();
            assert_eq!(proof.complete, statement.is_some(), "{text}");
            if let Some(i) = statement {
                assert_eq!(proof.statements, [format!("{path}#L{i}")].into());
            }
            assert_eq!(
                v.db().grounds_of("main", effect).unwrap().len(),
                usize::from(live),
                "{text}"
            );
        }
    }
}

#[test]
fn a_separate_statement_cannot_certify_a_different_observation_in_the_same_incident() {
    let path = "sources/stop.md";
    for (old, new) in [
        ("北区供水站", "南区供水站"),
        ("生产环境", "测试环境"),
        ("早班", "夜班"),
        ("A线", "B线"),
        ("1号泵", "2号泵"),
    ] {
        let (tmp, mut v) = fixture();
        let first = format!("甲厂事故 125：{old}：水压下降。");
        let last = format!("甲厂事故 125：{old}：保护停机。");
        let statement = format!("甲厂事故 125：{old}：水压下降导致保护停机。");
        let source = format!("{last}\n{statement}");
        let (cause, effect, _) = &accept_statement(&mut v, &first, &source, 2);
        for (text, observation, valid) in [
            (format!("{statement}\n附注。\n{last}"), 3, true),
            (format!("{}\n{statement}", last.replace(old, new)), 1, false),
            (format!("{last}\n{}", statement.replace(old, new)), 1, false),
            (source.replace(old, new), 1, false),
            (source, 1, true),
        ] {
            v.save_source_document(path, &text, None, "editor-cm6")
                .unwrap();
            let check = |v: &Vault| {
                let proof = v
                    .organizer_review_evidence(effect, cause, None, |p| {
                        Some(if p == PATH { &first } else { &text })
                    })
                    .unwrap();
                assert_eq!(proof.complete, valid, "{text}");
                assert_eq!(
                    v.db().grounds_of("main", effect).unwrap().len(),
                    usize::from(valid),
                    "{text}"
                );
                let node = v.organizer_candidate(effect).unwrap().unwrap();
                assert_eq!(node.sources, [format!("{path}#L{observation}")], "{text}");
            };
            check(&v);
            drop(v);
            v = Vault::open(tmp.path()).unwrap();
            check(&v);
            v.rebuild().unwrap();
            check(&v);
        }
    }
}

#[test]
fn a_lost_claim_cannot_be_confirmed_from_the_observations_alone() {
    let path = "sources/stop.md";
    let first = "甲厂事故 125：水压下降。";
    let last = "甲厂事故 125：保护停机。";
    let statement = "甲厂事故 125：水压下降导致保护停机。";
    for prefix in [String::new(), format!("{last}\n")] {
        let (_tmp, mut v) = fixture();
        let source = format!("{prefix}{statement}");
        let (cause, effect, _) = &accept_statement(&mut v, first, &source, source.lines().count());
        for (text, complete, live) in [
            (last.to_owned(), false, false),
            (
                format!("{last}\n甲厂事故 125：水压下降与保护停机无关。"),
                false,
                false,
            ),
            (source.replace("导致", "早于"), false, false),
            (source.replace("导致", "触发"), true, true),
            (
                format!("{source}\n甲厂事故 125：水压下降与保护停机无关。"),
                true,
                false,
            ),
            (source, true, true),
        ] {
            v.save_source_document(path, &text, None, "editor-cm6")
                .unwrap();
            for rebuilt in [false, true] {
                if rebuilt {
                    v.rebuild().unwrap();
                }
                let proof = v
                    .organizer_review_evidence(effect, cause, None, |p| {
                        Some(if p == PATH { first } else { text.as_str() })
                    })
                    .unwrap();
                assert_eq!(proof.complete, complete, "{text}");
                assert_eq!(
                    v.db().grounds_of("main", effect).unwrap().len(),
                    usize::from(live),
                    "{text}"
                );
            }
        }
    }
}

#[test]
fn a_denial_at_the_original_line_cannot_replace_the_signed_claim() {
    let path = "sources/stop.md";
    let first = "甲厂事故 125：北区供水站：水压下降。";
    let support = "甲厂事故 125：北区供水站：水压下降导致保护停机。";
    let denial = "甲厂事故 125：北区供水站：水压下降与保护停机无关。";
    for (text, can_confirm) in [
        (denial.replace("北区", "南区"), false),
        (denial.to_owned(), false),
        (format!("{support}\n{denial}"), true),
    ] {
        let (_tmp, mut v) = fixture();
        let (cause, effect, mut states) = accept_statement(&mut v, first, support, 1);
        v.save_source_document(path, &text, None, "editor-cm6")
            .unwrap();
        let updated = v
            .apply_organizer(
                path,
                &text,
                &states[path],
                OrganizerProposal {
                    nodes: vec![n(&effect, "保护停机", 1, "")],
                },
            )
            .unwrap();
        states.insert(path.into(), updated.state);
        let review = v.organizer_projected_reviews().unwrap().pop().unwrap().1;
        let proof = v
            .organizer_review_evidence(&effect, &cause, None, |p| {
                Some(if p == PATH { first } else { text.as_str() })
            })
            .unwrap();
        assert_eq!(proof.complete, can_confirm, "{text}");
        assert!(!proof.changes.is_empty(), "{text}");
        let versions = v
            .organizer_graph()
            .unwrap()
            .iter()
            .map(|p| (p.id.clone(), organizer_revision(p)))
            .collect();
        let verdict = v.resolve_organizer_review(&states, &versions, (review, true), &|_| vec![]);
        assert_eq!(verdict.is_ok(), can_confirm, "{text} {verdict:?}");
        v.rebuild().unwrap();
        assert_eq!(
            v.db().grounds_of("main", &effect).unwrap().len(),
            usize::from(can_confirm)
        );
    }
}

#[test]
fn deleting_a_denial_cannot_supply_the_missing_cross_note_assertion() {
    let (_tmp, mut v) = fixture();
    let path = "sources/stop.md";
    let a = start(&mut v, PATH, "水压下降。", vec![n("a", "水压下降", 1, "")]);
    let b = start(
        &mut v,
        path,
        "保护停机。\n更正：水压下降与保护停机无关。",
        vec![n("b", "保护停机", 1, "")],
    );
    let link = OrganizerLink {
        from: b.aliases["b"].clone(),
        target: a.aliases["a"].clone(),
        relation: "causes".into(),
    };
    let versions = v
        .organizer_graph()
        .unwrap()
        .iter()
        .map(|p| (p.id.clone(), organizer_revision(p)))
        .collect();
    v.resolve_organizer_links_with_witnesses(
        &[(PATH.into(), a.state), (path.into(), b.state)].into(),
        &versions,
        std::slice::from_ref(&link),
        &[],
        Default::default(),
    )
    .unwrap();
    for text in [None, Some("保护停机。"), Some("保护停机。\n补充：已记录。")] {
        if let Some(body) = text {
            v.save_source_document(path, body, None, "editor-cm6")
                .unwrap();
        }
        assert!(v.db().grounds_of("main", &link.from).unwrap().is_empty());
        let rows = v.organizer_projected_reviews().unwrap();
        assert_eq!(rows.len(), 1);
        let proof = v
            .organizer_review_evidence(&link.from, &link.target, None, |p| {
                Some(if p == PATH {
                    "水压下降。"
                } else {
                    text.unwrap_or("保护停机。\n更正：水压下降与保护停机无关。")
                })
            })
            .unwrap();
        assert!(!proof.complete, "a denial is never positive support");
        assert_eq!(
            rows[0].1.endpoints(),
            (link.from.as_str(), link.target.as_str())
        );
        v.rebuild().unwrap();
        assert!(v.db().grounds_of("main", &link.from).unwrap().is_empty());
    }
}

#[test]
fn fresh_evidence_can_reopen_an_automatic_retirement_but_never_a_human_withdrawal() {
    for keep in [false, true] {
        let (_tmp, mut v) = fixture();
        let initial = start(
            &mut v,
            PATH,
            "水压下降导致保护停机。",
            vec![n("a", "水压下降", 1, ""), n("b", "保护停机", 1, "a")],
        );
        let (a, b) = (&initial.aliases["a"], &initial.aliases["b"]);
        let extract = |v: &mut Vault, state: &_, text: &str, cause: &str| {
            v.save_source_document(PATH, text, None, "editor-cm6")
                .unwrap();
            v.apply_organizer(
                PATH,
                text,
                state,
                OrganizerProposal {
                    nodes: vec![n(a, "水压下降", 1, ""), n(b, "保护停机", 1, cause)],
                },
            )
            .unwrap()
        };
        let retired = extract(&mut v, &initial.state, "水压下降与保护停机无关。", "");
        assert!(retired.cause_reviews.is_empty());
        let unrelated = extract(
            &mut v,
            &retired.state,
            "水压下降与保护停机无关。\n附录。",
            a,
        );
        assert!(unrelated.cause_reviews.is_empty());
        let renewed = extract(
            &mut v,
            &unrelated.state,
            "复测最终确认水压下降导致保护停机。",
            a,
        );
        assert!(v.db().grounds_of("main", b).unwrap().is_empty());
        assert_eq!(renewed.cause_reviews.len(), 1);
        let review = &renewed.cause_reviews[0];
        assert!(review.suspended);
        assert_eq!(review.endpoints(), (b.as_str(), a.as_str()));
        let versions = v
            .organizer_graph()
            .unwrap()
            .iter()
            .map(|p| (p.id.clone(), organizer_revision(p)))
            .collect();
        let next = v
            .resolve_organizer_links(
                &[(PATH.into(), renewed.state)].into(),
                &versions,
                &[],
                &[],
                &[(review.clone(), keep)],
            )
            .unwrap();
        let again = extract(&mut v, &next[PATH], "保护停机由水压下降导致。", a);
        assert!(again.cause_reviews.is_empty());
        assert_eq!(
            v.db().grounds_of("main", b).unwrap().len(),
            usize::from(keep)
        );
    }
}
