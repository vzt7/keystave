//! The HUD copies the external-agent rules from the snapshot, so the text has one source
//! (`keystave_core::agent_rules`) and names the project agents can reach.

use keystave_core::agent_rules::{render_agent_rules, RulesFormat};
use keystave_core::Vault;
use keystave_renderer::WorkbenchController;
use tempfile::TempDir;

#[test]
fn system_tray_carries_the_rules_for_the_project_agents_reach() {
    let tmp = TempDir::new().expect("tempdir");
    let vault = Vault::init(tmp.path()).expect("init vault");
    let mut wb = WorkbenchController::new(vault, 640, 360).expect("init workbench");

    let snap = wb.snapshot_state().expect("snapshot");
    assert_eq!(
        snap.system_tray.mcp_agent_rules,
        render_agent_rules(&snap.active_project_id, RulesFormat::Markdown)
    );

    let pinned = wb
        .set_mcp_project_scope(&snap.active_project_id)
        .expect("pin scope");
    assert!(pinned
        .system_tray
        .mcp_agent_rules
        .contains(&format!("`{}`", snap.active_project_id)));
}
