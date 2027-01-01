export type ViewportDimension = "2d" | "2.5d" | "3d";

/** A canvas theme id; the HUD resolves it through `workbench/canvas/theme/themeRegistry.ts`. */
export type VisualThemeId = string;

export type NodeClass =
  | "evidence"
  | "claim"
  | "question"
  | "option"
  | "decision"
  | "outcome"
  | "goal"
  | "principle"
  | "unclassified";

export type NodeMaturity = "draft" | "working" | "settled";

export interface ModeLocalizedText {
  zh: string;
  en: string;
}

export interface ModeKindSpec {
  class: NodeClass;
  maturity?: NodeMaturity;
  aliases?: string[];
  label?: ModeLocalizedText;
  rank?: number;
  mesh_shape?: string;
}

export interface ModeSchemaManifest {
  schema: number;
  id: string;
  origin?: string | null;
  extends?: string | null;
  name: ModeLocalizedText;
  description: ModeLocalizedText;
  entity_label: ModeLocalizedText;
  classes: NodeClass[];
  kinds: Record<string, ModeKindSpec>;
  status_labels?: Record<string, Record<string, ModeLocalizedText>>;
  visual?: Record<string, { rank?: number; mesh_shape?: string }>;
  structuring_guide?: ModeLocalizedText | null;
  lint?: Record<string, string>;
  read_only_newer_schema?: boolean;
}

export interface UnclassifiedKindUse {
  kind: string;
  count: number;
  case_ids: string[];
}

export interface SchemaFinding {
  code: string;
  severity: "info" | "warn" | string;
  node_id?: string | null;
  case_id?: string | null;
  message: string;
}

export interface ModeLibraryEntry {
  id: string;
  source: "builtin" | "user" | "project" | string;
  schema: number;
  name: ModeLocalizedText;
  description: ModeLocalizedText;
  extends?: string | null;
  kind_count: number;
  raw_yaml?: string | null;
  diagnostics?: string[];
}

export interface ModeDraftValidation {
  valid: boolean;
  id: string;
  schema: number;
  resolved?: ModeSchemaManifest | null;
  errors: string[];
  warnings: string[];
}

export interface ModeChangePreview {
  target_mode_id: string;
  valid: boolean;
  errors: string[];
  warnings: string[];
  total_nodes: number;
  newly_classified: number;
  class_changed: number;
  becoming_unclassified: number;
  remaining_unclassified: number;
}

/**
 * The host's per-step scene counts (`keystave_renderer::FrameTelemetry`). The host renders
 * nothing: `frame_time_micros` is its CPU scene step, not a frame of the canvas.
 */
export interface FrameTelemetry {
  frame_time_micros: number;
  node_count: number;
  edge_count: number;
  active_visible_nodes_at_scrubber: number;
  restored_falsified_nodes_at_scrubber: number;
  active_theme_id: VisualThemeId | string;
  active_dimension: ViewportDimension;
}

export interface VaultFileEntry {
  rel_path: string;
  id: string;
  title: string;
  kind: "case" | "principle" | "source" | string;
}

export interface CaseDrawerItem {
  case_id: string;
  title: string;
  track: string;
  tags: string[];
  status: string;
  summary: string | null;
}

export interface RecentMutationItem {
  source_move?: { from: string; to: string };
  mutation_id: string;
  case_id: string;
  file_path?: string;
  source_channel: string;
  created_at: string;
  summary: string;
  previous_markdown?: string;
  snapshot_unavailable?: boolean;
  undone?: boolean;
}

export interface WhatIfStepPreview {
  node_id: string;
  promoted_id: string;
  kind: string;
  content: string;
  references: Array<{ relation: string; target_id: string }>;
}

export interface WhatIfBranchDetail {
  branch_id: string;
  generation_id?: string;
  parent_branch_id: string;
  pivot_node_id: string;
  case_id: string;
  title: string;
  hypothesis: string;
  node_count: number;
  baseline_changed?: boolean;
}

export interface ByokRouterConfig {
  enabled?: boolean;
  provider: string;
  model: string;
  models?: string[];
  base_url: string;
  /** The host keeps the key; snapshots expose only boolean presence (`api_key_set`), never any characters of the key. */
  api_key_set?: boolean;
  api_key_hint?: string;
  /** Stored key, or an `api_key_env` variable the host can resolve */
  api_key_available?: boolean;
  api_key_env: string;
  override_global?: boolean;
}

export type SecretStorageBackend =
  | "macos_keychain"
  | "windows_dpapi"
  | "linux_secret_service"
  | "file_0600";

export interface SecretStorageStatus {
  backend: SecretStorageBackend;
  encrypted: boolean;
  store_file: string;
  fallback_reason?: string | null;
  error?: string | null;
}

export interface ByokConfigSnapshot {
  global_config: ByokRouterConfig;
  project_override_enabled: boolean;
  project_config: ByokRouterConfig;
  effective_config: ByokRouterConfig;
  byok_configured?: boolean;
  api_key_env_present: boolean;
  secret_storage?: SecretStorageStatus;
}

export type AppRuntimeMode = "workbench" | "headless_mcp";
export type TrayIconStatusMode = "none" | "mode" | "mcp_calls" | "stale_nodes" | "project";

export interface SystemTrayStatusSnapshot {
  tray_icon_visible: boolean;
  runtime_mode: AppRuntimeMode;
  window_visible: boolean;
  desktop_shell_released?: boolean;
  close_to_tray_enabled?: boolean;
  mcp_project_scope?: string;
  tray_icon_status_mode?: TrayIconStatusMode;
  tray_menu_show_status?: boolean;
  gpu_rendering_suspended: boolean;
  builtin_mcp_active: boolean;
  mcp_vault_path?: string;
  builtin_mcp_stdio_cmd: string;
  builtin_mcp_http_endpoint: string;
  mcp_call_count: number;
  last_mcp_tool: string | null;
  last_mcp_agent: string | null;
}

export interface SourceFileSummary {
  rel_path: string;
  title: string;
  size_bytes: number;
  modified_at_ms: number;
  extracted: boolean;
  citation_count: number;
}

export interface SourceInventorySummary {
  total_sources: number;
  extracted_sources: number;
  unextracted_sources: number;
  recent_unextracted?: SourceFileSummary[];
}

export interface LocalModelRuntimeProbe {
  id: string;
  label: string;
  base_url: string;
  reachable: boolean;
  models: string[];
}

export interface EnvKeyProbe {
  provider: string;
  env_var: string;
  present: boolean;
}

export interface ExternalAgentCliProbe {
  id: string;
  label: string;
  installed: boolean;
  configured?: boolean;
}

export interface AgentEnvironmentProbe {
  local_runtimes: LocalModelRuntimeProbe[];
  env_keys: EnvKeyProbe[];
  keystave_cli_installed: boolean;
  external_clients: ExternalAgentCliProbe[];
}

export interface ProjectDirectoryInspection {
  path: string;
  inspection_revision?: string;
  exists: boolean;
  is_dir: boolean;
  has_keystave_dir: boolean;
  existing_source_count: number;
  suggested_name: string;
  already_registered_project_id: string | null;
  relocate_project_id?: string | null;
}

export interface WorkbenchHudSnapshot {
  has_active_project?: boolean;
  read_only_newer_format?: boolean;
  active_project_root?: string;
  vault_name: string;
  active_mode: string;
  active_mode_schema?: ModeSchemaManifest;
  active_dimension: ViewportDimension;
  active_theme_id: VisualThemeId | string;
  active_branch_id: string;
  show_what_if_overlay: boolean;
  what_if_branches: string[];
  what_if_details?: WhatIfBranchDetail[];
  scrubber_timestamp: string | null;
  highlighted_entity: string | null;
  active_file_path: string;
  active_file_content: string;
  vault_files: VaultFileEntry[];
  source_dirs?: string[];
  entity_names: string[];
  cases: CaseDrawerItem[];
  recent_mutations: RecentMutationItem[];
  latest_frame: FrameTelemetry;
  byok?: ByokConfigSnapshot;
  system_tray?: SystemTrayStatusSnapshot;
}

export interface NodeSpatialLayout {
  node_id: string;
  branch_id: string;
  case_id: string;
  tier?: string;
  track: string;
  kind: string;
  class: NodeClass;
  maturity?: NodeMaturity;
  rank: number;
  status: string;
  mesh_shape: string;
  event_time: string | null;
  recorded_at: string;
  invalidated_at: string | null;
  content: string;
  line_number: number;
  sources?: string[];
  entities?: string[];
  is_folded?: boolean;
  is_branch_step?: boolean;
  pos_2d: { x: number; y: number; z: number };
  pos_2_5d: { x: number; y: number; z: number };
  pos_3d: { x: number; y: number; z: number };
}

export interface SceneEdge {
  source_id: string;
  target_id: string;
  branch_id: string;
  polarity: string;
  relation: string;
}

export interface TimelineKeyframePoint {
  date: string | null;
  label: string;
  summary: string;
  factCount: number;
  noteCount: number;
  decisionCount: number;
  falsifiedCount: number;
  nodeIds: string[];
}

export type WhatIfFocusTarget =
  | { kind: "branch"; branchId: string; pivotNodeId?: string }
  | { kind: "compare-all" }
  | { kind: "main"; pivotNodeId?: string; fromCompareAll?: boolean };

export interface MutationRecord {
  source_move?: { from: string; to: string };
  mutation_id: string;
  case_id: string;
  file_path: string;
  source_channel: string;
  summary: string;
  previous_markdown?: string;
  snapshot_unavailable?: boolean;
  undone: boolean;
  created_at: string;
}

export interface WorkbenchSnapshotRevisions {
  scene: number;
  files: number;
  mutations?: number;
  config?: number;
  tray?: number;
  overview?: number;
  hud?: number;
}

export interface WorkbenchSnapshot {
  revisions?: WorkbenchSnapshotRevisions;
  has_active_project?: boolean;
  active_project_id?: string;
  active_project_root?: string;
  active_mode_schema?: ModeSchemaManifest;
  projects?: Array<{
    project_id: string;
    name: string;
    mode: string;
    description: string;
    root_path?: string;
    path_missing?: boolean;
    case_count: number;
    node_count: number;
    edge_count: number;
  }>;
  active_dimension?: "2d" | "2.5d" | "3d";
  active_theme_id?: string;
  active_branch_id?: string;
  show_what_if_overlay?: boolean;
  scrubber_timestamp?: string | null;
  highlighted_entity?: string | null;
  active_file_path?: string;
  active_file_content?: string;
  vault_files?: VaultFileEntry[];
  source_dirs?: string[];
  entity_names?: string[];
  overview?: {
    active_mode?: string;
    total_cases?: number;
    active_nodes?: number;
    falsified_nodes?: number;
    stale_nodes?: number;
    total_edges?: number;
    total_principles?: number;
    branches?: string[];
    unclassified_kinds?: UnclassifiedKindUse[];
    what_if_details?: WhatIfBranchDetail[];
    recent_mutations?: MutationRecord[];
  };
  scene?: {
    what_if_steps?: Record<string, WhatIfStepPreview[]>;
    nodes: NodeSpatialLayout[];
    edges: SceneEdge[];
  };
  latest_frame?: Record<string, unknown>;
  byok?: ByokConfigSnapshot;
  system_tray?: SystemTrayStatusSnapshot;
}
