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

#[test]
fn resolve_cause_requires_a_current_pair_and_an_explicit_verdict() -> Result<()> {
    for (decision, changed, label) in [
        ("keep", "stop.md", EFFECT),
        ("withdraw", "pressure.md", CAUSE),
    ] {
        let desk = Desktop::new();
        fs::create_dir_all(desk.root.join("Inbox"))?;
        desk.bridge
            .dispatch_current("configure_byok_provider", provider())?;
        desk.send(json!({"action":"configure","folder":"Inbox","enabled":true,"retrieval":"off"}))?;
        let first = select(&desk, "pressure.md", "水压下降。")?;
        desk.send(json!({"action":"apply","token":first["token"],"proposal":{"nodes":[point("a", CAUSE)]}}))?;
        let second = select(&desk, "stop.md", "水压下降导致保护停机。")?;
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
    }
    Ok(())
}
