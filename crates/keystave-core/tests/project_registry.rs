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
