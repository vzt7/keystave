use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use keystave_core::{
    read_registered_projects_in_home, register_project_in_home, update_active_project_id_in_home,
    write_registered_projects_in_home, Vault,
};
use tempfile::TempDir;

fn cli(base: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_keystave"));
    command
        .current_dir(base)
        .env("KEYSTAVE_HOME", base.join("profile"))
        .env_remove("KEYSTAVE_VAULT");
    command
}

fn note(base: &Path, name: &str) -> PathBuf {
    let root = base.join(name);
    let mut v = Vault::init_bare(&root).unwrap();
    v.create_source_document("sources/note.md", name).unwrap();
    let home = base.join("profile");
    let row = register_project_in_home(&home, &root).unwrap();
    update_active_project_id_in_home(&home, &row.project_id).unwrap();
    root
}

#[test]
fn undo_does_not_guess_a_replacement_project() {
    for variant in [
        "missing",
        "replaced",
        "no-active",
        "bad-entry",
        "env",
        "explicit",
        "empty",
    ] {
        let temp = TempDir::new().unwrap();
        let base = temp.path();
        let b = note(base, "demo-vault");
        let a = note(base, "A");
        let mut command = cli(base);
        command.arg("undo");
        let mut original = a.clone();
        match variant {
            "missing" | "replaced" => {
                original = base.join("moved");
                fs::rename(&a, &original).unwrap();
                if variant == "replaced" {
                    Vault::init_bare(&a)
                        .unwrap()
                        .create_source_document("sources/other.md", "other")
                        .unwrap();
                }
            }
            "no-active" => {
                fs::remove_file(base.join("profile/tray-config.json")).unwrap();
            }
            "bad-entry" => {
                let path = base.join("profile/projects.json");
                let mut registry: serde_json::Value =
                    serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
                registry
                    .as_array_mut()
                    .unwrap()
                    .push(serde_json::json!({"name": "broken"}));
                fs::write(path, registry.to_string()).unwrap();
            }
            "env" => {
                command.env("KEYSTAVE_VAULT", base.join("missing"));
            }
            "explicit" => {
                command.arg("--vault").arg(base.join("missing"));
            }
            "empty" => {
                command.arg("--vault").arg("");
            }
            _ => unreachable!(),
        }
        let output = command.output().unwrap();
        assert!(!output.status.success(), "{variant}");
        assert!(
            original.join("note.md").is_file() && b.join("note.md").is_file(),
            "{variant}"
        );
        if variant == "replaced" {
            assert!(a.join("other.md").is_file());
        }
    }
}

#[test]
fn an_offline_enclosing_project_stops_implicit_undo() {
    let temp = TempDir::new().unwrap();
    let base = temp.path();
    let b = note(base, "beta");
    let a = note(base, "alpha");
    let nested = b.join("Inbox");
    fs::create_dir(&nested).unwrap();
    fs::rename(b.join(".keystave"), base.join("offline")).unwrap();
    let check = |dir: &Path| {
        let result = cli(base).current_dir(dir).arg("undo").output().unwrap();
        assert!(!result.status.success());
        assert!(a.join("note.md").exists() && b.join("note.md").exists());
    };
    check(&nested);
    #[cfg(unix)]
    {
        let other = base.join("unregistered");
        fs::create_dir(&other).unwrap();
        std::os::unix::fs::symlink(base.join("missing"), other.join(".keystave")).unwrap();
        check(&other);
    }
}

#[test]
fn an_offline_project_registered_under_an_alias_stops_implicit_undo() {
    let temp = TempDir::new().unwrap();
    let base = temp.path();
    let offline = note(base, "beta");
    let active = note(base, "alpha");
    let inbox = offline.join("Inbox");
    fs::create_dir(&inbox).unwrap();
    let home = base.join("profile");
    let mut entries = read_registered_projects_in_home(&home);
    let root = fs::canonicalize(&offline).unwrap();
    let row = entries
        .iter_mut()
        .find(|row| Path::new(&row.path) == root)
        .unwrap();
    // Make the spelling differ even on platforms without Windows verbatim paths.
    let alias = inbox.join("..");
    assert_eq!(fs::canonicalize(&alias).unwrap(), root);
    row.path = alias.to_str().unwrap().into();
    write_registered_projects_in_home(&home, &entries).unwrap();
    fs::rename(offline.join(".keystave"), base.join("offline")).unwrap();

    let result = cli(base).current_dir(inbox).arg("undo").output().unwrap();
    assert!(!result.status.success());
    assert_eq!(fs::read_to_string(active.join("note.md")).unwrap(), "alpha");
    assert_eq!(fs::read_to_string(offline.join("note.md")).unwrap(), "beta");
}

#[test]
fn explicit_env_nearest_and_active_have_unambiguous_priority() {
    for variant in ["active", "nested", "root", "env", "explicit"] {
        let temp = TempDir::new().unwrap();
        let base = temp.path();
        let b = note(base, "B");
        let a = note(base, "A");
        let mut command = cli(base);
        command.arg("undo");
        let inbox = b.join("Inbox/deep");
        fs::create_dir_all(&inbox).unwrap();
        let expect_a = match variant {
            "root" => {
                command.current_dir(&b);
                false
            }
            "nested" => {
                command.current_dir(inbox);
                false
            }
            "env" => {
                command.current_dir(inbox).env("KEYSTAVE_VAULT", &a);
                true
            }
            "explicit" => {
                command
                    .current_dir(&a)
                    .env("KEYSTAVE_VAULT", &a)
                    .arg("--vault")
                    .arg(&b);
                false
            }
            _ => true,
        };
        let output = command.output().unwrap();
        assert!(
            output.status.success(),
            "{variant}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(a.join("note.md").exists(), !expect_a, "{variant}");
        assert_eq!(b.join("note.md").exists(), expect_a, "{variant}");
    }
}

#[test]
fn simultaneous_cli_registrations_keep_all_projects() {
    let temp = TempDir::new().unwrap();
    let base = temp.path();
    let home = base.join("profile");
    let children: Vec<_> = (0..12)
        .map(|i| {
            cli(base)
                .arg("init")
                .arg(base.join(format!("p{i}")))
                .stdout(Stdio::null())
                .spawn()
                .unwrap()
        })
        .collect();
    for mut child in children {
        assert!(child.wait().unwrap().success());
    }
    let entries = read_registered_projects_in_home(&home);
    assert_eq!(entries.len(), 12);
    let (_, active, _, _) = keystave_core::read_mcp_tray_config_in_home(&home);
    assert!(entries
        .iter()
        .any(|e| Some(&e.project_id) == active.as_ref()));
}

#[test]
fn malformed_registry_never_gets_republished_and_legacy_extensions_survive() {
    let temp = TempDir::new().unwrap();
    let base = temp.path();
    let home = base.join("profile");
    let a = note(base, "A");
    let file = home.join("projects.json");
    let mut rows: serde_json::Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    let id = rows[0]["project_id"].as_str().unwrap().to_owned();
    rows[0]["extension"] = serde_json::json!([1, 2, 3]);
    let legacy = serde_json::json!({"projects":rows, "other":42});
    let broken = serde_json::json!([rows[0], {"name":"missing path"}]);
    for input in [
        "invalid".into(),
        broken.to_string(),
        serde_json::json!({"projects":broken}).to_string(),
    ] {
        fs::write(&file, &input).unwrap();
        if input != "invalid" {
            assert_eq!(read_registered_projects_in_home(&home).len(), 1);
        }
        assert!(register_project_in_home(&home, &a).is_err());
        assert!(keystave_core::remove_project_from_home(&home, &id).is_err());
        assert!(keystave_core::relocate_project_in_home(&home, &id, &a).is_err());
        let out = cli(base).arg("init").arg(base.join("B")).output().unwrap();
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains("projects.json"));
        assert_eq!(fs::read_to_string(&file).unwrap(), input);
    }
    fs::write(&file, legacy.to_string()).unwrap();
    register_project_in_home(&home, &a).unwrap();
    let result: serde_json::Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert_eq!(result, legacy);
}

#[test]
fn stdio_uses_nearest_project_and_never_falls_through_an_offline_active_project() {
    use std::io::Write;
    let temp = TempDir::new().unwrap();
    let base = temp.path();
    let b = note(base, "B");
    let a = note(base, "A");
    let inbox = b.join("Inbox");
    fs::create_dir_all(&inbox).unwrap();
    let query = |dir: &Path| {
        let mut child = cli(base)
            .current_dir(dir)
            .arg("mcp")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let request = serde_json::json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"keystave_overview","arguments":{}}});
        writeln!(child.stdin.take().unwrap(), "{request}").unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success());
        let response: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        response["result"].clone()
    };
    assert_eq!(
        query(base)["structuredContent"]["active_project_id"],
        keystave_core::resolve_vault_project_id_from_root(&a)
    );
    assert_eq!(
        query(&inbox)["structuredContent"]["active_project_id"],
        keystave_core::resolve_vault_project_id_from_root(&b)
    );
    fs::rename(b, base.join("moved")).unwrap();
    assert_eq!(query(base)["isError"], true);
}

#[test]
fn failed_stdio_startup_leaves_the_selection_and_legacy_id_unchanged() {
    let temp = TempDir::new().unwrap();
    let base = temp.path();
    let root = note(base, "A");
    let id = keystave_core::resolve_vault_project_id_from_root(&root);
    note(base, "B");
    let tray = base.join("profile/tray-config.json");
    let before = fs::read(&tray).unwrap();
    let metadata = root.join(".keystave/project.json");
    let bad = root.join(".keystave/cases/bad.md");
    fs::write(&bad, [0xff]).unwrap();
    let start = || {
        cli(base)
            .args(["mcp", "--vault"])
            .arg(&root)
            .output()
            .unwrap()
    };
    assert!(!start().status.success());
    assert_eq!(fs::read(&tray).unwrap(), before);
    fs::remove_file(&metadata).unwrap();
    assert!(!start().status.success());
    assert!(!metadata.exists());
    assert_eq!(fs::read(&tray).unwrap(), before);
    fs::remove_file(&bad).unwrap();
    assert!(start().status.success());
    assert_eq!(keystave_core::resolve_vault_project_id_from_root(&root), id);
    assert_eq!(
        keystave_core::read_mcp_tray_config_in_home(&base.join("profile")).1,
        Some(id)
    );
}

#[test]
fn stdio_never_recreates_a_registered_path_or_repairs_an_implicit_selection() {
    let temp = TempDir::new().unwrap();
    let base = temp.path();
    let root = note(base, "A");
    let registry = base.join("profile/projects.json");
    let before = fs::read(&registry).unwrap();
    let moved = base.join("offline");
    fs::rename(&root, &moved).unwrap();
    let explicit = || {
        cli(base)
            .args(["mcp", "--vault"])
            .arg(&root)
            .output()
            .unwrap()
    };
    assert!(!explicit().status.success());
    assert!(!root.exists());
    fs::rename(&moved, &root).unwrap();

    let metadata = root.join(".keystave/project.json");
    fs::remove_file(&metadata).unwrap();
    for env in [false, true] {
        let mut command = cli(base);
        if env {
            command.env("KEYSTAVE_VAULT", &root);
        } else {
            command.current_dir(&root);
        }
        assert!(!command.arg("mcp").output().unwrap().status.success());
        assert!(!metadata.exists());
    }
    fs::write(&metadata, r#"{"project_id":"different"}"#).unwrap();
    assert!(!explicit().status.success());
    assert_eq!(fs::read(&registry).unwrap(), before);

    // Explicitly reopening an old project keeps the name stored in the registry.
    fs::remove_file(&metadata).unwrap();
    let mut rows: serde_json::Value = serde_json::from_slice(&before).unwrap();
    rows[0]["name"] = "Archived notes".into();
    fs::write(&registry, rows.to_string()).unwrap();
    assert!(explicit().status.success());
    let repaired: serde_json::Value = serde_json::from_slice(&fs::read(metadata).unwrap()).unwrap();
    assert_eq!(repaired["project_id"], rows[0]["project_id"]);
    assert_eq!(repaired["name"], rows[0]["name"]);
}

#[test]
fn a_running_mcp_must_not_undo_another_project_when_its_target_disappears() {
    use keystave_core::{mcp, resolve_vault_project_id_from_root, write_mcp_tray_config_in_home};
    use serde_json::json;
    let temp = TempDir::new().unwrap();
    let base = temp.path();
    let home = base.join("profile");
    let b = note(base, "B");
    let mut mounted = Vault::open(&b).unwrap();
    let a = note(base, "A");
    let id = resolve_vault_project_id_from_root(&a);
    let moved = base.join("moved");
    fs::rename(&a, &moved).unwrap();
    for replaced in [false, true] {
        if replaced {
            Vault::init_bare(&a)
                .unwrap()
                .create_source_document("sources/other.md", "other")
                .unwrap();
        }
        for scope in ["all", &id] {
            write_mcp_tray_config_in_home(&home, scope, Some(&id), "none", false).unwrap();
            for args in [
                json!({}),
                json!({"project_id": id}),
                json!({"project_id":"all"}),
            ] {
                let result = mcp::dispatch_tool_call_with_semantic_home(
                    &mut mounted,
                    "keystave_undo",
                    args.clone(),
                    "mcp",
                    Some(&home),
                );
                assert!(result.is_err(), "{replaced} {scope} {args}: {result:?}");
            }
        }
        assert!(b.join("note.md").exists());
        assert!(moved.join("note.md").exists());
        if replaced {
            assert!(a.join("other.md").exists());
        }
    }
}

#[test]
fn reregistering_a_replaced_project_cannot_claim_another_registered_identity() {
    let temp = TempDir::new().unwrap();
    let home = temp.path().join("profile");
    let a = note(temp.path(), "alpha");
    let b = note(temp.path(), "beta");
    let original = fs::read(home.join("projects.json")).unwrap();
    let replacement = fs::read(a.join(".keystave/project.json")).unwrap();
    let meta = b.join(".keystave/project.json");
    fs::write(&meta, &replacement).unwrap();
    assert!(register_project_in_home(&home, &b).is_err());
    assert_eq!(fs::read(home.join("projects.json")).unwrap(), original);
    assert_eq!(fs::read(meta).unwrap(), replacement);
    assert!(keystave_core::projects::resolve_registered_active_project(&home).is_none());
}

#[test]
fn explicit_registration_repairs_legacy_identity_but_never_overwrites_bad_metadata() {
    let temp = TempDir::new().unwrap();
    let base = temp.path();
    let home = base.join("profile");
    let root = note(base, "legacy");
    let id = keystave_core::resolve_vault_project_id_from_root(&root);
    let meta = root.join(".keystave/project.json");
    for raw in [None, Some(r#"{"name":"legacy","extension":12}"#), Some("{")] {
        if let Some(data) = raw {
            fs::write(&meta, data).unwrap();
        } else {
            fs::remove_file(&meta).unwrap();
        }
        assert!(keystave_core::projects::resolve_registered_active_project(&home).is_none());
        let result = register_project_in_home(&home, &root);
        if raw == Some("{") {
            assert!(result.is_err());
            assert_eq!(fs::read_to_string(&meta).unwrap(), "{");
        } else {
            assert_eq!(result.unwrap().project_id, id);
            assert_eq!(
                keystave_core::projects::resolve_registered_active_project(&home).unwrap(),
                root.canonicalize().unwrap()
            );
            if raw.is_some() {
                let value: serde_json::Value =
                    serde_json::from_slice(&fs::read(&meta).unwrap()).unwrap();
                assert_eq!(value["extension"], 12);
            }
        }
    }
}
