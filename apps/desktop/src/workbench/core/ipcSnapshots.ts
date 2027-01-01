// Host snapshots, view deltas and local previews share one publication path.
// Network dispatch and retries stay in ipc.ts.
import { createInitialWhatIfConfirmPopoverState } from "../../diffAndWhatIf.ts";
import { IPC_CONTRACT, type WorkbenchIpcCommand } from "./ipcContracts.ts";
import { dialogStore } from "./dialogStore.ts";
import { hooks } from "./hooks.ts";
import { createInitialActionConfirmModalState, sameVaultFileCatalog } from "./hudModels.ts";
import { hudStore } from "./hudStore.ts";
import { wb } from "./state.ts";
import type { RuntimeSnapshot, WorkbenchRevisions } from "./types.ts";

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

// A folder can move or be replaced without a write to the active graph.
// Compare only when considering dropping an otherwise identical host read.
function sameProjects(a: RuntimeSnapshot["projects"], b: RuntimeSnapshot["projects"]): boolean {
  return a === b || Boolean(a && b && a.length === b.length && a.every((p, i) => {
    const next = b[i]!;
    return p.project_id === next.project_id && p.root_path === next.root_path &&
      p.path_missing === next.path_missing && p.name === next.name && p.mode === next.mode &&
      p.description === next.description && p.case_count === next.case_count &&
      p.node_count === next.node_count && p.edge_count === next.edge_count;
  }));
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
    .map((w) => `${w.branch_id}:${w.generation_id}:${w.node_count}:${w.title}`)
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

// Only installed host data advances the five revision counters. A local preview
// invalidates the digest so a later equal-revision full read can undo the preview.
function publishSnapshot(snapshot: RuntimeSnapshot, hostDigest?: string): void {
  if (wb.SNAP && (!sameProject(wb.SNAP, snapshot) ||
    wb.SNAP.active_branch_id !== snapshot.active_branch_id)) {
    // A host-driven switch can arrive while a destructive confirmation is open.
    wb.treeInlineEdit = null;
    wb.actionConfirmPendingCallback = null;
    wb.actionConfirmModalState = createInitialActionConfirmModalState();
    dialogStore.getState().clearActionConfirm();
    wb.whatIfConfirmPopoverState = createInitialWhatIfConfirmPopoverState();
    dialogStore.getState().closeWhatIfConfirm();
  }
  wb.SNAP = snapshot;
  if (hostDigest !== undefined) {
    wb.lastSyncedRevisions = snapshot.revisions ? { ...snapshot.revisions } : null;
  }
  lastSyncedSnapshotDigest = hostDigest ?? "";
  hudStore.getState().setSnapshot(snapshot);
}

export function previewSnapshot(patch: Partial<Pick<RuntimeSnapshot, "active_theme_id" | "active_file_content">>): void {
  if (wb.SNAP) publishSnapshot({ ...wb.SNAP, ...patch });
}

/** During a drag only the imperative canvas needs the immediate cursor position. */
export function previewScrubberTimestamp(timestamp: string | null): void {
  wb.pendingScrubberTimestamp = timestamp;
  if (wb.SNAP) wb.SNAP.scrubber_timestamp = timestamp;
}

/** Synthetic snapshots bypass the DOM hooks and cannot inherit a previous project's ACK. */
export function installHeadlessSnapshot(snapshot: RuntimeSnapshot | null): void {
  wb.SNAP = snapshot;
  wb.lastSyncedRevisions = snapshot?.revisions ? { ...snapshot.revisions } : null;
  lastSyncedSnapshotDigest = "";
}

const revisionDomains = ["scene", "files", "mutations", "config", "tray"] as const;

// Host counters are monotone across project switches. A single larger counter cannot
// compensate for an older one in another domain.
export function covers(a: WorkbenchRevisions, b: WorkbenchRevisions): boolean {
  return revisionDomains.every((key) => a[key] >= b[key]);
}

export function appliedRevisions(): WorkbenchRevisions | null {
  return areRevisionsEqual(wb.SNAP?.revisions, wb.lastSyncedRevisions)
    ? wb.lastSyncedRevisions
    : null;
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
  if (!next || !Object.hasOwn(IPC_CONTRACT, command)) return false;
  const { changes } = IPC_CONTRACT[command as WorkbenchIpcCommand];
  for (const domain of revisionDomains) {
    const delta = next[domain] - known[domain];
    if (delta < 0 || delta > (changes.includes(domain) ? 1 : 0)) return false;
  }
  if (command === "set_visual_theme") {
    return typeof data.active_theme_id === "string" &&
      changes.every((key) => next[key] === known[key] + 1);
  }
  switch (command) {
    case "set_camera_orbit": return next.scene === known.scene;
    case "set_viewport_dimension": return typeof data.active_dimension === "string";
    case "set_scrubber_timestamp": return "scrubber_timestamp" in data;
    case "highlight_entity_thread": return "highlighted_entity" in data;
    default: return false;
  }
}

// Merge echoed view fields without overriding local previews. A theme switch is
// the only slim command that can advance the host configuration revision.
function patchView(current: RuntimeSnapshot, data: WireSnapshot, command: string): void {
  if (data.latest_frame) current.latest_frame = data.latest_frame;
  if (data.active_dimension) current.active_dimension = data.active_dimension;
  if (command === "set_visual_theme" && data.active_theme_id) current.active_theme_id = data.active_theme_id;
  if ("scrubber_timestamp" in data && wb.pendingScrubberTimestamp === undefined) {
    current.scrubber_timestamp = data.scrubber_timestamp ?? null;
  }
  if ("highlighted_entity" in data) current.highlighted_entity = data.highlighted_entity ?? null;
  current.revisions = data.revisions;
}

// Request order breaks ties only (e.g. two frames at the same revision). A newer
// host revision wins even if its request was dispatched first.
let requestSequence = 0;
let lastAppliedSequence = 0;

export function beginSnapshotRequest(sendBaseline = true) {
  const snapshot = wb.SNAP;
  const base: SnapshotBase | null = snapshot && {
    active_project_id: snapshot.active_project_id,
    active_project_root: snapshot.active_project_root,
    has_active_project: snapshot.has_active_project,
    active_file_path: snapshot.active_file_path,
  };
  const applied = sendBaseline && appliedRevisions();
  return { sequence: ++requestSequence, base, known: applied ? { ...applied } : undefined };
}

/** Return false for an unsafe delta. Never advance the ACK before installing the data. */
export function applyReply(
  raw: unknown,
  command: string,
  { sequence, base, known }: ReturnType<typeof beginSnapshotRequest>,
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
    snapshot = { ...current };
    patchView(snapshot, data, command);
  } else {
    if (current?.revisions && !next) return false;
    const hydrated = hydrateDeltaSnapshot(data, base, known);
    if (!hydrated) return false;
    snapshot = hydrated;
    // Opening a different document changes the file revision and body even
    // when the ordered catalog is identical. Preserve the catalog identity
    // used by both layout caches, only after the normal delta validation.
    if (command === "open_markdown_file" && current && next &&
        snapshot.scene === current.scene && sameProject(current, snapshot) &&
        current.active_branch_id === snapshot.active_branch_id &&
        snapshot.vault_files !== current.vault_files &&
        sameVaultFileCatalog(current.vault_files, snapshot.vault_files)) {
      snapshot = { ...snapshot, vault_files: current.vault_files };
    }
  }
  if (command === "set_scrubber_timestamp" && wb.pendingScrubberTimestamp !== undefined &&
      base && sameProject(base, snapshot)) {
    snapshot.scrubber_timestamp = wb.pendingScrubberTimestamp;
  }

  lastAppliedSequence = sequence;
  const digest = computeSnapshotUiDigest(snapshot);
  if (command === "snapshot_state" && current && digest === lastSyncedSnapshotDigest &&
      current.active_file_content === snapshot.active_file_content &&
      sameProjects(current.projects, snapshot.projects) &&
      (!next || (known && areRevisionsEqual(appliedRevisions(), next)))) {
    if (snapshot.latest_frame) current.latest_frame = snapshot.latest_frame;
    return true;
  }
  publishSnapshot(snapshot, digest);
  hooks.onSnapshotApplied(snapshot, command);
  return true;
}
