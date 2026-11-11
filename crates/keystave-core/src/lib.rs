// `mcp_tool_definitions` is one `serde_json::json!` literal deeper than the default limit of 128.
#![recursion_limit = "256"]

pub mod agent_rules;
pub mod ast;
pub mod canvas_theme;
pub mod clock;
pub mod error;
#[cfg(any(test, feature = "test-fixtures"))]
pub mod fixtures;
pub mod graph;
pub mod layout;
pub mod mcp;
pub mod mcp_confirm;
pub mod mode;
pub mod router;
pub mod templates;
pub mod vault;
pub mod watcher;

pub use ast::{
    extract_date_from_section_heading, normalize_node_id, parse_case_markdown,
    parse_principles_markdown, weave_invalidation_into_case_markdown,
    weave_revalidation_into_case_markdown, weave_upsert_into_case_markdown, AstNode,
    CaseFrontmatter, CaseMetaPatch, EdgePolarity, EdgeRelation, InlineEdgeGroup, NodeStatus,
    ParsedCaseDoc, ParsedPrinciplesDoc, PrincipleItem, ResolvedGraphEdge, UpsertNodeInput,
};
pub use canvas_theme::{
    delete_vault_theme, rename_vault_theme, save_vault_theme, themes_dir_signature,
    CanvasThemeBranchSwatch, CanvasThemeCatalog, CanvasThemeDiagnostic, CanvasThemeDiagnosticLevel,
    CanvasThemeDraft, CanvasThemeModuleParams, CanvasThemeModules, CanvasThemeName,
    CanvasThemeParam, CanvasThemeSource, ResolvedCanvasTheme, DEFAULT_CANVAS_THEME_ID,
};
pub use clock::{local_today, resolve_recorded_at};
pub use error::{KeystaveError, Result};
pub use graph::{
    BranchWhatIfRequest, BranchWhatIfResponse, EntityStat, EntityTrajectoryPoint, GraphDb,
    InvalidateRequest, InvalidateResponse, MatchedPrinciple, MutationRecord, OverviewResponse,
    ProjectSummary, RecallRequest, RecallResponse, RecalledEdge, RecalledNode, RelatedCaseSummary,
    RevalidateRequest, RevalidateResponse, UnknownModeUse, WhatIfBranchDetail, MAIN_BRANCH,
};
pub use layout::{
    CubicBezier3D, EdgeCurveLayout, EntityThreadRibbon, NodeSpatialLayout, SceneLayout, Vec3,
    ViewportDimension,
};
pub use mcp::{
    dispatch_tool_call, dispatch_tool_call_with_channel, handle_rpc_request,
    handle_rpc_request_with_channel, handle_rpc_request_with_options, handle_rpc_value,
    handle_rpc_value_with_options, is_initialized_vault_dir, list_workspace_projects,
    mcp_permission_of, mcp_tool_definitions, read_project_summary, read_workspace_mcp_tray_config,
    record_default_workspace_vault_path, resolve_default_workspace_vault_path,
    resolve_project_vault_root, resolve_vault_project_id, resolve_workspace_primary_root,
    run_mcp_stdio, sanitize_project_slug, serve_mcp_stdio, update_workspace_active_project_id,
    write_workspace_mcp_tray_config, JsonRpcError, JsonRpcRequest, JsonRpcResponse, McpCallOptions,
    MCP_PROTOCOL_VERSION,
};
pub use mcp_confirm::{McpPermission, DEFAULT_MCP_PERMISSION, MCP_PERMISSION_LEVELS};
pub use mode::{LayerConfig, ModeSchema, BUILTIN_MODE_IDS};
pub use router::{StructurerRouter, StructuringContext};
pub use vault::{
    AgentSection, McpSection, RebuildStats, RouterSection, UndoResponse, UpsertCaseRequest,
    UpsertCaseResponse, Vault, VaultConfigFile, VaultSection, AGENT_PERMISSION_LEVELS,
    DEFAULT_AGENT_PERMISSION,
};
pub use watcher::{is_vault_document, VaultWatcher};
