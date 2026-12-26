//! Cold-start candidate selection over the complete extracted point set.
use std::collections::BTreeMap;
use std::fs;

use keystave_core::{
    semantic::{
        organizer_pairs, organizer_vector_stamp, OrganizerPairs, SEMANTIC_RECALL_PLUGIN_ID,
    },
    vault::{OrganizerContextNode, OrganizerEdge},
    Vault,
};
use serde_json::json;
use tempfile::TempDir;

type Hints = BTreeMap<String, Vec<String>>;

fn point(id: &str, text: &str) -> OrganizerContextNode {
    OrganizerContextNode {
        id: id.into(),
        kind: "fact".into(),
        owned: true,
        content: text.into(),
        sources: vec![format!("sources/notes/{id}.md#L1")],
        edges: vec![],
    }
}

fn local(points: &[OrganizerContextNode], hints: &Hints) -> OrganizerPairs {
    let d = TempDir::new().unwrap();
    let root = d.path().join("project");
    let home = d.path().join("home");
    assert!(organizer_vector_stamp(&root, &home).is_none());
    let found = organizer_pairs(&root, &home, points, hints, |_, _| false).unwrap();
    assert!(found.vectors.is_none());
    assert!(!root.exists() && !home.exists());
    found
}

fn has(found: &OrganizerPairs, a: &str, b: &str) -> bool {
    found
        .pairs
        .iter()
        .any(|(x, y)| (x == a && y == b) || (x == b && y == a))
}

#[test]
fn distant_paraphrases_match_in_both_orders_without_a_vector_index() {
    let mut points = vec![
        point("policy", "接口应按业务流水号保证幂等。"),
        point("tea", "临睡前喝了浓茶，那一夜我躺到凌晨还睁着眼。"),
        point("tool", "Dashboard logs are archived in a separate bucket."),
    ];
    for i in 0..2048 {
        let topic = ["修整草坪", "景区停车", "图书借阅", "小组出勤"][i % 4];
        points.push(point(
            &format!("n-{i}"),
            &format!("第 {i} 次工作记录，{topic}统计。"),
        ));
    }
    points.extend([
        point("double-click", "我按了两次付款按钮，卡里只扣了一笔。"),
        point("sleep", "Caffeine in the evening can delay sleep onset."),
        point(
            "manual",
            &format!(
                "{}CypressBlueprint{}",
                "甲".repeat(4_000),
                "乙".repeat(4_000)
            ),
        ),
    ]);
    let hints = BTreeMap::from([
        ("policy".into(), vec!["支付幂等".into(), "重复扣款".into()]),
        (
            "double-click".into(),
            vec!["重复扣款".into(), "支付幂等".into(), "重复扣款".into()],
        ),
        (
            "tea".into(),
            vec!["咖啡因".into(), "ＣＡＦＦＥＩＮＥ".into()],
        ),
        ("tool".into(), vec!["Cypress Blueprint".into()]),
    ]);
    let found = local(&points, &hints);
    assert!(has(&found, "policy", "double-click"));
    assert!(has(&found, "tea", "sleep"));
    assert!(has(&found, "tool", "manual"));
    assert_eq!(
        found.pairs.len(),
        3,
        "repeated templates should not flood the queue"
    );
    points.reverse();
    assert_eq!(local(&points, &hints), found);
    points.rotate_left(179);
    assert_eq!(local(&points, &hints), found);
}

#[test]
fn cross_note_candidates_respect_source_scope_ownership_and_both_edge_directions() {
    let mut a = point("a", "每日检查平板电池电量。");
    let mut b = point("b", "平板电池需要更换。");
    b.owned = false;
    let run = |a: &OrganizerContextNode, b: &OrganizerContextNode| {
        local(&[a.clone(), b.clone()], &Hints::new()).pairs
    };
    assert_eq!(run(&a, &b), vec![("a".into(), "b".into())]);
    a.owned = false;
    assert!(run(&a, &b).is_empty());
    a.owned = true;
    b.sources
        .push("sources/notes/a.md#L8-L10 \"Extract\"".into());
    assert!(run(&a, &b).is_empty());
    b.sources.pop();
    b.edges.push(OrganizerEdge {
        relation: "falsifies".into(),
        target: "a".into(),
    });
    assert!(run(&a, &b).is_empty());
    b.edges.clear();
    a.edges.push(OrganizerEdge {
        relation: "links".into(),
        target: "b".into(),
    });
    assert!(run(&a, &b).is_empty());
}

#[test]
fn common_neighbors_boost_weak_terms_but_not_an_entire_star_graph() {
    let neighbor = point("central", "周五会议日程");
    let mut left = point("a", "Schedule backup");
    let mut right = point("b", "Manual backup");
    let mut other = point("c", "摄影展改期");
    for node in [&mut left, &mut right, &mut other] {
        node.edges.push(OrganizerEdge {
            relation: "depends_on".into(),
            target: "central".into(),
        });
    }
    let points = [neighbor, left, right, other];
    let found = local(&points, &Hints::new());
    assert_eq!(found.pairs.len(), 1);
    assert!(has(&found, "a", "b"));
    // If one spoke was written by a previous review, rebuilding the same
    // index must not treat that output as a new reason to review a and b.
    let tmp = TempDir::new().unwrap();
    let reranked = organizer_pairs(
        tmp.path(),
        tmp.path(),
        &points,
        &Hints::new(),
        |from, to| from == "a" && to == "central",
    )
    .unwrap();
    assert!(reranked.pairs.is_empty());
}

#[test]
fn a_within_note_edge_combines_weak_clues_without_cross_note_feedback() {
    let a = point("a", "Nightly backup stalled during resume");
    let mut b = point("b", "Cannot start backup");
    let mut c = point("c", "Resume failed");
    let mut d = point("d", "Library opening hours");
    let found = |b: &OrganizerContextNode, c: &OrganizerContextNode, d: &OrganizerContextNode| {
        local(&[a.clone(), b.clone(), c.clone(), d.clone()], &Hints::new())
    };
    b.edges.push(OrganizerEdge {
        relation: "links".into(),
        target: "c".into(),
    });
    assert!(found(&b, &c, &d).pairs.is_empty());
    c.sources = b.sources.clone();
    d.sources = b.sources.clone();
    c.edges.push(OrganizerEdge {
        relation: "links".into(),
        target: "d".into(),
    });
    let ranked = found(&b, &c, &d);
    assert_eq!(ranked.pairs.len(), 2);
    assert!(has(&ranked, "a", "b") && has(&ranked, "a", "c"));
}

#[test]
fn plugin_graph_cache_is_independent_of_source_consent_and_stamps_follow_cache_changes() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    fs::create_dir(&home).unwrap();
    let root = tmp.path().join("project");
    let _vault = Vault::init_bare(&root).unwrap();
    let key = root.canonicalize().unwrap();
    let points = [point("left", "电动自行车"), point("right", "自行车锁坏了")];
    let stamp = || organizer_vector_stamp(&root, &home);
    let pairs = || organizer_pairs(&root, &home, &points, &Hints::new(), |_, _| false).unwrap();
    let config = |enabled, consent, model: &str, top_k| {
        fs::write(home.join("plugins.json"),json!({
            "enabled_map":{SEMANTIC_RECALL_PLUGIN_ID:enabled},
            "settings":{SEMANTIC_RECALL_PLUGIN_ID:{
                "model":model,"topK":top_k,"indexSourcesConsent":{(key.to_str().unwrap()):consent}
            }}
        }).to_string()).unwrap();
    };
    config(true, true, "a", 4);
    let graph_only = stamp().unwrap();
    assert_eq!(pairs().vectors, Some((0, 2)));
    fs::write(
        root.join(".keystave/plugin-state.json"),
        json!({
            "settings":{SEMANTIC_RECALL_PLUGIN_ID:{"indexSources":true}}
        })
        .to_string(),
    )
    .unwrap();
    let on = stamp().unwrap();
    assert_eq!(graph_only, on);
    assert_eq!(pairs().vectors, Some((0, 2)));
    assert!(has(&pairs(), "left", "right"));
    config(true, true, "b", 4);
    let changed = stamp().unwrap();
    assert_ne!(changed, on);
    config(true, true, "b", 5);
    let tuned = stamp().unwrap();
    assert_ne!(tuned, changed);
    fs::write(root.join(".keystave/vectors.sqlite"), b"broken cache").unwrap();
    let corrupted = stamp().unwrap();
    assert_ne!(corrupted, tuned);
    assert!(has(&pairs(), "left", "right"));
    fs::write(
        root.join(".keystave/vectors.sqlite-wal"),
        b"simulated delayed write",
    )
    .unwrap();
    assert_ne!(stamp().unwrap(), corrupted);
    config(true, false, "a", 4);
    assert!(stamp().is_some() && pairs().vectors == Some((0, 2)));
    config(false, true, "a", 4);
    assert!(stamp().is_none() && pairs().vectors.is_none());
}

#[test]
fn link_review_shares_one_budget_across_distinct_partner_windows() {
    let tmp = TempDir::new().unwrap();
    let prefix = "开场".repeat(500);
    let middle = format!("甲站{}中转", "中".repeat(900));
    let tail = format!("乙站{}终点", "末".repeat(900));
    let mut manual = point("route", &format!("{prefix}{middle}{tail}"));
    manual.owned = false;
    let start = prefix.len();
    let split = start + middle.len();
    let ranges = vec![0..start, start..split, split..manual.content.len()];
    let rows = std::collections::HashMap::from([
        (
            "route".into(),
            vec![vec![0., 0., 1.], vec![1., 0., 0.], vec![0., 1., 0.]],
        ),
        ("change".into(), vec![vec![1., 0., 0.]]),
        ("end".into(), vec![vec![0., 1., 0.]]),
    ]);
    let found = keystave_core::semantic::organizer_pairs_local_with_spans(
        tmp.path(),
        &[
            manual.clone(),
            point("change", "change trains"),
            point("end", "last stop"),
        ],
        &Hints::new(),
        |_, _| false,
        &rows,
        &std::collections::HashMap::from([("route".into(), ranges.clone())]),
    )
    .unwrap();
    assert_eq!(found.pairs.len(), 2);
    assert!(found.pairs.iter().all(|(_, b)| b == "route"));
    let evidence = &found.evidence["route"];
    assert_eq!(evidence["change"], ranges[1]);
    assert_eq!(evidence["end"], ranges[2]);
    manual.summarize_for_link(vec![
        evidence["end"].clone(),
        evidence["change"].clone(),
        evidence["end"].clone(),
        1..3,
        0..usize::MAX,
    ]);
    for expected in ["开场", "甲站", "中转", "乙站", "终点"] {
        assert!(manual.content.contains(expected));
    }
    assert_eq!(manual.content.matches("乙站").count(), 1);
    assert!(manual.content.chars().count() <= 800);
    assert!(!manual.owned);
    assert_eq!(manual.sources, ["sources/notes/route.md#L1"]);
}

#[test]
fn local_supplements_are_reciprocal_and_keep_lexical_evidence_on_refresh() {
    let mut points = vec![
        point("purchase", "库存只够三天销量时才下单。"),
        point("lead", "Suppliers need a full week to ship."),
        point("shelf", "门店本月新装了一排货架。"),
        point("noise", "Coffee supplies"),
    ];
    points[1].owned = false;
    let hints = Hints::from([
        ("purchase".to_owned(), vec!["库存周转".into()]),
        ("shelf".to_owned(), vec!["库存周转".into()]),
    ]);
    let tmp = TempDir::new().unwrap();
    let run = |nodes: &[_], vectors: &_| {
        keystave_core::semantic::organizer_pairs_local(
            tmp.path(),
            nodes,
            &hints,
            |_, _| false,
            vectors,
        )
        .unwrap()
    };
    let mut rows = std::collections::HashMap::new();
    assert_eq!(run(&points, &rows), local(&points, &hints));
    rows.insert("purchase".into(), vec![vec![1., 0.]]);
    rows.insert("shelf".into(), vec![vec![0., 1.]]);
    rows.insert("lead".into(), vec![vec![1., 0., 0.]]);
    rows.insert("noise".into(), vec![vec![f32::NAN, 0.]]);
    rows.insert("outside-scope".into(), vec![vec![1., 0.]]);
    let early = run(&points, &rows);
    assert_eq!(early.vectors, Some((2, 4)));
    assert!(has(&early, "purchase", "shelf"));
    assert_eq!(early.pairs.len(), 1);
    rows.insert("lead".into(), vec![vec![1., 0.]]);
    let ready = run(&points, &rows);
    assert_eq!(ready.vectors, Some((3, 4)));
    assert_eq!(ready.pairs.len(), 2);
    assert!(ready.pairs.starts_with(&early.pairs));
    assert_eq!(ready.pairs[1], ("purchase".into(), "lead".into()));
    // Multi-window max-sim: a point whose second window aligns with another point
    // still matches via max-sim while counting once in `vectors.0`.
    rows.insert("purchase".into(), vec![vec![0., 1.], vec![1., 0.]]);
    rows.insert("shelf".into(), vec![vec![-1., 0.]]);
    let multi = run(&points, &rows);
    assert_eq!(multi.vectors, Some((3, 4)));
    assert!(has(&multi, "purchase", "lead"));
    rows.insert("purchase".into(), vec![vec![1., 0.]]);
    rows.insert("shelf".into(), vec![vec![0., 1.]]);
    points.reverse();
    assert_eq!(run(&points, &rows), ready);
    points.reverse();
    points[1].sources = points[0].sources.clone();
    assert_eq!(run(&points, &rows).pairs, early.pairs);
    points[1].sources.clear();
    points[1].edges.push(OrganizerEdge {
        relation: "depends_on".into(),
        target: "purchase".into(),
    });
    assert_eq!(run(&points, &rows).pairs, early.pairs);
}

#[test]
fn many_near_identical_reports_keep_distinct_subject_matches_and_bound_extra_work() {
    let mut points = vec![];
    let mut hints = Hints::new();
    let mut rows = std::collections::HashMap::new();
    for i in 0..96 {
        // Eight districts reuse the same twelve names. Matching fragments
        // of an alias alone would mix up different sites.
        let district = char::from_u32(0x4e20 + i / 12).unwrap();
        let site = char::from_u32(0x4e60 + i % 12).unwrap();
        for (tag, body) in [
            ("order", "付款页在网络缓慢时可以连续点击"),
            ("receipt", "一笔订单生成了两条重复扣款记录"),
        ] {
            let id = format!("{tag}-{i}");
            points.push(point(&id, &format!("{district}{site}路口站点，{body}。")));
            hints.insert(id.clone(), vec![format!("{district}{site}路口移动支付")]);
            rows.insert(id, vec![vec![1., 0.]]);
        }
    }
    let base = local(&points, &hints);
    assert_eq!(base.pairs.len(), 96);
    for i in 0..96 {
        assert!(has(&base, &format!("order-{i}"), &format!("receipt-{i}")));
    }
    let tmp = TempDir::new().unwrap();
    let run = |nodes: &[_]| {
        keystave_core::semantic::organizer_pairs_local(
            tmp.path(),
            nodes,
            &hints,
            |_, _| false,
            &rows,
        )
        .unwrap()
    };
    let found = run(&points);
    assert_eq!(found.vectors, Some((192, 192)));
    assert!(found.pairs.starts_with(&base.pairs));
    assert!(found.pairs.len() <= 97);
    points.rotate_left(13);
    assert_eq!(run(&points), found);
}

#[test]
fn flat_similarity_or_a_one_sided_hub_does_not_flood_the_queue() {
    let mut points = vec![point("hub", "Signal")];
    let mut rows = std::collections::HashMap::from([("hub".to_string(), vec![vec![1., 0.]])]);
    for i in 0..24 {
        let id = char::from_u32(0x4e20 + i).unwrap().to_string();
        points.push(point(&id, &id));
        rows.insert(id, vec![vec![1., 0.]]);
    }
    let tmp = TempDir::new().unwrap();
    let run = |rows: &_| {
        keystave_core::semantic::organizer_pairs_local(
            tmp.path(),
            &points,
            &Hints::new(),
            |_, _| false,
            rows,
        )
        .unwrap()
    };
    assert!(run(&rows).pairs.is_empty());
    // The hub has a single preferred neighbor. That neighbor has many
    // stronger matches in the cluster, so this pair isn't reciprocal.
    rows.insert("hub".into(), vec![vec![0.8, 0.6]]);
    rows.insert(points[1].id.clone(), vec![vec![0.96, 0.28]]);
    assert!(run(&rows).pairs.is_empty());
}

#[test]
fn rare_concepts_survive_common_body_words_and_require_specific_evidence() {
    let mut points = vec![
        point("shutdown", "关停所有临时 CI 计算资源。"),
        point("billing", "Runner fees continued overnight."),
        point("intro", "欢迎页缺少翻译。"),
        point("language", "The tour switches languages."),
        point("limit", "暂存目录配额。"),
        point("space", "写入仍在继续。"),
        point("noise", "TO and FROM are headers."),
        point("first", "First label"),
        point("second", "Second label"),
    ];
    let hints = Hints::from([
        (
            "shutdown".into(),
            vec!["ci cleanup".into(), "ci cleanup".into()],
        ),
        ("billing".into(), vec!["ci charges".into()]),
        ("intro".into(), vec!["onboarding wizard".into()]),
        ("language".into(), vec!["onboarding locale".into()]),
        ("limit".into(), vec!["磁盘配额".into(), "存储上限".into()]),
        ("space".into(), vec!["磁盘空间".into(), "存储占用".into()]),
        ("first".into(), vec!["to Alice".into()]),
        ("second".into(), vec!["to Bob".into()]),
    ]);
    for i in 0..64 {
        points.push(point(
            &format!("manual-{i}"),
            &format!("Onboarding appendix {i}"),
        ));
    }
    let found = local(&points, &hints);
    assert!(has(&found, "shutdown", "billing"));
    assert!(has(&found, "intro", "language"));
    assert!(has(&found, "limit", "space"));
    assert!(!has(&found, "first", "second"));
    points.reverse();
    assert_eq!(local(&points, &hints), found);
    let mut shared = hints;
    shared.insert("noise".into(), vec!["ci fixtures".into()]);
    shared.insert("second".into(), vec!["past onboardings".into()]);
    let found = local(&points, &shared);
    assert!(!has(&found, "shutdown", "billing"));
    assert!(has(&found, "intro", "language"));
}

#[test]
fn rare_plural_recovery_keeps_body_scoring_and_ambiguous_endings_unchanged() {
    let a = point("policy", "Fallback routes must deliver exactly once.");
    let b = point("complaint", "Residents received the same message twice.");
    let pair = [a, b];
    let probe = |left: &str, right: &str| {
        local(
            &pair,
            &Hints::from([
                ("policy".into(), vec![format!("backup {left} route")]),
                ("complaint".into(), vec![format!("mobile phone {right}")]),
            ]),
        )
    };
    assert!(has(
        &probe("notification", "notifications"),
        "policy",
        "complaint"
    ));
    assert!(has(
        &probe("notifications", "notifications"),
        "policy",
        "complaint"
    ));
    for word in [
        "awareness",
        "consensus",
        "diagnosis",
        "accounts",
        "invoice22s",
        "caféservices",
    ] {
        assert!(
            probe(word.strip_suffix('s').unwrap(), word)
                .pairs
                .is_empty(),
            "{word}"
        );
    }
    let body = [
        point("a", "A notification route."),
        point("b", "Mobile phone notifications."),
    ];
    assert!(local(&body, &Hints::new()).pairs.is_empty());
}

#[test]
fn narrower_scope_does_not_turn_shared_template_labels_into_links() {
    let mut points = Vec::new();
    let mut hints = Hints::new();
    for i in 0..6 {
        let site = ["云杉", "山茶", "柳岸", "银杏", "星河", "松林"][i];
        let id = format!("memo-{i}");
        points.push(point(
            &id,
            &format!("东港{site}站点，合上书复述当天读到的论点。"),
        ));
        hints.insert(id, vec!["阅读笔记".into(), format!("东港{site}主动回忆")]);
    }
    for i in 0..54 {
        points.push(point(
            &format!("other-{i}"),
            &format!("第 {i} 号周末出行日程通知。"),
        ));
    }
    let shared = "Ticket A302".to_string();
    hints.get_mut("memo-0").unwrap().push(shared.clone());
    hints.get_mut("memo-3").unwrap().push(shared);
    let found = local(&points, &hints);
    assert_eq!(found.pairs.len(), 1);
    assert!(has(&found, "memo-0", "memo-3"));
}

#[test]
fn five_reports_keep_a_shared_ticket_or_named_entity_despite_the_template() {
    let mut points = Vec::new();
    for site in ["北城", "东港", "西桥", "南门", "河畔"] {
        points.push(point(
            site,
            &format!("{site}站点每日交接时检查待处理事项。"),
        ));
    }
    for i in 0..45 {
        points.push(point(
            &format!("other-{i}"),
            &format!("第 {i} 号周末出行日程通知。"),
        ));
    }
    // Five identical tags meet the existing frequency limit for 50 points.
    // Every combination must survive even when there's no vector index.
    assert!(local(&points, &Hints::new()).pairs.is_empty());
    for topic in ["Ticket A302", "Certification renewal"] {
        let hints = points[..5]
            .iter()
            .map(|p| (p.id.clone(), vec![topic.to_owned()]))
            .collect();
        assert_eq!(local(&points, &hints).pairs.len(), 10);
    }

    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("project");
    let vault = Vault::init_bare(&root).unwrap();
    for point in &points[..5] {
        vault.db().connection().execute(
            "INSERT INTO node_entities (node_id,entity_name,case_id) VALUES (?1, '老张', 'team')",
            [&point.id],
        ).unwrap();
    }
    let found = organizer_pairs(
        &root,
        &tmp.path().join("home"),
        &points,
        &Hints::new(),
        |_, _| false,
    )
    .unwrap();
    assert_eq!(found.pairs.len(), 10);
}

#[test]
fn a_local_pair_survives_a_crowded_import_and_large_index_probes() {
    let mut points = vec![
        point("guide", "引导页面"),
        point("locale", "Missing translation"),
    ];
    points[0].sources = vec!["sources/App/team/decision.md#L1".into()];
    points[1].sources = vec!["sources/App/bugs/locale.md#L2".into()];
    let mut rows = std::collections::HashMap::from([
        ("guide".to_string(), vec![vec![1.0, 0.0]]),
        ("locale".to_string(), vec![vec![0.6, 0.8]]),
    ]);
    let tmp = TempDir::new().unwrap();
    let run = |nodes: &[_], rows: &_| {
        keystave_core::semantic::organizer_pairs_local(
            tmp.path(),
            nodes,
            &Hints::new(),
            |_, _| false,
            rows,
        )
        .unwrap()
    };
    let expected = run(&points, &rows).pairs;
    assert_eq!(expected.len(), 1);
    // Every imported point is closer to both endpoints than their mutual
    // similarity. Background ties are noise and cannot trigger more reviews.
    for i in 0..4100 {
        let id = format!("reference-{i}");
        points.push(point(&id, &char::from_u32(0x4e00 + i).unwrap().to_string()));
        rows.insert(id, vec![vec![0.8, 0.6]]);
    }
    assert_eq!(run(&points, &rows).pairs, expected);
    points.reverse();
    assert_eq!(run(&points, &rows).pairs, expected);
    rows.insert("locale".into(), vec![vec![0., 1.]]);
    assert!(run(&points, &rows).pairs.is_empty());
}
