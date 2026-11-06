//! The workbench refuses a domain mode it cannot load instead of storing a different one.

use std::fs;

use keystave_core::Vault;
use keystave_renderer::WorkbenchController;
use tempfile::TempDir;

fn workbench() -> (TempDir, WorkbenchController) {
    let tmp = TempDir::new().expect("tempdir");
    let vault = Vault::init(tmp.path()).expect("init vault");
    let wb = WorkbenchController::new(vault, 640, 360).expect("init workbench");
    (tmp, wb)
}

fn project_mode(tmp: &TempDir) -> Option<String> {
    let raw = fs::read_to_string(tmp.path().join(".keystave/project.json")).ok()?;
    let meta: serde_json::Value = serde_json::from_str(&raw).ok()?;
    meta["mode"].as_str().map(str::to_string)
}

#[test]
fn switching_to_an_unknown_mode_is_refused() {
    let (tmp, mut wb) = workbench();
    wb.set_active_project_mode("research_inquiry")
        .expect("built-in mode");
    assert_eq!(project_mode(&tmp).as_deref(), Some("research_inquiry"));

    for bogus in ["root_cause", "nonsense", ""] {
        let err = wb
            .set_active_project_mode(bogus)
            .expect_err("unknown mode refused");
        assert!(err.to_string().contains("unknown domain mode"), "{err}");
    }
    assert_eq!(
        project_mode(&tmp).as_deref(),
        Some("research_inquiry"),
        "a refused switch keeps the stored mode"
    );
}

#[test]
fn creating_a_project_with_an_unknown_mode_is_refused() {
    let (tmp, mut wb) = workbench();
    let err = wb
        .create_project("p-bogus", "Bogus", "root_cause", "")
        .expect_err("unknown mode refused");
    assert!(err.to_string().contains("unknown domain mode"), "{err}");
    assert!(!tmp.path().join(".keystave/projects/p-bogus").exists());

    wb.create_project("p-ok", "Fine", "venture_decision", "")
        .expect("built-in mode");
}
