// Generated from ipcContracts.ts by pnpm --filter @keystave/desktop sync:ipc.
ipc_contract! {
    set_viewport_dimension SetViewportDimensionPayload {
        dimension: String,
    } => frame [scene];
    set_camera_orbit SetCameraOrbitPayload {
        yaw: Option<f32>,
        pitch: Option<f32>,
    } => frame [];
    set_scrubber_timestamp SetScrubberTimestampPayload {
        timestamp: Option<String>,
    } => frame [scene];
    highlight_entity_thread HighlightEntityThreadPayload {
        entity_name: Option<String>,
    } => frame [scene];
    set_visual_theme SetVisualThemePayload {
        theme_id: String,
    } => theme [scene, config];
    save_canvas_theme SaveCanvasThemePayload {
        theme: CanvasThemeDraft,
    } => theme [scene, config];
    delete_canvas_theme DeleteCanvasThemePayload {
        theme_id: String,
    } => theme [scene, config];
    rename_canvas_theme RenameCanvasThemePayload {
        theme_id: String,
        new_id: String,
        name: Option<CanvasThemeName>,
    } => theme [scene, config];
    set_active_branch SetActiveBranchPayload {
        branch_id: Option<String>,
        #[serde(alias = "compare_with_main")] show_what_if_overlay: Option<bool>,
    } => frame [scene];
    submit_cmd_k_dump SubmitCmdKDumpPayload {
        expected_project_id: Option<String>,
        expected_branch_id: Option<String>,
        case_id: Option<String>,
        raw_text: String,
    } => capture [scene, files, mutations];
    undo_last_mutation UndoLastMutationPayload {
        mutation_id: Option<String>,
    } => undo [scene, files, mutations];
    clear_mutation_log ClearMutationLogPayload {
        project_id: String,
        project_root: String,
        branch_id: String,
    } => snapshot [mutations];
    open_markdown_file OpenMarkdownFilePayload {
        rel_path: String,
    } => snapshot [files];
    save_markdown_file SaveMarkdownFilePayload {
        project_id: String,
        project_root: String,
        branch_id: String,
        rel_path: String,
        expected_content: String,
        content: String,
    } => snapshot [files, mutations];
    upsert_structured_node UpsertStructuredNodePayload {
        case_id: Option<String>,
        branch_id: Option<String>,
        section_heading: Option<String>,
        create_only: Option<bool>,
        remove_edges: Option<Vec<String>>,
        node: UpsertNodeInput,
    } => nodeWrite [scene, files, mutations];
    delete_structured_node DeleteStructuredNodePayload {
        case_id: String,
        node_id: String,
        branch_id: Option<String>,
    } => snapshot [scene, files, mutations];
    promote_node_to_principle PromoteNodeToPrinciplePayload {
        case_id: String,
        node_id: String,
        principles_file: Option<String>,
    } => snapshot [scene, files, mutations];
    list_mode_library => library [];
    validate_mode_draft ValidateModeDraftPayload {
        yaml: String,
    } => validation [];
    save_mode_to_library SaveModeToLibraryPayload {
        yaml: String,
    } => savedMode [config];
    delete_mode_from_library DeleteModeFromLibraryPayload {
        mode_id: String,
    } => deletedMode [config];
    preview_mode_change PreviewModeChangePayload {
        mode_id: Option<String>,
        yaml: Option<String>,
    } => preview [];
    apply_mode_to_project ApplyModeToProjectPayload {
        mode_id: String,
        yaml: Option<String>,
    } => snapshot [scene, files, mutations, config];
    classify_unclassified_kind ClassifyUnclassifiedKindPayload {
        kind: String,
        target_class: String,
        alias_to_kind: Option<String>,
        label_zh: Option<String>,
        label_en: Option<String>,
    } => snapshot [scene, files, mutations, config];
    create_markdown_file CreateMarkdownFilePayload {
        project_id: String,
        project_root: String,
        branch_id: String,
        case_id: String,
        title: Option<String>,
    } => snapshot [scene, files, mutations];
    switch_project SwitchProjectPayload {
        project_id: String,
    } => snapshot [scene, files, mutations, config, tray];
    inspect_project_directory InspectProjectDirectoryPayload {
        path: String,
    } => inspection [];
    open_or_init_project_directory OpenOrInitProjectDirectoryPayload {
        path: String,
        name: Option<String>,
        mode: Option<String>,
        description: Option<String>,
    } => snapshot [scene, files, mutations, config, tray];
    relocate_project_directory RelocateProjectDirectoryPayload {
        project_id: String,
        new_path: String,
    } => snapshot [scene, files, mutations, config, tray];
    remove_project_from_registry RemoveProjectFromRegistryPayload {
        project_id: String,
    } => snapshot [scene, files, mutations, config, tray];
    distill_principle DistillPrinciplePayload {
        expected_project_id: Option<String>,
        expected_branch_id: Option<String>,
        principle_id: Option<String>,
        title: Option<String>,
        content: String,
        tags: Option<Vec<String>>,
        #[serde(alias = "linked_nodes")] derived_from: Option<Vec<String>>,
    } => principle [scene, files, mutations];
    create_what_if_branch CreateWhatIfBranchPayload {
        expected_project_id: Option<String>,
        expected_branch_id: Option<String>,
        branch_slug: Option<String>,
        case_id: Option<String>,
        pivot_node_id: Option<String>,
        title: Option<String>,
        hypothesis: Option<String>,
        decision_content: Option<String>,
        initial_relation: Option<String>,
    } => branch [scene, files, mutations];
    promote_what_if_branch PromoteWhatIfBranchPayload {
        branch_id: Option<String>,
        branch_slug: Option<String>,
        case_id: Option<String>,
    } => snapshot [scene, files, mutations];
    discard_what_if_branch DiscardWhatIfBranchPayload {
        branch_id: Option<String>,
        branch_slug: Option<String>,
    } => snapshot [scene, files, mutations];
    update_what_if_branch_meta UpdateWhatIfBranchMetaPayload {
        branch_id: Option<String>,
        branch_slug: Option<String>,
        title: Option<String>,
        hypothesis: Option<String>,
    } => snapshot [scene, files, mutations];
    clone_what_if_branch CloneWhatIfBranchPayload {
        source_branch_id: String,
        branch_slug: Option<String>,
        title: Option<String>,
        hypothesis: Option<String>,
    } => snapshot [scene, files, mutations];
    upsert_what_if_node UpsertWhatIfNodePayload {
        branch_id: Option<String>,
        branch_slug: Option<String>,
        case_id: Option<String>,
        node_id: Option<String>,
        #[serde(alias = "node_type")] kind: Option<String>,
        content: Option<String>,
        target_node_id: Option<String>,
        relation: Option<String>,
        previous_target_node_id: Option<String>,
        previous_relation: Option<String>,
        require_existing: Option<bool>,
        maturity: Option<String>,
        event_time: Option<String>,
        entities: Option<Vec<String>>,
        sources: Option<Vec<String>>,
        causes: Option<Vec<String>>,
        supports: Option<Vec<String>>,
        depends_on: Option<Vec<String>>,
        links: Option<Vec<String>>,
        falsifies: Option<Vec<String>>,
        supersedes: Option<Vec<String>>,
    } => nodeWrite [scene, files, mutations];
    delete_what_if_node DeleteWhatIfNodePayload {
        branch_id: Option<String>,
        branch_slug: Option<String>,
        node_id: String,
    } => snapshot [scene, files, mutations];
    revalidate_stale_node RevalidateStaleNodePayload {
        case_id: String,
        #[serde(alias = "target_node_id")] node_id: String,
        branch_id: Option<String>,
        revalidated_at: Option<String>,
    } => snapshot [scene, files, mutations];
    invalidate_node InvalidateNodePayload {
        case_id: String,
        #[serde(alias = "node_id")] target_node_id: String,
        falsified_by_node_id: Option<String>,
        invalidated_at: Option<String>,
        branch_id: Option<String>,
    } => snapshot [scene, files, mutations];
    create_source_file CreateSourceFilePayload {
        project_id: String,
        project_root: String,
        branch_id: String,
        source_id: Option<String>,
        title: Option<String>,
        content: Option<String>,
        linked_case_id: Option<String>,
        parent_dir: Option<String>,
    } => snapshot [files, mutations];
    create_source_directory CreateSourceDirectoryPayload {
        rel_dir: String,
    } => snapshot [files];
    move_source_entry MoveSourceEntryPayload {
        #[serde(alias = "from_rel_path")] from_rel: Option<String>,
        to_rel: Option<String>,
        to_dir: Option<String>,
        new_name: Option<String>,
    } => moved [scene, files, mutations];
    trash_vault_entry TrashVaultEntryPayload {
        project_id: String,
        project_root: String,
        branch_id: String,
        rel_path: String,
    } => snapshot [scene, files, mutations];
    import_external_paths_to_source_dir ImportExternalPathsToSourceDirPayload {
        external_paths: Vec<PathBuf>,
        target_dir: Option<String>,
    } => imported [files];
    extract_from_source_to_case ExtractFromSourceToCasePayload {
        project_id: String,
        branch_id: String,
        source_path: Option<String>,
        case_id: Option<String>,
        raw_excerpt: Option<String>,
        line_range: Option<String>,
    } => snapshot [scene, files, mutations];
    configure_byok_provider ConfigureByokProviderPayload {
        scope: Option<String>,
        override_global: Option<bool>,
        enabled: Option<bool>,
        provider: Option<String>,
        model: Option<String>,
        models: Option<Vec<String>>,
        base_url: Option<String>,
        api_key: Option<String>,
        api_key_env: Option<String>,
    } => snapshot [config];
    set_app_runtime_mode SetAppRuntimeModePayload {
        mode: String,
    } => snapshot [scene, files, mutations, tray];
    wake_workbench_from_tray => snapshot [scene, files, mutations, tray];
    enter_lightweight_mcp_mode => snapshot [tray];
    set_close_to_tray_enabled SetCloseToTrayEnabledPayload {
        enabled: bool,
    } => snapshot [tray];
    set_active_project_mode SetActiveProjectModePayload {
        mode: String,
    } => snapshot [scene, files, mutations, config];
    project_mode_schema => schema [];
    rebuild_active_vault_index => snapshot [scene, files, mutations];
    set_mcp_project_scope SetMcpProjectScopePayload {
        scope: String,
    } => snapshot [config, tray];
    configure_system_tray_display ConfigureSystemTrayDisplayPayload {
        icon_status_mode: Option<String>,
        menu_show_status: Option<bool>,
        mcp_project_scope: Option<String>,
    } => snapshot [config, tray];
    set_mcp_permission SetMcpPermissionPayload {
        level: String,
    } => snapshot [config, tray];
    set_agent_permission SetAgentPermissionPayload {
        level: String,
    } => snapshot [config];
    agent_tool_call AgentToolCallPayload {
        tool: String,
        arguments: Option<Value>,
        project_id: String,
        project_root: String,
    } => tool [scene, files, mutations];
    dispatch_builtin_mcp_rpc DispatchBuiltinMcpRpcPayload {
        agent_name: Option<String>,
        rpc: Option<Value>,
    } => rpc [scene, files, mutations, config, tray];
    semantic_recall_status SemanticRecallStatusPayload {
        settings_override: Option<keystave_core::SemanticConfigOverride>,
    } => status [];
    semantic_recall_set_api_key SemanticRecallSetApiKeyPayload {
        api_key: String,
        base_url: Option<String>,
    } => key [];
    semantic_recall_test SemanticRecallTestPayload {
        settings_override: Option<keystave_core::SemanticConfigOverride>,
        draft_api_key: Option<String>,
    } => connection [];
    semantic_recall_sync SemanticRecallSyncPayload {
        force_rebuild: Option<bool>,
        wait: Option<bool>,
        settings_override: Option<keystave_core::SemanticConfigOverride>,
    } => sync [];
    semantic_recall_seeds SemanticRecallSeedsPayload {
        branch_id: Option<String>,
        query: Option<String>,
        queries: Option<Vec<String>>,
        case_ids: Option<Vec<String>>,
        tags: Option<Vec<String>>,
        classes: Option<Vec<String>>,
        maturity: Option<Vec<String>>,
        as_of_time: Option<String>,
        hop_depth: Option<usize>,
        include_principles: Option<bool>,
        include_folded: Option<bool>,
        limit: Option<usize>,
        settings_override: Option<keystave_core::SemanticConfigOverride>,
    } => seeds [];
    snapshot_state => snapshot [];
    snapshot_revisions => revisions [];
}
