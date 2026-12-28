fn main() {
    // A missing seed still permits a first-run download. No build-time network.
    let seed = "../model-catalog/models.json.gz";
    println!("cargo:rerun-if-changed={seed}");
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    let bytes = match std::fs::read(seed) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(e) => panic!("reading model catalog: {e}"),
    };
    std::fs::write(out.join("models.json.gz"), bytes).expect("stage model catalog");

    // Declaring the app commands turns on ACL checks for them: a window may only invoke the
    // `allow-*` permissions its capability in `capabilities/` grants.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "dispatch_ipc",
            "ack_window_release",
            "snapshot_revisions",
            "pick_project_directory",
            "embedding_model",
            "reveal_in_file_manager",
            "list_open_targets",
            "open_project_with_target",
            "byok_proxy_stream",
            "byok_proxy_cancel",
            "agent_session_list",
            "agent_session_load",
            "agent_session_save",
            "agent_session_delete",
            "plugin_state_load",
            "plugin_state_save",
            "plugin_state_merge_source_index_consent",
            "byok_list_models",
            "byok_test_connection",
            "byok_catalog_models",
            "byok_effort_catalog",
            "probe_agent_environment",
            "app_update_check",
            "app_update_install",
            "app_restart",
            "set_app_zoom",
        ]),
    ))
    .expect("failed to run tauri-build");
}
