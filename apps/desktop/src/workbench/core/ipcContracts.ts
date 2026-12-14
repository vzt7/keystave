// Typed frontend <-> Rust `dispatch_ipc` contracts mirroring `src-tauri/src/ipc_payloads.rs`.
import type { UpsertNodeInput } from "../../piHostTools.ts";
import type { CanvasThemeDraft } from "../settings/themeDraftModel.ts";
import type { RuntimeSnapshot } from "./types.ts";

export const WORKBENCH_IPC_COMMANDS = [
  "set_viewport_dimension",
  "set_camera_orbit",
  "set_scrubber_timestamp",
  "highlight_entity_thread",
  "set_visual_theme",
  "save_canvas_theme",
  "delete_canvas_theme",
  "rename_canvas_theme",
  "set_active_branch",
  "submit_cmd_k_dump",
  "undo_last_mutation",
  "clear_mutation_log",
  "open_markdown_file",
  "save_markdown_file",
  "upsert_structured_node",
  "delete_structured_node",
  "promote_node_to_principle",
  "list_mode_library",
  "validate_mode_draft",
  "save_mode_to_library",
  "delete_mode_from_library",
  "preview_mode_change",
  "apply_mode_to_project",
  "classify_unclassified_kind",
  "create_markdown_file",
  "switch_project",
  "inspect_project_directory",
  "open_or_init_project_directory",
  "relocate_project_directory",
  "remove_project_from_registry",
  "distill_principle",
  "create_what_if_branch",
  "promote_what_if_branch",
  "discard_what_if_branch",
  "update_what_if_branch_meta",
  "clone_what_if_branch",
  "upsert_what_if_node",
  "delete_what_if_node",
  "revalidate_stale_node",
  "invalidate_node",
  "create_source_file",
  "create_source_directory",
  "move_source_entry",
  "trash_vault_entry",
  "import_external_paths_to_source_dir",
  "extract_from_source_to_case",
  "configure_byok_provider",
  "set_app_runtime_mode",
  "wake_workbench_from_tray",
  "enter_lightweight_mcp_mode",
  "set_close_to_tray_enabled",
  "set_active_project_mode",
  "project_mode_schema",
  "rebuild_active_vault_index",
  "set_mcp_project_scope",
  "configure_system_tray_display",
  "set_mcp_permission",
  "set_agent_permission",
  "agent_tool_call",
  "dispatch_builtin_mcp_rpc",
  "semantic_recall_status",
  "semantic_recall_set_api_key",
  "semantic_recall_test",
  "semantic_recall_sync",
  "semantic_recall_seeds",
  "snapshot_state",
  "snapshot_revisions",
] as const;

export type WorkbenchIpcCommand = (typeof WORKBENCH_IPC_COMMANDS)[number];

export type UpsertStructuredNodeInput = Omit<UpsertNodeInput, "id" | "event_time"> & {
  id: string;
  event_time?: string | null;
  is_folded?: boolean;
  recorded_at?: string;
};

export interface IpcCallResult {
  snapshot: RuntimeSnapshot;
  error: string | null;
  result: unknown;
}

export interface WorkbenchIpcPayloadMap {
  set_viewport_dimension: { dimension: "2d" | "2.5d" | "3d" };
  set_camera_orbit: { yaw?: number; pitch?: number };
  set_scrubber_timestamp: { timestamp?: string | null };
  highlight_entity_thread: { entity_name?: string | null };
  set_visual_theme: { theme_id: string };
  save_canvas_theme: { theme: CanvasThemeDraft };
  delete_canvas_theme: { theme_id: string };
  rename_canvas_theme: {
    theme_id: string;
    new_id: string;
    name?: { readonly zh: string; readonly en: string } | null;
  };
  set_active_branch: {
    branch_id?: string;
    compare_with_main?: boolean;
    show_what_if_overlay?: boolean;
  };
  submit_cmd_k_dump: { case_id?: string; raw_text: string };
  undo_last_mutation: { mutation_id?: string };
  clear_mutation_log: Record<string, never>;
  open_markdown_file: { rel_path: string };
  save_markdown_file: { rel_path: string; content: string };
  upsert_structured_node: {
    case_id?: string;
    branch_id?: string;
    section_heading?: string;
    node: UpsertStructuredNodeInput;
  };
  delete_structured_node: { case_id: string; node_id: string; branch_id?: string };
  promote_node_to_principle: { case_id: string; node_id: string; principles_file?: string };
  list_mode_library: Record<string, never>;
  validate_mode_draft: { yaml: string };
  save_mode_to_library: { yaml: string };
  delete_mode_from_library: { mode_id: string };
  preview_mode_change: { mode_id?: string; yaml?: string };
  apply_mode_to_project: { mode_id: string; yaml?: string };
  classify_unclassified_kind: {
    kind: string;
    target_class: string;
    alias_to_kind?: string;
    label_zh?: string;
    label_en?: string;
  };
  create_markdown_file: { case_id: string; title?: string };
  switch_project: { project_id: string };
  inspect_project_directory: { path: string };
  open_or_init_project_directory: {
    path: string;
    name?: string;
    mode?: string;
    description?: string;
  };
  relocate_project_directory: { project_id: string; new_path: string };
  remove_project_from_registry: { project_id: string };
  distill_principle: {
    principle_id?: string;
    title?: string;
    content: string;
    tags?: string[];
    derived_from?: string[];
    linked_nodes?: string[];
  };
  create_what_if_branch: {
    branch_slug?: string;
    case_id?: string;
    pivot_node_id?: string;
    title?: string;
    hypothesis?: string;
    decision_content?: string;
    initial_relation?: "causes" | "falsifies" | "supersedes";
  };
  promote_what_if_branch: { branch_id?: string; branch_slug?: string; case_id?: string };
  discard_what_if_branch: { branch_id?: string; branch_slug?: string };
  update_what_if_branch_meta: {
    branch_id?: string;
    branch_slug?: string;
    title?: string;
    hypothesis?: string;
  };
  clone_what_if_branch: {
    source_branch_id: string;
    branch_slug?: string;
    title?: string;
    hypothesis?: string;
  };
  upsert_what_if_node: {
    branch_id?: string;
    branch_slug?: string;
    case_id?: string;
    node_id?: string;
    kind?: string;
    node_type?: string;
    content?: string;
    target_node_id?: string;
    relation?: string;
    event_time?: string;
    entities?: string[];
    sources?: string[];
    causes?: string[];
    supports?: string[];
    depends_on?: string[];
    links?: string[];
    falsifies?: string[];
    supersedes?: string[];
  };
  delete_what_if_node: { branch_id?: string; branch_slug?: string; node_id: string };
  revalidate_stale_node: {
    case_id: string;
    node_id?: string;
    target_node_id?: string;
    branch_id?: string;
    revalidated_at?: string;
  };
  invalidate_node: {
    case_id: string;
    target_node_id?: string;
    node_id?: string;
    falsified_by_node_id?: string;
    invalidated_at?: string;
    branch_id?: string;
  };
  create_source_file: {
    source_id?: string;
    title?: string;
    content?: string;
    linked_case_id?: string;
    parent_dir?: string;
  };
  create_source_directory: { rel_dir: string };
  move_source_entry: { from_rel: string; to_rel: string };
  trash_vault_entry: { rel_path: string };
  import_external_paths_to_source_dir: { external_paths: string[]; target_dir?: string };
  extract_from_source_to_case: {
    source_path?: string;
    case_id?: string;
    raw_excerpt?: string;
    line_range?: string;
  };
  configure_byok_provider: {
    scope?: "global" | "project";
    override_global?: boolean;
    enabled?: boolean;
    provider?: string;
    model?: string;
    models?: string[];
    base_url?: string;
    api_key?: string | null;
    api_key_env?: string;
  };
  set_app_runtime_mode: { mode: "workbench" | "headless_mcp" | (string & {}) };
  wake_workbench_from_tray: Record<string, never>;
  enter_lightweight_mcp_mode: Record<string, never>;
  set_close_to_tray_enabled: { enabled: boolean };
  set_active_project_mode: { mode: string };
  project_mode_schema: Record<string, never>;
  rebuild_active_vault_index: Record<string, never>;
  set_mcp_project_scope: { scope: string };
  configure_system_tray_display: {
    icon_status_mode?: string;
    menu_show_status?: boolean;
    mcp_project_scope?: string;
  };
  set_mcp_permission: { level: "read_only" | "confirm_writes" | "allow_writes" | (string & {}) };
  set_agent_permission: {
    level: "read_only" | "confirm_writes" | "confirm_risky" | "autonomous" | (string & {});
  };
  agent_tool_call: { tool: string; arguments?: Record<string, unknown> };
  dispatch_builtin_mcp_rpc:
    | { agent_name?: string; rpc: Record<string, unknown> }
    | (Record<string, unknown> & { jsonrpc: string; method: string });
  semantic_recall_status: {
    settings_override?: SemanticConfigOverridePayload;
  };
  semantic_recall_set_api_key: {
    api_key: string;
    base_url?: string;
  };
  semantic_recall_test: {
    settings_override?: SemanticConfigOverridePayload;
    draft_api_key?: string;
  };
  semantic_recall_sync: {
    force_rebuild?: boolean;
    wait?: boolean;
    settings_override?: SemanticConfigOverridePayload;
  };
  semantic_recall_seeds: {
    branch_id?: string;
    query?: string;
    queries?: string[];
    case_ids?: string[];
    tags?: string[];
    classes?: string[];
    maturity?: string[];
    as_of_time?: string;
    hop_depth?: number;
    include_principles?: boolean;
    include_folded?: boolean;
    limit?: number;
    settings_override?: SemanticConfigOverridePayload;
  };
  snapshot_state: Record<string, never>;
  snapshot_revisions: Record<string, never>;
}

export interface SemanticConfigOverridePayload {
  enabled?: boolean;
  provider?: "ollama" | "openai_compat" | string;
  base_url?: string;
  model?: string;
  reuse_byok_key?: boolean;
  api_key_env?: string;
  top_k?: number;
  min_score?: number;
  auto_index?: boolean;
}

export interface SemanticRecallStatusResult {
  enabled: boolean;
  configured: boolean;
  provider: "ollama" | "openai_compat";
  base_url: string;
  model: string;
  model_key: string;
  has_embedding_api_key: boolean;
  effective_key_source: "local" | "dedicated_secret" | "env" | "byok_reused" | "none" | string;
  total_nodes: number;
  indexed_nodes: number;
  stale_or_missing_nodes: number;
  dims: number;
  indexing_in_progress: boolean;
  last_error?: string | null;
}

export interface SemanticRecallTestResult {
  ok: boolean;
  provider: "ollama" | "openai_compat";
  model: string;
  dims: number;
  latency_ms: number;
  message: string;
  hint?: string | null;
}
