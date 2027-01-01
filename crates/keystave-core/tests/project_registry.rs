//! Project identity, host preferences and legacy paths must agree for all clients.
use std::fs;

use keystave_core::{is_initialized_vault_dir, mcp, projects, Vault};
use serde_json::{json, Value};
use tempfile::tempdir;

#[test]
fn a_global_mode_library_is_not_a_project_or_a_relocation_target() {
    let tmp = tempdir().unwrap();
    let home = tmp.path().join(".keystave");
    fs::create_dir_all(home.join("modes")).unwrap();
    fs::write(home.join("modes/review.yml"), "schema: 1\nid: review\n").unwrap();
    let user_project = tmp.path().join("notes");
    Vault::init_bare(&user_project).unwrap();
    let registered = mcp::register_project_in_home(&home, &user_project).unwrap();

    assert!(!is_initialized_vault_dir(tmp.path()));
    let before = fs::read(home.join("projects.json")).unwrap();
    assert!(projects::register_project_in_home(&home, tmp.path()).is_err());
    assert!(projects::relocate_project_in_home(&home, &registered.project_id, tmp.path()).is_err());
    assert_eq!(fs::read(home.join("projects.json")).unwrap(), before);
    assert!(!home.join("project.json").exists());
    assert!(!home.join("graph.sqlite").exists());
}

#[test]
fn an_empty_case_directory_or_an_existing_index_still_identifies_a_project() {
    let tmp = tempdir().unwrap();
    for marker in ["project.json", "graph.sqlite", "cases"] {
        let root = tmp.path().join(marker);
        let ks = root.join(".keystave");
        fs::create_dir_all(&ks).unwrap();
        if marker == "cases" {
            fs::create_dir(ks.join(marker)).unwrap();
        } else {
            fs::write(ks.join(marker), "{}").unwrap();
        }
        assert!(is_initialized_vault_dir(&root), "missing marker {marker}");
    }
}

#[test]
fn copied_project_ids_are_disambiguated_across_clients_without_losing_metadata() {
    let tmp = tempdir().unwrap();
    let home = tmp.path().join("host");
    let first = tmp.path().join("first");
    let second = tmp.path().join("second");
    for root in [&first, &second] {
        Vault::init_bare(root).unwrap();
        let extra = json!({"project_id":"report","name":"Report","mode":"decision_os",
            "extension":{"configured":true},"keystave":{"format":1,"extra":"keep"}});
        fs::write(root.join(".keystave/project.json"), extra.to_string()).unwrap();
    }
    let a = mcp::register_project_in_home(&home, &first).unwrap();
    let b = projects::register_project_in_home(&home, &second).unwrap();
    assert_eq!(a.project_id, "report");
    assert_eq!(b.project_id, "report-2");
    let refreshed = mcp::register_project_in_home(&home, &second.join(".")).unwrap();
    assert_eq!(refreshed, b);
    let stored: Value =
        serde_json::from_slice(&fs::read(second.join(".keystave/project.json")).unwrap()).unwrap();
    assert_eq!(stored["project_id"], b.project_id);
    assert_eq!(stored["extension"]["configured"], true);
    assert_eq!(stored["keystave"]["extra"], "keep");
    let entries = keystave_core::list_projects_in_home(&home, Some(&first));
    assert_eq!(entries, [a, b]);
    assert_eq!(
        mcp::resolve_project_root_in_home(&home, "report-2", Some(&first)),
        Some(fs::canonicalize(&second).unwrap())
    );
}

#[test]
fn a_moved_project_keeps_its_id_and_does_not_claim_the_new_occupant() {
    let tmp = tempdir().unwrap();
    let home = tmp.path().join("host");
    let old = tmp.path().join("old");
    let moved = tmp.path().join("moved");
    Vault::init_bare(&old).unwrap();
    let id = projects::register_project_in_home(&home, &old)
        .unwrap()
        .project_id;
    let registry = home.join("projects.json");
    let before = fs::read(&registry).unwrap();
    fs::rename(&old, &moved).unwrap();
    let metadata = moved.join(".keystave/project.json");
    let original = fs::read(&metadata).unwrap();
    assert!(projects::register_project_in_home(&home, &moved).is_err());
    assert_eq!(fs::read(&metadata).unwrap(), original);

    // The old directory is occupied by an unrelated project now.
    Vault::init_bare(&old).unwrap();
    let other = old.join(".keystave/project.json");
    let occupant = fs::read(&other).unwrap();
    assert!(projects::list_projects_in_home(&home, None)[0].path_missing);
    assert!(projects::register_project_in_home(&home, &old).is_err());
    assert!(projects::relocate_project_in_home(&home, &id, &old).is_err());
    assert!(projects::register_project_in_home(&home, &moved).is_err());
    assert_eq!(fs::read(&registry).unwrap(), before);
    assert_eq!(fs::read(&other).unwrap(), occupant);
    assert_eq!(fs::read(&metadata).unwrap(), original);

    let restored = projects::relocate_project_in_home(&home, &id, &moved).unwrap();
    assert_eq!(restored.project_id, id);
    assert_eq!(projects::list_projects_in_home(&home, None), [restored]);
    assert_eq!(fs::read(metadata).unwrap(), original);
    assert_eq!(fs::read(other).unwrap(), occupant);
    let next = projects::register_project_in_home(&home, &old).unwrap();
    assert_ne!(next.project_id, id);
}

#[test]
fn manual_relocation_recovers_legacy_metadata_but_rejects_an_unrelated_id() {
    let tmp = tempdir().unwrap();
    let home = tmp.path().join("host");
    let old = tmp.path().join("original");
    let moved = tmp.path().join("moved");
    Vault::init_bare(&old).unwrap();
    let id = projects::register_project_in_home(&home, &old)
        .unwrap()
        .project_id;
    fs::rename(&old, &moved).unwrap();
    let file = moved.join(".keystave/project.json");
    let registry = home.join("projects.json");
    let before = fs::read(&registry).unwrap();
    for invalid in [
        r#"{"project_id":"other"}"#,
        r#"{"project_id":false}"#,
        r#"{"keystave":{"format":99}}"#,
        "{",
    ] {
        fs::write(&file, invalid).unwrap();
        assert!(projects::relocate_project_in_home(&home, &id, &moved).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), invalid);
        assert_eq!(fs::read(&registry).unwrap(), before);
    }
    fs::write(&file, r#"{"extension":7}"#).unwrap();
    let broken = moved.join(".keystave/cases/broken.md");
    fs::write(&broken, [0xff]).unwrap();
    assert!(projects::relocate_project_in_home(&home, &id, &moved).is_err());
    assert_eq!(fs::read(&registry).unwrap(), before);
    assert_eq!(fs::read_to_string(&file).unwrap(), r#"{"extension":7}"#);
    fs::remove_file(broken).unwrap();
    let restored = projects::relocate_project_in_home(&home, &id, &moved).unwrap();
    let metadata: Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
    assert_eq!(restored.project_id, id);
    assert_eq!(metadata["project_id"], id);
    assert_eq!(metadata["name"], "original");
    assert_eq!(metadata["extension"], 7);
}

#[test]
fn malformed_or_future_metadata_is_never_overwritten() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join(".keystave/project.json");
    let vault = Vault::init_bare(tmp.path()).unwrap();
    let future = json!({"keystave": {"format": keystave_core::PROJECT_FORMAT + 1}}).to_string();
    for raw in ["{", future.as_str()] {
        fs::write(&path, raw).unwrap();
        assert!(projects::write_project_meta_preserving_extra(
            vault.root(),
            "test",
            "Test",
            "decision_os",
            ""
        )
        .is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), raw);
    }
}

#[test]
fn removing_the_active_project_skips_missing_and_replaced_projects_and_keeps_tray_preferences() {
    let tmp = tempdir().unwrap();
    let home = tmp.path().join("host");
    let mut ids = Vec::new();
    for name in ["active", "missing", "replaced", "legacy", "available"] {
        let root = tmp.path().join(name);
        Vault::init_bare(&root).unwrap();
        ids.push(
            mcp::register_project_in_home(&home, &root)
                .unwrap()
                .project_id,
        );
    }
    fs::rename(tmp.path().join("missing"), tmp.path().join("moved")).unwrap();
    let replaced = tmp.path().join("replaced/.keystave/project.json");
    fs::write(&replaced, r#"{"project_id":"different"}"#).unwrap();
    let legacy = tmp.path().join("legacy/.keystave/project.json");
    fs::remove_file(&legacy).unwrap();
    keystave_core::write_mcp_tray_config_in_home(&home, &ids[0], Some(&ids[0]), "project", true)
        .unwrap();
    assert!(projects::remove_project_from_home(&home, &ids[0]).unwrap());
    assert_eq!(
        keystave_core::read_mcp_tray_config_in_home(&home),
        (
            "all".to_owned(),
            Some(ids[4].clone()),
            "project".to_owned(),
            true
        )
    );
    assert!(tmp.path().join("active/.keystave/project.json").is_file());
    assert!(!mcp::remove_project_from_home(&home, &ids[0]).unwrap());
    assert!(projects::remove_project_from_home(&home, &ids[4]).unwrap());
    assert!(keystave_core::read_mcp_tray_config_in_home(&home)
        .1
        .is_none());
    assert!(!legacy.exists());
    assert_eq!(
        fs::read_to_string(replaced).unwrap(),
        r#"{"project_id":"different"}"#
    );
}

#[test]
fn tray_updates_merge_across_windows_and_preserve_extension_fields() {
    let root = tempdir().unwrap();
    let home = root.path();
    let path = home.join("tray-config.json");
    fs::write(
        &path,
        r#"{"extension":{"version":3},"tray_icon_status_mode":"future"}"#,
    )
    .unwrap();
    let start = std::sync::Barrier::new(3);
    std::thread::scope(|threads| {
        for field in 0..3 {
            let start = &start;
            threads.spawn(move || {
                start.wait();
                match field {
                    0 => projects::update_active_project_id_in_home(home, "target"),
                    1 => projects::update_tray_settings_in_home(
                        home,
                        Some("pinned"),
                        None,
                        None,
                        None,
                    ),
                    _ => projects::update_tray_settings_in_home(home, None, None, None, Some(true)),
                }
                .unwrap();
            });
        }
    });
    let settings: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(
        settings,
        json!({
            "extension":{"version":3},"tray_icon_status_mode":"future","active_project_id":"target",
            "mcp_project_scope":"pinned","tray_menu_show_status":true
        })
    );
}

#[test]
fn incompatible_tray_settings_cannot_be_overwritten_or_partially_remove_a_project() {
    let tmp = tempdir().unwrap();
    let home = tmp.path().join("home");
    let root = tmp.path().join("notes");
    Vault::init_bare(&root).unwrap();
    let id = projects::register_project_in_home(&home, &root)
        .unwrap()
        .project_id;
    let path = home.join("tray-config.json");
    let registry = home.join("projects.json");
    let rows = fs::read(&registry).unwrap();
    for raw in [
        "{",
        "[]",
        "null",
        r#"{"tray_menu_show_status":2}"#,
        r#"{"active_project_id":{"id":"new"}}"#,
        r#"{"mcp_project_scope":["new"]}"#,
    ] {
        fs::write(&path, raw).unwrap();
        assert!(projects::update_active_project_id_in_home(&home, &id).is_err());
        assert!(
            projects::write_mcp_tray_config_in_home(&home, "all", None, "none", false).is_err()
        );
        assert!(projects::remove_project_from_home(&home, &id).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), raw);
        assert_eq!(fs::read(&registry).unwrap(), rows);
    }
}
