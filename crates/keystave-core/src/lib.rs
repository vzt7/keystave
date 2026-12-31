// `mcp_tool_definitions` is one `serde_json::json!` literal deeper than the default limit of 128.
#![recursion_limit = "512"]

pub mod agent_rules;
pub mod ast;
pub mod canvas_theme;
pub mod clock;
pub mod embedding;
pub mod error;
#[cfg(any(test, feature = "test-fixtures"))]
pub mod fixtures;
pub mod format_versions;
pub mod graph;
pub mod layout;
pub mod mcp;
pub mod mcp_confirm;
pub mod mcp_prompts;
pub mod mode;
pub mod projects;
pub mod router;
pub mod semantic;
pub mod templates;
pub mod vault;
pub mod watcher;

pub use ast::{
    extract_date_from_section_heading, is_valid_node_id, normalize_kind, normalize_node_id,
    parse_case_markdown, parse_principles_markdown, parse_what_if_markdown,
    remove_or_redirect_node_in_case_markdown, render_what_if_markdown,
    weave_invalidation_into_case_markdown, weave_revalidation_into_case_markdown,
    weave_upsert_into_case_markdown, weave_upsert_into_principles_markdown, AstNode,
    CaseFrontmatter, CaseMetaPatch, EdgePolarity, EdgeRelation, InlineEdgeGroup, NodeEdit,
    NodeStatus, ParsedCaseDoc, ParsedPrinciplesDoc, ParsedWhatIfDoc, PrincipleItem,
    PrinciplesFrontmatter, ResolvedGraphEdge, UpsertNodeInput, WhatIfFrontmatter,
};
pub use canvas_theme::{
    delete_theme_in_ks_dir, delete_vault_theme, rename_theme_in_ks_dir, rename_vault_theme,
    save_theme_in_ks_dir, save_vault_theme, themes_dir_signature, themes_ks_dir_signature,
    CanvasThemeBranchSwatch, CanvasThemeCatalog, CanvasThemeDiagnostic, CanvasThemeDiagnosticLevel,
    CanvasThemeDraft, CanvasThemeModuleParams, CanvasThemeModules, CanvasThemeName,
    CanvasThemeParam, CanvasThemeSource, ResolvedCanvasTheme, DEFAULT_CANVAS_THEME_ID,
};
pub use clock::{local_today, resolve_recorded_at};
pub use error::{KeystaveError, Result};
pub use format_versions::{
    GRAPH_DB_VERSION, MODE_SCHEMA, PROJECT_CONFIG_SCHEMA, PROJECT_FORMAT, SESSION_VERSION,
    THEME_SCHEMA,
};
pub use graph::{
    BranchWhatIfRequest, BranchWhatIfResponse, EntityStat, EntityTrajectoryPoint,
    ExternalRecallSeed, GraphDb, InvalidateRequest, InvalidateResponse, MatchedPrinciple,
    MutationCanvasTarget, MutationFileSnapshot, MutationRecord, OverviewResponse, ProjectRevision,
    ProjectSummary, RecallRequest, RecallResponse, RecallSeedProvider, RecallVaultHints,
    RecalledEdge, RecalledNode, RelatedCaseSummary, RevalidateRequest, RevalidateResponse,
    SchemaFinding, SourceFileSummary, SourceInventorySummary, SourceRecallHit, UnclassifiedKindUse,
    WhatIfBranchDetail, MAIN_BRANCH,
};
pub use layout::{
    CubicBezier3D, EdgeCurveLayout, EntityThreadRibbon, NodeSpatialLayout, SceneLayout, Vec3,
    ViewportDimension,
};
pub use mcp::{
    dispatch_tool_call, dispatch_tool_call_with_channel, dispatch_tool_call_with_semantic_home,
    handle_rpc_message_in_session, handle_rpc_request, handle_rpc_request_with_channel,
    handle_rpc_request_with_options, handle_rpc_value, handle_rpc_value_with_options,
    is_jsonrpc_notification_or_response, is_supported_protocol_version, mcp_permission_of,
    mcp_tool_definitions, run_mcp_stdio, run_mcp_stdio_optional, serve_mcp_stdio,
    serve_mcp_stdio_optional, JsonRpcError, JsonRpcRequest, JsonRpcResponse,
    LegacyElicitationDecision, McpCallOptions, McpProtocolEra, McpRpcOutcome, McpSessionState,
    MCP_DEFAULT_LEGACY_VERSION, MCP_PROTOCOL_VERSION, MCP_SUPPORTED_LEGACY_VERSIONS,
    MCP_SUPPORTED_PROTOCOL_VERSIONS,
};
pub use mcp_confirm::{McpPermission, DEFAULT_MCP_PERMISSION, MCP_PERMISSION_LEVELS};
pub use mcp_prompts::{mcp_prompt_definitions, render_mcp_prompt, MCP_PROMPT_NAMES};
pub use mode::{
    is_valid_mode_id, normalize_kind_key, ClassVisualOverride, KindSpec, LocalizedText,
    ModeDraftValidation, ModeLibraryEntry, ModeSchema, NodeClass, NodeMaturity, ResolvedKind,
    BUILTIN_MODE_IDS,
};
pub use projects::{
    effective_ks_home_for_vault, generate_unique_project_id, is_ephemeral_temp_path,
    is_initialized_vault_dir, list_projects_in_home, list_workspace_projects,
    read_mcp_tray_config_in_home, read_project_summary, read_registered_projects_in_home,
    read_workspace_mcp_tray_config, record_default_workspace_vault_path, register_project_in_home,
    relocate_project_in_home, remove_project_from_home, resolve_default_workspace_vault_path,
    resolve_keystave_home_dir, resolve_project_root_in_home, resolve_project_vault_root,
    resolve_vault_project_id_from_root, sanitize_project_slug,
    try_record_default_workspace_vault_path, try_resolve_default_workspace_vault_path,
    update_active_project_id_in_home, update_workspace_active_project_id,
    write_mcp_tray_config_in_home, write_project_meta_preserving_extra,
    write_registered_projects_in_home, write_workspace_mcp_tray_config, RegisteredProjectEntry,
};
pub use router::{StructurerRouter, StructuringContext};
pub use semantic::{
    canonical_http_origin, canonical_or_logical_path, inspect_semantic_status,
    is_loopback_http_url, is_untrusted_project_ks_home, load_semantic_config, model_profile,
    normalize_base_url, parse_http_url_origin, prefetch_mcp_recall_seeds,
    recommended_min_score_for_model, search_semantic_seeds, search_semantic_seeds_detailed,
    search_semantic_seeds_with_query_cache, search_source_vectors, source_index_consent_granted,
    source_vectors_db_path, sync_project_vectors, sync_source_vectors, test_semantic_connection,
    vectors_db_path, ModelProfile, PrecomputedSemanticRecall, SemanticConfigOverride,
    SemanticProviderKind, SemanticQueryVecCache, SemanticRecallConfig, SemanticRecallStatus,
    SemanticSeedProvider, SemanticSyncStats, SemanticTestResult, SourceChunk, SourceSyncStats,
    SourceVectorHit, DEFAULT_OLLAMA_BASE_URL, DEFAULT_OLLAMA_EMBED_MODEL,
    DEFAULT_OPENAI_EMBED_BASE_URL, DEFAULT_OPENAI_EMBED_MODEL, DEFAULT_SEMANTIC_MIN_SCORE,
    DEFAULT_SEMANTIC_TOP_K, LOCAL_SOURCE_INDEX_CONSENT_SETTING, MAX_SEMANTIC_MIN_SCORE,
    MAX_SEMANTIC_TOP_K, MIN_SEMANTIC_MIN_SCORE, SEMANTIC_RECALL_PLUGIN_ID,
    SOURCE_INDEX_CONSENT_SETTING, VECTORS_DB_FILE,
};
pub use vault::{
    scan_source_tree, validate_api_key_env_name, AgentSection, DistillPrincipleResponse,
    McpSection, ModeChangePreview, RebuildStats, RouterSection, SecretMigrationOutcome,
    SecretStorageBackend, SecretStorageStatus, SourceTreeScan, UndoResponse, UpsertCaseRequest,
    UpsertCaseResponse, UpsertPrincipleInput, Vault, VaultConfigFile, VaultSection, WhatIfTarget,
    AGENT_PERMISSION_LEVELS, DEFAULT_AGENT_PERMISSION, ENCRYPTED_SECRETS_FILE,
    FALLBACK_SECRETS_FILE,
};
pub use watcher::{is_vault_document, is_vault_document_in_root, VaultWatcher};
