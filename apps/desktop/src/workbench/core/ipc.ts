// Tauri IPC bridge: `callIpc` dispatches a command and applies the returned snapshot.
import type {
  PersistedGlobalPluginStore,
  PersistedProjectPluginStore,
} from "../../plugins/pluginContracts.ts";
import { hooks } from "./hooks.ts";
import { hudStore } from "./hudStore.ts";
import {
  WORKBENCH_IPC_COMMANDS,
  type IpcCallResult,
  type WorkbenchIpcCommand,
  type WorkbenchIpcPayloadMap,
} from "./ipcContracts.ts";
import { wb } from "./state.ts";
import type {
  AgentEnvironmentProbe,
  OpenProjectTargetOutcome,
  OpenTargetDescriptor,
  OpenTargetId,
  RuntimeSnapshot,
  WorkbenchRevisions,
} from "./types.ts";

export {
  WORKBENCH_IPC_COMMANDS,
  type IpcCallResult,
  type WorkbenchIpcCommand,
  type WorkbenchIpcPayloadMap,
};

type TauriInvokeHook = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export function getTauriInvoke(): TauriInvokeHook | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    __TAURI__?: { core?: { invoke?: TauriInvokeHook } };
    __TAURI_INTERNALS__?: { invoke?: TauriInvokeHook };
  };
  return w.__TAURI__?.core?.invoke ?? w.__TAURI_INTERNALS__?.invoke ?? null;
}

/** A Tauri IPC channel: passed as a command argument, it receives the host's messages in order. */
export interface TauriChannel<T> {
  onmessage: (message: T) => void;
}

/** The global `Channel` class (`withGlobalTauri`), or null outside the desktop shell. */
export function getTauriChannelCtor(): (new <T>() => TauriChannel<T>) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    __TAURI__?: { core?: { Channel?: new <T>() => TauriChannel<T> } };
  };
  return w.__TAURI__?.core?.Channel ?? null;
}

export function isNativeTauriWindow(): boolean {
  return getTauriInvoke() !== null;
}

export function areRevisionsEqual(
  a: WorkbenchRevisions | null | undefined,
  b: WorkbenchRevisions | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    a.scene === b.scene &&
    a.files === b.files &&
    a.mutations === b.mutations &&
    a.config === b.config &&
    a.tray === b.tray
  );
}

export interface ExternalFileDropPayload {
  phase: "enter" | "over" | "drop" | "leave";
  paths: string[];
  x: number;
  y: number;
}

export async function pickProjectDirectory(): Promise<string | null> {
  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) return null;
  const raw = await tauriInvoke("pick_project_directory", {});
  return typeof raw === "string" && raw.trim().length > 0 ? raw : null;
}

export async function revealInFileManager(relPath?: string | null): Promise<void> {
  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) return;
  await tauriInvoke("reveal_in_file_manager", { relPath: relPath ?? null });
}

export async function listOpenTargets(): Promise<OpenTargetDescriptor[] | null> {
  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) return null;
  const result = await tauriInvoke("list_open_targets");
  return Array.isArray(result) ? (result as OpenTargetDescriptor[]) : [];
}

export async function openProjectWithTarget(
  targetId: OpenTargetId,
): Promise<OpenProjectTargetOutcome | null> {
  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) return null;
  const result = await tauriInvoke("open_project_with_target", { targetId });
  return result as OpenProjectTargetOutcome;
}

export async function setNativeAppZoom(factor: number): Promise<number | null> {
  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) return null;
  const result = await tauriInvoke("set_app_zoom", { factor });
  return typeof result === "number" && Number.isFinite(result) ? result : null;
}

interface RawPluginStateBundle {
  global?: {
    version?: number;
    enabled_map?: Record<string, boolean>;
    settings?: Record<string, Record<string, unknown>>;
    kv?: Record<string, Record<string, unknown>>;
  };
  project?: {
    version?: number;
    settings?: Record<string, Record<string, unknown>>;
    kv?: Record<string, Record<string, unknown>>;
  };
  project_id?: string | null;
}

export async function loadPluginHostState(projectId?: string | null): Promise<{
  global: PersistedGlobalPluginStore;
  project: PersistedProjectPluginStore;
  projectId: string | null;
}> {
  const empty = {
    global: { version: 1, enabledMap: {}, settings: {}, kv: {} } satisfies PersistedGlobalPluginStore,
    project: { version: 1, settings: {}, kv: {} } satisfies PersistedProjectPluginStore,
    projectId: null as string | null,
  };
  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) return empty;
  try {
    const raw = (await tauriInvoke("plugin_state_load", {
      projectId: projectId ?? null,
    })) as RawPluginStateBundle | null | undefined;
    if (!raw || typeof raw !== "object" || !raw.global || typeof raw.global !== "object") {
      return empty;
    }
    return {
      global: {
        version: typeof raw.global.version === "number" ? raw.global.version : 1,
        enabledMap: { ...(raw.global.enabled_map ?? {}) },
        settings: { ...(raw.global.settings ?? {}) },
        kv: { ...(raw.global.kv ?? {}) },
      },
      project: {
        version: typeof raw.project?.version === "number" ? raw.project.version : 1,
        settings: { ...(raw.project?.settings ?? {}) },
        kv: { ...(raw.project?.kv ?? {}) },
      },
      projectId: typeof raw.project_id === "string" && raw.project_id ? raw.project_id : null,
    };
  } catch {
    return empty;
  }
}

export async function savePluginHostState(
  scope: "global" | "project",
  data: PersistedGlobalPluginStore | PersistedProjectPluginStore,
  projectId?: string | null,
): Promise<void> {
  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) return;
  if (scope === "global") {
    const g = data as PersistedGlobalPluginStore;
    await tauriInvoke("plugin_state_save", {
      scope: "global",
      projectId: null,
      data: {
        version: g.version ?? 1,
        enabled_map: g.enabledMap ?? {},
        settings: g.settings ?? {},
        kv: g.kv ?? {},
      },
    });
    return;
  }
  const p = data as PersistedProjectPluginStore;
  await tauriInvoke("plugin_state_save", {
    scope: "project",
    projectId: projectId ?? null,
    data: {
      version: p.version ?? 1,
      settings: p.settings ?? {},
      kv: p.kv ?? {},
    },
  });
}

export async function probeAgentEnvironment(): Promise<AgentEnvironmentProbe | null> {
  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) return null;
  try {
    const result = await tauriInvoke("probe_agent_environment", {});
    return result && typeof result === "object" ? (result as AgentEnvironmentProbe) : null;
  } catch {
    return null;
  }
}

export const HOST_REVISIONS_CHANGED_EVENT = "ks://revisions-changed";

export async function listenExternalFileDrop(
  handler: (payload: ExternalFileDropPayload) => void,
): Promise<(() => void) | null> {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    __TAURI__?: {
      event?: {
        listen?: <T>(
          eventName: string,
          cb: (event: { payload: T }) => void,
        ) => Promise<() => void>;
      };
    };
  };
  const listen = w.__TAURI__?.event?.listen;
  if (!listen) return null;
  return listen<ExternalFileDropPayload>("ks://external-file-drop", (ev) => {
    if (ev?.payload) {
      handler(ev.payload);
    }
  });
}

export async function listenHostRevisionsChanged(
  handler: (revisions: WorkbenchRevisions) => void,
): Promise<(() => void) | null> {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    __TAURI__?: {
      event?: {
        listen?: <T>(
          eventName: string,
          cb: (event: { payload: T }) => void,
        ) => Promise<() => void>;
      };
    };
  };
  const listen = w.__TAURI__?.event?.listen;
  if (!listen) return null;
  return listen<WorkbenchRevisions>(HOST_REVISIONS_CHANGED_EVENT, (ev) => {
    const rev = ev?.payload;
    if (rev && typeof rev === "object" && typeof rev.scene === "number") {
      handler(rev);
    }
  });
}

let lastSyncedSnapshotDigest = "";

export function computeSnapshotUiDigest(snap: Partial<RuntimeSnapshot> | null | undefined): string {
  if (!snap) return "";
  const hasProjFlag = snap.has_active_project === false ? "0" : "1";
  const sourceDirsSig = (snap.source_dirs ?? []).join(",");
  const modeSig = `${snap.active_mode_schema?.id ?? ""}:${Object.keys(snap.active_mode_schema?.kinds ?? {}).length}:${(snap.overview?.unclassified_kinds ?? []).map((u) => `${u.kind}:${u.count}`).join(",")}`;
  const r = snap.revisions;
  if (r) {
    return [
      `${r.scene}:${r.files}:${r.mutations}:${r.config}:${r.tray}`,
      modeSig,
      `${snap.agent_permission ?? ""}:${snap.mcp_permission ?? ""}`,
      `${snap.byok?.secret_storage?.backend ?? ""}:${snap.byok?.secret_storage?.error ?? ""}`,
      hasProjFlag,
      snap.active_project_id ?? "",
      snap.active_project_root ?? "",
      snap.active_dimension ?? "",
      snap.active_theme_id ?? "",
      snap.canvas_theme_catalog?.revision ?? "",
      snap.active_branch_id ?? "",
      snap.show_what_if_overlay ? "1" : "0",
      snap.scrubber_timestamp ?? "LIVE",
      snap.highlighted_entity ?? "",
      snap.active_file_path ?? "",
      String((snap.active_file_content ?? "").length),
      sourceDirsSig,
    ].join("||");
  }
  const projSig = (snap.projects ?? [])
    .map(
      (p) =>
        `${p.project_id}:${p.name}:${p.case_count}:${p.mode}:${p.path_missing ? 1 : 0}:${p.root_path ?? ""}`,
    )
    .join(",");
  const filesSig = (snap.vault_files ?? [])
    .map((f) => `${f.rel_path}:${f.kind}:${f.title}`)
    .join(",");
  const entitiesSig = (snap.entity_names ?? []).join(",");
  const mutsSig = (snap.overview?.recent_mutations ?? [])
    .map((m) => `${m.mutation_id}:${m.undone ? 1 : 0}`)
    .join(",");
  const wiSig = (snap.overview?.what_if_details ?? [])
    .map((w) => `${w.branch_id}:${w.node_count}:${w.title}`)
    .join(",");
  const nodes = snap.scene?.nodes ?? [];
  const edges = snap.scene?.edges ?? [];
  const nodesSig = `${nodes.length}:${nodes.map((n) => `${n.node_id}:${n.kind ?? ""}:${n.class ?? ""}:${n.maturity ?? ""}:${n.status}:${n.branch_id}:${n.content ?? ""}`).join(",")}`;
  const edgesSig = `${edges.length}:${edges.map((e) => `${e.source_id}->${e.target_id}:${e.relation ?? ""}:${e.branch_id ?? ""}`).join(",")}`;
  const tray = snap.system_tray;
  const traySig = tray
    ? `${tray.runtime_mode}:${tray.window_visible ? 1 : 0}:${tray.mcp_call_count}:${tray.last_mcp_tool ?? ""}:${tray.mcp_project_scope ?? ""}:${tray.tray_icon_status_mode ?? ""}:${tray.tray_menu_show_status ? 1 : 0}`
    : "";
  const agentPermission = `${snap.agent_permission ?? ""}:${snap.mcp_permission ?? ""}`;
  const byok = snap.byok;
  const byokSig = byok
    ? `${byok.byok_configured ? 1 : 0}:${byok.project_override_enabled ? 1 : 0}:${byok.effective_config?.enabled ? 1 : 0}:${byok.effective_config?.provider ?? ""}:${byok.effective_config?.model ?? ""}:${(byok.effective_config?.models ?? []).join(",")}`
    : "";
  return [
    agentPermission,
    modeSig,
    hasProjFlag,
    snap.active_project_id ?? "",
    snap.active_project_root ?? "",
    projSig,
    snap.active_dimension ?? "",
    snap.active_theme_id ?? "",
    snap.canvas_theme_catalog?.revision ?? "",
    snap.active_branch_id ?? "",
    snap.show_what_if_overlay ? "1" : "0",
    snap.scrubber_timestamp ?? "LIVE",
    snap.highlighted_entity ?? "",
    snap.active_file_path ?? "",
    String((snap.active_file_content ?? "").length),
    snap.active_file_content ?? "",
    filesSig,
    sourceDirsSig,
    entitiesSig,
    mutsSig,
    wiSig,
    nodesSig,
    edgesSig,
    traySig,
    byokSig,
  ].join("||");
}

export async function fetchSnapshotRevisions(): Promise<WorkbenchRevisions | null> {
  if (typeof window === "undefined") {
    return wb.SNAP?.revisions ? { ...wb.SNAP.revisions } : wb.lastSyncedRevisions;
  }
  const tauriInvoke = getTauriInvoke();
  if (tauriInvoke) {
    try {
      const raw = await tauriInvoke("snapshot_revisions", {});
      if (raw && typeof raw === "object" && "scene" in raw) {
        return raw as WorkbenchRevisions;
      }
    } catch {
      const raw = await tauriInvoke("dispatch_ipc", {
        command: "snapshot_revisions",
        payload: {},
      });
      if (raw && typeof raw === "object" && "scene" in raw) {
        return raw as WorkbenchRevisions;
      }
    }
    return null;
  }
  return null;
}

const revisionDomains = ["scene", "files", "mutations", "config", "tray"] as const;

// Host counters are monotone across project switches. A single larger counter cannot
// compensate for an older one in another domain.
function covers(a: WorkbenchRevisions, b: WorkbenchRevisions): boolean {
  return revisionDomains.every((key) => a[key] >= b[key]);
}

function appliedRevisions(): WorkbenchRevisions | null {
  return areRevisionsEqual(wb.SNAP?.revisions, wb.lastSyncedRevisions)
    ? wb.lastSyncedRevisions
    : null;
}

type SnapshotSync = { changed: boolean; snapshot: RuntimeSnapshot | null };
let inFlightRevisionSync: {
  target: WorkbenchRevisions;
  request: Promise<SnapshotSync>;
} | null = null;

/** Coalesce duplicate pushes, checking a newer notification again after the pending read. */
export async function syncSnapshotOnHostRevisions(
  nextRevisions: WorkbenchRevisions,
): Promise<SnapshotSync> {
  const applied = appliedRevisions();
  if (applied && covers(applied, nextRevisions)) {
    return { changed: false, snapshot: wb.SNAP };
  }
  if (inFlightRevisionSync) {
    const { target, request } = inFlightRevisionSync;
    if (covers(target, nextRevisions)) return request;
    await request;
    return syncSnapshotOnHostRevisions(nextRevisions);
  }
  const request = callIpc("snapshot_state", {})
    .then((snapshot) => ({ changed: true, snapshot }))
    .finally(() => { inFlightRevisionSync = null; });
  inFlightRevisionSync = { target: nextRevisions, request };
  return request;
}

/** Poll and push share a single read when the same host write triggers both. */
export async function pollSnapshotIfChanged(): Promise<SnapshotSync> {
  const next = appliedRevisions() ? await fetchSnapshotRevisions() : null;
  if (next) return syncSnapshotOnHostRevisions(next);
  return { changed: true, snapshot: await callIpc("snapshot_state", {}) };
}

type OptionalPayloadCommands = {
  [K in WorkbenchIpcCommand]: Record<string, never> extends WorkbenchIpcPayloadMap[K] ? K : never;
}[WorkbenchIpcCommand];

export async function callIpc<K extends OptionalPayloadCommands>(
  command: K,
  payload?: WorkbenchIpcPayloadMap[K],
): Promise<RuntimeSnapshot>;
export async function callIpc<K extends WorkbenchIpcCommand>(
  command: K,
  payload: WorkbenchIpcPayloadMap[K],
): Promise<RuntimeSnapshot>;
export async function callIpc(
  command: WorkbenchIpcCommand,
  payload: Record<string, unknown> = {},
): Promise<RuntimeSnapshot> {
  return (await callDynamicIpcResult(command, payload)).snapshot;
}

/** The host's message for a command that failed (`dispatch_ipc` answers `{ snapshot, error }`), else `null`. */
function ipcErrorOf(raw: unknown): string | null {
  const error = raw && typeof raw === "object" ? (raw as { error?: unknown }).error : undefined;
  return typeof error === "string" && error.length > 0 ? error : null;
}

/** A command's own answer next to its snapshot (`{ snapshot, result }`, e.g. `agent_tool_call`). */
function ipcValueOf(raw: unknown): unknown {
  return raw && typeof raw === "object" && "result" in raw ? (raw as { result: unknown }).result : null;
}

/**
 * `callIpc`, plus the host's error message when the command itself failed (the snapshot still
 * applies) and the command's own `result`, if it returns one.
 */
export async function callIpcResult<K extends OptionalPayloadCommands>(
  command: K,
  payload?: WorkbenchIpcPayloadMap[K],
): Promise<IpcCallResult<K>>;
export async function callIpcResult<K extends WorkbenchIpcCommand>(
  command: K,
  payload: WorkbenchIpcPayloadMap[K],
): Promise<IpcCallResult<K>>;
export async function callIpcResult(
  command: WorkbenchIpcCommand,
  payload: Record<string, unknown> = {},
): Promise<IpcCallResult> {
  return callDynamicIpcResult(command, payload);
}

type WireSnapshot = Partial<RuntimeSnapshot> & {
  snapshot_omitted?: boolean;
  scene_omitted?: boolean;
  files_omitted?: boolean;
};

type SnapshotBase = Pick<RuntimeSnapshot,
  "active_project_id" | "active_project_root" | "has_active_project" | "active_file_path"
>;

function sameProject(a: SnapshotBase, b: WireSnapshot): boolean {
  return a.active_project_id === b.active_project_id &&
    a.active_project_root === b.active_project_root &&
    (a.has_active_project !== false) === (b.has_active_project !== false);
}

function hydrateDeltaSnapshot(
  data: WireSnapshot,
  base: SnapshotBase | null,
  known: WorkbenchRevisions | undefined,
): RuntimeSnapshot | null {
  const current = wb.SNAP;
  if (data.scene_omitted || data.files_omitted) {
    const applied = appliedRevisions();
    const next = data.revisions;
    if (!base || !current || !known || !applied || !next ||
        !sameProject(base, data) || !sameProject(current, data)) return null;

    // An omitted domain must be the one advertised at dispatch AND still in memory.
    data = { ...data };
    if (data.scene_omitted) {
      if (next.scene !== known.scene || known.scene !== applied.scene) return null;
      data.scene = current.scene;
      delete data.scene_omitted;
    }
    if (data.files_omitted) {
      if (next.files !== known.files || known.files !== applied.files ||
          base.active_file_path !== data.active_file_path ||
          current.active_file_path !== data.active_file_path) return null;
      data.vault_files = current.vault_files;
      data.source_dirs = current.source_dirs;
      data.active_file_content = current.active_file_content;
      delete data.files_omitted;
    }
  }
  if (data.revisions && (!Array.isArray(data.scene?.nodes) || !Array.isArray(data.scene?.edges) ||
      !Array.isArray(data.vault_files) ||
      typeof data.active_file_content !== "string")) return null;
  return data as RuntimeSnapshot;
}

// The host's slim_view_snapshot omits the graph even when the view itself increments
// scene. Only accept increments fully accounted for by this command's view patch.
function isViewPatch(command: string, data: WireSnapshot, known: WorkbenchRevisions): boolean {
  const next = data.revisions;
  if (!next || next.files !== known.files || next.mutations !== known.mutations ||
      next.tray !== known.tray) return false;
  if (command === "set_visual_theme") {
    return typeof data.active_theme_id === "string" &&
      next.config === known.config + 1 && next.scene === known.scene + 1;
  }
  if (next.config !== known.config || next.scene > known.scene + 1) return false;
  switch (command) {
    case "set_camera_orbit": return next.scene === known.scene;
    case "set_viewport_dimension": return typeof data.active_dimension === "string";
    case "set_scrubber_timestamp": return "scrubber_timestamp" in data;
    case "highlight_entity_thread": return "highlighted_entity" in data;
    default: return false;
  }
}

function patchView(current: RuntimeSnapshot, data: WireSnapshot): void {
  if (data.latest_frame) current.latest_frame = data.latest_frame;
  if (data.active_dimension) current.active_dimension = data.active_dimension;
  if (data.active_theme_id) current.active_theme_id = data.active_theme_id;
  if ("scrubber_timestamp" in data) current.scrubber_timestamp = data.scrubber_timestamp ?? null;
  if ("highlighted_entity" in data) current.highlighted_entity = data.highlighted_entity ?? null;
  current.revisions = data.revisions;
}

// Request order breaks ties only (e.g. two frames at the same revision). A newer
// host revision wins even if its request was dispatched first.
let requestSequence = 0;
let lastAppliedSequence = 0;

/** Return false for an unsafe delta. Never advance the ACK before installing the data. */
function applyReply(
  raw: unknown,
  command: string,
  sequence: number,
  base: SnapshotBase | null,
  known?: WorkbenchRevisions,
): boolean {
  const envelope = raw as (WireSnapshot & { snapshot?: WireSnapshot | null }) | null;
  const data = envelope?.snapshot ?? envelope;
  if (!data || typeof data !== "object") return false;
  const current = wb.SNAP;
  const next = data.revisions;
  if (next && !revisionDomains.every((key) => Number.isSafeInteger(next[key]) && next[key] >= 0)) return false;
  if (current?.revisions && next && !covers(next, current.revisions)) {
    // Ignore genuinely old responses. Conflicting domains require a full read.
    return covers(current.revisions, next);
  }
  if (sequence < lastAppliedSequence && (!next || areRevisionsEqual(current?.revisions, next))) return true;

  let snapshot: RuntimeSnapshot;
  if (data.snapshot_omitted) {
    // Result-only commands (including read errors) carry no state to apply.
    if (!next) return !("active_dimension" in data || "active_theme_id" in data ||
        "scrubber_timestamp" in data || "highlighted_entity" in data);
    const applied = appliedRevisions();
    if (!known || !isViewPatch(command, data, known)) return areRevisionsEqual(next, applied);
    if (!base || !current || !sameProject(base, current) || !areRevisionsEqual(known, applied)) return false;
    if (command === "set_camera_orbit") {
      // Telemetry changes on every drag. Avoid both a UI digest and a HUD render.
      if (data.latest_frame) current.latest_frame = data.latest_frame;
      lastAppliedSequence = sequence;
      return true;
    }
    patchView(current, data);
    snapshot = current;
  } else {
    if (current?.revisions && !next) return false;
    const hydrated = hydrateDeltaSnapshot(data, base, known);
    if (!hydrated) return false;
    snapshot = hydrated;
  }
  if (command === "set_scrubber_timestamp" && wb.pendingScrubberTimestamp !== undefined &&
      base && sameProject(base, snapshot)) {
    snapshot.scrubber_timestamp = wb.pendingScrubberTimestamp;
  }

  lastAppliedSequence = sequence;
  const digest = computeSnapshotUiDigest(snapshot);
  if (command === "snapshot_state" && current && digest === lastSyncedSnapshotDigest &&
      (!next || (known && areRevisionsEqual(appliedRevisions(), next)))) {
    if (snapshot.latest_frame) current.latest_frame = snapshot.latest_frame;
    return true;
  }
  wb.SNAP = snapshot;
  wb.lastSyncedRevisions = next ? { ...next } : null;
  lastSyncedSnapshotDigest = digest;
  hudStore.getState().setSnapshot(snapshot);
  hooks.onSnapshotApplied(snapshot, command);
  return true;
}

/**
 * Dynamic variant of `callIpcResult` for bridges (`agentRuntime.ts`) that forward validated
 * command strings chosen at runtime.
 */
export async function callDynamicIpcResult(
  command: string,
  payload: Record<string, unknown> = {},
): Promise<IpcCallResult> {
  if (command === "snapshot_revisions") {
    const result = await fetchSnapshotRevisions();
    return { snapshot: wb.SNAP as RuntimeSnapshot, error: null, result };
  }
  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) {
    if (typeof window === "undefined" && wb.SNAP?.revisions) {
      wb.lastSyncedRevisions = { ...wb.SNAP.revisions };
    }
    return { snapshot: wb.SNAP as RuntimeSnapshot, error: null, result: null };
  }

  const sequence = ++requestSequence;
  const base = wb.SNAP && {
    active_project_id: wb.SNAP.active_project_id,
    active_project_root: wb.SNAP.active_project_root,
    has_active_project: wb.SNAP.has_active_project,
    active_file_path: wb.SNAP.active_file_path,
  };
  const applied = appliedRevisions();
  const knownRevisions = applied ? { ...applied } : undefined;
  const raw = await tauriInvoke("dispatch_ipc", knownRevisions
    ? { command, payload, knownRevisions }
    : { command, payload });
  // A bridge call with no reply carries no snapshot or revisions to install.
  if (raw != null && !applyReply(raw, command, sequence, base, knownRevisions)) {
    // Retry only the read, never the command (which may have written to disk).
    const retrySequence = ++requestSequence;
    const full = await tauriInvoke("dispatch_ipc", { command: "snapshot_state", payload: {} });
    if (!applyReply(full, command, retrySequence, base)) {
      throw new Error("Host did not provide a complete workbench snapshot");
    }
  }
  return { snapshot: wb.SNAP as RuntimeSnapshot, error: ipcErrorOf(raw), result: ipcValueOf(raw) };
}
