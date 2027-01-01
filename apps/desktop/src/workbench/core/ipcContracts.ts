// Workbench wire contract. Regenerate the host declarations with pnpm --filter @keystave/desktop sync:ipc.
import type { SemanticProvider } from "../../plugins/semanticRecallPlugin.ts";
import type { ExternalRecallSeedPayload, UpsertNodeInput, WhatIfBatchReceipt } from "../../piHostTools.ts";
import type {
  ModeChangePreview, ModeDraftValidation, ModeLibraryEntry, ModeSchemaManifest, ProjectDirectoryInspection,
} from "../../types.ts";
import type { CanvasThemeDraft } from "../settings/themeDraftModel.ts";
import type { RuntimeSnapshot, WorkbenchRevisions } from "./types.ts";

export type UpsertStructuredNodeInput = Omit<UpsertNodeInput, "id" | "event_time"> & {
  id: string;
  event_time?: string | null;
  is_folded?: boolean;
  recorded_at?: string;
};

export interface SemanticConfigOverridePayload {
  enabled?: boolean;
  provider?: SemanticProvider;
  base_url?: string;
  model?: string;
  reuse_byok_key?: boolean;
  api_key_env?: string;
  top_k?: number;
  min_score?: number;
  auto_index?: boolean;
  index_sources?: boolean;
}

export interface SemanticRecallStatusResult {
  enabled: boolean;
  configured: boolean;
  provider: SemanticProvider;
  base_url: string;
  model: string;
  model_key: string;
  recommended_min_score: number;
  model_state?: "ready" | "downloading" | "offline" | "missing";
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
  provider: SemanticProvider;
  model: string;
  dims: number;
  latency_ms: number;
  message: string;
  hint?: string | null;
}

export interface SemanticSyncStats {
  total_nodes: number;
  indexed_nodes: number;
  embedded_now: number;
  deleted_stale: number;
  dims: number;
  cancelled: boolean;
  source?: SemanticSourceSyncStats;
}

export interface SemanticSourceSyncStats {
  total_files: number;
  total_chunks: number;
  indexed_chunks: number;
  embedded_now: number;
  deleted_stale: number;
  cancelled: boolean;
}

interface FieldTypes {
  string: string;
  strings: string[];
  paths: string[];
  nullable: string | null;
  boolean: boolean;
  float: number;
  uint: number;
  object: Record<string, unknown>;
  dimension: "2d" | "2.5d" | "3d";
  scope: "global" | "project";
  relation: "causes" | "falsifies" | "supersedes";
  theme: CanvasThemeDraft;
  themeName: { readonly zh: string; readonly en: string } | null;
  node: UpsertStructuredNodeInput;
  nodes: UpsertStructuredNodeInput[];
  settings: SemanticConfigOverridePayload;
}

interface MainWriteReceipt {
  project_id: string;
  branch_id: "main";
  file_path: string;
  mutation_id: string;
}

// The shell forwards command results separately from the installed snapshot.
// Capture returns the upsert receipt. Frame and timing data stay on the native side.
interface Results {
  snapshot: null;
  frame: null;
  theme: null;
  created: MainWriteReceipt;
  note: MainWriteReceipt;
  organizer: Record<string, unknown>;
  capture: MainWriteReceipt & { case_id: string; upserted_node_ids: string[] };
  principle: MainWriteReceipt & { principle_id: string };
  branch: { project_id: string; branch_id: string; pivot_node_id: string; inserted_node_ids: string[] };
  nodeWrite: { node_id: string };
  stepBatch: WhatIfBatchReceipt;
  undo: null;
  schema: ModeSchemaManifest;
  revisions: WorkbenchRevisions;
  library: { modes: ModeLibraryEntry[]; active_mode_id: string };
  validation: ModeDraftValidation;
  savedMode: { entry: ModeLibraryEntry; modes: ModeLibraryEntry[] };
  deletedMode: { deleted_mode_id: string; modes: ModeLibraryEntry[] };
  preview: ModeChangePreview;
  inspection: ProjectDirectoryInspection;
  moved: { updated_citations: number };
  imported: { imported_count: number };
  tool: unknown;
  rpc: Record<string, unknown> | null;
  status: SemanticRecallStatusResult;
  key: { saved: boolean; has_embedding_api_key: boolean };
  connection: SemanticRecallTestResult;
  sync: SemanticRecallStatusResult | SemanticSyncStats;
  seeds: { seeds: ExternalRecallSeedPayload[] };
}

type Domain = keyof WorkbenchRevisions;
type Field = keyof FieldTypes | `?${keyof FieldTypes}`;
type Fields = Record<string, Field>;
// Each command declares how it selects a write target. The host consumes this same
// classification via sync-ipc-contract.mjs, including commands with no business fields.
type Access = "Project" | "Workspace" | "Global" | "View" | "Read" | "Agent" | "Mcp" | "Provider";

function command<const P extends Fields, R extends keyof Results>(
  access: Access,
  params: P, result: R, changes: readonly Domain[],
) {
  return { access, params, result, changes };
}

const projectScope = { project_id: "string", project_root: "string", branch_id: "string" } as const;
const graph = ["scene", "files", "mutations"] as const;
const project = [...graph, "config", "tray"] as const;
const mode = [...graph, "config"] as const;
const theme = ["scene", "config"] as const;
const runtime = [...graph, "tray"] as const;

// A ? marks an optional field. A | separates a canonical key and its Serde alias.
// Changes list possible command effects, excluding concurrent external edits.
export const IPC_CONTRACT = {
  set_viewport_dimension: command("View", { dimension: "dimension" }, "frame", ["scene"]),
  set_camera_orbit: command("View", { yaw: "?float", pitch: "?float" }, "frame", []),
  set_scrubber_timestamp: command("View", { timestamp: "?nullable" }, "frame", ["scene"]),
  highlight_entity_thread: command("View", { entity_name: "?nullable" }, "frame", ["scene"]),
  set_visual_theme: command("Global", { theme_id: "string" }, "theme", theme),
  save_canvas_theme: command("Global", { theme: "theme" }, "theme", theme),
  delete_canvas_theme: command("Workspace", { theme_id: "string" }, "theme", theme),
  rename_canvas_theme: command("Workspace", { theme_id: "string", new_id: "string", name: "?themeName" }, "theme", theme),
  set_active_branch: command("View", { branch_id: "?string", "show_what_if_overlay|compare_with_main": "?boolean" }, "frame", ["scene"]),

  capture_note: command("Project", { raw_text: "string" }, "note", ["files", "mutations"]),
  organizer: command("Project", {
    action: "string", enabled: "?boolean", folder: "?string", token: "?string", reason: "?string",
    include: "?strings", exclude: "?strings", entire: "?boolean", previous: "?string", new_folder: "?boolean",
    sources: "?strings", confirmed: "?boolean", decision: "?string", review_page: "?uint",
    scan: "?boolean", retrieval: "?string", proposal: "?object", provider: "?string", base_url: "?string", model: "?string",
  }, "organizer", graph),
  submit_cmd_k_dump: command("Project", {
    expected_project_id: "?string", expected_branch_id: "?string", case_id: "?string", raw_text: "string",
  }, "capture", graph),
  undo_last_mutation: command("Project", { via_agent: "?boolean", mutation_id: "?string" }, "undo", graph),
  clear_mutation_log: command("Project", projectScope, "snapshot", ["mutations"]),
  open_markdown_file: command("View", { rel_path: "string" }, "snapshot", ["files"]),
  save_markdown_file: command("Project", {
    ...projectScope,
    rel_path: "string", expected_content: "string", content: "string",
  }, "snapshot", ["files", "mutations"]),
  upsert_structured_node: command("Project", {
    case_id: "?string", branch_id: "?string", generation_id: "?string", section_heading: "?string", create_only: "?boolean",
    expected_content: "?string", expected_kind: "?string", remove_edges: "?strings", node: "node",
  }, "nodeWrite", graph),
  delete_structured_node: command("Project", { case_id: "string", node_id: "string", branch_id: "?string", generation_id: "?string" }, "snapshot", graph),
  promote_node_to_principle: command("Project", { case_id: "string", node_id: "string", principles_file: "?string" }, "snapshot", graph),

  list_mode_library: command("Read", {}, "library", []),
  validate_mode_draft: command("Read", { yaml: "string" }, "validation", []),
  save_mode_to_library: command("Global", { yaml: "string" }, "savedMode", ["config"]),
  delete_mode_from_library: command("Global", { mode_id: "string" }, "deletedMode", ["config"]),
  preview_mode_change: command("Read", { mode_id: "?string", yaml: "?string" }, "preview", []),
  apply_mode_to_project: command("Project", { mode_id: "string", yaml: "?string" }, "snapshot", mode),
  classify_unclassified_kind: command("Project", {
    kind: "string", target_class: "string", alias_to_kind: "?string", label_zh: "?string",
    label_en: "?string",
  }, "snapshot", mode),

  create_markdown_file: command("Project", { ...projectScope, case_id: "string", title: "?string" }, "created", graph),
  switch_project: command("Global", { project_id: "string", inspection_revision: "?string" }, "snapshot", project),
  inspect_project_directory: command("Read", { path: "string" }, "inspection", []),
  open_or_init_project_directory: command("Global", {
    path: "string", name: "?string", mode: "?string", description: "?string", inspection_revision: "?string",
  }, "snapshot", project),
  relocate_project_directory: command("Global", { project_id: "string", new_path: "string", reopen: "?boolean" }, "snapshot", project),
  remove_project_from_registry: command("Global", { project_id: "string" }, "snapshot", project),
  distill_principle: command("Project", {
    expected_project_id: "?string", expected_branch_id: "?string",
    principle_id: "?string", title: "?string", content: "string", tags: "?strings",
    "derived_from|linked_nodes": "?strings",
  }, "principle", graph),

  create_what_if_branch: command("Project", {
    expected_project_id: "?string", expected_branch_id: "?string",
    branch_slug: "?string", case_id: "?string", pivot_node_id: "?string", title: "?string",
    hypothesis: "?string", decision_content: "?string", initial_relation: "?relation",
  }, "branch", graph),
  promote_what_if_branch: command("Project", { via_agent: "?boolean", branch_id: "?string", branch_slug: "?string", generation_id: "?string", case_id: "?string" }, "snapshot", graph),
  discard_what_if_branch: command("Project", { branch_id: "?string", branch_slug: "?string", generation_id: "?string" }, "snapshot", graph),
  update_what_if_branch_meta: command("Project", {
    branch_id: "?string", branch_slug: "?string", generation_id: "?string", title: "?string", hypothesis: "?string",
  }, "snapshot", graph),
  clone_what_if_branch: command("Project", {
    source_branch_id: "string", branch_slug: "?string", generation_id: "?string", title: "?string", hypothesis: "?string",
  }, "snapshot", graph),
  upsert_what_if_nodes: command("Project", {
    branch_id: "string", generation_id: "string", case_id: "?string", nodes: "nodes",
  }, "stepBatch", graph),
  upsert_what_if_node: command("Project", {
    branch_id: "?string", branch_slug: "?string", generation_id: "?string", case_id: "?string", node_id: "?string",
    "kind|node_type": "?string", content: "?string", target_node_id: "?string", relation: "?string",
    expected_content: "?string", expected_kind: "?string",
    previous_target_node_id: "?string", previous_relation: "?string", require_existing: "?boolean", maturity: "?string",
    event_time: "?string", entities: "?strings", sources: "?strings", causes: "?strings",
    supports: "?strings", depends_on: "?strings", links: "?strings", falsifies: "?strings",
    supersedes: "?strings",
  }, "nodeWrite", graph),
  delete_what_if_node: command("Project", { branch_id: "?string", branch_slug: "?string", generation_id: "?string", node_id: "string" }, "snapshot", graph),
  revalidate_stale_node: command("Project", {
    case_id: "string", "node_id|target_node_id": "string", branch_id: "?string",
    revalidated_at: "?string", generation_id: "?string",
  }, "snapshot", graph),
  invalidate_node: command("Project", {
    case_id: "string", "target_node_id|node_id": "string", falsified_by_node_id: "?string",
    invalidated_at: "?string", branch_id: "?string", generation_id: "?string",
  }, "snapshot", graph),

  create_source_file: command("Project", {
    ...projectScope,
    source_id: "?string", title: "?string", content: "?string", linked_case_id: "?string",
    parent_dir: "?string",
  }, "created", ["files", "mutations"]),
  create_source_directory: command("Project", { rel_dir: "string" }, "snapshot", ["files"]),
  move_source_entry: command("Project", {
    rename_capture: "?boolean",
    "from_rel|from_rel_path": "?string", to_rel: "?string", to_dir: "?string", new_name: "?string",
  }, "moved", graph),
  trash_vault_entry: command("Project", { ...projectScope, rel_path: "string" }, "snapshot", graph),
  import_external_paths_to_source_dir: command("Project", { external_paths: "paths", target_dir: "?string" }, "imported", ["files"]),
  extract_from_source_to_case: command("Project", {
    project_id: "string", branch_id: "string",
    source_path: "?string", case_id: "?string", raw_excerpt: "?string", line_range: "?string",
  }, "snapshot", graph),

  configure_byok_provider: command("Provider", {
    scope: "?scope", override_global: "?boolean", enabled: "?boolean", provider: "?string",
    model: "?string", models: "?strings", base_url: "?string", api_key: "?nullable",
    api_key_env: "?string",
  }, "snapshot", ["config"]),
  set_app_runtime_mode: command("Global", { mode: "string" }, "snapshot", runtime),
  wake_workbench_from_tray: command("Global", {}, "snapshot", runtime),
  enter_lightweight_mcp_mode: command("Global", {}, "snapshot", ["tray"]),
  set_close_to_tray_enabled: command("Global", { enabled: "boolean" }, "snapshot", ["tray"]),
  set_active_project_mode: command("Project", { mode: "string" }, "snapshot", mode),
  project_mode_schema: command("Read", {}, "schema", []),
  rebuild_active_vault_index: command("Project", {}, "snapshot", graph),
  set_mcp_project_scope: command("Global", { scope: "string" }, "snapshot", ["config", "tray"]),
  configure_system_tray_display: command("Global", {
    icon_status_mode: "?string", menu_show_status: "?boolean", mcp_project_scope: "?string",
  }, "snapshot", ["config", "tray"]),
  set_mcp_permission: command("Global", { level: "string" }, "snapshot", ["config", "tray"]),
  set_agent_permission: command("Global", { level: "string" }, "snapshot", ["config"]),
  agent_tool_call: command("Agent", { tool: "string", arguments: "?object", project_id: "string", project_root: "string" }, "tool", graph),
  dispatch_builtin_mcp_rpc: command("Mcp", { agent_name: "?string", rpc: "?object" }, "rpc", project),

  semantic_recall_status: command("Read", { settings_override: "?settings" }, "status", []),
  semantic_recall_set_api_key: command("Workspace", { api_key: "string", base_url: "?string" }, "key", []),
  semantic_recall_test: command("Read", { settings_override: "?settings", draft_api_key: "?string" }, "connection", []),
  semantic_recall_sync: command("Project", { force_rebuild: "?boolean", wait: "?boolean", settings_override: "?settings" }, "sync", []),
  semantic_recall_seeds: command("Read", {
    branch_id: "?string", query: "?string", queries: "?strings", case_ids: "?strings", tags: "?strings",
    classes: "?strings", maturity: "?strings", as_of_time: "?string", hop_depth: "?uint",
    include_principles: "?boolean", include_folded: "?boolean", limit: "?uint",
    settings_override: "?settings",
  }, "seeds", []),
  snapshot_state: command("Read", {}, "snapshot", []),
  snapshot_revisions: command("Read", {}, "revisions", []),
} as const;

export type WorkbenchIpcCommand = keyof typeof IPC_CONTRACT;
export const WORKBENCH_IPC_COMMANDS = Object.keys(IPC_CONTRACT) as WorkbenchIpcCommand[];

type FieldValue<T> = T extends `?${infer V extends keyof FieldTypes}` ? FieldTypes[V]
  : T extends keyof FieldTypes ? FieldTypes[T] : never;
type Payload<P extends Fields> = {
  -readonly [K in keyof P as P[K] extends `?${string}` ? never : K]: FieldValue<P[K]>;
} & {
  -readonly [K in keyof P as P[K] extends `?${string}` ? K : never]?: FieldValue<P[K]>;
};

type EitherKey<A extends string, B extends string, T> =
  | (Record<A, T> & Partial<Record<B, never>>)
  | (Record<B, T> & Partial<Record<A, never>>);

type WithAliases<P extends Fields, A extends keyof P = Extract<keyof P, `${string}|${string}`>> =
  [A] extends [never] ? Payload<P>
  : A extends `${infer K}|${infer Alias}` ? Payload<Omit<P, A>> & (
      P[A] extends `?${string}` ? Partial<EitherKey<K, Alias, FieldValue<P[A]>>>
        : EitherKey<K, Alias, FieldValue<P[A]>>
    ) : never;

type CommandPayload<K extends WorkbenchIpcCommand, P extends Fields = (typeof IPC_CONTRACT)[K]["params"]> =
  K extends "dispatch_builtin_mcp_rpc" ? { agent_name?: string; rpc: Record<string, unknown> }
    | (Record<string, unknown> & { jsonrpc: string; method: string })
  : K extends "move_source_entry" ? { from_rel: string; to_rel: string; rename_capture?: boolean }
    | { from_rel_path: string; to_dir: string; new_name?: string }
  : keyof P extends never ? Record<string, never>
  : "branch_slug" extends keyof P ? "branch_id" extends keyof P
    ? WithAliases<P> & ({ branch_id: string } | { branch_slug: string }) : WithAliases<P>
  : WithAliases<P>;

export type WorkbenchIpcPayloadMap = { [K in WorkbenchIpcCommand]: CommandPayload<K> };
export type WorkbenchIpcResultMap = { [K in WorkbenchIpcCommand]: Results[(typeof IPC_CONTRACT)[K]["result"]] };

export interface IpcCallResult<K extends WorkbenchIpcCommand = WorkbenchIpcCommand> {
  snapshot: RuntimeSnapshot;
  error: string | null;
  result: WorkbenchIpcResultMap[K] | null;
}
