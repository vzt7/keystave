// Snapshot, layout and HUD types shared across the workbench modules.
import type {
  AgentEnvironmentProbe,
  ModeChangePreview,
  ModeDraftValidation,
  ModeKindSpec,
  ModeLibraryEntry,
  ModeLocalizedText,
  ModeSchemaManifest,
  NodeClass,
  NodeMaturity,
  ProjectDirectoryInspection,
  SchemaFinding,
  SourceFileSummary,
  SourceInventorySummary,
  SystemTrayStatusSnapshot,
  TimelineKeyframePoint,
  UnclassifiedKindUse,
  WhatIfBranchDetail,
  WhatIfStepPreview,
} from "../../types.ts";
import type { CanvasThemeCatalogSnapshot } from "../canvas/theme/themeTypes.ts";

export type {
  AgentEnvironmentProbe,
  ModeChangePreview,
  ModeDraftValidation,
  ModeKindSpec,
  ModeLibraryEntry,
  ModeLocalizedText,
  ModeSchemaManifest,
  NodeClass,
  NodeMaturity,
  ProjectDirectoryInspection,
  SchemaFinding,
  SourceFileSummary,
  SourceInventorySummary,
  TimelineKeyframePoint,
  UnclassifiedKindUse,
};

interface Vec3 {
  x: number;
  y: number;
  z: number;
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
  status_changes?: readonly { day: string; status: "active" | "falsified" | "stale" }[];
  content: string;
  line_number: number;
  sources?: string[];
  entities?: string[];
  is_folded?: boolean;
  is_branch_step?: boolean;
  pos_2d: Vec3;
  pos_2_5d: Vec3;
  pos_3d: Vec3;
}

export interface EdgeCurveLayout {
  source_id: string;
  target_id: string;
  branch_id: string;
  polarity: string;
  relation: string;
}

export interface VaultFileEntry {
  rel_path: string;
  id: string;
  title: string;
  kind: string;
}

export interface ProjectSummary {
  project_id: string;
  name: string;
  mode: string;
  description: string;
  root_path?: string;
  path_missing?: boolean;
  case_count: number;
  node_count: number;
  edge_count: number;
}

/** One models.dev entry the host's `byok_catalog_models` command returns. */
export interface ByokCatalogModel {
  id: string;
  name: string;
  reasoning: boolean;
  tool_call?: boolean;
  /** Context window in tokens, `0` when unknown. */
  context: number;
  release_date?: string;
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

export interface RouterSectionSnapshot {
  enabled?: boolean;
  provider: string;
  model: string;
  models?: string[];
  base_url: string;
  /** The host keeps the key; the HUD only sees boolean presence (`api_key_set`), never any characters of the key. */
  api_key_set?: boolean;
  api_key_hint?: string;
  /** Stored key, or an `api_key_env` variable the host can resolve */
  api_key_available?: boolean;
  api_key_env: string;
  override_global?: boolean;
}

export interface WorkbenchRevisions {
  scene: number;
  files: number;
  mutations: number;
  config: number;
  tray: number;
}

export interface RuntimeSnapshot {
  revisions?: WorkbenchRevisions;
  has_active_project?: boolean;
  read_only_newer_format?: boolean;
  project_config_unreadable?: boolean;
  active_project_id: string;
  active_project_root?: string;
  active_mode_schema?: ModeSchemaManifest;
  projects: ProjectSummary[];
  active_dimension: "2d" | "2.5d" | "3d";
  active_theme_id: string;
  active_branch_id: string;
  show_what_if_overlay: boolean;
  scrubber_timestamp: string | null;
  highlighted_entity: string | null;
  active_file_path: string;
  active_file_content: string;
  vault_files: VaultFileEntry[];
  source_dirs?: string[];
  entity_names: string[];
  system_tray?: SystemTrayStatusSnapshot;
  /** `[agent] permission`: read_only | confirm_writes | confirm_risky | autonomous. */
  agent_permission?: string;
  /** `[mcp] permission`: read_only | confirm_writes | allow_writes. */
  mcp_permission?: string;
  byok?: {
    byok_configured?: boolean;
    global_config: RouterSectionSnapshot;
    project_override_enabled: boolean;
    project_config: RouterSectionSnapshot;
    effective_config: RouterSectionSnapshot;
    api_key_env_present: boolean;
    secret_storage?: SecretStorageStatus;
  };
  overview: {
    active_mode?: string;
    total_cases: number;
    active_nodes: number;
    falsified_nodes: number;
    stale_nodes: number;
    total_edges: number;
    total_principles: number;
    branches: string[];
    unclassified_kinds?: UnclassifiedKindUse[];
    schema_findings?: SchemaFinding[];
    what_if_details?: WhatIfBranchDetail[];
    source_inventory?: SourceInventorySummary;
    recent_mutations: Array<{
      source_move?: { from: string; to: string };
      canvas_target?: {
        inherited?: boolean;
        branch_id: string;
        generation_id: string;
        node_ids: string[];
        principle_ids: string[];
        principles_set: string;
      };
      mutation_id: string;
      case_id: string;
      file_path: string;
      source_channel: string;
      summary: string;
      previous_markdown?: string;
      snapshot_unavailable?: boolean;
      undone: boolean;
      created_at: string;
    }>;
  };
  latest_frame: {
    frame_time_micros: number;
    node_count: number;
    edge_count: number;
    active_visible_nodes_at_scrubber: number;
    restored_falsified_nodes_at_scrubber: number;
  };
  scene: {
    what_if_steps?: Record<string, WhatIfStepPreview[]>;
    nodes: NodeSpatialLayout[];
    edges: EdgeCurveLayout[];
    /** `@entity` thread ribbons (main branch): entity name -> node ids that mention it. */
    entity_ribbons?: Record<string, { entity_name: string; node_ids: string[] }>;
  };
  /** Built-in and vault canvas themes; absent from the browser build's mock snapshots. */
  canvas_theme_catalog?: CanvasThemeCatalogSnapshot;
}

// ── Comprehensive Multi-Language (i18n) System (`zh` ⇄ `en`) ──
export type LangCode = "zh" | "en";

export type SemanticLayoutAlgorithmId =
  | "dag_layered"
  | "chronological"
  | "radial_hub"
  | "compact_matrix";

export type VolumetricLayoutAlgorithmId =
  | "3d_stratified"
  | "3d_force_galaxy"
  | "3d_chronos_helix"
  | "3d_lattice";

export type LayoutAlgorithmId =
  | SemanticLayoutAlgorithmId
  | VolumetricLayoutAlgorithmId
  | (string & {});

export const SEMANTIC_LAYOUT_ALGORITHMS: readonly SemanticLayoutAlgorithmId[] = [
  "dag_layered",
  "chronological",
  "radial_hub",
  "compact_matrix",
];

export function isSemanticLayoutAlgo(algo: string): algo is SemanticLayoutAlgorithmId {
  return (
    algo === "dag_layered" ||
    algo === "chronological" ||
    algo === "radial_hub" ||
    algo === "compact_matrix"
  );
}

export function isBuiltinLayoutAlgo(algo: string): boolean {
  return isSemanticLayoutAlgo(algo) || isVolumetric3DLayoutAlgo(algo);
}

export function isVolumetric3DLayoutAlgo(algo: string): algo is VolumetricLayoutAlgorithmId {
  return (
    algo === "3d_stratified" ||
    algo === "3d_force_galaxy" ||
    algo === "3d_chronos_helix" ||
    algo === "3d_lattice"
  );
}

/** Normalizes any legacy volumetric `3d_*` layout ID to its orthogonal semantic counterpart. */
export function normalizeSemanticLayoutAlgo(algo: LayoutAlgorithmId): LayoutAlgorithmId {
  if (algo === "3d_stratified") return "dag_layered";
  if (algo === "3d_chronos_helix") return "chronological";
  if (algo === "3d_force_galaxy") return "radial_hub";
  if (algo === "3d_lattice") return "compact_matrix";
  return algo;
}

/**
 * Resolves the concrete spatial solver algorithm for a semantic layout and active space mode:
 * - Planar (`2d` / `2.5d`): keeps the semantic planar layout (`dag_layered`, `chronological`, `radial_hub`, `compact_matrix`).
 * - Volumetric (`3d` space): automatically elevates to its 3D counterpart (`3d_stratified`, `3d_chronos_helix`,
 *   `3d_force_galaxy`, `3d_lattice`).
 * - Plugin layouts (`canvas.layout`) pass through untouched.
 */
export function resolveEffectiveLayoutSolverAlgo(
  algo: LayoutAlgorithmId,
  volumetric: boolean,
): LayoutAlgorithmId {
  if (!volumetric) {
    return isVolumetric3DLayoutAlgo(algo) ? normalizeSemanticLayoutAlgo(algo) : algo;
  }
  if (algo === "dag_layered") return "3d_stratified";
  if (algo === "chronological") return "3d_chronos_helix";
  if (algo === "radial_hub") return "3d_force_galaxy";
  if (algo === "compact_matrix") return "3d_lattice";
  return algo;
}

export type CanvasSpaceMode = "2d" | "2.5d" | "3d";

export type ViewPresetId =
  | "2d_workflow"
  | "3d_iso"
  | "3d_low"
  | "3d_west"
  | "3d_top"
  | "3d_space_iso"
  | "3d_space_horizon"
  | "3d_space_zenith";

export function isVolumetric3DViewPreset(preset: string): boolean {
  return (
    preset === "3d_space_iso" ||
    preset === "3d_space_horizon" ||
    preset === "3d_space_zenith"
  );
}

export function isTabletop25DViewPreset(preset: string): boolean {
  return (
    preset === "3d_iso" ||
    preset === "3d_low" ||
    preset === "3d_west" ||
    preset === "3d_top"
  );
}

export function resolveCanvasSpaceMode(preset: ViewPresetId): CanvasSpaceMode {
  if (preset === "2d_workflow") return "2d";
  if (isVolumetric3DViewPreset(preset)) return "3d";
  return "2.5d";
}
export type EdgeIntensityMode = "focus_reactive" | "minimal" | "full";
export type TerritoryPaddingMode = "compact" | "standard" | "spacious" | "wide";

export const LAYOUT_SPACING_PRESETS: readonly TerritoryPaddingMode[] = [
  "compact",
  "standard",
  "spacious",
  "wide",
];

export function isLayoutSpacingPreset(value: unknown): value is TerritoryPaddingMode {
  return (
    value === "compact" ||
    value === "standard" ||
    value === "spacious" ||
    value === "wide"
  );
}

// ── Resizable & Collapsible Left Document Sidebar (`#ks-sidebar` & `#ks-ribbon`) ──
export type SidebarTabId = "docs" | "entities" | "mutations" | (string & {});
export type CanvasDocScopeMode = "project" | "file";

export type SettingsModalTabId = "workspace" | "byok" | "mcp" | "plugins" | "about";
export type ByokScopeViewId = "global" | "project";
export type ByokProjectPolicyId = "inherit" | "custom";

export type OpenTargetId =
  | "finder"
  | "explorer"
  | "file_manager"
  | "obsidian"
  | "typora"
  | "ghostty"
  | "warp"
  | "iterm2"
  | "terminal"
  | "windows_terminal"
  | "powershell"
  | "kitty"
  | "alacritty"
  | "gnome_terminal"
  | "konsole";

export type OpenTargetCategory = "file_manager" | "notes" | "terminal";

export interface OpenTargetDescriptor {
  id: OpenTargetId;
  label: string;
  category: OpenTargetCategory;
  obsidian_vault_registered?: boolean;
}

export interface OpenProjectTargetOutcome {
  target_id: OpenTargetId;
  launched: boolean;
  obsidian_vault_registered?: boolean;
}
