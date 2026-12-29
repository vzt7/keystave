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
    let desk = Desktop::new();
    fs::create_dir_all(desk.root.join("Inbox"))?;
    desk.bridge
        .dispatch_current("configure_byok_provider", provider())?;
    desk.send(json!({"action":"configure","folder":"Inbox","enabled":true,"retrieval":"off"}))?;
    let first = select(&desk, "pressure.md", "水压下降。")?;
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
    desk.send(
        json!({"action":"apply","token":link["token"],"proposal":{"decisions":[
            {"from":effect,"target":cause,"relation":"causes"}
        ]}}),
    )?;
    Ok((desk, cause.to_owned(), effect.to_owned()))
}

#[test]
fn a_held_proposal_can_be_decided_without_another_model_batch() -> Result<()> {
    for decision in ["withdraw", "keep"] {
        let (desk, cause, effect) = proposed("水压下降与保护停机无关。")?;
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
        let verdict = json!({"action":"resolve_cause","token":r["id"],"decision":decision});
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
        let edit = select(&desk, changed, UPDATE)?;
        let id = point_id(&edit, label);
        let result = desk.send(json!({"action":"apply","token":edit["token"],"proposal":{
            "nodes":[point(id, label)],"review":"另查日期",
            "corrections":[{"from":effect,"target":cause,"decision":"uncertain",
                "line_start":1,"line_end":1,"summary":"两者关系待复查"}]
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
        assert!(evidence.contains(&format!("sources/Inbox/{changed}#L1")));
        assert!(evidence.contains("两者关系待复查"));
        assert!(!evidence.contains(UPDATE));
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

        let verdict = json!({"action":"resolve_cause","token":token,"decision":decision});
        let source = desk.root.join("Inbox").join(changed);
        fs::write(&source, "另一版原文。")?;
        assert!(desk.send(verdict.clone()).is_err());
        assert_eq!(fs::read_to_string(&graph)?, before);
        fs::write(&source, UPDATE)?;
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
        let edit = select(&desk, "stop.md", UPDATE)?;
        let applied = desk.send(json!({"action":"apply","token":edit["token"],"proposal":{
            "nodes":[point(&effect, EFFECT)],
            "corrections":[{"from":effect,"target":cause,"decision":"uncertain",
                "line_start":1,"line_end":1,"summary":"两者关系待复查"}]
        }}))?;
        let closed = &applied["result"]["review"][0]["id"];
        assert!(closed.is_string());
        desk.send(json!({"action":"resolve_cause","token":closed,"decision":decision}))?;
        // This writer has no access to the desktop queue or its undo handler.
        let mut other = Vault::open(&desk.root)?;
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
