// Tauri IPC bridge: `callIpc` dispatches a command and applies the returned snapshot.
import type {
  PersistedGlobalPluginStore,
  PersistedProjectPluginStore,
  PluginStateBundle,
} from "../../plugins/pluginContracts.ts";
import {
  appliedRevisions, applyReply, beginSnapshotRequest, covers, installHeadlessSnapshot,
} from "./ipcSnapshots.ts";
export { areRevisionsEqual, computeSnapshotUiDigest } from "./ipcSnapshots.ts";
import { createDocumentNavigation } from "./documentNavigation.ts";
import { t } from "./i18n.ts";
import { branchGeneration, matchesScope, projectScope, type ProjectScope } from "./projectScope.ts";
import {
  IPC_CONTRACT, WORKBENCH_IPC_COMMANDS,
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
  global_unavailable?: boolean;
  project_unavailable?: boolean;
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
  project_root?: string | null;
}

export async function loadPluginHostState(projectId?: string | null): Promise<PluginStateBundle> {
  const empty: PluginStateBundle = {
    globalUnavailable: true,
    projectUnavailable: true,
    global: { version: 1, enabledMap: {}, settings: {}, kv: {} },
    project: { version: 1, settings: {}, kv: {} },
    projectId: null,
    projectRoot: null,
  };
  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) return empty;
  try {
    const raw = (await tauriInvoke("plugin_state_load", {
      projectId: projectId ?? null,
    })) as RawPluginStateBundle | null | undefined;
    // Legacy hosts return null on first use when no plugin file exists.
    // A failed read or a malformed bundle must remain unavailable for writes.
    if (raw === null) return { ...empty, globalUnavailable: false, projectUnavailable: false };
    if (!raw || typeof raw !== "object" || !raw.global || typeof raw.global !== "object") {
      return empty;
    }
    return {
      globalUnavailable: raw.global_unavailable === true || (raw.global.version ?? 1) > 1,
      projectUnavailable: raw.project_unavailable === true || (raw.project?.version ?? 1) > 1,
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
      projectRoot: typeof raw.project_root === "string" && raw.project_root ? raw.project_root : null,
    };
  } catch {
    return empty;
  }
}

export function savePluginHostState(scope: "global", data: PersistedGlobalPluginStore): Promise<void>;
export function savePluginHostState(
  scope: "project",
  data: PersistedProjectPluginStore,
  projectId: string,
  projectRoot: string,
): Promise<void>;
export async function savePluginHostState(
  scope: "global" | "project",
  data: PersistedGlobalPluginStore | PersistedProjectPluginStore,
  projectId?: string | null,
  projectRoot?: string | null,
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
  if (!projectId || !projectRoot) throw new Error("Missing plugin project binding");
  const p = data as PersistedProjectPluginStore;
  await tauriInvoke("plugin_state_save", {
    scope: "project",
    projectId,
    projectRoot,
    data: {
      version: p.version ?? 1,
      settings: p.settings ?? {},
      kv: p.kv ?? {},
    },
  });
}

export async function mergeSemanticSourceIndexConsent(
  projectRoot: string,
  builtin: boolean,
): Promise<PersistedGlobalPluginStore> {
  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) throw new Error("Source-index consent requires the native host");
  const raw = (await tauriInvoke("plugin_state_merge_source_index_consent", {
    projectRoot,
    builtin,
  })) as {
    version?: number;
    enabled_map?: Record<string, boolean>;
    settings?: Record<string, Record<string, unknown>>;
    kv?: Record<string, Record<string, unknown>>;
  };
  if (!raw || typeof raw !== "object") throw new Error("Invalid merged plugin state");
  return {
    version: typeof raw.version === "number" ? raw.version : 1,
    enabledMap: { ...(raw.enabled_map ?? {}) },
    settings: { ...(raw.settings ?? {}) },
    kv: { ...(raw.kv ?? {}) },
  };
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
  origin?: ProjectScope,
): Promise<RuntimeSnapshot>;
export async function callIpc<K extends WorkbenchIpcCommand>(
  command: K,
  payload: WorkbenchIpcPayloadMap[K],
  origin?: ProjectScope,
): Promise<RuntimeSnapshot>;
export async function callIpc(
  command: WorkbenchIpcCommand,
  payload: Record<string, unknown> = {},
  origin?: ProjectScope,
): Promise<RuntimeSnapshot> {
  return (await callDynamicIpcResult(command, payload, origin)).snapshot;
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
  origin?: ProjectScope,
): Promise<IpcCallResult<K>>;
export async function callIpcResult<K extends WorkbenchIpcCommand>(
  command: K,
  payload: WorkbenchIpcPayloadMap[K],
  origin?: ProjectScope,
): Promise<IpcCallResult<K>>;
export async function callIpcResult(
  command: WorkbenchIpcCommand,
  payload: Record<string, unknown> = {},
  origin?: ProjectScope,
): Promise<IpcCallResult> {
  return callDynamicIpcResult(command, payload, origin);
}

/**
 * Dynamic variant of `callIpcResult` for bridges (`agentRuntime.ts`) that forward validated
 * command strings chosen at runtime.
 */
export function callDynamicIpcResult(
  command: string,
  payload: Record<string, unknown> = {},
  origin?: ProjectScope,
): Promise<IpcCallResult> {
  if (command === "open_markdown_file") return files.open(payload, origin);
  return dispatchIpc(command, payload, origin);
}

const files = createDocumentNavigation((payload, origin) => dispatchIpc("open_markdown_file", payload, origin));
export const navigateDocument = files.navigate;
export const isSwitchingCanvasDocument = files.isSwitchingCanvasDocument;

async function dispatchIpc(
  command: string,
  payload: Record<string, unknown>,
  origin?: ProjectScope,
): Promise<IpcCallResult> {
  if (command === "snapshot_revisions") {
    const result = await fetchSnapshotRevisions();
    return { snapshot: wb.SNAP as RuntimeSnapshot, error: null, result };
  }
  // Freeze the originating view before editor navigation can flush or prompt. Tool
  // envelopes can contain writes. Only the host decides which tools are read-only.
  const access = IPC_CONTRACT[command as WorkbenchIpcCommand]?.access;
  const guarded = access === "Project" || access === "Workspace" || access === "Agent" ||
    access === "Mcp" || (access === "Provider" && payload.scope === "project");
  const source = guarded ? (origin ? {
    project_id: origin.project_id, project_root: origin.project_root, branch_id: origin.branch_id,
  } : projectScope(wb.SNAP)) : undefined;
  const stale = () => ({ snapshot: wb.SNAP as RuntimeSnapshot, error: t("doc.saveScopeChanged"), result: null });
  const sameProject = () => !source || (source.project_id === (wb.SNAP?.active_project_id ?? "") &&
    source.project_root === (wb.SNAP?.active_project_root ?? ""));
  // Agent reads can span branches. The host checks the original branch for every write.
  const stillCurrent = () => !source || (access === "Agent" ? sameProject() : matchesScope(source, wb.SNAP));
  if (source && ("_origin" in payload || !stillCurrent())) return stale();

  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) {
    if (typeof window === "undefined" && wb.SNAP?.revisions) {
      installHeadlessSnapshot(wb.SNAP);
    }
    return { snapshot: wb.SNAP as RuntimeSnapshot, error: null, result: null };
  }

  // A dialog may have opened on main to change a different sandbox. Keep the
  // captured target separate from the project/active-branch origin.
  if (origin?.targetGeneration !== undefined) {
    const branch = String(payload.source_branch_id ?? payload.branch_id);
    if (!origin.targetGeneration || branchGeneration(wb.SNAP, branch) !== origin.targetGeneration) return stale();
    payload = { ...payload, generation_id: origin.targetGeneration };
  }
  const navigation = hooks.prepareEditorNavigation(command, payload);
  let release: (() => void) | undefined;
  let releaseConversations: (() => void) | undefined;
  if (navigation) {
    const decision = await navigation;
    if ("error" in decision) {
      return { snapshot: wb.SNAP as RuntimeSnapshot, error: decision.error, result: null };
    }
    payload = decision.payload;
    release = decision.release;
  }
  try {
    const mcpTarget = command === "set_mcp_project_scope" ? String(payload.scope ?? "").trim()
      : command === "configure_system_tray_display" ? String(payload.mcp_project_scope ?? "").trim() : "";
    if (command === "switch_project" || command === "open_or_init_project_directory" ||
        command === "remove_project_from_registry" || command === "relocate_project_directory" ||
        (mcpTarget && mcpTarget !== "all" && mcpTarget !== wb.SNAP?.active_project_id)) {
      const outgoing = projectScope(wb.SNAP);
      const retiring = command === "remove_project_from_registry" || command === "relocate_project_directory"
        ? String(payload.project_id ?? "").trim() : undefined;
      const guard = hooks.prepareProjectConversations(outgoing.project_id, outgoing.project_root, retiring);
      if (guard && "error" in guard) {
        return { snapshot: wb.SNAP as RuntimeSnapshot, error: guard.error, result: null };
      }
      releaseConversations = guard?.release;
      if (guard?.ready) {
        try {
          await guard.ready;
        } catch (error) {
          return { snapshot: wb.SNAP as RuntimeSnapshot, error: String(error), result: null };
        }
        if (!matchesScope(outgoing, wb.SNAP)) return stale();
      }
    }
    if (source) {
      if (!stillCurrent()) return stale();
      payload = { ...payload, _origin: source };
    }

    const request = beginSnapshotRequest();
    const { known: knownRevisions } = request;
    const raw = await tauriInvoke("dispatch_ipc", knownRevisions
      ? { command, payload, knownRevisions }
      : { command, payload });
    // A bridge call with no reply carries no snapshot or revisions to install.
    if (raw == null && access === "Project") {
      return { snapshot: wb.SNAP as RuntimeSnapshot, result: null,
        error: t(command === "save_markdown_file" ? "doc.saveUnconfirmed" : "agent.writeUnconfirmed") };
    }
    // A confirmed write must retire its own draft after a project switch.
    // Never publish a late capture or background snapshot into a different view.
    const receipt = command === "distill_principle" || command === "capture_note";
    if (command === "organizer" && !stillCurrent()) return stale();
    if (raw != null && !(receipt && !stillCurrent()) && !applyReply(raw, command, request)) {
      // Retry only the read, never the command (which may have written to disk).
      const retry = beginSnapshotRequest(false);
      const full = await tauriInvoke("dispatch_ipc", { command: "snapshot_state", payload: {} });
      if (!applyReply(full, command, retry)) {
        throw new Error("Host did not provide a complete workbench snapshot");
      }
    }
    // An MCP overview is allowed to select another project. Other late successes
    // cannot authorize follow-up UI actions on a different project.
    const error = ipcErrorOf(raw);
    if (!error && access !== "Mcp" && !receipt && !sameProject()) return stale();
    return { snapshot: wb.SNAP as RuntimeSnapshot, error, result: ipcValueOf(raw) };
  } finally {
    releaseConversations?.();
    release?.();
  }
}
