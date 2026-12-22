// Browser IPC with intentionally reordered Tauri replies. No real timers or host required.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { dialogStore } from "./dialogStore.ts";
import { confirmActionConfirmModal, openActionConfirmModal } from "./modals.ts";
import { hooks } from "./hooks.ts";
import { hudStore } from "./hudStore.ts";
import { IPC_CONTRACT } from "./ipcContracts.ts";
import { callDynamicIpcResult, callIpc, callIpcResult, pollSnapshotIfChanged, syncSnapshotOnHostRevisions } from "./ipc.ts";
import { installHeadlessSnapshot, previewScrubberTimestamp, previewSnapshot } from "./ipcSnapshots.ts";
import { wb } from "./state.ts";
import type { RuntimeSnapshot, WorkbenchRevisions } from "./types.ts";

const initial = { scene: 1, files: 1, mutations: 1, config: 1, tray: 1 };
const editorBase = { project_id: "A", project_root: "/A", branch_id: "main", expected_content: "A1" };
const invoke = vi.fn<(name: string, args: Record<string, unknown>) => Promise<unknown>>();

function snapshot(overrides: Partial<WorkbenchRevisions> = {}, project = "A"): RuntimeSnapshot {
  const revisions = { ...initial, ...overrides };
  return {
    revisions,
    has_active_project: true,
    active_project_id: project,
    active_project_root: "/" + project,
    active_file_path: "cases/current.md",
    active_file_content: project + revisions.files,
    active_dimension: "2d",
    active_theme_id: "studio",
    scrubber_timestamp: null,
    highlighted_entity: null,
    vault_files: [],
    scene: { nodes: [{ node_id: project + revisions.scene }], edges: [] },
  } as unknown as RuntimeSnapshot;
}

function deferred() {
  let resolve!: (data: unknown) => void;
  const answer = new Promise<unknown>((done) => { resolve = done; });
  return { answer, resolve };
}

beforeEach(() => {
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  vi.spyOn(hooks, "onSnapshotApplied").mockImplementation(() => {});
  wb.SNAP = snapshot();
  wb.lastSyncedRevisions = { ...initial };
  hudStore.getState().setSnapshot(wb.SNAP);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  invoke.mockReset();
  installHeadlessSnapshot(null);
  wb.pendingScrubberTimestamp = undefined;
  hudStore.setState({ snapshot: null });
});

const originA = { project_id: "A", project_root: "/A", branch_id: "main" };

test("every project write carries the original binding separately from business fields and revisions", async () => {
  invoke.mockResolvedValue({ snapshot_omitted: true });
  for (const [command, { access }] of Object.entries(IPC_CONTRACT)) {
    if (access !== "Project" && access !== "Workspace") continue;
    const payload = Object.freeze({ branch_id: "what-if/other" });
    await callDynamicIpcResult(command, payload);
    expect(invoke.mock.lastCall?.[1], command).toMatchObject({
      command, payload: { ...payload, _origin: originA },
    });
  }
  await callIpcResult("configure_byok_provider", { scope: "project" });
  expect(invoke.mock.lastCall?.[1].payload).toEqual({ scope: "project", _origin: originA });
  await callIpcResult("configure_byok_provider", { scope: "global" });
  expect(invoke.mock.lastCall?.[1].payload).toEqual({ scope: "global" });
});

test.each([
  { active_project_id: "B" }, { active_project_root: "/moved" }, { active_branch_id: "what-if/new" },
])("a write cannot rebind while editor navigation is pending (%j)", async changed => {
  const gate = deferred();
  vi.spyOn(hooks, "prepareEditorNavigation").mockImplementation(async (_command, payload) => {
    await gate.answer;
    return { payload };
  });
  const request = callIpcResult("discard_what_if_branch", { branch_id: "what-if/other" });
  wb.SNAP = { ...snapshot(), ...changed };
  gate.resolve(null);
  expect((await request).error).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
});

test("a dynamic caller cannot override a stale origin or smuggle a binding in business fields", async () => {
  const args = { case_id: "case", node_id: "same" };
  const stale = { ...originA, project_root: "/old" };
  expect((await callIpcResult("delete_structured_node", args, stale)).error).toBeTruthy();
  expect((await callDynamicIpcResult("delete_structured_node", { ...args, _origin: stale })).error).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
});

test("a late success cannot authorize actions in another project or trigger a second write", async () => {
  const gate = deferred();
  invoke.mockReturnValueOnce(gate.answer).mockResolvedValueOnce(snapshot({ scene: 4, files: 4 }, "B"));
  const write = callIpcResult("undo_last_mutation", { mutation_id: "shared" });
  await callIpc("snapshot_state");
  gate.resolve({ snapshot: snapshot({ scene: 2, files: 2 }), result: { mutation_id: "shared" } });
  const reply = await write;
  expect(reply.error).toBeTruthy();
  expect(reply.result).toBeNull();
  expect(wb.SNAP?.active_project_id).toBe("B");
  expect(invoke.mock.calls.map(([, args]) => args.command)).toEqual(["undo_last_mutation", "snapshot_state"]);
});

test("a local file preview publishes to the HUD without hiding a same-length host correction", async () => {
  const original = snapshot();
  invoke.mockResolvedValueOnce(original).mockResolvedValueOnce(snapshot());
  await callIpc("snapshot_state");
  vi.mocked(hooks.onSnapshotApplied).mockClear();
  const previousHud = hudStore.getState().snapshot;

  previewSnapshot({ active_file_content: "B1" });
  expect(wb.SNAP?.active_file_content).toBe("B1");
  expect(hudStore.getState().snapshot?.active_file_content).toBe("B1");
  expect(hudStore.getState().snapshot?.scene).toBe(original.scene);
  expect(original.active_file_content).toBe("A1");
  expect(previousHud?.active_file_content).toBe("A1");
  expect(wb.lastSyncedRevisions).toEqual(initial);
  expect(hooks.onSnapshotApplied).not.toHaveBeenCalled();

  expect((await callIpc("snapshot_state")).active_file_content).toBe("A1");
  expect(hudStore.getState().snapshot?.active_file_content).toBe("A1");
  expect(hooks.onSnapshotApplied).toHaveBeenCalledTimes(1);
});

test("an intervening view patch cannot turn a local file preview into confirmed host content", async () => {
  const host = snapshot({ scene: 2 });
  host.active_dimension = "3d";
  invoke.mockResolvedValueOnce({
    snapshot_omitted: true, revisions: host.revisions, active_dimension: host.active_dimension,
  }).mockResolvedValueOnce(host);
  previewSnapshot({ active_file_content: "B1" });
  await callIpc("set_viewport_dimension", { dimension: "3d" });
  expect(wb.SNAP?.active_file_content).toBe("B1");
  expect((await callIpc("snapshot_state")).active_file_content).toBe("A1");
  expect(hudStore.getState().snapshot?.active_file_content).toBe("A1");
});

test("a dimension reply installs echoed highlights without cancelling local theme and drag previews", async () => {
  previewSnapshot({ active_theme_id: "oasis" });
  previewScrubberTimestamp("2026-08-10");
  invoke.mockResolvedValueOnce({
    snapshot_omitted: true, revisions: { ...initial, scene: 2 },
    active_dimension: "3d", active_theme_id: "studio",
    scrubber_timestamp: null, highlighted_entity: "Atlas",
  });
  await callIpc("set_viewport_dimension", { dimension: "3d" });
  expect(wb.SNAP?.active_dimension).toBe("3d");
  expect(hudStore.getState().snapshot?.active_theme_id).toBe("oasis");
  expect(wb.SNAP?.scrubber_timestamp).toBe("2026-08-10");
  expect(wb.SNAP?.highlighted_entity).toBe("Atlas");
});

test("a theme preview cannot acknowledge an unconfirmed snapshot", async () => {
  wb.lastSyncedRevisions = null;
  previewSnapshot({ active_theme_id: "dark" });
  expect(hudStore.getState().snapshot?.active_theme_id).toBe("dark");
  expect(wb.lastSyncedRevisions).toBeNull();
  invoke.mockResolvedValueOnce(snapshot());
  await callIpc("snapshot_state");
  expect(invoke).toHaveBeenCalledWith("dispatch_ipc", { command: "snapshot_state", payload: {} });
});

test("drag previews stay off the HUD until the scrubber reply", async () => {
  const hud = hudStore.getState().snapshot;
  previewScrubberTimestamp("2026-02-02");
  expect(wb.pendingScrubberTimestamp).toBe("2026-02-02");
  expect(wb.SNAP?.scrubber_timestamp).toBe("2026-02-02");
  expect(hudStore.getState().snapshot).toBe(hud);
  expect(hud?.scrubber_timestamp).toBeNull();
  expect(hooks.onSnapshotApplied).not.toHaveBeenCalled();
  expect(wb.lastSyncedRevisions).toEqual(initial);
  invoke.mockResolvedValueOnce({
    snapshot_omitted: true, revisions: { ...initial, scene: 2 }, scrubber_timestamp: "2026-02-02",
  });
  await callIpc("set_scrubber_timestamp", { timestamp: "2026-02-02" });
  expect(hudStore.getState().snapshot?.scrubber_timestamp).toBe("2026-02-02");
  expect(hooks.onSnapshotApplied).toHaveBeenCalledTimes(1);
});

test("headless snapshots isolate their baseline without publishing to the HUD", () => {
  const hud = hudStore.getState().snapshot;
  const synthetic = snapshot({ files: 2 }, "B");
  installHeadlessSnapshot(synthetic);
  expect(wb.SNAP).toBe(synthetic);
  expect(wb.lastSyncedRevisions).toEqual(synthetic.revisions);
  expect(wb.lastSyncedRevisions).not.toBe(synthetic.revisions);
  installHeadlessSnapshot(null);
  expect(wb.SNAP).toBeNull();
  expect(wb.lastSyncedRevisions).toBeNull();
  expect(hudStore.getState().snapshot).toBe(hud);
  expect(hooks.onSnapshotApplied).not.toHaveBeenCalled();
});

test("a full viewport reply installs the externally changed graph before the next poll", async () => {
  const next = snapshot({ scene: 2, files: 2, mutations: 2 });
  next.active_dimension = "3d";
  invoke.mockResolvedValueOnce(next).mockResolvedValueOnce(next.revisions);
  await callIpc("set_viewport_dimension", { dimension: "3d" });
  expect(wb.SNAP?.scene).toBe(next.scene);
  expect(hudStore.getState().snapshot?.active_file_content).toBe("A2");
  expect(wb.lastSyncedRevisions).toEqual(next.revisions);
  expect((await pollSnapshotIfChanged()).changed).toBe(false);
  expect(invoke).toHaveBeenCalledTimes(2);
});

test("late full, partial and view replies cannot roll back a newer snapshot", async () => {
  const full = deferred();
  const partial = deferred();
  const slim = deferred();
  const latest = snapshot({ scene: 3, files: 3 });
  invoke.mockReturnValueOnce(full.answer).mockReturnValueOnce(partial.answer)
    .mockReturnValueOnce(slim.answer).mockResolvedValueOnce(latest);
  const read = callIpcResult("snapshot_state");
  const edit = callIpcResult("save_markdown_file", { ...editorBase, rel_path: "sources/a.md", content: "A2" });
  const scrub = callIpc("set_scrubber_timestamp", { timestamp: "2026-01-01" });
  await callIpc("snapshot_state");
  full.resolve({ snapshot: snapshot({ scene: 2 }), result: "original" });
  partial.resolve({ snapshot: { ...snapshot({ files: 2 }), scene_omitted: true }, error: "original error" });
  slim.resolve({ snapshot_omitted: true, revisions: { ...initial, scene: 2 }, scrubber_timestamp: "2026-01-01" });
  expect(await read).toMatchObject({ snapshot: latest, result: "original" });
  expect((await edit).error).toBe("original error");
  expect(await scrub).toBe(latest);
  expect(wb.lastSyncedRevisions).toEqual(latest.revisions);
  expect(hudStore.getState().snapshot?.scene).toBe(latest.scene);
  expect(hooks.onSnapshotApplied).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledTimes(4);
});

test("an earlier request may still return the latest host version", async () => {
  const first = deferred();
  const newer = snapshot({ files: 3 });
  invoke.mockReturnValueOnce(first.answer).mockResolvedValueOnce(snapshot({ files: 2 }));
  const read = callIpc("snapshot_state");
  await callIpc("snapshot_state");
  first.resolve(newer);
  expect(await read).toBe(newer);
  expect(wb.SNAP?.active_file_content).toBe("A3");
});

test.each([
  { scene_omitted: true, revisions: { ...initial, scene: 2 } },
  { files_omitted: true, revisions: { ...initial, files: 2 } },
  { files_omitted: true, revisions: undefined },
  { scene: undefined, revisions: { ...initial, scene: 2 } },
  { active_file_content: undefined, revisions: { ...initial, files: 2 } },
  { revisions: { ...initial, tray: 0, files: 2 } },
  { files_omitted: true, active_file_path: "sources/other.md" },
  { scene_omitted: true, active_project_id: "B" },
  { files_omitted: true, active_project_root: "/relocated" },
])("incompatible omitted domains trigger a full read without replaying the command %j", async (patch) => {
  const fresh = snapshot({ scene: 3, files: 3 });
  invoke.mockResolvedValueOnce({ snapshot: { ...snapshot(), ...patch }, result: "saved" })
    .mockResolvedValueOnce(fresh);
  const reply = await callIpcResult("save_markdown_file", { ...editorBase, rel_path: "sources/a.md", content: "A3" });
  expect(invoke).toHaveBeenNthCalledWith(2, "dispatch_ipc", { command: "snapshot_state", payload: {} });
  expect(reply.result).toBe("saved");
  expect(reply.snapshot).toBe(fresh);
  expect(hooks.onSnapshotApplied).toHaveBeenCalledTimes(1);
});

test("without a matching applied baseline a delta is retried once without knownRevisions", async () => {
  wb.lastSyncedRevisions = { ...initial, files: 3 };
  const fresh = snapshot({ files: 3 });
  invoke.mockResolvedValueOnce({ ...fresh, files_omitted: true }).mockResolvedValueOnce(fresh);
  expect(await callIpc("snapshot_state")).toBe(fresh);
  expect(invoke.mock.calls).toEqual([
    ["dispatch_ipc", { command: "snapshot_state", payload: {} }],
    ["dispatch_ipc", { command: "snapshot_state", payload: {} }],
  ]);
  expect(hudStore.getState().snapshot?.active_file_content).toBe("A3");
});

test("a second incomplete reply cannot install a broken snapshot or loop", async () => {
  const incomplete = { ...snapshot({ scene: 2 }), scene_omitted: true };
  invoke.mockResolvedValue(incomplete);
  await expect(callIpc("snapshot_state")).rejects.toThrow("complete workbench snapshot");
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(wb.lastSyncedRevisions).toEqual(initial);
  expect(hooks.onSnapshotApplied).not.toHaveBeenCalled();
});

test("a delta can reuse only the scene and files actually advertised by its request", async () => {
  const first = deferred();
  const fresh = snapshot({ scene: 2, files: 2 });
  invoke.mockReturnValueOnce(first.answer).mockResolvedValueOnce(snapshot({ scene: 2 })).mockResolvedValueOnce(fresh);
  const pending = callIpc("snapshot_state");
  await callIpc("snapshot_state");
  first.resolve({ ...fresh, scene_omitted: true, scene: undefined });
  expect(await pending).toBe(fresh);
  expect(invoke).toHaveBeenCalledTimes(3);
});

test("document opens retain an unchanged layout catalog, never the previous body or a renamed entry", async () => {
  const files = ["current", "next"].map(id => ({ id, title: id, rel_path: `cases/${id}.md`, kind: "case" }));
  const prior = wb.SNAP!;
  prior.vault_files = files;
  const open = async (revision: number, catalog: typeof files) => {
    const active_file_path = files[revision % 2 === 0 ? 1 : 0]!.rel_path;
    invoke.mockResolvedValueOnce({
      ...snapshot({ files: revision }), scene_omitted: true, scene: undefined,
      active_file_path, vault_files: catalog,
    });
    await callIpc("open_markdown_file", { rel_path: active_file_path });
    expect(wb.SNAP!.active_file_content).toBe("A" + revision);
    expect(wb.SNAP!.active_file_path).toBe(active_file_path);
    expect(wb.SNAP!.scene).toBe(prior.scene);
    expect(wb.SNAP!.revisions?.files).toBe(revision);
  };
  await open(2, files.map(f => ({ ...f })));
  expect(wb.SNAP!.vault_files).toBe(files);
  const renamed = files.map(f => ({ ...f, title: f.title + "!" }));
  await open(3, renamed);
  expect(wb.SNAP!.vault_files).toBe(renamed);
  const reordered = [...renamed].reverse();
  await open(4, reordered);
  expect(wb.SNAP!.vault_files).toBe(reordered);
});

test("a delayed fallback full read cannot reopen the previous project", async () => {
  const fallback = deferred();
  const switched = snapshot({ scene: 4, files: 4, config: 4, mutations: 4, tray: 4 }, "B");
  invoke.mockResolvedValueOnce({ ...snapshot({ scene: 2 }), scene_omitted: true })
    .mockReturnValueOnce(fallback.answer).mockResolvedValueOnce(switched);
  const pending = callIpc("snapshot_state");
  await Promise.resolve();
  expect(invoke).toHaveBeenCalledTimes(2);
  await callIpc("switch_project", { project_id: "B" });
  fallback.resolve(snapshot({ scene: 3 }));
  expect(await pending).toBe(switched);
  expect(hudStore.getState().snapshot?.active_project_id).toBe("B");
});

test("a view-only scene increment preserves the graph without requesting its contents", async () => {
  const scene = wb.SNAP?.scene;
  const revisions = { ...initial, scene: 2, config: 2 };
  invoke.mockResolvedValueOnce({ snapshot: null, snapshot_omitted: true, revisions, active_theme_id: "dark" });
  await callIpc("set_visual_theme", { theme_id: "dark" });
  expect(wb.SNAP?.scene).toBe(scene);
  expect(wb.lastSyncedRevisions).toEqual(revisions);
  expect(hudStore.getState().snapshot?.active_theme_id).toBe("dark");
  expect(invoke).toHaveBeenCalledTimes(1);
});

test("a delayed camera frame at equal revisions cannot overwrite a later frame or redraw the HUD", async () => {
  const first = deferred();
  const frame = (frame_time_micros: number) => ({
    snapshot_omitted: true, revisions: initial, latest_frame: { frame_time_micros },
  });
  invoke.mockReturnValueOnce(first.answer).mockResolvedValueOnce(frame(22));
  const pending = callIpc("set_camera_orbit", { yaw: 1 });
  await callIpc("set_camera_orbit", { yaw: 2 });
  first.resolve(frame(11));
  expect((await pending).latest_frame.frame_time_micros).toBe(22);
  expect(hooks.onSnapshotApplied).not.toHaveBeenCalled();
});

test("a full scrubber reply applies external changes without resetting a queued drag", async () => {
  wb.pendingScrubberTimestamp = "2026-02-02";
  const next = snapshot({ scene: 3, files: 2 });
  next.scrubber_timestamp = "2026-01-01";
  invoke.mockResolvedValueOnce(next);
  await callIpc("set_scrubber_timestamp", { timestamp: "2026-01-01" });
  expect(wb.SNAP?.scene).toBe(next.scene);
  expect(hudStore.getState().snapshot?.scrubber_timestamp).toBe("2026-02-02");
});

test.each([
  { scene: 3, config: 2 },
  { scene: 2, config: 2, files: 2, mutations: 2 },
])("an omitted reply cannot acknowledge changes beyond the view patch %j", async (changes) => {
  const fresh = snapshot(changes);
  invoke.mockResolvedValueOnce({ snapshot_omitted: true, revisions: fresh.revisions, active_theme_id: "dark" })
    .mockResolvedValueOnce(fresh);
  await callIpc("set_visual_theme", { theme_id: "dark" });
  expect(wb.SNAP?.scene).toBe(fresh.scene);
  expect(invoke).toHaveBeenCalledTimes(2);
});

test("a result-only reply with newer counters cannot hide unapplied changes", async () => {
  const missing = deferred();
  const fresh = snapshot({ mutations: 2 });
  invoke.mockResolvedValueOnce({ snapshot_omitted: true, revisions: fresh.revisions, result: "read" })
    .mockReturnValueOnce(missing.answer);
  const read = callIpcResult("list_mode_library");
  await Promise.resolve();
  expect(wb.lastSyncedRevisions).toEqual(initial);
  missing.resolve(fresh);
  expect(await read).toMatchObject({ result: "read", snapshot: fresh });
});

test("a second host notification while reading triggers one follow-up for the newest version", async () => {
  const first = deferred();
  const third = snapshot({ scene: 3 });
  invoke.mockReturnValueOnce(first.answer).mockResolvedValueOnce(third);
  const pending = syncSnapshotOnHostRevisions({ ...initial, scene: 2 });
  const next = syncSnapshotOnHostRevisions(third.revisions!);
  const duplicate = syncSnapshotOnHostRevisions(third.revisions!);
  first.resolve(snapshot({ scene: 2 }));
  await Promise.all([pending, next, duplicate]);
  expect(wb.SNAP?.scene).toBe(third.scene);
  expect(invoke).toHaveBeenCalledTimes(2);
});

test.each([
  { active_project_id: "B", active_project_root: "/B" },
  { active_project_root: "/moved" },
  { active_branch_id: "what-if/a" },
])("a host switch invalidates an already open confirmation and its captured callback: %j", async (scope) => {
  const onConfirm = vi.fn();
  openActionConfirmModal({ actionKey: "trash", title: "Trash", description: "memo.md", onConfirm });
  const old = dialogStore.getState().actionConfirmCallback!;
  expect(old).toBeTypeOf("function");
  invoke.mockResolvedValueOnce({ ...snapshot({ scene: 2, files: 2 }), ...scope });
  await callIpc("snapshot_state");
  expect(wb.actionConfirmModalState.isOpen).toBe(false);
  expect(dialogStore.getState().actionConfirmCallback).toBeNull();
  expect(await confirmActionConfirmModal()).toBe(false);
  await old();
  expect(onConfirm).not.toHaveBeenCalled();
});
