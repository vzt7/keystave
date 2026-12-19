use std::fs;

use keystave_core::Vault;
use keystave_renderer::WorkbenchController;
use tempfile::TempDir;

#[test]
fn rebuild_error_keeps_current_scene_and_revisions() {
    let dir = TempDir::new().unwrap();
    let vault = Vault::init(dir.path()).unwrap();
    let mut wb = WorkbenchController::new(vault, 640, 360).unwrap();
    let revisions = wb.revisions();
    let hash = wb.vault.as_ref().unwrap().snapshot_hash().unwrap();
    fs::write(dir.path().join(".keystave/cases/broken.md"), [0xff]).unwrap();
    assert!(wb.rebuild_active_vault_index().is_err());
    assert_eq!(wb.revisions(), revisions);
    assert_eq!(wb.vault.as_ref().unwrap().snapshot_hash().unwrap(), hash);
}
