// Generated from ipcContracts.ts by pnpm --filter @keystave/desktop sync:ipc.
ipc_contract! {
    View set_viewport_dimension SetViewportDimensionPayload {
        dimension: String,
    } => frame [scene];
    View set_camera_orbit SetCameraOrbitPayload {
        yaw: Option<f32>,
        pitch: Option<f32>,
    } => frame [];
    View set_scrubber_timestamp SetScrubberTimestampPayload {
        timestamp: Option<String>,
    } => frame [scene];
    View highlight_entity_thread HighlightEntityThreadPayload {
        entity_name: Option<String>,
    } => frame [scene];
    Global set_visual_theme SetVisualThemePayload {
        theme_id: String,
    } => theme [scene, config];
    Global save_canvas_theme SaveCanvasThemePayload {
        theme: CanvasThemeDraft,
    } => theme [scene, config];
    Workspace delete_canvas_theme DeleteCanvasThemePayload {
        theme_id: String,
    } => theme [scene, config];
    Workspace rename_canvas_theme RenameCanvasThemePayload {
        theme_id: String,
        new_id: String,
        name: Option<CanvasThemeName>,
    } => theme [scene, config];
    View set_active_branch SetActiveBranchPayload {
        branch_id: Option<String>,
        #[serde(alias = "compare_with_main")] show_what_if_overlay: Option<bool>,
    } => frame [scene];
    Project capture_note CaptureNotePayload {
        raw_text: String,
    } => note [files, mutations];
    Project organizer OrganizerPayload {
        action: String,
        enabled: Option<bool>,
        folder: Option<String>,
        token: Option<String>,
        reason: Option<String>,
        include: Option<Vec<String>>,
        exclude: Option<Vec<String>>,
        entire: Option<bool>,
        previous: Option<String>,
        new_folder: Option<bool>,
        sources: Option<Vec<String>>,
        confirmed: Option<bool>,
        decision: Option<String>,
        review_page: Option<usize>,
        scan: Option<bool>,
        retrieval: Option<String>,
        proposal: Option<Value>,
        provider: Option<String>,
        base_url: Option<String>,
        model: Option<String>,
    } => organizer [scene, files, mutations];
    Project submit_cmd_k_dump SubmitCmdKDumpPayload {
        expected_project_id: Option<String>,
        expected_branch_id: Option<String>,
        case_id: Option<String>,
        raw_text: String,
    } => capture [scene, files, mutations];
    Project undo_last_mutation UndoLastMutationPayload {
        via_agent: Option<bool>,
        mutation_id: Option<String>,
    } => undo [scene, files, mutations];
    Project clear_mutation_log ClearMutationLogPayload {
        project_id: String,
        project_root: String,
        branch_id: String,
    } => snapshot [mutations];
    View open_markdown_file OpenMarkdownFilePayload {
        rel_path: String,
    } => snapshot [files];
    Project save_markdown_file SaveMarkdownFilePayload {
        project_id: String,
        project_root: String,
        branch_id: String,
        rel_path: String,
        expected_content: String,
        content: String,
    } => snapshot [files, mutations];
    Project upsert_structured_node UpsertStructuredNodePayload {
        case_id: Option<String>,
        branch_id: Option<String>,
        generation_id: Option<String>,
        section_heading: Option<String>,
        create_only: Option<bool>,
        expected_content: Option<String>,
        expected_kind: Option<String>,
        remove_edges: Option<Vec<String>>,
        node: UpsertNodeInput,
    } => nodeWrite [scene, files, mutations];
    Project delete_structured_node DeleteStructuredNodePayload {
        case_id: String,
        node_id: String,
        branch_id: Option<String>,
        generation_id: Option<String>,
    } => snapshot [scene, files, mutations];
    Project promote_node_to_principle PromoteNodeToPrinciplePayload {
        case_id: String,
        node_id: String,
        principles_file: Option<String>,
    } => snapshot [scene, files, mutations];
    Read list_mode_library => library [];
    Read validate_mode_draft ValidateModeDraftPayload {
        yaml: String,
    } => validation [];
    Global save_mode_to_library SaveModeToLibraryPayload {
        yaml: String,
    } => savedMode [config];
    Global delete_mode_from_library DeleteModeFromLibraryPayload {
        mode_id: String,
    } => deletedMode [config];
    Read preview_mode_change PreviewModeChangePayload {
        mode_id: Option<String>,
        yaml: Option<String>,
    } => preview [];
    Project apply_mode_to_project ApplyModeToProjectPayload {
        mode_id: String,
        yaml: Option<String>,
    } => snapshot [scene, files, mutations, config];
    Project classify_unclassified_kind ClassifyUnclassifiedKindPayload {
        kind: String,
        target_class: String,
        alias_to_kind: Option<String>,
        label_zh: Option<String>,
        label_en: Option<String>,
    } => snapshot [scene, files, mutations, config];
    Project create_markdown_file CreateMarkdownFilePayload {
        project_id: String,
        project_root: String,
        branch_id: String,
        case_id: String,
        title: Option<String>,
    } => created [scene, files, mutations];
    Global switch_project SwitchProjectPayload {
        project_id: String,
        inspection_revision: Option<String>,
    } => snapshot [scene, files, mutations, config, tray];
    Read inspect_project_directory InspectProjectDirectoryPayload {
        path: String,
    } => inspection [];
    Global open_or_init_project_directory OpenOrInitProjectDirectoryPayload {
        path: String,
        name: Option<String>,
        mode: Option<String>,
        description: Option<String>,
        inspection_revision: Option<String>,
    } => snapshot [scene, files, mutations, config, tray];
    Global relocate_project_directory RelocateProjectDirectoryPayload {
        project_id: String,
        new_path: String,
        reopen: Option<bool>,
    } => snapshot [scene, files, mutations, config, tray];
    Global remove_project_from_registry RemoveProjectFromRegistryPayload {
        project_id: String,
    } => snapshot [scene, files, mutations, config, tray];
    Project distill_principle DistillPrinciplePayload {
        expected_project_id: Option<String>,
        expected_branch_id: Option<String>,
        principle_id: Option<String>,
        title: Option<String>,
        content: String,
        tags: Option<Vec<String>>,
        #[serde(alias = "linked_nodes")] derived_from: Option<Vec<String>>,
    } => principle [scene, files, mutations];
    Project create_what_if_branch CreateWhatIfBranchPayload {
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
    Project promote_what_if_branch PromoteWhatIfBranchPayload {
        via_agent: Option<bool>,
        branch_id: Option<String>,
        branch_slug: Option<String>,
        generation_id: Option<String>,
        case_id: Option<String>,
    } => snapshot [scene, files, mutations];
    Project discard_what_if_branch DiscardWhatIfBranchPayload {
        branch_id: Option<String>,
        branch_slug: Option<String>,
        generation_id: Option<String>,
    } => snapshot [scene, files, mutations];
    Project update_what_if_branch_meta UpdateWhatIfBranchMetaPayload {
        branch_id: Option<String>,
        branch_slug: Option<String>,
        generation_id: Option<String>,
        title: Option<String>,
        hypothesis: Option<String>,
    } => snapshot [scene, files, mutations];
    Project clone_what_if_branch CloneWhatIfBranchPayload {
        source_branch_id: String,
        branch_slug: Option<String>,
        generation_id: Option<String>,
        title: Option<String>,
        hypothesis: Option<String>,
    } => snapshot [scene, files, mutations];
    Project upsert_what_if_nodes UpsertWhatIfNodesPayload {
        branch_id: String,
        generation_id: String,
        case_id: Option<String>,
        nodes: Vec<UpsertNodeInput>,
    } => stepBatch [scene, files, mutations];
    Project upsert_what_if_node UpsertWhatIfNodePayload {
        branch_id: Option<String>,
        branch_slug: Option<String>,
        generation_id: Option<String>,
        case_id: Option<String>,
        node_id: Option<String>,
        #[serde(alias = "node_type")] kind: Option<String>,
        content: Option<String>,
        target_node_id: Option<String>,
        relation: Option<String>,
        expected_content: Option<String>,
        expected_kind: Option<String>,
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
    Project delete_what_if_node DeleteWhatIfNodePayload {
        branch_id: Option<String>,
        branch_slug: Option<String>,
        generation_id: Option<String>,
        node_id: String,
    } => snapshot [scene, files, mutations];
    Project revalidate_stale_node RevalidateStaleNodePayload {
        case_id: String,
        #[serde(alias = "target_node_id")] node_id: String,
        branch_id: Option<String>,
        revalidated_at: Option<String>,
        generation_id: Option<String>,
    } => snapshot [scene, files, mutations];
    Project invalidate_node InvalidateNodePayload {
        case_id: String,
        #[serde(alias = "node_id")] target_node_id: String,
        falsified_by_node_id: Option<String>,
        invalidated_at: Option<String>,
        branch_id: Option<String>,
        generation_id: Option<String>,
    } => snapshot [scene, files, mutations];
    Project create_source_file CreateSourceFilePayload {
        project_id: String,
        project_root: String,
        branch_id: String,
        source_id: Option<String>,
        title: Option<String>,
        content: Option<String>,
        linked_case_id: Option<String>,
        parent_dir: Option<String>,
    } => created [files, mutations];
    Project create_source_directory CreateSourceDirectoryPayload {
        rel_dir: String,
    } => snapshot [files];
    Project move_source_entry MoveSourceEntryPayload {
        rename_capture: Option<bool>,
        #[serde(alias = "from_rel_path")] from_rel: Option<String>,
        to_rel: Option<String>,
        to_dir: Option<String>,
        new_name: Option<String>,
    } => moved [scene, files, mutations];
    Project trash_vault_entry TrashVaultEntryPayload {
        project_id: String,
        project_root: String,
        branch_id: String,
        rel_path: String,
    } => snapshot [scene, files, mutations];
    Project import_external_paths_to_source_dir ImportExternalPathsToSourceDirPayload {
        external_paths: Vec<PathBuf>,
        target_dir: Option<String>,
    } => imported [files];
    Project extract_from_source_to_case ExtractFromSourceToCasePayload {
        project_id: String,
        branch_id: String,
        source_path: Option<String>,
        case_id: Option<String>,
        raw_excerpt: Option<String>,
        line_range: Option<String>,
    } => snapshot [scene, files, mutations];
    Provider configure_byok_provider ConfigureByokProviderPayload {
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
    Global set_app_runtime_mode SetAppRuntimeModePayload {
        mode: String,
    } => snapshot [scene, files, mutations, tray];
    Global wake_workbench_from_tray => snapshot [scene, files, mutations, tray];
    Global enter_lightweight_mcp_mode => snapshot [tray];
    Global set_close_to_tray_enabled SetCloseToTrayEnabledPayload {
        enabled: bool,
    } => snapshot [tray];
    Project set_active_project_mode SetActiveProjectModePayload {
        mode: String,
    } => snapshot [scene, files, mutations, config];
    Read project_mode_schema => schema [];
    Project rebuild_active_vault_index => snapshot [scene, files, mutations];
    Global set_mcp_project_scope SetMcpProjectScopePayload {
        scope: String,
    } => snapshot [config, tray];
    Global configure_system_tray_display ConfigureSystemTrayDisplayPayload {
        icon_status_mode: Option<String>,
        menu_show_status: Option<bool>,
        mcp_project_scope: Option<String>,
    } => snapshot [config, tray];
    Global set_mcp_permission SetMcpPermissionPayload {
        level: String,
    } => snapshot [config, tray];
    Global set_agent_permission SetAgentPermissionPayload {
        level: String,
    } => snapshot [config];
    Agent agent_tool_call AgentToolCallPayload {
        tool: String,
        arguments: Option<Value>,
        project_id: String,
        project_root: String,
    } => tool [scene, files, mutations];
    Mcp dispatch_builtin_mcp_rpc DispatchBuiltinMcpRpcPayload {
        agent_name: Option<String>,
        rpc: Option<Value>,
    } => rpc [scene, files, mutations, config, tray];
    Read semantic_recall_status SemanticRecallStatusPayload {
        settings_override: Option<keystave_core::SemanticConfigOverride>,
    } => status [];
    Workspace semantic_recall_set_api_key SemanticRecallSetApiKeyPayload {
        api_key: String,
        base_url: Option<String>,
    } => key [];
    Read semantic_recall_test SemanticRecallTestPayload {
        settings_override: Option<keystave_core::SemanticConfigOverride>,
        draft_api_key: Option<String>,
    } => connection [];
    Project semantic_recall_sync SemanticRecallSyncPayload {
        force_rebuild: Option<bool>,
        wait: Option<bool>,
        settings_override: Option<keystave_core::SemanticConfigOverride>,
    } => sync [];
    Read semantic_recall_seeds SemanticRecallSeedsPayload {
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
    Read snapshot_state => snapshot [];
    Read snapshot_revisions => revisions [];
}
