// Tauri IPC bridge: `callIpc` dispatches a command and applies the returned snapshot.
import type {
  PersistedGlobalPluginStore,
  PersistedProjectPluginStore,
} from "../../plugins/pluginContracts.ts";
import {
  appliedRevisions, applyReply, beginSnapshotRequest, covers, installHeadlessSnapshot,
} from "./ipcSnapshots.ts";
export { areRevisionsEqual, computeSnapshotUiDigest } from "./ipcSnapshots.ts";
import {
  WORKBENCH_IPC_COMMANDS,
  type IpcCallResult,
  type WorkbenchIpcCommand,
  type WorkbenchIpcPayloadMap,
} from "./ipcContracts.ts";
import { wb } from "./state.ts";
import { hooks } from "./hooks.ts";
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
      installHeadlessSnapshot(wb.SNAP);
    }
    return { snapshot: wb.SNAP as RuntimeSnapshot, error: null, result: null };
  }

  const navigation = hooks.prepareEditorNavigation(command, payload);
  if (navigation) {
    const decision = await navigation;
    if ("error" in decision) {
      return { snapshot: wb.SNAP as RuntimeSnapshot, error: decision.error, result: null };
    }
    payload = decision.payload;
  }

  const request = beginSnapshotRequest();
  const { known: knownRevisions } = request;
  const raw = await tauriInvoke("dispatch_ipc", knownRevisions
    ? { command, payload, knownRevisions }
    : { command, payload });
  // A bridge call with no reply carries no snapshot or revisions to install.
  if (raw != null && !applyReply(raw, command, request)) {
    // Retry only the read, never the command (which may have written to disk).
    const retry = beginSnapshotRequest(false);
    const full = await tauriInvoke("dispatch_ipc", { command: "snapshot_state", payload: {} });
    if (!applyReply(full, command, retry)) {
      throw new Error("Host did not provide a complete workbench snapshot");
    }
  }
  return { snapshot: wb.SNAP as RuntimeSnapshot, error: ipcErrorOf(raw), result: ipcValueOf(raw) };
}
