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
    let ws = TempDir::new().expect("tempdir");
    let ks_home = ws.path().join("ks-home");
    let mut wb =
        WorkbenchController::new_with_home(ks_home, None, 640, 360).expect("empty workbench");
    let bogus_dir = ws.path().join("p-bogus");
    let err = wb
        .open_or_init_project_directory(&bogus_dir, Some("Bogus"), Some("root_cause"), None, false)
        .expect_err("unknown mode refused");
    assert!(err.to_string().contains("unknown domain mode"), "{err}");
    assert!(!bogus_dir.exists());

    let ok_dir = ws.path().join("p-ok");
    wb.open_or_init_project_directory(&ok_dir, Some("Fine"), Some("venture_decision"), None, false)
        .expect("built-in mode");
}
