use super::*;

const CAUSE: &str = "水压下降";
const EFFECT: &str = "保护停机";
const UPDATE: &str = "复测尚未确认水压下降与保护停机之间的因果关系。";

// Manual selection uses the same extraction checkpoints as the authorized
// folder and lets this test exercise a full round trip without polling delays.
fn select(desk: &Desktop, file: &str, text: &str) -> Result<Value> {
    fs::write(desk.root.join("Inbox").join(file), text)?;
    let path = format!("sources/Inbox/{file}");
    desk.send(json!({"action":"enqueue","sources":[path]}))?;
    let job = desk.send(json!({"action":"poll"}))?["result"]["job"].take();
    assert_eq!(job["phase"], "extract");
    assert_eq!(job["path"], path);
    Ok(job)
}

fn point(key: &str, content: &str) -> Value {
    json!({"key":key,"kind":"fact","content":content,"line_start":1,"line_end":1})
}

fn point_id<'a>(job: &'a Value, content: &str) -> &'a str {
    job["context"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["content"] == content)
        .unwrap()["id"]
        .as_str()
        .unwrap()
}

fn established() -> Result<(Desktop, String, String)> {
    proposed("水压下降导致保护停机。")
}

fn proposed(source: &str) -> Result<(Desktop, String, String)> {
    proposed_direction("水压下降。", source, false)
}

fn proposed_direction(
    first_text: &str,
    source: &str,
    reverse: bool,
) -> Result<(Desktop, String, String)> {
    proposed_relation(first_text, source, reverse, "causes")
}

fn proposed_relation(
    first_text: &str,
    source: &str,
    reverse: bool,
    relation: &str,
) -> Result<(Desktop, String, String)> {
    let desk = Desktop::new();
    fs::create_dir_all(desk.root.join("Inbox"))?;
    desk.bridge
        .dispatch_current("configure_byok_provider", provider())?;
    desk.send(json!({"action":"configure","folder":"Inbox","enabled":true,"retrieval":"off"}))?;
    let first = select(&desk, "pressure.md", first_text)?;
    desk.send(
        json!({"action":"apply","token":first["token"],"proposal":{"nodes":[point("a", CAUSE)]}}),
    )?;
    let second = select(&desk, "stop.md", source)?;
    let cause = point_id(&second, CAUSE);
    let mut node = point("b", EFFECT);
    node["edges"] = json!([{"relation":"causes","target":cause}]);
    desk.send(json!({"action":"apply","token":second["token"],"proposal":{"nodes":[node]}}))?;
    let link = desk.send(json!({"action":"poll"}))?["result"]["job"].take();
    assert_eq!(link["phase"], "link");
    let effect = point_id(&link, EFFECT);
    let (from, target) = if reverse {
        (cause, effect)
    } else {
        (effect, cause)
    };
    desk.send(
        json!({"action":"apply","token":link["token"],"proposal":{"decisions":[
            {"from":from,"target":target,"relation":relation}
        ]}}),
    )?;
    Ok((desk, cause.to_owned(), effect.to_owned()))
}

#[test]
fn an_ordinary_vote_must_match_a_directed_statement_in_the_same_event() -> Result<()> {
    for (second, reverse, count) in [
        ("乙厂事故 310：保护停机。", false, 0),
        ("乙厂事故 310：水压下降导致保护停机。", false, 0),
        ("甲厂事故 125：保护停机。", false, 0),
        ("甲厂事故 125：水压下降导致保护停机。", true, 0),
        ("甲厂事故 125：保护停机由水压下降导致。", false, 1),
    ] {
        let (desk, _, _) = proposed_direction("甲厂事故 125：水压下降。", second, reverse)?;
        let links = desk.send(json!({"action":"preview"}))?["result"]["links"].take();
        assert_eq!(
            links.as_array().unwrap().len(),
            count,
            "{second} reverse={reverse}"
        );
    }
    Ok(())
}

#[test]
fn a_replayed_vote_cannot_reopen_a_manual_verdict_or_freeze_live_evidence() -> Result<()> {
    for (decision, vote, line) in [
        ("keep", "withdraw", 3),
        ("keep", "uncertain", 1),
        ("withdraw", "confirm", 1),
    ] {
        let (desk, cause, effect) = established()?;
        let edit = |text: &str, decision: &str, line: usize| -> Result<Value> {
            let job = select(&desk, "stop.md", text)?;
            let mut proposal = point(&effect, EFFECT);
            proposal["edges"] = json!([{"relation":"causes","target":cause}]);
            desk.send(json!({"action":"apply","token":job["token"],"proposal":{
                "nodes":[proposal],
                "corrections":[{"from":effect,"target":cause,"decision":decision,
                    "line_start":line,"line_end":line,"summary":"复核因果"}]}}))
        };
        let source = format!(
            "水压下降导致保护停机。\n{UPDATE}\n备注：表格收录水压下降与保护停机的发生时间。"
        );
        let pending = edit(&source, "uncertain", 2)?;
        let id = &pending["result"]["review"][0]["id"];
        desk.send(
            json!({"action":"resolve_cause","token":id,"decision":decision,"confirmed":true}),
        )?;
        let graph = desk.root.join(GRAPH);
        let before = fs::read(&graph)?;
        let replay = format!("{source}\n\n补充说明。");
        let after = edit(&replay, vote, line)?;
        assert!(
            after["result"]["review"]
                .as_array()
                .unwrap()
                .iter()
                .all(|r| r["cause"].is_null()),
            "{after}"
        );
        let job = select(&desk, "third.md", "开会存档。")?;
        let mut extra = point("m", "会议记录");
        extra["edges"] = json!([{"relation":"links","target":cause}]);
        desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":[extra]}}))?;
        let batch = desk.send(json!({"action":"poll"}))?["result"]["job"].take();
        let pairs = batch["pairs"].as_array().expect("ordinary batch");
        let decisions: Vec<_> = pairs
            .iter()
            .map(|p| {
                assert_ne!(p, &json!([effect, cause]));
                assert_ne!(p, &json!([cause, effect]));
                json!({"from":p[0],"target":p[1],"relation":"none"})
            })
            .collect();
        desk.send(
            json!({"action":"apply","token":batch["token"],"proposal":{"decisions":decisions}}),
        )?;
        let active = || -> Result<bool> {
            Ok(desk.send(json!({"action":"preview"}))?["result"]["links"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["from"] == effect && e["to"] == cause && e["relation"] == "causes"))
        };
        assert_eq!(active()?, decision == "keep");
        if decision == "keep" {
            desk.bridge.with_controller(|wb| {
                wb.vault.as_mut().unwrap().save_source_document(
                    "sources/Inbox/stop.md",
                    &format!("{replay}\n更正：保护停机与水压下降无关。"),
                    None,
                    "editor-cm6",
                )?;
                Ok(())
            })?;
            assert!(!active()?);
        }
        assert!(String::from_utf8(before)?
            .lines()
            .filter(|s| s.contains("@cause-"))
            .all(|s| fs::read_to_string(&graph).unwrap().contains(s)));
    }
    Ok(())
}

#[test]
fn a_held_proposal_can_be_decided_without_another_model_batch() -> Result<()> {
    for decision in ["withdraw", "keep"] {
        let (desk, cause, effect) = proposed("水压下降导致保护停机。\n水压下降与保护停机无关。")?;
        let status = desk.send(json!({"action":"status"}))?;
        let r = &status["result"]["review"][0];
        assert_eq!(r["effect"]["id"], effect);
        assert_eq!(r["cause"]["id"], cause);
        assert!(r["id"].is_string());
        assert_eq!(
            desk.send(json!({"action":"preview"}))?["result"]["links"],
            json!([])
        );
        assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());
        if decision == "keep" {
            assert!(desk
                .send(json!({"action":"resolve_cause","token":r["id"],"decision":decision}))
                .is_err());
        }
        let verdict =
            json!({"action":"resolve_cause","token":r["id"],"decision":decision,"confirmed":true});
        let done = desk.send(verdict.clone())?;
        assert_eq!(done["result"]["review"], json!([]));
        assert!(desk.send(verdict).is_err());
        let links = desk.send(json!({"action":"preview"}))?["result"]["links"].take();
        assert_eq!(
            links.as_array().unwrap().len(),
            usize::from(decision == "keep")
        );
        assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());
    }
    Ok(())
}

#[test]
fn review_shows_the_actual_dispute_before_allowing_an_override() -> Result<()> {
    verify_dispute("水压下降与保护停机无关。", &"现场说明。".repeat(80), "L2")?;
    verify_dispute("该结论已撤回。", "", "L1-L2")
}

fn verify_dispute(denial: &str, prefix: &str, range: &str) -> Result<()> {
    let (desk, cause, effect) = established()?;
    let raw = format!("水压下降导致保护停机。\n{prefix}{denial}");
    let job = select(&desk, "stop.md", &raw)?;
    let mut node = point(&effect, EFFECT);
    node["edges"] = json!([{"relation":"causes","target":cause}]);
    let result =
        desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":[node]}}))?;
    let row = &result["result"]["review"][0];
    let id = row["id"].as_str().unwrap();
    assert!(!row.to_string().contains(denial));
    let request = json!({"action":"review_passages","reason":row["reason"],"token":id});
    let detail = desk.send(request.clone())?["result"].take();
    let change = format!("sources/Inbox/stop.md#{range}");
    assert_eq!(detail["changes"], json!([change]));
    assert_eq!(detail["complete"], true);
    assert!(detail["passages"][change]
        .as_str()
        .unwrap()
        .ends_with(denial));
    assert!(desk
        .send(json!({"action":"review_passages","reason":"wrong pair","token":id}))
        .is_err());
    assert!(desk
        .send(json!({"action":"resolve_cause","token":id,"decision":"keep"}))
        .is_err());
    desk.send(json!({"action":"resolve_cause","token":id,"decision":"keep","confirmed":true}))?;
    assert!(desk.send(request).is_err());
    Ok(())
}

#[test]
fn an_untrusted_project_can_show_held_citations_but_not_authorize_a_decision() -> Result<()> {
    let (desk, cause, effect) = proposed("水压下降与保护停机无关。")?;
    let status = desk.send(json!({"action":"status"}))?;
    let token = &status["result"]["review"][0]["id"];
    assert!(token.is_string());
    let case = fs::read(desk.root.join(GRAPH))?;
    let sidecar = desk.root.join(".keystave/organizer-queue.json");
    let mut replaced = fs::read(&sidecar)?;
    replaced.push(b' ');
    fs::write(&sidecar, &replaced)?;
    let unknown = desk.send(json!({"action":"status"}))?;
    let row = &unknown["result"]["review"][0];
    assert_eq!(row["effect"]["id"], effect);
    assert_eq!(row["cause"]["id"], cause);
    assert!(row["id"].is_null());
    assert!(desk
        .send(json!({"action":"resolve_cause","token":token,"decision":"keep"}))
        .is_err());
    assert_eq!(fs::read(desk.root.join(GRAPH))?, case);
    assert_eq!(fs::read(sidecar)?, replaced);
    let reset =
        desk.send(json!({"action":"configure","folder":"Inbox","enabled":true,"retrieval":"off"}))?;
    assert!(reset["result"]["review"][0]["id"].is_null());
    let clean: Value =
        serde_json::from_slice(&fs::read(desk.root.join(".keystave/organizer-queue.json"))?)?;
    assert_eq!(clean["files"], json!({}));
    assert!(desk
        .send(json!({"action":"resolve_cause","token":token,"decision":"keep"}))
        .is_err());
    Ok(())
}

#[test]
fn moving_a_citation_updates_the_scene_without_relayout() -> Result<()> {
    let (desk, _, effect) = established()?;
    desk.bridge.with_controller(|wb| {
        let mut before = wb.snapshot_state_delta(None)?;
        let revisions = wb.revisions();
        let vault = wb.vault.as_mut().unwrap();
        let graph = vault.db().project_revision()?.graph;
        vault.save_source_document(
            "sources/Inbox/stop.md",
            "补充说明。\n\n水压下降导致保护停机。",
            None,
            "editor-cm6",
        )?;
        assert_eq!(vault.db().project_revision()?.graph, graph);
        let after = wb.snapshot_state_delta(Some(revisions))?;
        let node = before["scene"]["nodes"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|n| n["node_id"] == effect)
            .unwrap();
        assert_eq!(node["sources"][0], "sources/Inbox/stop.md#L1");
        node["sources"][0] = json!("sources/Inbox/stop.md#L3");
        assert_eq!(before["scene"]["nodes"], after["scene"]["nodes"]);
        Ok(())
    })
}

#[test]
fn a_live_hold_moves_to_the_remaining_changed_source_without_a_graph_revision() -> Result<()> {
    let (desk, cause, effect) = established()?;
    let before = fs::read(desk.root.join(GRAPH))?;
    let edit = |name: &str, content: &str| {
        desk.bridge.with_controller(|wb| {
            let vault = wb.vault.as_mut().unwrap();
            vault.save_source_document(
                &format!("sources/Inbox/{name}.md"),
                content,
                None,
                "editor-cm6",
            )?;
            Ok(vault.db().project_revision()?.graph)
        })
    };
    let check = |file: &str| -> Result<()> {
        let status = desk.send(json!({"action":"status"}))?;
        let review = &status["result"]["review"][0];
        assert_eq!(review["path"], format!("sources/Inbox/{file}.md"));
        assert_eq!(review["cause"]["id"], cause);
        assert_eq!(review["effect"]["id"], effect);
        assert!(review["id"].is_null());
        Ok(())
    };
    let held = edit("pressure", "水压始终稳定。")?;
    check("pressure")?;
    desk.send(json!({"action":"pause"}))?;
    let persisted: Value =
        serde_json::from_slice(&fs::read(desk.root.join(".keystave/organizer-queue.json"))?)?;
    assert_eq!(persisted["reviews"]["entries"], json!({}));
    assert_eq!(held, edit("stop", "急停开关触发保护停机。")?);
    check("pressure")?;
    assert_eq!(held, edit("pressure", "水压下降。")?);
    check("stop")?;
    assert_eq!(fs::read(desk.root.join(GRAPH))?, before);
    Ok(())
}

#[test]
fn a_source_hold_is_visible_before_extraction_and_through_failure() -> Result<()> {
    let (desk, cause, effect) = established()?;
    let before = fs::read(desk.root.join(GRAPH))?;
    let path = "sources/Inbox/stop.md";
    let edit = desk.bridge.with_controller(|wb| {
        Ok(wb.vault.as_mut().unwrap().save_source_document(
            path,
            "急停开关触发保护停机。",
            None,
            "editor-cm6",
        )?)
    })?;
    let check = || -> Result<()> {
        let s = desk.send(json!({"action":"status"}))?;
        let r = s["result"]["review"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["cause"]["id"] == cause)
            .unwrap();
        assert_eq!(r["cause"]["id"], cause);
        assert_eq!(r["effect"]["id"], effect);
        assert!(
            r["id"].is_null(),
            "a stale checkpoint cannot authorize a decision"
        );
        assert_eq!(
            desk.send(json!({"action":"preview"}))?["result"]["links"],
            json!([])
        );
        assert_eq!(fs::read(desk.root.join(GRAPH))?, before);
        Ok(())
    };
    check()?;
    desk.send(json!({"action":"enqueue","sources":[path]}))?;
    let job = desk.send(json!({"action":"poll"}))?["result"]["job"].take();
    assert_eq!(job["phase"], "extract");
    desk.send(json!({"action":"fail","token":job["token"],"reason":"invalid"}))?;
    check()?;
    assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());
    desk.bridge
        .dispatch_current("undo_last_mutation", json!({"mutation_id":edit}))?;
    let after = desk.send(json!({"action":"status"}))?;
    assert!(after["result"]["review"]
        .as_array()
        .unwrap()
        .iter()
        .all(|item| item["cause"].is_null()));
    Ok(())
}

#[test]
fn a_source_only_dispute_can_recover_after_extraction_unless_withdrawn() -> Result<()> {
    for withdraw in [false, true] {
        let (desk, cause, effect) = established()?;
        let graph = desk.root.join(GRAPH);
        let before = fs::read(&graph)?;
        let extract = |text: &str| -> Result<Value> {
            let job = select(&desk, "stop.md", text)?;
            desk.send(json!({"action":"apply","token":job["token"],"proposal":{
                "nodes":[point(&effect, EFFECT)]
            }}))
        };
        let changed = extract("水压下降与保护停机无关。")?;
        let review = &changed["result"]["review"];
        assert_eq!(review.as_array().unwrap().len(), 1);
        assert_eq!(review[0]["cause"]["id"], cause);
        let token = review[0]["id"].as_str().unwrap();
        assert_eq!(fs::read(&graph)?, before);
        let decision = json!({"action":"resolve_cause","token":token,"decision":"withdraw"});
        if withdraw {
            desk.send(decision.clone())?;
        }
        let restored = extract("水压下降导致保护停机。")?;
        assert_eq!(restored["result"]["review"], json!([]));
        assert!(desk.send(decision).is_err());
        let links = desk.send(json!({"action":"preview"}))?["result"]["links"].take();
        assert_eq!(links.as_array().unwrap().len(), usize::from(!withdraw));
        assert_eq!(fs::read(&graph)? == before, !withdraw);
    }
    Ok(())
}

#[test]
fn resolve_cause_requires_a_current_pair_and_an_explicit_verdict() -> Result<()> {
    for (decision, changed, label) in [
        ("keep", "stop.md", EFFECT),
        ("withdraw", "pressure.md", CAUSE),
    ] {
        let (desk, cause, effect) = established()?;
        let links = || -> Result<Value> {
            Ok(desk.send(json!({"action":"preview"}))?["result"]["links"].take())
        };
        assert_eq!(links()?[0]["relation"], "causes");

        // The notes change independently of the summaries. The graph must
        // stop asserting this cause before any subsequent model batch.
        let text = if decision == "keep" {
            "水压下降导致保护停机。\n更正，水压下降与保护停机无关。".to_owned()
        } else {
            UPDATE.to_owned()
        };
        let line = text.lines().count();
        let edit = select(&desk, changed, &text)?;
        let id = point_id(&edit, label);
        let result = desk.send(json!({"action":"apply","token":edit["token"],"proposal":{
            "nodes":[point(id, label)],"review":"另查日期",
            "corrections":[{"from":effect,"target":cause,"decision":"uncertain",
                "line_start":line,"line_end":line,"summary":"两者关系待复查"}]
        }}))?;
        let items = result["result"]["review"].as_array().unwrap();
        let pending = items
            .iter()
            .find(|r| r["cause"]["id"] == cause)
            .expect("pending cause");
        assert_eq!(pending["effect"]["id"], effect);
        for (role, content, file) in [
            ("cause", CAUSE, "pressure.md"),
            ("effect", EFFECT, "stop.md"),
        ] {
            assert_eq!(pending[role]["content"], content);
            assert_eq!(
                pending[role]["sources"],
                json!([format!("sources/Inbox/{file}#L1")])
            );
        }
        let evidence = pending["evidence"].as_str().unwrap();
        assert!(evidence.contains(&format!("sources/Inbox/{changed}#L{line}")));
        assert!(evidence.contains("两者关系待复查"));
        assert!(!evidence.contains(text.lines().last().unwrap()));
        let token = pending["id"].as_str().unwrap();
        let ordinary = items.iter().find(|r| r["reason"] == "另查日期").unwrap();
        assert!(desk
            .send(json!({"action":"acknowledge","token":token}))
            .is_err());
        let ack = desk.send(json!({"action":"acknowledge","token":ordinary["id"]}))?;
        assert!(ack["result"]["review"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["id"] == token));
        let graph = desk.root.join(GRAPH);
        let before = fs::read_to_string(&graph)?;
        assert!(before.contains(&format!("@cause-review: #{cause} pending ")));
        assert_eq!(links()?, json!([]));

        let verdict =
            json!({"action":"resolve_cause","token":token,"decision":decision,"confirmed":true});
        let source = desk.root.join("Inbox").join(changed);
        fs::write(&source, "另一版原文。")?;
        assert!(desk.send(verdict.clone()).is_err());
        assert_eq!(fs::read_to_string(&graph)?, before);
        fs::write(&source, text)?;
        let resolved = desk.send(verdict.clone())?;
        assert!(resolved["snapshot"].is_object());
        assert!(!resolved["result"]["review"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["id"] == token));
        assert!(desk.send(verdict).is_err());
        let after = fs::read_to_string(&graph)?;
        if decision == "keep" {
            assert!(!after.contains("@cause-review:"));
            let active = links()?;
            assert_eq!(active[0]["from"], effect);
            assert_eq!(active[0]["to"], cause);
            assert_eq!(active[0]["relation"], "causes");
        } else {
            assert!(after.contains(&format!("@cause-review: #{cause} withdrawn ")));
            assert_eq!(links()?, json!([]));
        }
        assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());

        // Undo must bring back an actionable pair, even after a restart.
        // Each IPC opens the persisted queue independently.
        desk.bridge
            .dispatch_current("undo_last_mutation", json!({}))?;
        assert_eq!(fs::read_to_string(&graph)?, before);
        let restored = desk.send(json!({"action":"status"}))?;
        let row = &restored["result"]["review"][0];
        assert_eq!(row["effect"]["id"], effect);
        assert_eq!(row["cause"]["id"], cause);
        assert_ne!(row["id"], token);
        assert!(desk
            .send(json!({"action":"resolve_cause","token":token,"decision":"withdraw"}))
            .is_err());
        desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":"withdraw"}))?;
        assert!(
            fs::read_to_string(&graph)?.contains(&format!("@cause-review: #{cause} withdrawn "))
        );
        desk.bridge
            .dispatch_current("undo_last_mutation", json!({}))?;
        desk.bridge
            .dispatch_current("undo_last_mutation", json!({}))?;
        let status = desk.send(json!({"action":"status"}))?;
        // Undo restored the authored edge, but the corrected source is
        // still on disk. Its hold is independent of the old pending marker.
        assert!(!fs::read_to_string(&graph)?.contains("@cause-review:"));
        let held = &status["result"]["review"][0];
        assert_eq!(held["effect"]["id"], effect);
        assert_eq!(held["cause"]["id"], cause);
        assert!(held["evidence"].is_null());
        assert_ne!(held["id"], row["id"]);
        assert_eq!(links()?, json!([]));
    }
    Ok(())
}

#[test]
fn external_undo_reopens_only_the_restored_version_even_after_a_second_undo() -> Result<()> {
    for decision in ["keep", "withdraw"] {
        let (desk, cause, effect) = established()?;
        let edit = select(
            &desk,
            "stop.md",
            "水压下降导致保护停机。\n更正，水压下降与保护停机无关。",
        )?;
        let applied = desk.send(json!({"action":"apply","token":edit["token"],"proposal":{
            "nodes":[point(&effect, EFFECT)],
            "corrections":[{"from":effect,"target":cause,"decision":"uncertain",
                "line_start":2,"line_end":2,"summary":"两者关系待复查"}]
        }}))?;
        let closed = &applied["result"]["review"][0]["id"];
        assert!(closed.is_string());
        desk.send(
            json!({"action":"resolve_cause","token":closed,"decision":decision,"confirmed":true}),
        )?;
        // This writer has no access to the desktop queue or its undo handler.
        let mut other = Vault::open(&desk.root)?;
        let id:String=other.db().connection().query_row(
            "SELECT mutation_id FROM mutation_log WHERE source_channel='organizer' ORDER BY rowid DESC LIMIT 1",
            [],|r|r.get(0)
        )?;
        let before = fs::read(desk.root.join(GRAPH))?;
        let error = desk
            .bridge
            .dispatch_current(
                "undo_last_mutation",
                json!({"mutation_id":id,"via_agent":true}),
            )
            .unwrap_err();
        assert!(error.to_string().contains("causal decision"), "{error}");
        let error = keystave_core::mcp::dispatch_tool_call(
            &mut other,
            "keystave_undo",
            json!({"mutation_id":id,"via_agent":false}),
        )
        .unwrap_err();
        assert!(error.to_string().contains("causal decision"), "{error}");
        assert_eq!(fs::read(desk.root.join(GRAPH))?, before);
        // A person can still revert this exact decision.
        other.undo()?;
        let row = || -> Result<Value> {
            Ok(desk.send(json!({"action":"status"}))?["result"]["review"][0].clone())
        };
        let reopened = row()?;
        assert_eq!(reopened["cause"]["id"], cause);
        assert_eq!(reopened["effect"]["id"], effect);
        assert!(reopened["id"].is_string());
        assert_ne!(reopened["id"], *closed);
        assert_eq!(row()?, reopened);
        assert!(desk
            .send(json!({"action":"resolve_cause","token":closed,"decision":"keep"}))
            .is_err());
        assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());
        other.undo()?;
        // The marker is gone but the source has not been rolled back. Its
        // hold is independently actionable against the restored author.
        let held = row()?;
        assert_ne!(held["id"], reopened["id"]);
        assert!(held["id"].is_string());
        assert!(desk
            .send(json!({"action":"resolve_cause","token":reopened["id"],"decision":"withdraw"}))
            .is_err());
        desk.send(json!({"action":"resolve_cause","token":held["id"],"decision":"withdraw"}))?;
        assert!(row()?.is_null());
        assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());
        assert!(fs::read_to_string(desk.root.join(GRAPH))?
            .contains(&format!("@cause-review: #{cause} withdrawn ")));
    }
    Ok(())
}

#[test]
fn an_inbound_correction_waits_for_the_effect_then_reuses_its_extraction() -> Result<()> {
    let (desk, cause, effect) = established()?;
    let inbox = desk.root.join("Inbox");
    fs::write(
        inbox.join("pressure.md"),
        "水压下降。\n更正，水压下降与保护停机无关。",
    )?;
    fs::write(inbox.join("stop.md"), "水压下降导致保护停机。\n下周会议。")?;
    desk.send(
        json!({"action":"enqueue","sources":["sources/Inbox/pressure.md","sources/Inbox/stop.md"]}),
    )?;
    let first = desk.send(json!({"action":"poll"}))?["result"]["job"].take();
    assert_eq!(first["path"], "sources/Inbox/pressure.md");
    let outcome = desk.send(json!({"action":"apply","token":first["token"],"proposal":{
        "nodes":[point(&cause,CAUSE)],
        "corrections":[{"from":effect,"target":cause,"decision":"withdraw",
            "line_start":2,"line_end":2,"summary":"水压下降与保护停机无关。"}]
    }}))?;
    let row = &outcome["result"]["review"][0];
    assert_eq!(row["effect"]["id"], effect);
    assert!(row["id"].is_null());
    assert!(!fs::read_to_string(desk.root.join(GRAPH))?.contains("@cause-review:"));
    let effect_job = desk.send(json!({"action":"poll"}))?["result"]["job"].take();
    assert_eq!(effect_job["path"], "sources/Inbox/stop.md");
    desk.send(json!({"action":"fail","token":effect_job["token"],"reason":"invalid"}))?;
    desk.send(json!({"action":"retry"}))?;
    let retry = desk.send(json!({"action":"poll"}))?["result"]["job"].take();
    assert_eq!(retry["path"], effect_job["path"]);
    let result = desk.send(json!({"action":"apply","token":retry["token"],"proposal":{
        "nodes":[point(&effect,EFFECT)]
    }}))?;
    let row = &result["result"]["review"][0];
    assert_eq!(row["effect"]["id"], effect);
    assert_eq!(row["cause"]["id"], cause);
    assert!(row["id"].is_string());
    assert!(row["evidence"].as_str().unwrap().contains("pressure.md#L2"));
    assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());
    assert_eq!(
        desk.send(json!({"action":"preview"}))?["result"]["links"],
        json!([])
    );
    desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":"withdraw"}))?;
    Ok(())
}

#[test]
fn withdrawing_a_retired_point_keeps_its_historical_anchor() -> Result<()> {
    let desk = Desktop::new();
    fs::create_dir_all(desk.root.join("Inbox"))?;
    desk.bridge
        .dispatch_current("configure_byok_provider", provider())?;
    desk.send(json!({"action":"configure","folder":"Inbox","enabled":true,"retrieval":"off"}))?;
    let job = select(&desk, "alarm.md", "保护停机。\n保护停机触发声光报警。")?;
    desk.send(
        json!({"action":"apply","token":job["token"],"proposal":{"nodes":[
            point("stop",EFFECT),
            {"key":"alarm","kind":"fact","content":"声光报警","line_start":2,"line_end":2,
            "edges":[{"relation":"causes","target":"stop"}]}
        ]}}),
    )?;
    let next = select(&desk, "alarm.md", "保护停机。")?;
    let stop = point_id(&next, EFFECT);
    let result = desk.send(
        json!({"action":"apply","token":next["token"],"proposal":{"nodes":[point(stop,EFFECT)]}}),
    )?;
    let row = result["result"]["review"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["cause"]["id"] == stop)
        .expect("missing pending cause");
    let graph = desk.root.join(GRAPH);
    let before = fs::read_to_string(&graph)?;
    assert!(before.contains("alarm.md#L2"));
    assert!(before.contains(&format!("@cause-proof: #{stop} ")));
    assert!(!before.contains("@cause-review:"));
    desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":"withdraw"}))?;
    let after = fs::read_to_string(graph)?;
    assert!(after.contains("alarm.md#L2"));
    assert!(after.contains(&format!("@cause-review: #{stop} withdrawn ")));
    assert!(!after.contains(&format!("<- causes: #{stop}")));
    Ok(())
}

fn chain(names: &[&str]) -> Vec<Value> {
    names
        .iter()
        .enumerate()
        .map(|(i, name)| {
            let mut n = point(&format!("n{i}"), name);
            n["topic"] = json!("故障报告");
            if i > 0 {
                n["edges"] = json!([{"relation":"causes","target":format!("n{}",i-1)}]);
            }
            n
        })
        .collect::<Vec<_>>()
}

#[test]
fn a_failed_extraction_cannot_grant_writes_or_erase_an_incident_identity() -> Result<()> {
    let desk = Desktop::new();
    fs::create_dir_all(desk.root.join("Inbox"))?;
    desk.bridge
        .dispatch_current("configure_byok_provider", provider())?;
    desk.send(json!({"action":"configure","folder":"Inbox","enabled":true,"retrieval":"off"}))?;
    let original = "甲厂事故 125 记录：保险丝熔断导致PLC断电。";
    let proposal = chain(&["保险丝熔断", "PLC断电"]);
    let apply = |file, text| -> Result<()> {
        let job = select(&desk, file, text)?;
        desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":proposal}}))?;
        Ok(())
    };
    apply("first.md", original)?;
    let case = fs::read_dir(desk.root.join(".keystave/cases"))?
        .next()
        .expect("original topic")?
        .path();
    let before = fs::read(&case)?;
    let corrected = format!("{original}\n甲厂事故 125：保险丝熔断与PLC断电无关。");
    let job = select(&desk, "first.md", &corrected)?;
    desk.send(json!({"action":"fail","token":job["token"],"reason":"invalid"}))?;
    apply("same.md", "甲厂事故 125 复核：保险丝熔断导致PLC断电。")?;
    // Reuse must neither add a duplicate assertion nor write a citation on
    // behalf of an author whose current source has not been extracted.
    assert_eq!(fs::read(&case)?, before);
    let active = || {
        desk.bridge.with_controller(|wb| {
            Ok(wb.vault.as_ref().unwrap().db().connection().query_row(
                "SELECT count(*) FROM edges WHERE relation='CAUSES'",
                [],
                |row| row.get::<_, i64>(0),
            )?)
        })
    };
    assert_eq!(active()?, 0);
    apply("other.md", "乙厂事故 999 复核：保险丝熔断导致PLC断电。")?;
    assert_eq!(active()?, 1);
    Ok(())
}

const INCIDENT: [&str; 4] = ["控制柜接触器焊死", "保险丝熔断", "PLC断电", "声光报警"];

fn continuation(sponsor: bool) -> Result<Desktop> {
    incident(sponsor, "")
}

fn incident(sponsor: bool, extra: &str) -> Result<Desktop> {
    incident_tail(sponsor, extra, false)
}

fn incident_tail(sponsor: bool, extra: &str, split: bool) -> Result<Desktop> {
    let names = INCIDENT;
    let first = format!(
        "甲厂事故 125 记录：控制柜接触器焊死导致保险丝熔断，保险丝熔断导致PLC断电。{extra}"
    );
    let desk = Desktop::new();
    fs::create_dir_all(desk.root.join("Inbox"))?;
    desk.bridge
        .dispatch_current("configure_byok_provider", provider())?;
    desk.send(json!({"action":"configure","folder":"Inbox","enabled":true,"retrieval":"off"}))?;
    for (file, text, points) in [
        ("first.md", first.as_str(), &names[..3]),
        (
            "next.md",
            "甲厂事故 125 补录：保险丝熔断导致PLC断电。",
            &names[1..3],
        ),
        (
            "next.md",
            if split {
                "甲厂事故 125 补录：保险丝熔断导致PLC断电。\n甲厂事故 125 补录：PLC断电导致声光报警。"
            } else {
                "甲厂事故 125 补录：保险丝熔断导致PLC断电，PLC断电导致声光报警。"
            },
            &names[1..],
        ),
    ] {
        let job = select(&desk, file, text)?;
        let mut nodes = chain(points);
        if split && points.ends_with(&names[3..]) {
            nodes[2]["line_start"] = json!(2);
            nodes[2]["line_end"] = json!(2);
        }
        if sponsor && points.ends_with(&names[3..]) {
            nodes[2]["edges"]
                .as_array_mut()
                .unwrap()
                .push(json!({"relation":"links","target":point_id(&job,names[0])}));
        }
        desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":nodes}}))?;
    }
    Ok(desk)
}

fn reachable(desk: &Desktop) -> Result<bool> {
    desk.bridge.with_controller(|wb| {
        let v = wb.vault.as_ref().unwrap();
        let nodes = v.organizer_graph()?;
        let node = |i: usize| &nodes.iter().find(|n| n.content == INCIDENT[i]).unwrap().id;
        Ok(v.db()
            .find_downstream_dependent_nodes("main", node(0))?
            .contains(node(3)))
    })
}

#[test]
fn a_moved_handoff_shows_signs_and_tracks_both_real_lines() -> Result<()> {
    let path = "sources/Inbox/next.md";
    for new in ["PLC断电与声光报警无关。", "声光报警由烟雾传感器触发。", ""]
    {
        let desk = incident_tail(false, "", true)?;
        let original = fs::read_to_string(desk.root.join("Inbox/next.md"))?;
        let save = |raw: &str| {
            desk.bridge.with_controller(|wb| {
                wb.vault
                    .as_mut()
                    .unwrap()
                    .save_source_document(path, raw, None, "editor-cm6")?;
                Ok(())
            })
        };
        desk.send(json!({"action":"pause"}))?;
        let moved = format!(
            "追加说明。\n{}",
            original.replace("保险丝熔断", "**保险丝熔断**")
        );
        save(&moved)?;
        let s = desk.send(json!({"action":"status"}))?;
        let row = &s["result"]["review"][0];
        let detail = desk
            .send(json!({"action":"review_passages","reason":row["reason"],"token":row["id"]}))?;
        let evidence = &detail["result"]["passages"];
        assert_eq!(detail["result"]["complete"], true);
        assert!(evidence[format!("{path}#L1")].is_null());
        for (i, line) in moved.lines().skip(1).enumerate() {
            assert_eq!(evidence[format!("{path}#L{}", i + 2)], line);
        }
        desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":"connect"}))?;
        assert!(reachable(&desk)?);
        save(&moved.replace("PLC断电导致声光报警。", new))?;
        assert!(!reachable(&desk)?, "{new}");
        desk.bridge.with_controller(|wb| {
            wb.vault.as_mut().unwrap().rebuild()?;
            Ok(())
        })?;
        assert!(!reachable(&desk)?);
    }
    Ok(())
}

#[test]
fn only_a_forward_cause_settles_an_automatic_continuation() -> Result<()> {
    for answer in [
        "reverse",
        "none",
        "links",
        "supports",
        "depends_on",
        "causes",
    ] {
        let desk = continuation(true)?;
        let s = desk.send(json!({"action":"status"}))?;
        let row = &s["result"]["review"][0];
        let (effect, cause) = (&row["effect"]["id"], &row["cause"]["id"]);
        assert!(row["via"].is_object());
        let job = desk.send(json!({"action":"poll"}))?["result"]["job"].take();
        let via = &row["via"]["id"];
        assert!(job["context"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["id"] == *via));
        assert_eq!(
            job["continuations"],
            json!([{"from":effect,"target":cause,"local":[effect,via]}])
        );
        let mut included = false;
        let replies: Vec<_> = job["pairs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| {
                if p[0] == *effect && p[1] == *cause {
                    included = true;
                    if answer == "reverse" {
                        json!({"from":cause,"target":effect,"relation":"causes"})
                    } else {
                        json!({"from":effect,"target":cause,"relation":answer})
                    }
                } else {
                    json!({"from":p[0],"target":p[1],"relation":"none"})
                }
            })
            .collect();
        assert!(included, "{job}");
        desk.send(json!({"action":"apply","token":job["token"],"proposal":{"decisions":replies}}))?;
        assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());
        let status = desk.send(json!({"action":"pause"}))?;
        let rows = &status["result"]["review"];
        if answer == "causes" {
            assert_eq!(*rows, json!([]));
        } else {
            assert_eq!(
                desk.send(json!({"action":"preview"}))?["result"]["links"],
                json!([])
            );
            assert_eq!(rows[0]["cause"]["id"], *cause);
            assert_eq!(rows[0]["effect"]["id"], *effect);
            desk.send(
                json!({"action":"resolve_cause","token":rows[0]["id"],"decision":"connect"}),
            )?;
        }
        let links = desk.send(json!({"action":"preview"}))?["result"]["links"].take();
        assert_eq!(links.as_array().unwrap().len(), 1);
        assert_eq!(links[0]["relation"], "causes");
        assert_eq!(links[0]["from"], *effect);
        assert_eq!(links[0]["to"], *cause);
        if answer == "causes" {
            desk.bridge
                .dispatch_current("undo_last_mutation", json!({}))?;
            let active = desk.send(json!({"action":"status"}))?;
            let restored = &active["result"]["review"][0];
            assert_eq!(restored["via"]["id"], *via);
            assert!(restored["id"].is_string());
            assert_ne!(restored["id"], row["id"]);
        }
    }
    Ok(())
}

#[test]
fn an_idle_continuation_can_be_decided_once_without_a_model_batch() -> Result<()> {
    let names = INCIDENT;
    for decision in ["connect", "reject"] {
        let desk = continuation(false)?;
        // Pause before the first ranking pass. Neither discovery nor
        // reactivation of a nominated pair may need another poll.
        let paused = desk.send(json!({"action":"pause"}))?["result"].take();
        let first_token = paused["review"][0]["id"].as_str().expect("local join");
        let edit = |text: &str| {
            desk.bridge.with_controller(|wb| {
                wb.vault.as_mut().unwrap().save_source_document(
                    "sources/Inbox/first.md",
                    text,
                    None,
                    "editor-cm6",
                )?;
                Ok(())
            })
        };
        let first = fs::read_to_string(desk.root.join("Inbox/first.md"))?;
        edit(&format!("{first}\n甲厂事故 125：保险丝熔断与PLC断电无关。"))?;
        assert!(desk
            .send(json!({"action":"resolve_cause","token":first_token,"decision":decision}))
            .is_err());
        edit(&first)?;
        let status = desk.send(json!({"action":"status"}))?["result"].take();
        assert_eq!(status["review_total"], 1);
        assert_ne!(status["review"][0]["id"], first_token);
        assert!(status["job"].is_null());
        assert_eq!(status["pending"], 0);
        let row = &status["review"][0];
        assert_eq!(row["cause"]["content"], names[2], "{status}");
        assert_eq!(row["effect"]["content"], names[3]);
        assert_eq!(row["via"]["content"], names[2]);
        assert_ne!(row["via"]["id"], row["cause"]["id"]);
        assert!(desk
            .send(json!({"action":"acknowledge","token":row["id"]}))
            .is_err());
        let action = json!({"action":"resolve_cause","token":row["id"],"decision":decision});
        let done = desk.send(action.clone())?;
        assert_eq!(done["result"]["review"], json!([]));
        assert!(desk.send(action).is_err());
        let links = desk.send(json!({"action":"preview"}))?["result"]["links"].take();
        assert_eq!(
            links.as_array().unwrap().len(),
            usize::from(decision == "connect")
        );
        assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());

        // Neither summary whitespace nor a formatting edit can reopen the
        // two point hints. A later ordinary review has room for this pair,
        // but must never ask a provider to replace the user's decision.
        let next = fs::read_to_string(desk.root.join("Inbox/next.md"))?;
        for text in [
            format!("{next}\n\n整理说明。"),
            next.replace(names[3], "**声光报警**"),
        ] {
            let job = select(&desk, "next.md", &text)?;
            let mut points = chain(&names[1..]);
            // The same junction can be written as fuse₁ → PLC₂.
            // It must not evade a rejection or duplicate an acceptance.
            points[1]["edges"]
                .as_array_mut()
                .unwrap()
                .push(json!({"relation":"links","target":point_id(&job,names[1])}));
            points[2]["key"] = row["effect"]["id"].clone();
            points[2]["content"] = json!("声光 报警");
            desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":points}}))?;
            let after = desk.send(json!({"action":"status"}))?;
            assert_eq!(after["result"]["review"], json!([]), "{decision} {text}");
            assert_eq!(
                desk.send(json!({"action":"preview"}))?["result"]["links"],
                links
            );
        }
        desk.send(json!({"action":"configure","folder":"Inbox","enabled":true,"retrieval":"off"}))?;
        let job = select(&desk, "third.md", "安全会议保存了控制柜接触器焊死照片。")?;
        let mut p = point("photo", "故障照片");
        p["edges"] = json!([{"relation":"links","target":point_id(&job, names[0])}]);
        desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":[p]}}))?;
        let ordinary = desk.send(json!({"action":"poll"}))?["result"]["job"].take();
        assert_eq!(ordinary["phase"], "link");
        assert!(ordinary["continuations"].is_null(), "{ordinary}");
        assert!(ordinary["pairs"].as_array().unwrap().iter().all(|pair| {
            let ids = pair.as_array().unwrap();
            !ids.contains(&row["cause"]["id"]) || !ids.contains(&row["effect"]["id"])
        }));
        let replies: Vec<_> = ordinary["pairs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| json!({"from":p[0],"target":p[1],"relation":"causes"}))
            .collect();
        desk.send(
            json!({"action":"apply","token":ordinary["token"],"proposal":{"decisions":replies}}),
        )?;
        assert_eq!(reachable(&desk)?, decision == "connect");
        assert_eq!(
            desk.send(json!({"action":"preview"}))?["result"]["links"],
            links
        );
    }
    Ok(())
}

#[test]
fn a_tool_cannot_republish_a_rejected_crossing_or_a_copy() -> Result<()> {
    let desk = continuation(false)?;
    let row = desk.send(json!({"action":"pause"}))?["result"]["review"][0].take();
    desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":"reject"}))?;
    desk.bridge.with_controller(|wb| {
        let v = wb.vault.as_mut().unwrap();
        let effect = &row["effect"]["id"];
        let case: String = v.db().connection().query_row(
            "SELECT case_id FROM nodes WHERE id=?1",
            [effect.as_str().unwrap()],
            |r| r.get(0),
        )?;
        let adjacent = &row["via"]["id"];
        let first = &row["cause"]["id"];
        let parent = v
            .organizer_graph()?
            .into_iter()
            .find(|p| p.content == INCIDENT[1])
            .unwrap()
            .id;
        for args in [
            json!({"case_id":case,"nodes":[{"id":effect,"kind":"fact","content":INCIDENT[3],
                "causes":[adjacent,first]}]}),
            json!({"case_id":case,"nodes":[{"id":adjacent,"kind":"fact","content":INCIDENT[2],
                "causes":[parent]}]}),
            json!({"case_id":"manual","nodes":[{"id":"copy","kind":"fact","content":INCIDENT[3],
                "sources":row["effect"]["sources"],"supports":[first]}]}),
        ] {
            let err = keystave_core::mcp::dispatch_tool_call_with_channel(
                v,
                "keystave_upsert",
                args,
                "agent",
            )
            .unwrap_err();
            assert!(err.to_string().contains("causal review"), "{err}");
        }
        Ok(())
    })?;
    assert!(!reachable(&desk)?);
    assert_eq!(
        desk.send(json!({"action":"status"}))?["result"]["review"],
        json!([])
    );
    Ok(())
}

#[test]
fn undo_reopens_the_connected_pair_but_never_an_explicit_rejection() -> Result<()> {
    let desk = continuation(false)?;
    let action = |row: &Value, decision: &str| {
        desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":decision}))
    };
    let initial = desk.send(json!({"action":"pause"}))?;
    let row = &initial["result"]["review"][0];
    action(row, "connect")?;
    desk.bridge
        .dispatch_current("undo_last_mutation", json!({}))?;
    let restored = desk.send(json!({"action":"status"}))?;
    let current = &restored["result"]["review"][0];
    assert_eq!(current["via"], row["via"]);
    assert!(current["id"].is_string());
    assert_ne!(current["id"], row["id"]);
    assert!(action(row, "connect").is_err());
    action(current, "reject")?;
    assert_eq!(
        desk.send(json!({"action":"status"}))?["result"]["review"],
        json!([])
    );
    assert!(action(current, "connect").is_err());
    assert_eq!(
        desk.send(json!({"action":"preview"}))?["result"]["links"],
        json!([])
    );
    Ok(())
}

#[test]
fn a_missing_file_hides_the_pair_until_both_owners_return() -> Result<()> {
    let desk = continuation(false)?;
    for file in ["first.md", "next.md"] {
        let path = desk.root.join("Inbox").join(file);
        let copy = fs::read(&path)?;
        fs::remove_file(&path)?;
        let poll = || desk.send(json!({"action":"poll","scan":true}));
        let missing = poll()?;
        assert!(missing["result"]["review"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["via"].is_null()));
        fs::write(&path, copy)?;
        assert!(poll()?["result"]["job"].is_null());
        let active = desk.send(json!({"action":"status"}))?;
        let row = &active["result"]["review"][0];
        assert!(row["id"].is_string() && row["via"].is_object(), "{active}");
    }
    Ok(())
}

#[test]
fn an_unchanged_local_proof_can_lease_edited_bytes_without_completing_extraction() -> Result<()> {
    let desk = continuation(false)?;
    let file = "sources/Inbox/next.md";
    let original = fs::read_to_string(desk.root.join("Inbox/next.md"))?;
    let mut token = desk.send(json!({"action":"pause"}))?["result"]["review"][0]["id"].take();
    let apply =
        |id: &Value| desk.send(json!({"action":"resolve_cause","token":id,"decision":"connect"}));
    let last = format!("说明。\n{original}\n\n额外说明。");
    for edit in [
        format!("说明：{original}"),
        original.replace("声光报警", "**声光报警**"),
        last.clone(),
    ] {
        desk.bridge.with_controller(|wb| {
            wb.vault
                .as_mut()
                .unwrap()
                .save_source_document(file, &edit, None, "editor-cm6")?;
            Ok(())
        })?;
        assert!(apply(&token).is_err());
        token = desk.send(json!({"action":"status"}))?["result"]["review"][0]["id"].take();
        assert!(token.is_string());
    }
    // A scan can notice the edit just before the user pauses.
    desk.send(json!({"action":"configure","folder":"Inbox","enabled":true,"retrieval":"off"}))?;
    assert!(desk.send(json!({"action":"poll","scan":true}))?["result"]["job"].is_null());
    token = desk.send(json!({"action":"pause"}))?["result"]["review"][0]["id"].take();
    apply(&token)?;
    desk.bridge.with_controller(|wb| {
        wb.vault.as_mut().unwrap().save_source_document(
            file,
            &last.replace("说明。\n", "其他说明。\n"),
            None,
            "editor-cm6",
        )?;
        Ok(())
    })?;
    assert_eq!(
        desk.send(json!({"action":"preview"}))?["result"]["links"][0]["relation"],
        "causes"
    );
    select(&desk, "next.md", &last)?;
    Ok(())
}

#[test]
fn a_retry_cannot_hide_a_verified_handoff_or_advance_its_checkpoint() -> Result<()> {
    for (file, reason) in [
        ("first.md", "invalid"),
        ("next.md", "invalid"),
        ("next.md", "timeout"),
    ] {
        let desk = incident_tail(false, "", true)?;
        let original = fs::read_to_string(desk.root.join("Inbox").join(file))?;
        let revised = format!("附注。\n{original}\n\n归档说明。");
        let job = select(&desk, file, &revised)?;
        desk.send(json!({"action":"fail","token":job["token"],"reason":reason}))?;
        let join = |status: &Value| {
            status["result"]["review"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["via"].is_object())
                .and_then(|r| r["id"].as_str())
                .unwrap_or_default()
                .to_owned()
        };
        // An automatic pass with only one current author cannot take this
        // pair, erase the local offer, or include failed evidence in a job.
        let polled = desk.send(json!({"action":"poll"}))?;
        assert!(polled["result"]["job"].is_null(), "{polled}");
        let paused = desk.send(json!({"action":"pause"}))?;
        let token = join(&paused);
        assert!(!token.is_empty(), "{file} {reason}");
        let done =
            desk.send(json!({"action":"resolve_cause","token":token,"decision":"connect"}))?;
        assert!(reachable(&desk)?);
        assert_eq!(done["result"]["progress"]["failed"], 1);
        assert_eq!(
            done["result"]["progress"]["extracted"],
            paused["result"]["progress"]["extracted"]
        );
        assert!(join(&done).is_empty());
        assert!(done["result"]["review"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["reason"] == reason));
        desk.send(json!({"action":"retry"}))?;
        let retried = desk.send(json!({"action":"poll"}))?["result"]["job"].take();
        assert_eq!(retried["phase"], "extract");
        assert_eq!(retried["path"], job["path"]);
    }
    Ok(())
}

#[test]
fn a_denial_in_the_other_note_blocks_only_the_new_continuation() -> Result<()> {
    let desk = incident(true, "\n甲厂事故 125：PLC断电与声光报警无关。")?;
    let job = desk.send(json!({"action":"poll"}))?["result"]["job"].take();
    let join = &job["continuations"][0];
    assert!(join.is_object());
    let decisions: Vec<_> = job["pairs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| {
            let crossing = p[0] == join["from"] && p[1] == join["target"];
            json!({"from":p[0],"target":p[1],"relation":if crossing {"causes"} else {"links"}})
        })
        .collect();
    desk.send(json!({"action":"apply","token":job["token"],"proposal":{"decisions":decisions}}))?;
    let links = desk.send(json!({"action":"preview"}))?["result"]["links"].take();
    assert_eq!(links.as_array().unwrap().len(), decisions.len() - 1);
    assert!(links[0]["relation"] == "links");
    let status = desk.send(json!({"action":"status"}))?;
    let token = &status["result"]["review"][0]["id"];
    assert!(token.is_string());
    let resolve = |decision: &str| {
        desk.send(json!({"action":"resolve_cause","token":token,"decision":decision}))
    };
    assert!(resolve("connect").is_err());
    assert_eq!(resolve("reject")?["result"]["review"], json!([]));
    assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());
    Ok(())
}

const OBSERVATION: &str = "甲厂事故 125：保护停机。";
const PRESSURE: &str = "甲厂事故 125：水压下降。";
const STATEMENT: &str = "甲厂事故 125：水压下降导致保护停机。";

fn propose_statement(desk: &Desktop, cause: &str, effect: &str, text: &str) -> Result<Value> {
    let job = select(desk, "stop.md", text)?;
    let mut node = point(effect, EFFECT);
    node["edges"] = json!([{"relation":"causes","target":cause}]);
    let result =
        desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":[node]}}))?;
    let row = &result["result"]["review"][0];
    assert_eq!(row["cause"]["id"], cause, "{result}");
    assert_eq!(row["effect"]["id"], effect);
    Ok(row.clone())
}

fn passages(desk: &Desktop, row: &Value) -> Result<Value> {
    Ok(
        desk.send(json!({"action":"review_passages","reason":row["reason"],"token":row["id"]}))?
            ["result"]
            .take(),
    )
}

#[test]
fn review_requires_the_entire_statement_even_when_it_shares_the_observation_line() -> Result<()> {
    for (prefix, line, repeats) in [
        ("", 1, 30),
        ("甲厂事故 125：保护停机。\n", 2, 30),
        ("甲厂事故 125：保护停机。\n", 2, 500),
    ] {
        let (desk, cause, effect) = proposed_relation(PRESSURE, OBSERVATION, false, "none")?;
        let statement = format!(
            "甲厂事故 125：{}水压下降导致保护停机。",
            "现场记录已经归档。".repeat(repeats)
        );
        let row = propose_statement(&desk, &cause, &effect, &format!("{prefix}{statement}"))?;
        assert!(!row.to_string().contains("已经归档"));
        let detail = passages(&desk, &row)?;
        assert_eq!(detail["changes"], json!([]));
        let visible = statement.chars().count() <= 4096;
        assert_eq!(detail["complete"], visible);
        let quote = &detail["passages"][format!("sources/Inbox/stop.md#L{line}")];
        if visible {
            assert_eq!(quote, &statement);
        } else {
            assert!(quote.is_null());
        }
        let result = desk.send(
            json!({"action":"resolve_cause","token":row["id"],"decision":"keep","confirmed":true}),
        );
        assert_eq!(result.is_ok(), visible);
    }
    Ok(())
}

fn kept_statement() -> Result<(Desktop, String, String)> {
    accept_statement(&format!("{OBSERVATION}\n{STATEMENT}"))
}

fn accept_statement(text: &str) -> Result<(Desktop, String, String)> {
    let (desk, cause, effect) = proposed_relation(PRESSURE, OBSERVATION, false, "none")?;
    let row = propose_statement(&desk, &cause, &effect, text)?;
    desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":"keep"}))?;
    Ok((desk, cause, effect))
}

fn refresh_point(desk: &Desktop, file: &str, text: &str, node: Value) -> Result<()> {
    let job = select(desk, file, text)?;
    desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":[node]}}))?;
    Ok(())
}

#[test]
fn a_missing_statement_does_not_move_an_observation_or_authorize_another_incident() -> Result<()> {
    let separate = format!("{OBSERVATION}\n{STATEMENT}");
    for (original, replacement) in [
        (STATEMENT, OBSERVATION.to_owned()),
        (&separate, OBSERVATION.to_owned()),
        (
            &separate,
            format!("{OBSERVATION}\n{}", STATEMENT.replace("125", "126")),
        ),
        (&separate, OBSERVATION.replace("125", "126")),
        (
            &separate,
            format!("{}\n{STATEMENT}", OBSERVATION.replace("125", "126")),
        ),
    ] {
        let (desk, _, effect) = accept_statement(original)?;
        refresh_point(&desk, "stop.md", &replacement, point(&effect, EFFECT))?;
        for rebuild in [false, true] {
            if rebuild {
                desk.bridge
                    .dispatch_current("rebuild_active_vault_index", json!({}))?;
            }
            let row = desk.send(json!({"action":"status"}))?["result"]["review"][0].take();
            assert_eq!(
                row["effect"]["sources"],
                json!(["sources/Inbox/stop.md#L1"])
            );
            let detail = passages(&desk, &row)?;
            let quotes = &detail["passages"];
            assert_eq!(quotes["sources/Inbox/pressure.md#L1"], PRESSURE);
            assert_eq!(
                quotes["sources/Inbox/stop.md#L1"],
                replacement.lines().next().unwrap()
            );
            assert_eq!(
                quotes["sources/Inbox/stop.md#L2"],
                json!(replacement.lines().nth(1).filter(|s| *s == STATEMENT))
            );
            assert_eq!(detail["complete"], false, "{replacement}");
            assert!(row["id"].is_string());
            assert!(desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":"keep","confirmed":true})).is_err());
            assert_eq!(
                desk.send(json!({"action":"preview"}))?["result"]["links"],
                json!([])
            );
        }
    }
    Ok(())
}

#[test]
fn a_changed_observation_suspends_a_separate_statement_before_extraction() -> Result<()> {
    let north = |s: &str| s.replace('：', "：北区供水站：");
    let (desk, cause, effect) =
        proposed_relation(&north(PRESSURE), &north(OBSERVATION), false, "none")?;
    let original = north(&format!("{OBSERVATION}\n{STATEMENT}"));
    let row = propose_statement(&desk, &cause, &effect, &original)?;
    desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":"keep"}))?;
    let links = || -> Result<Value> {
        Ok(desk.send(json!({"action":"preview"}))?["result"]["links"].take())
    };
    assert_eq!(links()?[0]["relation"], "causes");
    let changed = original.replacen("北区", "南区", 1);
    desk.bridge.with_controller(|wb| {
        Ok(wb.vault.as_mut().unwrap().save_source_document(
            "sources/Inbox/stop.md",
            &changed,
            None,
            "editor-cm6",
        )?)
    })?;
    assert_eq!(links()?, json!([]));
    desk.bridge
        .dispatch_current("rebuild_active_vault_index", json!({}))?;
    assert_eq!(links()?, json!([]));
    refresh_point(&desk, "stop.md", &changed, point(&effect, EFFECT))?;
    let row = desk.send(json!({"action":"status"}))?["result"]["review"][0].take();
    assert_eq!(passages(&desk, &row)?["complete"], false);
    assert!(desk
        .send(
            json!({"action":"resolve_cause","token":row["id"],"decision":"keep","confirmed":true})
        )
        .is_err());
    assert_eq!(links()?, json!([]));
    Ok(())
}

#[test]
fn keeping_a_disputed_crossing_still_requires_its_moved_statement() -> Result<()> {
    let denial = "甲厂事故 125：水压下降与保护停机无关。";
    let moved = format!("{OBSERVATION}\n说明。\n{STATEMENT}");
    for (file, change) in [
        ("pressure.md", "sources/Inbox/pressure.md#L2"),
        ("stop.md", "sources/Inbox/stop.md#L4"),
    ] {
        let (desk, cause, effect) = kept_statement()?;
        refresh_point(&desk, "stop.md", &moved, point(&effect, EFFECT))?;
        let (base, node, removed) = if file == "stop.md" {
            (
                moved.as_str(),
                point(&effect, EFFECT),
                format!("{OBSERVATION}\n{denial}"),
            )
        } else {
            (PRESSURE, point(&cause, CAUSE), OBSERVATION.to_owned())
        };
        refresh_point(&desk, file, &format!("{base}\n{denial}"), node)?;
        let row = desk.send(json!({"action":"status"}))?["result"]["review"][0].take();
        let detail = passages(&desk, &row)?;
        assert_eq!(detail["complete"], true);
        assert_eq!(detail["changes"], json!([change]));
        assert_eq!(detail["passages"][change], denial);
        assert_eq!(detail["passages"]["sources/Inbox/stop.md#L1"], OBSERVATION);
        assert_eq!(detail["passages"]["sources/Inbox/stop.md#L3"], STATEMENT);
        let mut keep = json!({"action":"resolve_cause","token":row["id"],"decision":"keep"});
        assert!(desk.send(keep.clone()).is_err());
        keep["confirmed"] = json!(true);
        desk.send(keep)?;
        let links = || -> Result<Value> {
            Ok(desk.send(json!({"action":"preview"}))?["result"]["links"].take())
        };
        assert_eq!(links()?[0]["relation"], "causes");
        desk.bridge.with_controller(|wb| {
            Ok(wb.vault.as_mut().unwrap().save_source_document(
                "sources/Inbox/stop.md",
                &removed,
                None,
                "editor-cm6",
            )?)
        })?;
        assert_eq!(links()?, json!([]));
        refresh_point(&desk, "stop.md", &removed, point(&effect, EFFECT))?;
        let row = desk.send(json!({"action":"status"}))?["result"]["review"][0].take();
        assert_eq!(passages(&desk, &row)?["complete"], false);
    }
    Ok(())
}

#[test]
fn one_number_reserves_a_pending_or_saved_pair_for_extraction_and_tools() -> Result<()> {
    for (first, observation, statement) in [
        (PRESSURE, "保护停机。", "水压下降导致保护停机。"),
        ("水压下降。", OBSERVATION, STATEMENT),
        (
            PRESSURE,
            OBSERVATION,
            "甲厂事故 125：2026年6月1日：水压下降导致保护停机。",
        ),
    ] {
        for decision in ["pending", "withdraw", "keep"] {
            let (desk, cause, effect) = proposed_relation(first, observation, false, "none")?;
            let row = propose_statement(&desk, &cause, &effect, statement)?;
            if decision != "pending" {
                desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":decision}))?;
            }
            // An independently opened MCP process has no host callback.
            let mut other = Vault::open(&desk.root)?;
            let src = "sources/Inbox/copy.md#L1";
            other.create_source_document("sources/Inbox/copy.md", STATEMENT)?;
            other.rebuild()?;
            for target in ["copy-c", cause.as_str()] {
                let mut nodes = vec![json!({"id":"copy-e","kind":"fact","content":EFFECT,
                                            "sources":[src],"causes":[target]})];
                if target == "copy-c" {
                    nodes.push(json!({"id":target,"kind":"fact","content":CAUSE,"sources":[src]}));
                }
                let err = keystave_core::mcp::dispatch_tool_call(
                    &mut other,
                    "keystave_upsert",
                    json!({"case_id":"manual","nodes":nodes}),
                )
                .unwrap_err();
                assert!(
                    err.to_string().contains("causal review"),
                    "{decision}: {err}"
                );
            }
            let job = select(&desk, "copy.md", STATEMENT)?;
            desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":chain(&[CAUSE, EFFECT])}}))?;
            other.rebuild()?;
            let count: usize = other.db().connection().query_row(
                "SELECT count(*) FROM edges WHERE relation='CAUSES' AND branch_id='main'
                 AND source_id IN (SELECT id FROM cause_points)",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(
                count,
                usize::from(decision == "keep"),
                "{first} {statement} {decision}"
            );
            other.create_source_document(
                "sources/independent.md",
                &STATEMENT.replace("125", "126"),
            )?;
            let at = "sources/independent.md#L1";
            keystave_core::mcp::dispatch_tool_call(
                &mut other,
                "keystave_upsert",
                json!({"case_id":"manual","nodes":[
                    {"id":"copy-c","kind":"fact","content":CAUSE,"sources":[at]},
                    {"id":"copy-e","kind":"fact","content":EFFECT,"sources":[at],"causes":["copy-c"]}
                ]}),
            )?;
        }
    }
    Ok(())
}

#[test]
fn a_shared_line_cannot_lend_another_subject_its_statement() -> Result<()> {
    let at = |text: &str, site: &str| text.replace("125：", &format!("125：{site}："));
    let first = at(PRESSURE, "北区供水站");
    let observation = at(OBSERVATION, "北区供水站");
    for (site, same) in [("北区供水站", true), ("南区供水站", false)] {
        let source = format!("{observation}{}", at(STATEMENT, site));
        let (desk, _, _) = proposed_direction(&first, &source, false)?;
        let links = desk.send(json!({"action":"preview"}))?["result"]["links"].take();
        assert_eq!(links.as_array().unwrap().len(), usize::from(same));
        let (desk, cause, effect) = proposed_relation(&first, &observation, false, "none")?;
        let edit = select(&desk, "stop.md", &source)?;
        let mut node = point(&effect, EFFECT);
        node["edges"] = json!([{"relation":"causes","target":cause}]);
        let result =
            desk.send(json!({"action":"apply","token":edit["token"],"proposal":{"nodes":[node]}}))?;
        let row = &result["result"]["review"][0];
        assert_eq!(row["cause"]["id"].is_string(), same, "{result}");
        if same {
            assert_eq!(passages(&desk, row)?["complete"], true);
        }
    }
    Ok(())
}

#[test]
fn an_uncertain_marker_never_substitutes_for_a_current_forward_statement() -> Result<()> {
    for remaining in [
        OBSERVATION,
        "甲厂事故 125：保护停机导致水压下降。",
        "甲厂事故 125：如果水压下降可能导致保护停机。",
        "甲厂事故 125：水压下降与保护停机无关。",
    ] {
        let (desk, cause, effect) = proposed_direction(PRESSURE, STATEMENT, false)?;
        let disputed = format!("{STATEMENT}\n甲厂事故 125：水压下降与保护停机无关。");
        let edit = select(&desk, "stop.md", &disputed)?;
        let applied = desk.send(json!({"action":"apply","token":edit["token"],"proposal":{
            "nodes":[point(&effect,EFFECT)],
            "corrections":[{"from":effect,"target":cause,"decision":"uncertain",
                "line_start":2,"line_end":2,"summary":"两者关系待复查"}]}}))?;
        let original = &applied["result"]["review"][0];
        assert_eq!(passages(&desk, original)?["complete"], true);
        refresh_point(&desk, "stop.md", remaining, point(&effect, EFFECT))?;
        let row = desk.send(json!({"action":"status"}))?["result"]["review"][0].take();
        assert_ne!(row["id"], original["id"]);
        assert_eq!(passages(&desk, &row)?["complete"], false, "{remaining}");
        for token in [&original["id"], &row["id"]] {
            assert!(desk.send(json!({"action":"resolve_cause","token":token,"decision":"keep","confirmed":true})).is_err());
        }
        assert_eq!(
            desk.send(json!({"action":"preview"}))?["result"]["links"],
            json!([])
        );
    }
    Ok(())
}

#[test]
fn a_third_account_cannot_publish_a_cross_note_claim_awaiting_or_after_review() -> Result<()> {
    for decision in ["pending", "failed", "moved", "keep", "withdraw"] {
        let (desk, cause, effect) = proposed_relation(PRESSURE, OBSERVATION, false, "none")?;
        let row = propose_statement(
            &desk,
            &cause,
            &effect,
            &format!("{OBSERVATION}\n{STATEMENT}"),
        )?;
        if decision == "failed" {
            let job = select(&desk, "pressure.md", &format!("{PRESSURE}\n补充说明。"))?;
            desk.send(json!({"action":"fail","token":job["token"],"reason":"invalid"}))?;
        } else if decision == "moved" {
            desk.bridge.with_controller(|wb| {
                Ok(wb.vault.as_mut().unwrap().save_source_document(
                    "sources/Inbox/pressure.md",
                    &format!("说明。\n{PRESSURE}"),
                    None,
                    "editor-cm6",
                )?)
            })?;
        } else if decision != "pending" {
            desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":decision}))?;
        }
        if decision == "withdraw" {
            // This statement was never an active edge. Its first decision
            // must still identify the incident after both notes are edited.
            desk.bridge.with_controller(|wb| {
                let v = wb.vault.as_mut().unwrap();
                for file in ["pressure.md", "stop.md"] {
                    let path = format!("sources/Inbox/{file}");
                    v.save_source_document(&path, "原文已归档。", None, "editor-cm6")?;
                }
                v.rebuild()?;
                Ok(())
            })?;
        }
        let job = select(&desk, "again.md", STATEMENT)?;
        let nodes = chain(&[CAUSE, EFFECT]);
        let r =
            desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":nodes}}))?;
        let review = r["result"]["review"].as_array().unwrap();
        if matches!(decision, "failed" | "moved") {
            let held = review.iter().find(|r| r["cause"]["id"] == cause).unwrap();
            assert_eq!(held["effect"]["id"], effect);
            assert!(held["id"].is_null());
        } else if decision == "pending" {
            assert_eq!(review.len(), 1);
            assert_eq!(review[0], row);
        } else {
            assert!(review.is_empty(), "{decision} {review:?}");
        }
        desk.bridge.with_controller(|wb| {
            let v = wb.vault.as_ref().unwrap();
            let nodes = v.organizer_graph()?;
            assert_eq!(
                nodes
                    .iter()
                    .filter(|n| n.content == CAUSE || n.content == EFFECT)
                    .count(),
                2,
                "{decision}"
            );
            assert_eq!(
                v.db()
                    .find_downstream_dependent_nodes("main", &cause)?
                    .contains(&effect),
                decision == "keep"
            );
            Ok(())
        })?;
    }
    Ok(())
}

#[test]
fn rewording_an_observation_cannot_release_a_pending_numbered_claim() -> Result<()> {
    let (desk, cause, effect) = proposed_relation(PRESSURE, OBSERVATION, false, "none")?;
    let first = propose_statement(
        &desk,
        &cause,
        &effect,
        &format!("{OBSERVATION}\n{STATEMENT}"),
    )?;
    let expanded = "供水水压下降";
    refresh_point(
        &desk,
        "pressure.md",
        &PRESSURE.replace(CAUSE, expanded),
        point(&cause, expanded),
    )?;
    let job = select(&desk, "again.md", STATEMENT)?;
    let result = desk.send(
        json!({"action":"apply","token":job["token"],"proposal":{"nodes":chain(&[CAUSE, EFFECT])}}),
    )?;
    let pending = result["result"]["review"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["effect"]["id"] == effect && r["cause"]["id"] == cause)
        .expect("the original directed question must still own the incident");
    assert_ne!(pending["id"], first["id"]);
    assert!(desk
        .send(json!({"action":"resolve_cause","token":first["id"],"decision":"keep"}))
        .is_err());
    assert_eq!(
        desk.send(json!({"action":"preview"}))?["result"]["links"],
        json!([])
    );
    desk.send(json!({"action":"resolve_cause","token":pending["id"],"decision":"withdraw"}))?;
    desk.bridge.with_controller(|wb| {
        let graph = wb.vault.as_ref().unwrap().organizer_graph()?;
        assert_eq!(graph.iter().filter(|n| n.id.contains("-org-")).count(), 2);
        assert!(graph.iter().any(|n| n.id == cause && n.content == CAUSE));
        Ok(())
    })
}

#[test]
fn an_old_cause_id_or_a_new_search_hit_cannot_bypass_a_cross_note_decision() -> Result<()> {
    for decision in ["pending", "keep", "withdraw"] {
        let (desk, cause, effect) = proposed_relation(PRESSURE, OBSERVATION, false, "none")?;
        let row = propose_statement(
            &desk,
            &cause,
            &effect,
            &format!("{OBSERVATION}\n{STATEMENT}"),
        )?;
        if decision != "pending" {
            desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":decision}))?;
        }
        let job = select(&desk, "direct.md", STATEMENT)?;
        let mut n = point("copy", EFFECT);
        n["edges"] = json!([{"relation":"causes","target":cause}]);
        desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":[n]}}))?;
        assert!(
            desk.send(json!({"action":"poll"}))?["result"]["job"].is_null(),
            "{decision}"
        );

        // A second extraction supplies only a new observation. The search
        // phase can still propose the old step with a different result ID.
        let duplicate = indexed_result(&desk, &cause, STATEMENT, "causes")?;
        desk.bridge.with_controller(|wb| {
            let v = wb.vault.as_ref().unwrap();
            let active = v.db().find_downstream_dependent_nodes("main", &cause)?;
            assert_eq!(active.contains(&effect), decision == "keep");
            assert!(!active.contains(&duplicate), "{decision}");
            Ok(())
        })?;
    }
    Ok(())
}

fn indexed_result(desk: &Desktop, cause: &str, text: &str, relation: &str) -> Result<String> {
    let job = select(desk, "indexed.md", text)?;
    let mut n = point("result", "保护 停机");
    n["concepts"] = json!([CAUSE]);
    desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":[n]}}))?;
    let link = desk.send(json!({"action":"poll"}))?["result"]["job"].take();
    assert_eq!(link["phase"], "link");
    let duplicate = point_id(&link, "保护 停机");
    let mut requested = false;
    let votes: Vec<_> = link["pairs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|pair| {
            if pair == &json!([cause, duplicate]) || pair == &json!([duplicate, cause]) {
                requested = true;
                json!({"from":duplicate,"target":cause,"relation":relation})
            } else {
                json!({"from":pair[0],"target":pair[1],"relation":"none"})
            }
        })
        .collect();
    assert!(requested);
    desk.send(json!({"action":"apply","token":link["token"],"proposal":{"decisions":votes}}))?;
    Ok(duplicate.to_owned())
}

#[test]
fn a_positive_correction_cannot_reassign_a_numbered_claim_to_a_search_hit() -> Result<()> {
    for decision in ["pending", "keep", "withdraw"] {
        let (desk, cause, effect) = proposed_relation(PRESSURE, OBSERVATION, false, "none")?;
        let text = format!("{OBSERVATION}\n{STATEMENT}");
        let row = propose_statement(&desk, &cause, &effect, &text)?;
        if decision != "pending" {
            desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":decision}))?;
        }
        let duplicate = indexed_result(&desk, &cause, OBSERVATION, "none")?;
        let job = select(&desk, "indexed.md", &text)?;
        desk.send(json!({"action":"apply","token":job["token"],"proposal":{
            "nodes":[point(&duplicate,"保护 停机")],
            "corrections":[{"from":duplicate,"target":cause,"decision":"confirm",
                "line_start":2,"line_end":2,"summary":"确认关系"}]
        }}))?;
        desk.bridge
            .dispatch_current("rebuild_active_vault_index", json!({}))?;
        let rows = desk.send(json!({"action":"status"}))?["result"]["review"].take();
        assert_eq!(
            rows,
            if decision == "pending" {
                json!([row])
            } else {
                json!([])
            }
        );
        if decision == "pending" {
            desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":"keep"}))?;
        }
        desk.bridge.with_controller(|wb| {
            let active = wb
                .vault
                .as_ref()
                .unwrap()
                .db()
                .find_downstream_dependent_nodes("main", &cause)?;
            assert_eq!(active.contains(&effect), decision != "withdraw");
            assert!(!active.contains(&duplicate));
            Ok(())
        })?;
    }
    Ok(())
}

#[test]
fn a_new_direct_statement_can_be_decided_without_another_model_batch() -> Result<()> {
    for (old, decision) in [
        ("supports", "skip"),
        ("depends_on", "skip"),
        ("none", "keep"),
        ("links", "keep"),
        ("links", "withdraw"),
        ("causes", "withdraw"),
    ] {
        let (desk, cause, effect) = proposed_relation(
            "甲厂事故 125：水压下降。",
            "甲厂事故 125：保护停机。",
            false,
            old,
        )?;
        let edited = "甲厂事故 125：水压下降导致保护停机。";
        let change = |text| -> Result<Value> {
            let job = select(&desk, "stop.md", text)?;
            let mut node = point(&effect, EFFECT);
            node["edges"] = json!([{"relation":"causes","target":cause}]);
            desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":[node]}}))
        };
        let before = change(edited)?;
        if decision == "skip" {
            assert_eq!(before["result"]["review"], json!([]));
            continue;
        }
        let row = &before["result"]["review"][0];
        assert_eq!(row["cause"]["id"], cause, "{before}");
        assert_eq!(row["effect"]["id"], effect);
        assert!(row["change"].is_null());
        assert!(row["id"].is_string());
        assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());
        let verdict = json!({"action":"resolve_cause","token":row["id"],"decision":decision});
        let resolved = desk.send(verdict.clone())?;
        assert_eq!(resolved["result"]["review"], json!([]));
        assert!(desk.send(verdict).is_err());
        let replay = change(&format!("{edited}\n\n附录。"))?;
        assert_eq!(replay["result"]["review"], json!([]));
        assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());
        let links = desk.send(json!({"action":"preview"}))?["result"]["links"].take();
        if decision == "keep" {
            assert_eq!(links.as_array().unwrap().len(), 1);
            assert_eq!(links[0]["relation"], "causes");
        } else {
            if old == "links" {
                assert_eq!(links.as_array().unwrap().len(), 1);
                assert_eq!(links[0]["relation"], "links");
            } else {
                assert_eq!(links, json!([]));
            }
            assert!(fs::read_to_string(desk.root.join(GRAPH))?
                .contains(&format!("@cause-review: #{cause} withdrawn ")));
        }
    }
    Ok(())
}

#[test]
fn an_ordinary_link_can_be_upgraded_without_masking_or_forcing_a_handoff() -> Result<()> {
    for (decision, reverse) in [("connect", false), ("connect", true), ("reject", false)] {
        let desk = Desktop::new();
        fs::create_dir_all(desk.root.join("Inbox"))?;
        desk.bridge
            .dispatch_current("configure_byok_provider", provider())?;
        desk.send(json!({"action":"configure","folder":"Inbox","enabled":true,"retrieval":"off"}))?;
        let first = select(
            &desk,
            "first.md",
            "甲厂事故 125 记录：控制柜接触器焊死导致保险丝熔断，保险丝熔断导致PLC断电。",
        )?;
        desk.send(json!({"action":"apply","token":first["token"],"proposal":{"nodes":chain(&INCIDENT[..3])}}))?;
        let second = select(&desk, "next.md", "甲厂事故 125 补录：声光报警。")?;
        let cause = point_id(&second, INCIDENT[2]);
        let mut alarm = point("n3", INCIDENT[3]);
        alarm["topic"] = json!("故障报告");
        alarm["edges"] = json!([{"relation":"links","target":cause}]);
        desk.send(json!({"action":"apply","token":second["token"],"proposal":{"nodes":[alarm]}}))?;
        let link = desk.send(json!({"action":"poll"}))?["result"]["job"].take();
        let effect = point_id(&link, INCIDENT[3]);
        let (from, target) = if reverse {
            (cause, effect)
        } else {
            (effect, cause)
        };
        desk.send(json!({"action":"apply","token":link["token"],"proposal":{"decisions":[{"from":from,"target":target,"relation":"links"}]}}))?;
        let job = select(&desk, "next.md", "甲厂事故 125 补录：PLC断电导致声光报警。")?;
        let mut local = chain(&INCIDENT[2..]);
        local[1]["key"] = json!(effect);
        let got =
            desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":local}}))?;
        let row = &got["result"]["review"][0];
        assert_eq!(row["cause"]["id"], cause, "{got}");
        assert_eq!(row["effect"]["id"], effect);
        assert!(row["via"].is_object());
        assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());
        desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":decision}))?;
        let links = desk.send(json!({"action":"preview"}))?["result"]["links"].take();
        assert_eq!(links.as_array().unwrap().len(), 1);
        assert_eq!(
            links[0]["relation"],
            if decision == "connect" {
                "causes"
            } else {
                "links"
            }
        );
        assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());
        assert_eq!(
            desk.send(json!({"action":"status"}))?["result"]["review"],
            json!([])
        );
    }
    Ok(())
}

#[test]
fn an_appended_statement_binds_the_review_and_expires_on_either_denial() -> Result<()> {
    const OLD: &str = "甲厂事故 125：保护停机。";
    const CAUSE_NOTE: &str = "甲厂事故 125：水压下降。";
    const DIRECT: &str = "甲厂事故 125：水压下降导致保护停机。";
    const DENIAL: &str = "甲厂事故 125 更正：水压下降与保护停机无关。";
    for (first, last, correction, action) in [
        (2, 2, false, "keep"),
        (1, 2, false, "withdraw"),
        (1, 1, true, "keep"),
        (1, 1, false, "keep"),
        (1, 1, true, "peer"),
        (2, 2, false, "deny"),
        (2, 2, false, "other"),
    ] {
        let (desk, cause, effect) = proposed_relation(CAUSE_NOTE, OLD, false, "none")?;
        let line = if action == "other" {
            "乙厂事故 126：水压下降导致保护停机。"
        } else {
            DIRECT
        };
        let text = format!("{OLD}\n{line}");
        let apply = |text: &str| -> Result<Value> {
            let job = select(&desk, "stop.md", text)?;
            let mut node = point(&effect, EFFECT);
            node["line_start"] = json!(first);
            node["line_end"] = json!(last);
            let mut proposal = json!({"nodes":[node]});
            if correction {
                proposal["corrections"] = json!([{"from":effect,"target":cause,"decision":"confirm",
                    "line_start":2,"line_end":2,"summary":"确认关系"}]);
            } else {
                proposal["nodes"][0]["edges"] = json!([{"relation":"causes","target":cause}]);
            }
            desk.send(json!({"action":"apply","token":job["token"],"proposal":proposal}))
        };
        let result = apply(&text)?;
        if action == "other" {
            assert_eq!(result["result"]["review"], json!([]));
            continue;
        }
        let row = &result["result"]["review"][0];
        assert_eq!(row["effect"]["id"], effect, "{action} {result}");
        assert!(row["change"].is_null());
        let detail = desk
            .send(json!({"action":"review_passages","reason":row["reason"],"token":row["id"]}))?;
        assert_eq!(detail["result"]["complete"], true);
        assert!(
            detail["result"]["passages"]["sources/Inbox/stop.md#L2"]
                .as_str()
                .is_some_and(|s| s.contains(DIRECT)),
            "{detail}"
        );
        assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());
        let keep = json!({"action":"resolve_cause","token":row["id"],"decision":"keep"});
        if matches!(action, "deny" | "peer") {
            let update = if action == "peer" {
                let peer = select(&desk, "pressure.md", &format!("{CAUSE_NOTE}\n{DENIAL}"))?;
                desk.send(json!({"action":"apply","token":peer["token"],"proposal":{"nodes":[point(&cause,CAUSE)]}}))?
            } else {
                apply(&format!("{text}\n{DENIAL}"))?
            };
            assert_eq!(update["result"]["review"], json!([]), "{action} {update}");
            assert!(desk.send(keep).is_err());
        } else {
            desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":action}))?;
            let links = desk.send(json!({"action":"preview"}))?["result"]["links"].take();
            if action == "keep" {
                assert_eq!(links[0]["relation"], "causes", "{links}");
                // Revoke the extra evidence while the observation stays intact.
                desk.bridge.with_controller(|wb| {
                    Ok(wb.vault.as_mut().unwrap().save_source_document(
                        "sources/Inbox/stop.md",
                        OLD,
                        None,
                        "editor-cm6",
                    )?)
                })?;
            } else {
                let replay = apply(&format!("{text}\n附录。"))?;
                assert_eq!(replay["result"]["review"], json!([]));
            }
        }
        assert_eq!(
            desk.send(json!({"action":"preview"}))?["result"]["links"],
            json!([]),
            "{action}"
        );
    }
    Ok(())
}

#[test]
fn a_pending_statement_moves_with_its_report_but_cannot_borrow_another_incident() -> Result<()> {
    let (desk, cause, effect) = proposed_relation(
        "甲厂事故 125：水压下降。",
        "甲厂事故 125：保护停机。",
        false,
        "none",
    )?;
    let append = |suffix: &str, propose: bool| -> Result<Value> {
        let job = select(
            &desk,
            "stop.md",
            &format!("甲厂事故 125：保护停机。\n{suffix}"),
        )?;
        let mut n = point(&effect, EFFECT);
        if propose {
            n["edges"] = json!([{"relation":"causes","target":cause}]);
        }
        Ok(
            desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":[n]}}))?
                ["result"]["review"]
                .take(),
        )
    };
    let original = append("甲厂事故 125：水压下降导致保护停机。", true)?;
    let shifted = append("说明。\n甲厂事故 125：**水压下降**导致保护停机。", false)?;
    let token = &shifted[0]["id"];
    assert!(original[0]["id"].is_string() && token.is_string());
    assert_ne!(token, &original[0]["id"]);
    assert_eq!(
        shifted[0]["effect"]["sources"],
        json!(["sources/Inbox/stop.md#L1", "sources/Inbox/stop.md#L3"])
    );
    assert_eq!(
        append("说明。\n乙厂事故 126：水压下降导致保护停机。", false)?,
        json!([])
    );
    assert!(desk
        .send(json!({"action":"resolve_cause","token":token,"decision":"keep"}))
        .is_err());
    Ok(())
}

#[test]
fn undo_restores_a_direct_statement_only_while_both_notes_support_it() -> Result<()> {
    for (prior, reverse) in [("none", false), ("links", false), ("links", true)] {
        for text in [STATEMENT.to_owned(), format!("{OBSERVATION}\n{STATEMENT}")] {
            let (mut desk, cause, effect) =
                proposed_relation(PRESSURE, OBSERVATION, reverse, prior)?;
            let mut row = propose_statement(&desk, &cause, &effect, &text)?;
            let before = fs::read(desk.root.join(GRAPH))?;
            for decision in ["keep", "withdraw"] {
                let request =
                    json!({"action":"resolve_cause","token":row["id"],"decision":decision});
                assert_eq!(desk.send(request.clone())?["result"]["review"], json!([]));
                // No desktop undo callback and no in-memory queue to replay.
                Vault::open(&desk.root)?.undo()?;
                desk.bridge = TauriHostBridge::open_workspace(
                    desk.temp.path().join("home"),
                    Some(&desk.root),
                    900,
                    600,
                )?;
                assert_eq!(fs::read(desk.root.join(GRAPH))?, before);
                let restored = desk.send(json!({"action":"status"}))?["result"]["review"].take();
                assert_eq!(
                    restored.as_array().unwrap().len(),
                    1,
                    "{prior} {decision} {text}"
                );
                assert!(restored[0]["id"].is_string());
                assert_ne!(row["id"], restored[0]["id"]);
                row["id"] = restored[0]["id"].clone();
                assert_eq!(row, restored[0]);
                assert!(desk.send(request).is_err());
                assert!(desk.send(json!({"action":"poll"}))?["result"]["job"].is_null());
            }
            desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":"keep"}))?;
            fs::write(
                desk.root.join("Inbox/pressure.md"),
                format!("{PRESSURE}\n甲厂事故 125 更正：水压下降与保护停机无关。"),
            )?;
            Vault::open(&desk.root)?.undo()?;
            assert_eq!(
                desk.send(json!({"action":"status"}))?["result"]["review"],
                json!([])
            );
        }
    }
    Ok(())
}

#[test]
fn consecutive_undos_restore_all_proposals_for_one_effect_without_polling() -> Result<()> {
    for poll_between in [false, true] {
        let desk = Desktop::new();
        fs::create_dir_all(desk.root.join("Inbox"))?;
        desk.bridge
            .dispatch_current("configure_byok_provider", provider())?;
        desk.send(json!({"action":"configure","folder":"Inbox","enabled":true,"retrieval":"off"}))?;
        refresh_point(&desk, "pressure.md", PRESSURE, point("a", CAUSE))?;
        refresh_point(
            &desk,
            "voltage.md",
            "甲厂事故 125：电压下降。",
            point("b", "电压下降"),
        )?;
        let job = select(&desk, "stop.md", OBSERVATION)?;
        let edges = [CAUSE, "电压下降"]
            .map(|name| json!({"target":point_id(&job, name),"relation":"causes"}));
        let mut node = point("effect", EFFECT);
        node["edges"] = json!(edges);
        desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":[node]}}))?;
        let link = desk.send(json!({"action":"poll"}))?["result"]["job"].take();
        let votes: Vec<_> = link["pairs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| json!({"from":p[0],"target":p[1],"relation":"none"}))
            .collect();
        desk.send(json!({"action":"apply","token":link["token"],"proposal":{"decisions":votes}}))?;
        node["key"] = json!(point_id(&link, EFFECT));
        let text = format!("{OBSERVATION}\n{STATEMENT}\n甲厂事故 125：电压下降导致保护停机。");
        refresh_point(&desk, "stop.md", &text, node)?;
        let rows = || -> Result<Vec<Value>> {
            let status = desk.send(json!({"action":"status"}))?;
            Ok(status["result"]["review"].as_array().unwrap().clone())
        };
        let before = rows()?;
        assert_eq!(before.len(), 2);
        for decision in ["keep", "withdraw"] {
            desk.send(
                json!({"action":"resolve_cause","token":rows()?[0]["id"],"decision":decision}),
            )?;
        }
        Vault::open(&desk.root)?.undo()?;
        if poll_between {
            let restored = rows()?;
            assert_eq!(restored.len(), 1);
            assert_eq!(restored[0]["cause"], before[1]["cause"]);
        }
        Vault::open(&desk.root)?.undo()?;
        let restored = rows()?;
        assert_eq!(restored.len(), 2);
        for prior in before {
            let current = restored
                .iter()
                .find(|r| r["cause"] == prior["cause"])
                .unwrap();
            assert!(current["id"].is_string());
            assert_ne!(current["id"], prior["id"]);
        }
    }
    Ok(())
}

#[test]
fn a_sandbox_cannot_launder_a_withdrawal_during_tool_promotion() -> Result<()> {
    for conclusion in [EFFECT, "启用备用泵"] {
        let (desk, cause, _) = proposed("水压下降与保护停机无关。")?;
        let review = desk.send(json!({"action":"status"}))?["result"]["review"][0].take();
        desk.send(json!({"action":"resolve_cause","token":review["id"],"decision":"withdraw"}))?;
        let case = "organized-notes";
        let branch = "what-if/alt";
        let command = |name: &str, payload: Value| desk.bridge.dispatch_current(name, payload);
        command(
            "create_what_if_branch",
            json!({"branch_slug":"alt","case_id":case,"pivot_node_id":cause,"title":"测试","decision_content":"演练"}),
        )?;
        let generation = desk.bridge.with_controller(|wb| {
            Ok(wb.vault.as_ref().unwrap().db().connection().query_row(
                "SELECT generation_id FROM branches WHERE branch_id=?1",
                [branch],
                |r| r.get::<_, String>(0),
            )?)
        })?;
        command(
            "upsert_what_if_nodes",
            json!({"branch_id":branch,"case_id":case,"generation_id":generation,"nodes":[
                {"id":"alt-a","kind":"fact","content":CAUSE,"sources":["sources/Inbox/pressure.md#L1"]},
                {"id":"alt-b","kind":"fact","content":conclusion,"sources":["sources/Inbox/stop.md#L1"],"causes":["alt-a"]}
            ]}),
        )?;
        let graph = desk.root.join(GRAPH);
        let sandbox = desk.root.join(".keystave/what-if/alt.md");
        let before = (fs::read(&graph)?, fs::read(&sandbox)?);
        let result = command(
            "promote_what_if_branch",
            json!({"branch_id":branch,"case_id":case,"generation_id":generation,"via_agent":true}),
        );
        if conclusion == EFFECT {
            let error = result.unwrap_err();
            assert!(error.to_string().contains("causal review"), "{error}");
            assert_eq!((fs::read(graph)?, fs::read(sandbox)?), before);
        } else {
            result?;
            assert!(fs::read_to_string(graph)?.contains(conclusion));
            assert!(!sandbox.exists());
        }
    }
    Ok(())
}

#[test]
fn adding_a_date_keeps_the_pending_review_and_replaces_its_token() -> Result<()> {
    let (desk, cause, effect) = proposed_relation(PRESSURE, OBSERVATION, false, "none")?;
    let original = propose_statement(&desk, &cause, &effect, STATEMENT)?;
    let dated = PRESSURE.replace("125：", "125：2026年6月1日：");
    refresh_point(&desk, "pressure.md", &dated, point(&cause, CAUSE))?;
    let job = select(&desk, "copy.md", STATEMENT)?;
    let response = desk.send(
        json!({"action":"apply","token":job["token"],"proposal":{"nodes":chain(&[CAUSE,EFFECT])}}),
    )?;
    let row = &response["result"]["review"][0];
    assert_eq!(row["cause"]["id"], cause);
    assert_ne!(row["id"], original["id"]);
    assert!(desk
        .send(json!({"action":"resolve_cause","token":original["id"],"decision":"keep"}))
        .is_err());
    desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":"withdraw"}))?;
    let mut v = Vault::open(&desk.root)?;
    v.rebuild()?;
    assert_eq!(
        v.organizer_graph()?
            .iter()
            .filter(|n| n.id.contains("-org-"))
            .count(),
        2
    );
    Ok(())
}

#[test]
fn incomplete_dates_can_reserve_but_cannot_attest_or_conflate_two_known_dates() -> Result<()> {
    let day = |s: &str, date: usize| {
        if date == 0 {
            s.to_owned()
        } else {
            s.replace("125：", &format!("125：2026年6月{date}日："))
        }
    };
    for (first, copy) in [(0, 1), (1, 0), (1, 2)] {
        let (desk, cause, effect) = proposed_relation(
            &day(PRESSURE, first),
            &day(OBSERVATION, first),
            false,
            "none",
        )?;
        let row = propose_statement(&desk, &cause, &effect, &day(STATEMENT, first))?;
        desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":"withdraw"}))?;
        let mut v = Vault::open(&desk.root)?;
        if copy == 0 {
            // Neither current passage can supply the missing date. The
            // signed decision must survive replacing both checkpoints.
            refresh_point(&desk, "pressure.md", PRESSURE, point(&cause, CAUSE))?;
            refresh_point(&desk, "stop.md", STATEMENT, point(&effect, EFFECT))?;
            v.rebuild()?;
        }
        let text = day(STATEMENT, copy);
        v.create_source_document("sources/report.md", &text)?;
        let src = "sources/report.md#L1";
        let independent = first != 0 && copy != 0;
        let result = keystave_core::mcp::dispatch_tool_call(
            &mut v,
            "keystave_upsert",
            json!({"case_id":"manual","nodes":[
           {"id":"manual-a","content":CAUSE,"kind":"fact","sources":[src]},
           {"id":"manual-b","content":EFFECT,"kind":"fact","sources":[src],"causes":["manual-a"]}]}),
        );
        assert_eq!(result.is_ok(), independent, "{first} {copy} {result:?}");
        let job = select(&desk, "copy.md", &text)?;
        desk.send(json!({"action":"apply","token":job["token"],"proposal":{"nodes":chain(&[CAUSE,EFFECT])}}))?;
        v.rebuild()?;
        let live: usize = v.db().connection().query_row(
            "SELECT count(*) FROM edges WHERE relation='CAUSES'
             AND source_id IN (SELECT id FROM cause_points)",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(live, usize::from(independent));
    }
    Ok(())
}

#[test]
fn an_upgraded_duplicate_keeps_its_dispute_through_reextraction() -> Result<()> {
    let (desk, cause, effect) = proposed_relation(PRESSURE, OBSERVATION, false, "none")?;
    let text = format!("{OBSERVATION}\n{STATEMENT}");
    propose_statement(&desk, &cause, &effect, &text)?;
    let duplicate = indexed_result(&desk, &cause, OBSERVATION, "none")?;
    // Combine two independently checked nominations, as before deduplication.
    let first = desk
        .bridge
        .with_controller(|wb| open(wb, None)?.test_merge_reviews(None))?;
    let job = select(&desk, "indexed.md", &text)?;
    desk.send(json!({"action":"apply","token":job["token"],"proposal":{
        "nodes":[point(&duplicate,"保护 停机")],
        "corrections":[{"from":duplicate,"target":cause,"decision":"confirm",
            "line_start":2,"line_end":2,"summary":"确认关系"}]
    }}))?;
    desk.bridge
        .with_controller(|wb| open(wb, None)?.test_merge_reviews(Some(first)))?;
    let rows = || -> Result<Value> {
        Ok(desk.send(json!({"action":"status"}))?["result"]["review"].take())
    };
    let prior = rows()?;
    assert_eq!(prior.as_array().unwrap().len(), 1);
    let contested = format!("{text}\n甲厂事故 125：水压下降与保护停机无关。");
    for value in [&contested, &text] {
        refresh_point(&desk, "indexed.md", value, point(&duplicate, "保护 停机"))?;
        desk.bridge
            .dispatch_current("rebuild_active_vault_index", json!({}))?;
        let current = rows()?;
        assert_eq!(current.as_array().unwrap().len(), 1);
        // Only indexed.md is in the last manual selection. Its disputed
        // group must still be reachable when stop.md represents the row.
        desk.send(json!({"action":"pause"}))?;
        assert_eq!(rows()?, current);
        let row = &current[0];
        let detail = passages(&desk, row)?;
        assert_eq!(detail["complete"], value == &text);
        if value == &contested {
            assert_eq!(detail["changes"], json!(["sources/Inbox/indexed.md#L3"]));
            for token in [&prior[0]["id"], &row["id"]] {
                assert!(desk.send(json!({"action":"resolve_cause","token":token,"decision":"keep","confirmed":true})).is_err());
            }
        } else {
            assert_ne!(prior[0]["id"], row["id"]);
            desk.send(json!({"action":"resolve_cause","token":row["id"],"decision":"keep"}))?;
            // After acceptance either report can still challenge this step.
            let (file, id, label) = if row["effect"]["id"] == effect {
                ("indexed.md", &duplicate, "保护 停机")
            } else {
                ("stop.md", &effect, EFFECT)
            };
            refresh_point(&desk, file, &contested, point(id, label))?;
            for rebuild in [false, true] {
                if rebuild {
                    desk.bridge
                        .dispatch_current("rebuild_active_vault_index", json!({}))?;
                }
                let held = rows()?;
                assert_eq!(held.as_array().unwrap().len(), 1);
                assert_eq!(
                    passages(&desk, &held[0])?["changes"],
                    json!([format!("sources/Inbox/{file}#L3")])
                );
            }
        }
    }
    Ok(())
}
