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

let inFlightRevisionSync: Promise<{
  changed: boolean;
  snapshot: RuntimeSnapshot | null;
}> | null = null;

/**
 * Reacts to a host `ks://revisions-changed` push event: returns at once when `lastSyncedRevisions`
 * already matches, and otherwise coalesces concurrent syncs into one `snapshot_state` fetch.
 */
export async function syncSnapshotOnHostRevisions(
  nextRevisions: WorkbenchRevisions,
): Promise<{ changed: boolean; snapshot: RuntimeSnapshot | null }> {
  if (
    wb.SNAP &&
    wb.lastSyncedRevisions &&
    areRevisionsEqual(wb.lastSyncedRevisions, nextRevisions)
  ) {
    return { changed: false, snapshot: wb.SNAP };
  }
  if (inFlightRevisionSync) {
    return inFlightRevisionSync;
  }
  inFlightRevisionSync = (async () => {
    const snap = await callIpc("snapshot_state", {});
    return { changed: true, snapshot: snap };
  })().finally(() => {
    inFlightRevisionSync = null;
  });
  return inFlightRevisionSync;
}

/**
 * Polls the host's 5-field `WorkbenchRevisions` first and only fetches `snapshot_state` when any
 * domain revision counter changed.
 */
export async function pollSnapshotIfChanged(): Promise<{
  changed: boolean;
  snapshot: RuntimeSnapshot | null;
}> {
  if (!wb.SNAP || !wb.lastSyncedRevisions) {
    const snap = await callIpc("snapshot_state", {});
    return { changed: true, snapshot: snap };
  }
  const nextRevisions = await fetchSnapshotRevisions();
  if (nextRevisions && areRevisionsEqual(wb.lastSyncedRevisions, nextRevisions)) {
    return { changed: false, snapshot: wb.SNAP };
  }
  const snap = await callIpc("snapshot_state", {});
  return { changed: true, snapshot: snap };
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
): Promise<IpcCallResult>;
export async function callIpcResult<K extends WorkbenchIpcCommand>(
  command: K,
  payload: WorkbenchIpcPayloadMap[K],
): Promise<IpcCallResult>;
export async function callIpcResult(
  command: WorkbenchIpcCommand,
  payload: Record<string, unknown> = {},
): Promise<IpcCallResult> {
  return callDynamicIpcResult(command, payload);
}

/**
 * Dynamic variant of `callIpcResult` for bridges (`agentRuntime.ts`) that forward validated
 * command strings chosen at runtime.
 */
export async function callDynamicIpcResult(
  command: string,
  payload: Record<string, unknown> = {},
): Promise<IpcCallResult> {
  if (typeof window === "undefined") {
    if (wb.SNAP?.revisions) {
      wb.lastSyncedRevisions = { ...wb.SNAP.revisions };
    }
    return { snapshot: wb.SNAP as unknown as RuntimeSnapshot, error: null, result: null };
  }
  const isLightweightViewportOrThemeCmd =
    command === "set_visual_theme" ||
    command === "set_viewport_dimension" ||
    command === "set_camera_orbit";

  const knownRevisions =
    wb.SNAP && wb.lastSyncedRevisions
      ? { ...wb.lastSyncedRevisions }
      : undefined;

  const hydrateDeltaSnapshot = (rawSnap: RuntimeSnapshot): RuntimeSnapshot => {
    if (!rawSnap || typeof rawSnap !== "object") {
      return rawSnap;
    }
    const snapRecord = rawSnap as unknown as Record<string, unknown>;
    const sceneOmitted = snapRecord.scene_omitted === true;
    const filesOmitted = snapRecord.files_omitted === true;
    if (!sceneOmitted && !filesOmitted) {
      return rawSnap;
    }
    const hydrated: Record<string, unknown> = { ...snapRecord };
    if (sceneOmitted) {
      delete hydrated.scene_omitted;
      if (wb.SNAP?.scene) {
        hydrated.scene = wb.SNAP.scene;
      }
    }
    if (filesOmitted) {
      delete hydrated.files_omitted;
      if (wb.SNAP) {
        hydrated.vault_files = wb.SNAP.vault_files;
        if (wb.SNAP.source_dirs !== undefined) {
          hydrated.source_dirs = wb.SNAP.source_dirs;
        }
        hydrated.active_file_content = wb.SNAP.active_file_content;
      }
    }
    return hydrated as unknown as RuntimeSnapshot;
  };

  const isSlimSnapshotResponse = (raw: unknown): raw is Record<string, unknown> =>
    Boolean(
      raw &&
        typeof raw === "object" &&
        (raw as { snapshot_omitted?: unknown }).snapshot_omitted === true,
    );

  const applySlimSnapshot = (slim: Record<string, unknown>): RuntimeSnapshot => {
    if (!wb.SNAP) {
      return wb.SNAP as unknown as RuntimeSnapshot;
    }
    if (slim.latest_frame && typeof slim.latest_frame === "object") {
      wb.SNAP.latest_frame = slim.latest_frame as RuntimeSnapshot["latest_frame"];
    }
    if (slim.revisions && typeof slim.revisions === "object") {
      const rev = slim.revisions as WorkbenchRevisions;
      wb.SNAP.revisions = { ...rev };
      wb.lastSyncedRevisions = { ...rev };
    }
    if (typeof slim.active_dimension === "string") {
      wb.SNAP.active_dimension = slim.active_dimension as RuntimeSnapshot["active_dimension"];
    }
    if (typeof slim.active_theme_id === "string") {
      wb.SNAP.active_theme_id = slim.active_theme_id;
    }
    let uiFieldChanged = false;
    if ("scrubber_timestamp" in slim) {
      const nextTs =
        typeof slim.scrubber_timestamp === "string" ? slim.scrubber_timestamp : null;
      const effectiveTs =
        command === "set_scrubber_timestamp" && wb.pendingScrubberTimestamp !== undefined
          ? wb.pendingScrubberTimestamp
          : nextTs;
      if ((wb.SNAP.scrubber_timestamp ?? null) !== effectiveTs) {
        uiFieldChanged = true;
      }
      wb.SNAP.scrubber_timestamp = effectiveTs;
    }
    if ("highlighted_entity" in slim) {
      const nextEntity =
        typeof slim.highlighted_entity === "string" ? slim.highlighted_entity : null;
      if ((wb.SNAP.highlighted_entity ?? null) !== nextEntity) {
        uiFieldChanged = true;
      }
      wb.SNAP.highlighted_entity = nextEntity;
    }
    if (
      uiFieldChanged ||
      command === "set_scrubber_timestamp" ||
      command === "highlight_entity_thread"
    ) {
      lastSyncedSnapshotDigest = computeSnapshotUiDigest(wb.SNAP);
      hudStore.getState().setSnapshot(wb.SNAP);
      hooks.onSnapshotApplied(wb.SNAP, command);
    }
    return wb.SNAP;
  };

  const unwrapSnapshot = (raw: unknown): RuntimeSnapshot => {
    if (
      raw &&
      typeof raw === "object" &&
      "snapshot" in raw &&
      (raw as { snapshot?: unknown }).snapshot
    ) {
      return (raw as { snapshot: RuntimeSnapshot }).snapshot;
    }
    return raw as RuntimeSnapshot;
  };

  const applyReceivedSnapshot = (data: RuntimeSnapshot): RuntimeSnapshot => {
    if (isLightweightViewportOrThemeCmd && wb.SNAP) {
      if (data?.latest_frame) {
        wb.SNAP.latest_frame = data.latest_frame;
      }
      if (data?.revisions) {
        wb.SNAP.revisions = { ...data.revisions };
        wb.lastSyncedRevisions = { ...data.revisions };
      }
      return wb.SNAP;
    }
    const nextDigest = computeSnapshotUiDigest(data);
    if (
      command === "snapshot_state" &&
      wb.SNAP &&
      lastSyncedSnapshotDigest !== "" &&
      nextDigest === lastSyncedSnapshotDigest
    ) {
      if (data?.latest_frame) {
        wb.SNAP.latest_frame = data.latest_frame;
      }
      if (data?.revisions) {
        wb.SNAP.revisions = { ...data.revisions };
        wb.lastSyncedRevisions = { ...data.revisions };
      }
      return wb.SNAP;
    }
    wb.SNAP = data;
    if (data?.revisions) {
      wb.lastSyncedRevisions = { ...data.revisions };
    }
    lastSyncedSnapshotDigest = nextDigest;
    // Behind the digest gate, so polls that change only `latest_frame` never re-render React panels.
    hudStore.getState().setSnapshot(data);
    hooks.onSnapshotApplied(data, command);
    return data;
  };

  const tauriInvoke = getTauriInvoke();
  if (tauriInvoke) {
    const invokeArgs = knownRevisions
      ? { command, payload, knownRevisions }
      : { command, payload };
    const rawData = await tauriInvoke("dispatch_ipc", invokeArgs);
    if (isSlimSnapshotResponse(rawData)) {
      return {
        snapshot: applySlimSnapshot(rawData),
        error: ipcErrorOf(rawData),
        result: ipcValueOf(rawData),
      };
    }
    const rawSnap = unwrapSnapshot(rawData);
    if (isSlimSnapshotResponse(rawSnap)) {
      return {
        snapshot: applySlimSnapshot(rawSnap),
        error: ipcErrorOf(rawData),
        result: ipcValueOf(rawData),
      };
    }
    const rawSnapRecord =
      rawSnap && typeof rawSnap === "object"
        ? (rawSnap as unknown as Record<string, unknown>)
        : null;
    if (
      !wb.SNAP &&
      rawSnapRecord &&
      (rawSnapRecord.scene_omitted === true || rawSnapRecord.files_omitted === true)
    ) {
      const resyncRaw = await tauriInvoke("dispatch_ipc", {
        command: "snapshot_state",
        payload: {},
      });
      const resyncSnap = unwrapSnapshot(resyncRaw);
      return {
        snapshot: applyReceivedSnapshot(resyncSnap),
        error: ipcErrorOf(rawData),
        result: ipcValueOf(rawData),
      };
    }
    const data = hydrateDeltaSnapshot(rawSnap);
    return { snapshot: applyReceivedSnapshot(data), error: ipcErrorOf(rawData), result: ipcValueOf(rawData) };
  }

  return { snapshot: wb.SNAP as unknown as RuntimeSnapshot, error: null, result: null };
}
