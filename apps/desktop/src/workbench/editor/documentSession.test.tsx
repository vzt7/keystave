import { redo, undo } from "@codemirror/commands";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { navigateForAgent } from "../agent/agentFeedActions.ts";
import { piAgentRuntime } from "../agent/agentRuntime.ts";
import { popJumpReturnPoint, pushJumpReturnPoint, selectNodeOnCanvas } from "../canvas/canvasNavigation.ts";
import { pruneOutOfScopeCanvasSelection, setSingleCanvasNodeSelection } from "../canvas/selection.ts";
import { setActiveCanvasViewHandle, type CanvasViewHandle } from "../canvasView/reveal.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { hooks } from "../core/hooks.ts";
import { callIpcResult, pollSnapshotIfChanged } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { openMutationDiffInDrawer } from "../drawer/mutationDiff.ts";
import { openExplorerDocument } from "../sidebar/sidebarExplorer.ts";
import { focusCanvasScopeDocument } from "../toolbar/toolbarControls.ts";
import { enterLightweightMode } from "../tray/systemTray.ts";
import { syncEditorDocument } from "../workspaceSync.ts";
import { initCodeMirrorEditor, syncEditorReadOnlyState } from "./codeMirrorSetup.ts";
import { flushCanvasEditorLine } from "./editorCore.ts";
import { prepareEditorRelease, resetDocumentSessionForTest, saveMarkdownNow } from "./documentSession.ts";
import { openSourceCitation, returnFromSourceBreadcrumb } from "./sourceCitations.ts";
import { listenForWindowRelease } from "./windowRelease.ts";

const invoke = vi.fn();
const path = "sources/notes.md";

function snapshot(project: string, body: string, changes: Partial<RuntimeSnapshot> = {}) {
  return {
    has_active_project: true,
    active_project_id: project, active_project_root: "/" + project, active_branch_id: "main",
    active_file_path: path, active_file_content: body,
    projects: [], entity_names: [], vault_files: [], scene: { nodes: [], edges: [] },
    overview: { branches: ["main"], recent_mutations: [] },
    ...changes,
  } as unknown as RuntimeSnapshot;
}

function open(snap: RuntimeSnapshot) {
  wb.SNAP = snap;
  syncEditorDocument(snap);
  syncEditorReadOnlyState();
}

function edit(body: string) {
  const view = wb.editorView!;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: body } });
}

function body() {
  return wb.editorView!.state.doc.toString();
}

function stopSynchronousSelection(event: Event) {
  event.stopImmediatePropagation();
}

beforeEach(() => {
  // happy-dom emits selectionchange synchronously during a CodeMirror DOM update.
  window.addEventListener("selectionchange", stopSynchronousSelection, true);
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  vi.spyOn(hooks, "onSnapshotApplied").mockImplementation(open);
  initCodeMirrorEditor(document.body.appendChild(document.createElement("div")), "loading");
});

afterEach(() => {
  setActiveCanvasViewHandle(null);
  setSingleCanvasNodeSelection(null);
  wb.sourceReturnBreadcrumb = null;
  wb.pendingCanvasEditorJump = null;
  window.removeEventListener("selectionchange", stopSynchronousSelection, true);
  resetDocumentSessionForTest();
  vi.useRealTimers();
  if (wb.saveDebounceTimer) clearTimeout(wb.saveDebounceTimer);
  wb.saveDebounceTimer = null;
  wb.editorView?.destroy();
  wb.editorView = null;
  document.body.replaceChildren();
  wb.SNAP = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  invoke.mockReset();
});

test("a format transition during ordinary polling makes the open source read-only and retains its draft", async () => {
  const prior = { scene: 1, files: 1, mutations: 1, config: 1, tray: 1 };
  const next = { ...prior, config: 2 };
  const current = snapshot("upgraded", "saved", { revisions: prior });
  invoke.mockResolvedValueOnce(current);
  await callIpcResult("snapshot_state");
  expect(wb.editorView!.state.readOnly).toBe(false);
  edit("local draft");
  invoke.mockResolvedValueOnce(next)
    .mockResolvedValueOnce({ ...current, revisions: next, read_only_newer_format: true })
    .mockResolvedValueOnce(next);
  expect((await pollSnapshotIfChanged()).changed).toBe(true);
  expect(wb.editorView!.state.readOnly).toBe(true);
  expect(body()).toBe("local draft");
  expect((await pollSnapshotIfChanged()).changed).toBe(false);
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
    "dispatch_ipc", "snapshot_revisions", "dispatch_ipc", "snapshot_revisions",
  ]);
});

test("a temporary config error freezes a dirty source and repair restores editing with its draft intact", async () => {
  const revisions = { scene: 1, files: 1, mutations: 1, config: 1, tray: 1 };
  const current = snapshot("repair", "saved", { revisions });
  invoke.mockResolvedValueOnce(current);
  await callIpcResult("snapshot_state");
  edit("local draft");
  for (const unreadable of [true, false]) {
    const next = { ...revisions, config: unreadable ? 2 : 3 };
    invoke.mockResolvedValueOnce(next).mockResolvedValueOnce({
      ...current, revisions: next,
      read_only_newer_format: unreadable, project_config_unreadable: unreadable,
    });
    expect((await pollSnapshotIfChanged()).changed).toBe(true);
    expect(wb.editorView!.state.readOnly).toBe(unreadable);
    expect(body()).toBe("local draft");
  }
  expect(undo(wb.editorView!)).toBe(true);
  expect(body()).toBe("saved");
});

test("same paths in two projects never share undo, redo, cached text or the previous frontmatter", () => {
  open(snapshot("A", "---\ntitle: Private\n---\nsecret-A"));
  edit("an edit");
  expect(undo(wb.editorView!)).toBe(true);
  expect(body()).toBe("secret-A");
  wb.fileContentByRelPathCache.set("sources/a-only.md", "private");
  open(snapshot("B", "private-B"));
  expect(body()).toBe("private-B");
  expect(wb.currentRawFrontmatterBlock).toBe("");
  expect(wb.fileContentByRelPathCache.has("sources/a-only.md")).toBe(false);
  expect(undo(wb.editorView!)).toBe(false);
  expect(redo(wb.editorView!)).toBe(false);
  expect(body()).toBe("private-B");
  expect(wb.saveDebounceTimer).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

test("canvas clicks share an opening file and reveal only the last line without replacing its body", async () => {
  const panel = wb.rightPanelView;
  const stage = wb.activeStageMode;
  const drawer = wb.canvasDrawerState;
  const entry = { id: "case-a", rel_path: "cases/a.md", title: "A", kind: "case" };
  const base = snapshot("canvas", "source", { vault_files: [entry] });
  try {
    wb.activeStageMode = "canvas";
    wb.canvasDrawerState = "expanded";
    wb.rightPanelView = "agent";
    open(base);
    const view = wb.editorView!;
    let finish!: (reply: RuntimeSnapshot) => void;
    invoke.mockReturnValueOnce(new Promise<RuntimeSnapshot>(resolve => { finish = resolve; }));
    const first = selectNodeOnCanvas(entry.id, 1, "a");
    const last = selectNodeOnCanvas(entry.id, 2, "b");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(wb.focusedNodeId).toBe("b");
    finish({ ...base, active_file_path: entry.rel_path, active_file_content: "one\ntwo" });
    await Promise.all([first, last]);
    expect(body()).toBe("one\ntwo");
    expect(view.state.readOnly).toBe(true);
    expect(view.state.selection.main.empty).toBe(true);
    expect(wb.pendingCanvasEditorJump?.nodeId).toBe("b");
    const doc = view.state.doc;
    const dispatch = vi.spyOn(view, "dispatch");
    syncEditorReadOnlyState();
    flushCanvasEditorLine();
    expect(dispatch).not.toHaveBeenCalled();
    wb.rightPanelView = "doc";
    flushCanvasEditorLine();
    expect(view.state.doc).toBe(doc);
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("two");
    expect(dispatch).toHaveBeenCalledTimes(2);
    dispatch.mockClear();
    flushCanvasEditorLine();
    expect(dispatch).not.toHaveBeenCalled();
    expect(undo(view)).toBe(false);
    expect(wb.saveDebounceTimer).toBeNull();
  } finally {
    wb.rightPanelView = panel;
    wb.activeStageMode = stage;
    wb.canvasDrawerState = drawer;
    setSingleCanvasNodeSelection(null);
  }
});

function canvasFiles() {
  const reveal = vi.fn<CanvasViewHandle["reveal"]>(() => null);
  setActiveCanvasViewHandle({ reveal });
  const files = ["a", "b", "c"].map(id => ({ id, rel_path: `cases/${id}.md`, title: id, kind: "case" as const }));
  const file = (id: string) => snapshot("navigation", `${id}-1\n${id}-2`, {
    active_file_path: `cases/${id}.md`, vault_files: files,
  });
  const click = (id: string, line = 1) => selectNodeOnCanvas(id, line, `${id}-${line}`);
  const paths = () => invoke.mock.calls
    .filter(([, args]) => args?.command === "open_markdown_file")
    .map(([, args]) => args.payload.rel_path);
  open(file("a"));
  return { file, click, paths, reveal };
}

test("a delayed source return cannot take focus or move the camera after a later canvas click", async () => {
  const { file, click, paths, reveal } = canvasFiles();
  open({ ...file("a"), active_file_path: path });
  wb.sourceReturnBreadcrumb = { caseRelPath: "cases/a.md", caseId: "a", nodeId: "a-2", lineNumber: 2 };
  invoke.mockResolvedValueOnce(file("a")).mockResolvedValueOnce(file("b"));
  await Promise.all([returnFromSourceBreadcrumb(), click("b", 2)]);
  expect(paths()).toEqual(["cases/a.md", "cases/b.md"]);
  expect(reveal).not.toHaveBeenCalled();
  expect(wb.focusedNodeId).toBe("b-2");
  expect([...wb.selectedNodeIds]).toEqual(["b-2"]);
  expect(wb.pendingCanvasEditorJump).toMatchObject({ path: "cases/b.md", line: 2, nodeId: "b-2" });
  expect(body()).toBe("b-1\nb-2");
});

test("a citation and jump history use the selected principle's file while its body is still loading", async () => {
  const { file, click, paths } = canvasFiles();
  const a = file("a");
  const target = "principles/custom-name.md";
  a.vault_files.push({ id: "b", title: "Principle B", rel_path: target, kind: "principle" });
  a.scene.nodes = [{
    node_id: "b-2", case_id: "b", tier: "principle", branch_id: "main", line_number: 2, content: "B",
  }] as typeof a.scene.nodes;
  const b = { ...a, active_file_path: target, active_file_content: "b-1\nb-2" };
  const source = { ...a, active_file_path: path, active_file_content: "note\nreference" };
  const panel = wb.rightPanelView;
  const stage = wb.activeStageMode;
  const drawer = wb.canvasDrawerState;
  try {
    open(a);
    invoke.mockResolvedValueOnce(b).mockResolvedValueOnce(source).mockResolvedValueOnce(b);
    const clicking = click("b", 2);
    pushJumpReturnPoint("B");
    expect(wb.jumpReturnStack.at(-1)?.fileRelPath).toBe(target);
    await Promise.all([clicking, openSourceCitation("@source:sources/notes.md#L2", "b-2")]);
    expect(wb.sourceReturnBreadcrumb?.caseRelPath).toBe(target);
    expect(body()).toBe("note\nreference");
    await returnFromSourceBreadcrumb();
    expect(paths()).toEqual([target, path, target]);
    const state = wb.editorView!.state;
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe("b-2");
  } finally {
    wb.jumpReturnStack = [];
    wb.rightPanelView = panel;
    wb.activeStageMode = stage;
    wb.canvasDrawerState = drawer;
  }
});

function branchNavigation() {
  const { file, paths, reveal } = canvasFiles();
  const branch = "what-if/clone";
  const snap = file("a");
  const main = { node_id: "same", case_id: "a", tier: "case", branch_id: "main", line_number: 1, content: "Original" };
  const step = { ...main, branch_id: branch, is_branch_step: true, line_number: 17, content: "Scenario" };
  snap.scene.nodes = [main, step] as typeof snap.scene.nodes;
  snap.overview.branches.push(branch);
  snap.overview.what_if_details = [{
    branch_id: branch, generation_id: "first", parent_branch_id: "main", case_id: "a",
    pivot_node_id: "same", title: "Clone", hypothesis: "Clone", node_count: 1,
  }];
  const previous = {
    showAllWhatIfBranches: wb.showAllWhatIfBranches, jumpReturnStack: wb.jumpReturnStack,
    rightPanelView: wb.rightPanelView, activeStageMode: wb.activeStageMode, canvasDrawerState: wb.canvasDrawerState,
    lastActiveCanvasDocRelPath: wb.lastActiveCanvasDocRelPath, targetPanX: wb.targetPanX,
  };
  wb.showAllWhatIfBranches = true;
  wb.jumpReturnStack = [];
  open(snap);
  const selectStep = () => selectNodeOnCanvas(step.case_id, step.line_number, step.node_id, true, false, false, branch);
  const restore = () => Object.assign(wb, previous);
  return { paths, reveal, snap, branch, selectStep, restore };
}

test("canvas, history and citation returns never use a branch step's line in its parent case", async () => {
  const { paths, reveal, snap, branch, selectStep, restore } = branchNavigation();
  try {
    await selectStep();
    expect(wb.focusedNodeKey).toBe(`same::${branch}`);
    expect(wb.pendingCanvasEditorJump).toBeNull();
    expect(wb.editorView!.state.selection.main.empty).toBe(true);
    pushJumpReturnPoint("Scenario");
    setSingleCanvasNodeSelection("same", false, "main");
    await popJumpReturnPoint();
    expect(wb.focusedNodeKey).toBe(`same::${branch}`);
    expect(paths()).toEqual([]);
    expect(wb.editorView!.state.selection.main.empty).toBe(true);
    invoke.mockResolvedValueOnce({ ...snap, active_file_path: path, active_file_content: "Source" });
    await openSourceCitation("@source:sources/notes.md", "same", branch);
    setSingleCanvasNodeSelection("same", false, "main");
    await returnFromSourceBreadcrumb();
    expect(paths()).toEqual([path]);
    expect(reveal).toHaveBeenCalledWith({ kind: "node", nodeId: "same", branchId: branch }, undefined);
    expect([...wb.selectedNodeIds]).toEqual([`same::${branch}`]);
    expect(wb.sourceReturnBreadcrumb).toBeNull();
    expect(body()).toBe("Source");
  } finally {
    restore();
  }
});

test.each(["deleted", "recreated", "hidden"])("history and citations ignore a %s branch step even with a mainline twin", async (change) => {
  const { paths, reveal, snap, branch, selectStep, restore } = branchNavigation();
  try {
    await selectStep();
    pushJumpReturnPoint("Clone");
    invoke.mockResolvedValueOnce({ ...snap, active_file_path: path, active_file_content: "Source" });
    await openSourceCitation("@source:sources/notes.md", "same", branch);
    setSingleCanvasNodeSelection("same", false, "main");
    wb.targetPanX = 12345;
    const current = wb.SNAP!;
    if (change === "deleted") {
      current.scene = { ...current.scene, nodes: [current.scene.nodes[0]] };
      current.overview.what_if_details = [];
    } else if (change === "recreated") {
      current.overview.what_if_details![0].generation_id = "replacement";
    } else {
      wb.showAllWhatIfBranches = false;
    }
    expect(await popJumpReturnPoint()).toBeNull();
    await returnFromSourceBreadcrumb();
    expect(wb.targetPanX).toBe(12345);
    expect(wb.sourceReturnBreadcrumb).toBeNull();
    expect([...wb.selectedNodeIds]).toEqual(["same"]);
    expect(wb.focusedNodeKey).toBe("same");
    expect(reveal).not.toHaveBeenCalled();
    expect(paths()).toEqual([path]);
    expect(body()).toBe("Source");
  } finally {
    restore();
  }
});

test("a jump back follows moved lines and never restores camera or selection after removal during the open", async () => {
  const { paths, snap, restore } = branchNavigation();
  try {
    setSingleCanvasNodeSelection("same", false, "main");
    const other = { ...snap, active_file_path: "cases/b.md", active_file_content: "Other" };
    const moved = { ...snap, scene: { ...snap.scene, nodes: [{ ...snap.scene.nodes[0], line_number: 2 }] } };
    pushJumpReturnPoint("A");
    open(other);
    invoke.mockResolvedValueOnce(moved);
    await popJumpReturnPoint();
    const state = wb.editorView!.state;
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe("a-2");
    pushJumpReturnPoint("A");
    open(other);
    setSingleCanvasNodeSelection(null);
    wb.targetPanX = 12345;
    invoke.mockResolvedValueOnce({ ...snap, scene: { ...snap.scene, nodes: [] } });
    expect(await popJumpReturnPoint()).toBeNull();
    expect(wb.targetPanX).toBe(12345);
    expect(wb.focusedNodeKey).toBeNull();
    expect(paths()).toEqual(["cases/a.md", "cases/a.md"]);
  } finally {
    restore();
  }
});

test("an unsuccessful source return does not move the camera or cursor", async () => {
  const { file, reveal } = canvasFiles();
  wb.sourceReturnBreadcrumb = { caseRelPath: "cases/b.md", caseId: "b", nodeId: "b-2", lineNumber: 2 };
  invoke.mockResolvedValueOnce({ snapshot: file("b"), error: "failed" }).mockResolvedValueOnce(file("c"));
  await returnFromSourceBreadcrumb();
  await returnFromSourceBreadcrumb();
  expect(reveal).not.toHaveBeenCalled();
  expect(wb.focusedNodeId).toBeNull();
  expect(wb.editorView!.state.selection.main.empty).toBe(true);
});

test("a missing document cancels an older return without jumping in a partial ID match", async () => {
  const { click, file, paths, reveal } = canvasFiles();
  await click("a", 2);
  expect(wb.pendingCanvasEditorJump?.nodeId).toBe("a-2");
  await click("a-missing", 2);
  expect(wb.pendingCanvasEditorJump).toBeNull();
  expect(paths()).toEqual([]);
  wb.sourceReturnBreadcrumb = { caseRelPath: "cases/b.md", caseId: "b", nodeId: "b-2", lineNumber: 2 };
  invoke.mockResolvedValueOnce(file("b"));
  await Promise.all([returnFromSourceBreadcrumb(), click("a-missing")]);
  expect(paths()).toEqual(["cases/b.md"]);
  expect(wb.focusedNodeId).toBe("a-missing-1");
  expect(wb.pendingCanvasEditorJump).toBeNull();
  expect(wb.editorView!.state.selection.main.empty).toBe(true);
  expect(reveal).not.toHaveBeenCalled();
});

test("explorer and agent document reveals retain the path of a same-ID principle", async () => {
  const { file, reveal } = canvasFiles();
  const relPath = "principles/renamed.md";
  const snap = file("a");
  snap.vault_files.push({ kind: "principle", id: "a", rel_path: relPath, title: "Principle" });
  const target = { ...snap, active_file_path: relPath };
  const previous = {
    lastActiveCanvasDocRelPath: wb.lastActiveCanvasDocRelPath,
    canvasDrawerState: wb.canvasDrawerState, rightPanelView: wb.rightPanelView, activeStageMode: wb.activeStageMode,
  };
  try {
    open(snap);
    invoke.mockResolvedValueOnce(target).mockResolvedValueOnce(target);
    openExplorerDocument(relPath, "a", "principle");
    await navigateForAgent("open_document", relPath);
    expect(reveal.mock.calls.map(([target]) => target)).toEqual([
      { kind: "territory", caseId: "a", relPath, widenScope: false },
      { kind: "territory", caseId: "a", relPath, widenScope: false },
    ]);
  } finally {
    Object.assign(wb, previous);
  }
});

test("a later explorer open suppresses the scope menu's pending reveal", async () => {
  const { file, paths, reveal } = canvasFiles();
  const previousScope = wb.canvasScope;
  const previousPath = wb.lastActiveCanvasDocRelPath;
  const drawer = wb.canvasDrawerState;
  const panel = wb.rightPanelView;
  const stage = wb.activeStageMode;
  try {
    invoke.mockResolvedValueOnce(file("b")).mockResolvedValueOnce(file("c"));
    const scoping = focusCanvasScopeDocument("cases/b.md", "b");
    openExplorerDocument("cases/c.md", "c", "case");
    await scoping;
    await vi.waitFor(() => expect(wb.SNAP?.active_file_path).toBe("cases/c.md"));
    expect(paths()).toEqual(["cases/b.md", "cases/c.md"]);
    expect(reveal.mock.calls.map(([target]) => target)).toEqual([
      { kind: "territory", caseId: "c", relPath: "cases/c.md", widenScope: false },
    ]);
  } finally {
    wb.canvasScope = previousScope;
    wb.lastActiveCanvasDocRelPath = previousPath;
    wb.canvasDrawerState = drawer;
    wb.rightPanelView = panel;
    wb.activeStageMode = stage;
  }
});

test.each(["project", "file"] as const)("a superseded scope change cannot prune a newer click in %s scope", async (scope) => {
  const { file, click, paths, reveal } = canvasFiles();
  const previousScope = wb.canvasScope;
  const previousPath = wb.lastActiveCanvasDocRelPath;
  try {
    wb.canvasScope = scope;
    const a = file("a");
    a.scene.nodes = [{
      node_id: "a-2", case_id: "a", tier: "case", branch_id: "main", line_number: 2, content: "A",
    }] as typeof a.scene.nodes;
    const b = { ...file("b"), scene: a.scene };
    open(a);
    vi.mocked(hooks.onSnapshotApplied).mockImplementation(snap => {
      open(snap);
      pruneOutOfScopeCanvasSelection();
    });
    invoke.mockResolvedValueOnce(b).mockResolvedValueOnce(a);
    await Promise.all([focusCanvasScopeDocument("cases/b.md", "b"), click("a", 2)]);
    expect(paths()).toEqual(["cases/b.md", "cases/a.md"]);
    expect(reveal).not.toHaveBeenCalled();
    expect(wb.canvasScope).toBe(scope);
    expect(wb.focusedNodeId).toBe("a-2");
    expect(wb.pendingCanvasEditorJump).toMatchObject({ path: "cases/a.md", nodeId: "a-2", line: 2 });
  } finally {
    wb.canvasScope = previousScope;
    wb.lastActiveCanvasDocRelPath = previousPath;
  }
});

test("the scope menu can return to the active document while a click is opening another file", async () => {
  const { file, click, paths, reveal } = canvasFiles();
  const previousScope = wb.canvasScope;
  const previousPath = wb.lastActiveCanvasDocRelPath;
  try {
    invoke.mockResolvedValueOnce(file("b")).mockResolvedValueOnce(file("a"));
    await Promise.all([click("b"), focusCanvasScopeDocument("cases/a.md", "a")]);
    expect(paths()).toEqual(["cases/b.md", "cases/a.md"]);
    expect(wb.canvasScope).toBe("file");
    expect(wb.SNAP?.active_file_path).toBe("cases/a.md");
    expect(body()).toBe("a-1\na-2");
    expect(wb.pendingCanvasEditorJump).toBeNull();
    expect(reveal.mock.calls.at(-1)?.[0]).toMatchObject({ kind: "territory", caseId: "a" });
  } finally {
    wb.canvasScope = previousScope;
    wb.lastActiveCanvasDocRelPath = previousPath;
  }
});

test("an explicit open supersedes an older jump even when both target the same file", async () => {
  const { file, paths, reveal } = canvasFiles();
  wb.sourceReturnBreadcrumb = { caseRelPath: "cases/b.md", caseId: "b", nodeId: "b-2", lineNumber: 2 };
  invoke.mockResolvedValueOnce(file("b")).mockResolvedValueOnce(file("b"));
  const returning = returnFromSourceBreadcrumb();
  const explicit = callIpcResult("open_markdown_file", { rel_path: "cases/b.md" });
  await Promise.all([returning, explicit]);
  expect(paths()).toEqual(["cases/b.md", "cases/b.md"]);
  expect(reveal).not.toHaveBeenCalled();
  expect(wb.focusedNodeId).toBeNull();
  expect(wb.editorView!.state.selection.main.empty).toBe(true);
});

test("a diff loading in the drawer cannot reopen over a later canvas selection", async () => {
  const { file, click } = canvasFiles();
  const a = file("a");
  a.overview.recent_mutations.push({
    mutation_id: "edit", case_id: "b", file_path: "cases/b.md", summary: "edit #b-1",
    previous_markdown: "before", source_channel: "ui", undone: false, created_at: "",
  });
  open(a);
  invoke.mockResolvedValueOnce({ ...file("b"), overview: a.overview }).mockResolvedValueOnce(file("c"));
  await Promise.all([openMutationDiffInDrawer("edit"), click("c")]);
  expect(wb.activeDiffMutationId).toBeNull();
  expect(wb.focusedNodeId).toBe("c-1");
  expect(wb.pendingCanvasEditorJump).toMatchObject({ path: "cases/c.md", line: 1 });
});

test("returning to B while C is pending restores the last B line, even after B replaced the snapshot", async () => {
  const { file, click, paths } = canvasFiles();
  let finishC!: (value: RuntimeSnapshot) => void;
  invoke.mockResolvedValueOnce(file("b"))
    .mockReturnValueOnce(new Promise<RuntimeSnapshot>(resolve => { finishC = resolve; }))
    .mockResolvedValueOnce(file("b"));
  const first = click("b");
  const second = click("c");
  await first;
  await vi.waitFor(() => expect(paths()).toEqual(["cases/b.md", "cases/c.md"]));
  expect(wb.SNAP?.active_file_path).toBe("cases/b.md");
  const last = click("b", 2);
  finishC(file("c"));
  await Promise.all([second, last]);
  expect(paths()).toEqual(["cases/b.md", "cases/c.md", "cases/b.md"]);
  expect(wb.focusedNodeId).toBe("b-2");
  expect(wb.SNAP?.active_file_path).toBe("cases/b.md");
  expect(body()).toBe("b-1\nb-2");
  expect(wb.pendingCanvasEditorJump).toMatchObject({ path: "cases/b.md", line: 2, nodeId: "b-2" });
});

test("an unrelated snapshot does not hide an outstanding open when returning to the active path", async () => {
  const { file, click, paths } = canvasFiles();
  invoke.mockResolvedValueOnce(file("b")).mockResolvedValueOnce(file("a"));
  const first = click("b");
  open(file("a"));
  await Promise.all([first, click("a", 2)]);
  expect(paths()).toEqual(["cases/b.md", "cases/a.md"]);
  expect(wb.SNAP?.active_file_path).toBe("cases/a.md");
  expect(wb.focusedNodeId).toBe("a-2");
});

test("rapid clicks replace only the unsent canvas destination and reuse the file that just opened", async () => {
  const { file, click, paths } = canvasFiles();
  invoke.mockResolvedValueOnce(file("b"));
  await Promise.all([click("b"), click("c"), click("a"), click("b", 2)]);
  expect(paths()).toEqual(["cases/b.md"]);
  expect(body()).toBe("b-1\nb-2");
  expect(wb.pendingCanvasEditorJump).toMatchObject({ nodeId: "b-2", line: 2 });
});

test("an overlapping canvas destination stays replaceable until the next frame", async () => {
  const { file, click, paths } = canvasFiles();
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout"] });
  invoke.mockResolvedValueOnce(file("b"));
  const first = click("b");
  const second = click("c");
  await first;
  expect(paths()).toEqual(["cases/b.md"]);
  const last = click("b", 2);
  vi.advanceTimersToNextFrame();
  await Promise.all([second, last]);
  expect(paths()).toEqual(["cases/b.md"]);
  expect(wb.pendingCanvasEditorJump).toMatchObject({ nodeId: "b-2", line: 2 });
});

test("a suspended animation frame cannot strand a queued document open", async () => {
  const { file, click, paths } = canvasFiles();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("requestAnimationFrame", () => 123);
  invoke.mockResolvedValueOnce(file("b")).mockResolvedValueOnce(file("c"));
  const first = click("b");
  const second = click("c");
  await first;
  expect(paths()).toEqual(["cases/b.md"]);
  await vi.advanceTimersByTimeAsync(50);
  await second;
  expect(paths()).toEqual(["cases/b.md", "cases/c.md"]);
  expect(wb.pendingCanvasEditorJump).toMatchObject({ nodeId: "c-1" });
});

test("explicit opens keep their own replies and precede the latest queued canvas click", async () => {
  const { file, click, paths } = canvasFiles();
  invoke.mockResolvedValueOnce(file("b")).mockResolvedValueOnce(file("c")).mockResolvedValueOnce(file("a"));
  const first = click("b");
  const explorer = callIpcResult("open_markdown_file", { rel_path: "cases/c.md" });
  const last = click("a");
  expect(paths()).toEqual(["cases/b.md"]);
  expect((await explorer).snapshot.active_file_path).toBe("cases/c.md");
  await Promise.all([first, last]);
  expect(paths()).toEqual(["cases/b.md", "cases/c.md", "cases/a.md"]);
  expect(wb.SNAP?.active_file_path).toBe("cases/a.md");
  expect(wb.focusedNodeId).toBe("a-1");
});

test("a queued click cannot open the same relative path on a different branch", async () => {
  const { file, click, paths } = canvasFiles();
  invoke.mockResolvedValueOnce({ ...file("b"), active_branch_id: "what-if/other" });
  await Promise.all([click("b"), click("c")]);
  expect(paths()).toEqual(["cases/b.md"]);
  expect(wb.SNAP?.active_branch_id).toBe("what-if/other");
  expect(wb.pendingCanvasEditorJump).toBeNull();
});

test("a delayed jump back cannot restore a previous selection over a later canvas click", async () => {
  const { file, click, paths } = canvasFiles();
  await click("a");
  pushJumpReturnPoint("A");
  open(file("b"));
  invoke.mockResolvedValueOnce(file("a")).mockResolvedValueOnce(file("c"));
  const returning = popJumpReturnPoint();
  const last = click("c", 2);
  expect(await returning).toBeNull();
  await last;
  expect(paths()).toEqual(["cases/a.md", "cases/c.md"]);
  expect(wb.focusedNodeId).toBe("c-2");
  expect(wb.SNAP?.active_file_path).toBe("cases/c.md");
  expect(wb.pendingCanvasEditorJump).toMatchObject({ nodeId: "c-2" });
});

test("the last queued destination still opens after a bridge rejection", async () => {
  const { file, click, paths } = canvasFiles();
  invoke.mockRejectedValueOnce(new Error("bridge")).mockResolvedValueOnce(file("c"));
  const first = click("b");
  const last = click("c");
  await expect(first).rejects.toThrow("bridge");
  await last;
  expect(paths()).toEqual(["cases/b.md", "cases/c.md"]);
  expect(wb.SNAP?.active_file_path).toBe("cases/c.md");
});

test("clicks during a save drain the original draft once before opening files", async () => {
  const { file, click } = canvasFiles();
  const source = snapshot("navigation", "before", { vault_files: file("a").vault_files });
  open(source);
  edit("draft");
  invoke.mockResolvedValueOnce({ ...source, active_file_content: "draft" })
    .mockResolvedValueOnce(file("b")).mockResolvedValueOnce(file("a"));
  await Promise.all([click("b"), click("c"), click("a", 2)]);
  expect(invoke.mock.calls.map(([, args]) => [args.command, args.payload.rel_path])).toEqual([
    ["save_markdown_file", path], ["open_markdown_file", "cases/b.md"], ["open_markdown_file", "cases/a.md"],
  ]);
  expect(invoke.mock.calls[0][1].payload).toMatchObject({ expected_content: "before", content: "draft" });
  expect(body()).toBe("a-1\na-2");
  expect(wb.pendingCanvasEditorJump).toMatchObject({ nodeId: "a-2", line: 2 });
});

test("the outgoing completion cannot be accepted into the next document", () => {
  const source = snapshot("completion-A", "");
  source.scene.nodes = [{ node_id: "secret-A", content: "secret" }] as typeof source.scene.nodes;
  open(source);
  const view = wb.editorView!;
  view.focus();
  view.dispatch({ changes: { from: 0, insert: " #" }, selection: { anchor: 2 } });
  expect(document.querySelector(".cm-ks-autocomplete-menu.open")?.textContent).toContain("secret-A");
  open(snapshot("completion-B", "draft-B"));
  expect(document.querySelector(".cm-ks-autocomplete-menu.open")).toBeNull();
  view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(body()).not.toContain("secret-A");
});

test("a forced switch detaches the old timer and manual save cannot discard the parked draft", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  open(snapshot("pending", "disk"));
  edit("unsaved");
  open(snapshot("manual", "B"));
  invoke.mockResolvedValueOnce(snapshot("manual", "B"));
  await saveMarkdownNow(path, body());
  await vi.advanceTimersByTimeAsync(500);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke.mock.calls[0][1].payload).toMatchObject({ project_id: "manual", content: "B" });
  open(snapshot("pending", "disk"));
  expect(body()).toBe("unsaved");
  edit("retry");
  invoke.mockResolvedValueOnce(snapshot("pending", "retry"));
  await vi.advanceTimersByTimeAsync(380);
  expect(invoke.mock.calls[1][1].payload).toMatchObject({
    project_id: "pending", expected_content: "disk", content: "retry",
  });
});

test("navigation flushes a pending edit once with its original binding before switching projects", async () => {
  open(snapshot("old", "disk"));
  edit("my draft");
  invoke.mockResolvedValueOnce(snapshot("old", "my draft")).mockResolvedValueOnce(snapshot("new", "disk B"));
  await callIpcResult("switch_project", { project_id: "new" });
  expect(invoke.mock.calls.map(([, args]) => args.command)).toEqual(["save_markdown_file", "switch_project"]);
  expect(invoke.mock.calls[0][1].payload).toEqual({
    project_id: "old", project_root: "/old", branch_id: "main", rel_path: path,
    _origin: { project_id: "old", project_root: "/old", branch_id: "main" },
    expected_content: "disk", content: "my draft",
  });
  expect(wb.saveDebounceTimer).toBeNull();
  expect(body()).toBe("disk B");
  expect(undo(wb.editorView!)).toBe(false);
  expect(invoke).toHaveBeenCalledTimes(2);
});

test("a full error snapshot preserves a dirty draft and the original baseline across navigation", async () => {
  open(snapshot("conflict", "AAA"));
  edit("BBB");
  invoke.mockResolvedValueOnce({ snapshot: snapshot("conflict", "CCC"), error: "write conflict" });
  expect(await saveMarkdownNow(path, body())).toBe(false);
  expect(body()).toBe("BBB");
  expect(wb.lastLoadedFullContent).toBe("AAA");
  open(snapshot("other", "unrelated"));
  edit("manual");
  invoke.mockResolvedValueOnce(snapshot("other", "manual"));
  expect(await saveMarkdownNow(path, body())).toBe(true);
  open(snapshot("conflict", "CCC"));
  expect(body()).toBe("BBB");
  expect(wb.saveDebounceTimer).toBeNull();
  invoke.mockResolvedValueOnce({ snapshot_omitted: true, error: "write conflict" });
  expect(await saveMarkdownNow(path, body())).toBe(false);
  expect(invoke.mock.calls[2][1].payload.expected_content).toBe("AAA");
});

test("a pending write cannot acknowledge a later edit and successive saves use confirmed bytes", async () => {
  open(snapshot("typing", "original"));
  let finish!: (snapshot: RuntimeSnapshot) => void;
  invoke.mockReturnValueOnce(new Promise<RuntimeSnapshot>((resolve) => { finish = resolve; }));
  edit("first");
  const first = saveMarkdownNow(path, body());
  edit("second");
  const second = saveMarkdownNow(path, body());
  expect(invoke).toHaveBeenCalledTimes(1);
  invoke.mockResolvedValueOnce(snapshot("typing", "second"));
  finish(snapshot("typing", "first"));
  expect(await first).toBe(true);
  expect(await second).toBe(true);
  expect(body()).toBe("second");
  expect(invoke.mock.calls[1][1].payload).toMatchObject({ expected_content: "first", content: "second" });
  expect(undo(wb.editorView!)).toBe(true);
});

test("manually matching a conflict verifies the latest disk bytes before clearing a draft", async () => {
  open(snapshot("resolve", "original"));
  edit("my version");
  invoke.mockResolvedValueOnce({ error: "conflict", snapshot: snapshot("resolve", "external") });
  expect(await saveMarkdownNow(path, body())).toBe(false);
  edit("external");
  invoke.mockResolvedValueOnce({ error: "conflict", snapshot: snapshot("resolve", "newer") });
  expect(await saveMarkdownNow(path, body())).toBe(false);
  expect(invoke.mock.lastCall?.[1].payload).toMatchObject({ expected_content: "external", content: "external" });
  expect(body()).toBe("external");
  expect(wb.lastLoadedFullContent).toBe("original");
  edit("my merged version");
  invoke.mockResolvedValueOnce({ error: "conflict", snapshot: snapshot("resolve", "newer") });
  expect(await saveMarkdownNow(path, body())).toBe(false);
  expect(invoke.mock.lastCall?.[1].payload.expected_content).toBe("original");
  open(snapshot("elsewhere", "other"));
  open(snapshot("resolve", "newer"));
  expect(body()).toBe("my merged version");
  edit("newer");
  invoke.mockResolvedValueOnce({ snapshot_omitted: true });
  const release = await prepareEditorRelease();
  expect(release).toBeTypeOf("function");
  expect(invoke.mock.lastCall?.[1].payload).toMatchObject({ expected_content: "newer", content: "newer" });
  expect(wb.lastLoadedFullContent).toBe("newer");
  release!();
});

test("manually restoring the body keeps external metadata and CRLF bytes", async () => {
  const latest = "---\r\ntitle: New\r\n---\r\nremote\r\nbody";
  open(snapshot("headers", "---\ntitle: Old\n---\nold"));
  edit("mine");
  invoke.mockResolvedValueOnce({ error: "conflict", snapshot: snapshot("headers", latest) });
  expect(await prepareEditorRelease()).toBeNull();
  edit("remote\nbody");
  invoke.mockResolvedValueOnce({ snapshot_omitted: true });
  const release = await prepareEditorRelease();
  expect(invoke.mock.lastCall?.[1].payload).toMatchObject({ expected_content: latest, content: latest });
  expect(release).toBeTypeOf("function");
  expect(wb.lastLoadedFullContent).toBe(latest);
  expect(wb.currentRawFrontmatterBlock).toContain("title: New");
  expect(body()).toBe("remote\nbody");
  release!();
});

const retiring = [
  ["discard_what_if_branch", { branch_id: "what-if/plan" }],
  ["promote_what_if_branch", { branch_slug: "plan" }],
  ["remove_project_from_registry", { project_id: "source" }],
  ["relocate_project_directory", { project_id: "source", new_path: "/new" }],
] as const;

test.each(retiring)("%s cannot detach a conflicting draft or a parked one", async (command, payload) => {
  const original = snapshot("source", "disk", { active_branch_id: "what-if/plan" });
  const external = { ...original, active_file_content: "external" };
  open(original);
  edit("my draft");
  invoke.mockResolvedValueOnce({ error: "conflict", snapshot: external });
  expect((await callIpcResult(command, payload)).error).toContain("what-if/plan");
  expect(body()).toBe("my draft");
  open(snapshot("project_id" in payload ? "different" : "source", "main branch"));
  expect((await callIpcResult(command, payload)).error).toContain("notes.md");
  expect(invoke.mock.calls.map(([, args]) => args.command)).toEqual(["save_markdown_file"]);
  expect(wb.editorView!.state.readOnly).toBe(false);
  open(external);
  expect(body()).toBe("my draft");
  edit("external");
  invoke.mockResolvedValueOnce(external).mockResolvedValueOnce(snapshot("source", "done"));
  expect((await callIpcResult(command, payload)).error).toBeNull();
  expect(invoke.mock.calls.map(([, args]) => args.command))
    .toEqual(["save_markdown_file", "save_markdown_file", command]);
  expect(wb.editorView!.state.readOnly).toBe(false);
});

test.each(retiring)("%s prevents new edits until the host reply arrives", async (command, payload) => {
  open(snapshot("source", "disk", { active_branch_id: "what-if/plan" }));
  let finish!: (s: RuntimeSnapshot) => void;
  invoke.mockReturnValueOnce(new Promise<RuntimeSnapshot>(resolve => { finish = resolve; }));
  const pending = callIpcResult(command, payload);
  await Promise.resolve();
  expect(wb.editorView!.state.readOnly).toBe(true);
  edit("late text");
  expect(body()).toBe("disk");
  finish(snapshot("source", "after"));
  await pending;
  expect(body()).toBe("after");
  expect(wb.editorView!.state.readOnly).toBe(false);
});

test("an unrelated project or branch can still be removed while another binding holds a draft", async () => {
  const source = snapshot("source", "disk", { active_branch_id: "what-if/plan" });
  open(source);
  edit("preserve");
  const main = snapshot("source", "main branch");
  open(main);
  invoke.mockResolvedValue(main);
  expect((await callIpcResult("discard_what_if_branch", { branch_id: "what-if/other" })).error).toBeNull();
  expect((await callIpcResult("remove_project_from_registry", { project_id: "other" })).error).toBeNull();
  open(snapshot("other", "elsewhere"));
  invoke.mockResolvedValue(snapshot("other", "elsewhere"));
  expect((await callIpcResult("discard_what_if_branch", { branch_id: "what-if/plan" })).error).toBeNull();
  open(source);
  expect(body()).toBe("preserve");
});

test("path aliases cannot bypass the draft guard for a branch, note or source folder", async () => {
  const source = snapshot("source", "disk", {
    active_branch_id: "what-if/plan",
    active_file_path: "sources/folder/notes.md",
  });
  open(source);
  edit("preserve");
  open(snapshot("source", "main"));
  const scope = { project_id: "source", project_root: "/source", branch_id: "main" };
  for (const rel_path of ["./what-if/plan.md", "sources\\folder\\notes.md", "folder/"]) {
    expect((await callIpcResult("trash_vault_entry", { ...scope, rel_path })).error).toBeTruthy();
  }
  expect((await callIpcResult("discard_what_if_branch", { branch_slug: "Plan" })).error).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
  open(source);
  expect(body()).toBe("preserve");
});

test("an external replacement cannot replay earlier undo steps onto the new bytes", async () => {
  open(snapshot("external", "previous-text"));
  edit("savedText");
  invoke.mockResolvedValueOnce(snapshot("external", "savedText"));
  await saveMarkdownNow(path, body());
  open(snapshot("external", "updated-disk"));
  expect(undo(wb.editorView!)).toBe(false);
  expect(body()).toBe("updated-disk");
  expect(wb.saveDebounceTimer).toBeNull();
});

test("edits typed while preparing a move reach disk before the rename", async () => {
  open(snapshot("rename", "initial"));
  edit("first");
  let finish!: (snapshot: RuntimeSnapshot) => void;
  invoke.mockReturnValueOnce(new Promise<RuntimeSnapshot>((resolve) => { finish = resolve; }));
  const move = callIpcResult("move_source_entry", { from_rel: path, to_rel: "sources/moved.md" });
  edit("later");
  invoke.mockResolvedValueOnce(snapshot("rename", "later"))
    .mockResolvedValueOnce(snapshot("rename", "later", { active_file_path: "sources/moved.md" }));
  finish(snapshot("rename", "first"));
  expect((await move).error).toBeNull();
  expect(invoke.mock.calls.map(([, args]) => args.command)).toEqual([
    "save_markdown_file", "save_markdown_file", "move_source_entry",
  ]);
  expect(invoke.mock.calls[1][1].payload).toMatchObject({ expected_content: "first", content: "later" });
  expect(wb.saveDebounceTimer).toBeNull();
});

test("undo flushes a draft first and stays pinned to the original operation", async () => {
  open(snapshot("undo", "initial"));
  edit("uncommitted");
  invoke.mockResolvedValueOnce(snapshot("undo", "uncommitted"))
    .mockResolvedValueOnce({ error: "later edit", snapshot: snapshot("undo", "uncommitted") });
  const rejected = await callIpcResult("undo_last_mutation", { mutation_id: "create-original" });
  expect(rejected.error).toBe("later edit");
  expect(invoke.mock.calls.map(([, args]) => args.command)).toEqual(["save_markdown_file", "undo_last_mutation"]);
  expect(invoke.mock.calls[1][1].payload).toEqual({
    mutation_id: "create-original",
    _origin: { project_id: "undo", project_root: "/undo", branch_id: "main" },
  });
  expect(body()).toBe("uncommitted");
});

test("a failed or redirected flush cannot send the following destructive command", async () => {
  open(snapshot("from", "original"));
  edit("first");
  invoke.mockResolvedValueOnce({ snapshot: snapshot("from", "external"), error: "write conflict" });
  const rejected = await callIpcResult("move_source_entry", { from_rel: path, to_rel: "sources/new.md" });
  expect(rejected.error).toBeTruthy();
  open(snapshot("from", "other", { active_file_path: "sources/another.md" }));
  expect((await callIpcResult("trash_vault_entry", { project_id: "from", project_root: "/from", branch_id: "main", rel_path: path })).error).toBeTruthy();
  expect(invoke).toHaveBeenCalledTimes(1);
  open(snapshot("from", "external"));
  expect(body()).toBe("first");
  edit("second");
  invoke.mockResolvedValueOnce(snapshot("different", "unrelated"));
  const redirected = await callIpcResult("trash_vault_entry", { project_id: "from", project_root: "/from", branch_id: "main", rel_path: path });
  expect(redirected.error).toBeTruthy();
  expect(invoke.mock.calls.map(([, args]) => args.command)).toEqual(["save_markdown_file", "save_markdown_file"]);
  expect(body()).toBe("unrelated");
});

test.each([false, true])("a later file revision wins over a delayed local ACK (new draft %s)", async laterInput => {
  const version = (body: string, files: number) => snapshot("reordered", body, {
    revisions: { scene: 1, files, mutations: files, config: 1, tray: 1 },
  });
  open(version("A", 1));
  let finish!: (snapshot: RuntimeSnapshot) => void;
  invoke.mockReturnValueOnce(new Promise<RuntimeSnapshot>(resolve => { finish = resolve; }));
  edit("B");
  const saving = saveMarkdownNow(path, body());
  if (laterInput) edit("D");
  invoke.mockResolvedValueOnce(version("C", 3));
  await callIpcResult("snapshot_state");
  expect(body()).toBe(laterInput ? "D" : "B");
  finish(version("B", 2));
  expect(await saving).toBe(true);
  expect(wb.SNAP?.active_file_content).toBe("C");
  expect(body()).toBe(laterInput ? "D" : "C");
  expect(wb.lastLoadedFullContent).toBe(laterInput ? "B" : "C");
  if (!laterInput) expect(undo(wb.editorView!)).toBe(false);
  invoke.mockResolvedValueOnce(laterInput ? { error: "conflict", snapshot: version("C", 3) } : version("E", 4));
  expect(await saveMarkdownNow(path, laterInput ? "D" : "E")).toBe(!laterInput);
  expect(invoke.mock.lastCall?.[1].payload.expected_content).toBe(laterInput ? "B" : "C");
  if (laterInput) expect(body()).toBe("D");
});

test.each([false, true])("the affected editor stays locked throughout a move (directory %s)", async directory => {
  const from = "sources/folder/notes.md";
  const to = "sources/other/notes.md";
  open(snapshot("move", "old", { active_file_path: from }));
  let finish!: (snapshot: RuntimeSnapshot) => void;
  invoke.mockReturnValueOnce(new Promise<RuntimeSnapshot>(resolve => { finish = resolve; }));
  const moving = callIpcResult("move_source_entry", directory
    ? { from_rel_path: "sources/folder", to_dir: "sources", new_name: "other" }
    : { from_rel: from, to_rel: to });
  await Promise.resolve();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(wb.editorView!.state.readOnly).toBe(true);
  edit("must not be staged under the old path");
  expect(body()).toBe("old");
  expect(wb.saveDebounceTimer).toBeNull();
  finish(snapshot("move", "old", { active_file_path: to }));
  expect((await moving).error).toBeNull();
  expect(wb.editorView!.state.readOnly).toBe(false);
  edit("after");
  invoke.mockResolvedValueOnce(snapshot("move", "after", { active_file_path: to }));
  expect(await saveMarkdownNow(to, body())).toBe(true);
  expect(invoke.mock.lastCall?.[1].payload.rel_path).toBe(to);
});

test.each(["error", "transport"])("failed move releases the old editor and its undo history (%s)", async failure => {
  open(snapshot("failure", "before"));
  edit("saved");
  invoke.mockResolvedValueOnce(snapshot("failure", "saved"));
  await saveMarkdownNow(path, body());
  if (failure === "error") {
    invoke.mockResolvedValueOnce({ error: "collision", snapshot: snapshot("failure", "saved") });
  } else {
    invoke.mockRejectedValueOnce(new Error("offline"));
  }
  const moving = callIpcResult("move_source_entry", { from_rel: path, to_rel: "sources/moved.md" });
  if (failure === "error") expect((await moving).error).toBe("collision");
  else await expect(moving).rejects.toThrow("offline");
  expect(wb.editorView!.state.readOnly).toBe(false);
  expect(undo(wb.editorView!)).toBe(true);
  expect(body()).toBe("before");
});

test("a host undo does not accept local edits before its result is installed", async () => {
  open(snapshot("undo-delay", "after"));
  let finish!: (snapshot: RuntimeSnapshot) => void;
  invoke.mockReturnValueOnce(new Promise<RuntimeSnapshot>(resolve => { finish = resolve; }));
  const pending = callIpcResult("undo_last_mutation", { mutation_id: "restore" });
  await Promise.resolve();
  expect(wb.editorView!.state.readOnly).toBe(true);
  edit("unexpected local edit");
  finish(snapshot("undo-delay", "restored"));
  await pending;
  expect(body()).toBe("restored");
  expect(wb.editorView!.state.readOnly).toBe(false);
  expect(wb.saveDebounceTimer).toBeNull();
});

test.each(["undo_last_mutation", "move_source_entry"] as const)(
  "a locked structured document accepts the same-path %s snapshot without local history",
  async command => {
    const file = { active_file_path: "cases/case-a.md" };
    open(snapshot("project", "# After", file));
    const restored = snapshot("project", "# Before", file);
    invoke.mockResolvedValueOnce(restored);
    if (command === "undo_last_mutation") await callIpcResult(command, { mutation_id: "restore" });
    else await callIpcResult(command, { from_rel: path, to_rel: "sources/renamed.md" });
    expect(body()).toBe("# Before");
    open(restored);
    expect(body()).toBe("# Before");
    expect(undo(wb.editorView!)).toBe(false);
    expect(wb.saveDebounceTimer).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(1);
  },
);

test("external rename allows saving an exact copy only in the original project after a release veto", async () => {
  const front = "---\ntitle: My note\n---\n";
  open(snapshot("lost", front + "original"));
  edit("my draft");
  open(snapshot("lost", "other", { active_file_path: "cases/other.md" }));
  expect(await prepareEditorRelease()).toBeNull();
  const first = dialogStore.getState().draftRecovery!;
  expect(first.markdown).toBe(front + "my draft");
  expect(first.location).toContain("/lost/notes.md");
  dialogStore.getState().closeAll();
  first.discard();
  open(snapshot("another", "unrelated"));
  await expect(first.saveCopy()).rejects.toThrow();
  expect(await prepareEditorRelease()).toBeNull();
  expect(dialogStore.getState().draftRecovery?.copyPath).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  open(snapshot("lost", "other", { active_file_path: "cases/other.md" }));
  expect(await prepareEditorRelease()).toBeNull();
  const copy = dialogStore.getState().draftRecovery!;
  invoke.mockResolvedValueOnce({ snapshot_omitted: true });
  await expect(copy.saveCopy()).rejects.toThrow();
  expect(dialogStore.getState().draftRecovery).toBe(copy);
  invoke.mockResolvedValueOnce({
    snapshot: snapshot("lost", copy.markdown, { active_file_path: copy.copyPath! }),
    result: { project_id: "lost", branch_id: "main", file_path: copy.copyPath, mutation_id: "copy" },
  });
  await copy.saveCopy();
  expect(invoke.mock.lastCall?.[1]).toMatchObject({
    command: "create_source_file",
    payload: { source_id: copy.copyPath, content: front + "my draft", project_id: "lost", project_root: "/lost" },
  });
  expect(dialogStore.getState().draftRecovery).toBeNull();
  expect(body()).toBe("my draft");
  const release = await prepareEditorRelease();
  expect(release).toBeTypeOf("function");
  release!();
});

test("discard is explicit, ignores stale dialogs and resets the current editor to its remote baseline", async () => {
  open(snapshot("conflict", "original"));
  edit("first");
  invoke.mockResolvedValue({ error: "conflict", snapshot: snapshot("conflict", "external") });
  expect(await prepareEditorRelease()).toBeNull();
  const recovery = dialogStore.getState().draftRecovery!;
  edit("second");
  recovery.discard();
  expect(await prepareEditorRelease()).toBeNull();
  expect(dialogStore.getState().draftRecovery?.markdown).toBe("second");
  dialogStore.getState().draftRecovery!.discard();
  expect(body()).toBe("external");
  expect(undo(wb.editorView!)).toBe(false);
  expect(wb.saveDebounceTimer).toBeNull();
  const release = await prepareEditorRelease();
  expect(release).toBeTypeOf("function");
  release!();
});

test.each([
  { file_path: "what-if/plan.md" },
  { file_path: "cases/other.md", source_move: { from: path, to: "sources/other.md" } },
  { file_path: "cases/other.md", source_move: { from: "sources/other.md", to: path } },
  null,
])("undo cannot detach a parked draft or guess an unknown write set (%j)", async entry => {
  open(snapshot("retained", "before", { active_branch_id: "what-if/plan" }));
  edit("parked");
  const main = snapshot("retained", "after", {
    overview: { recent_mutations: entry ? [{ mutation_id: "target", ...entry }] : [] } as RuntimeSnapshot["overview"],
  });
  open(main);
  expect((await callIpcResult("undo_last_mutation", { mutation_id: "target" })).error).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
  const recovery = dialogStore.getState().draftRecovery!;
  expect(recovery.markdown).toBe("parked");
  expect(recovery.location).toContain("what-if/plan");
  recovery.discard();
  invoke.mockResolvedValueOnce(main);
  expect((await callIpcResult("undo_last_mutation", { mutation_id: "target" })).error).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(1);
});

test("release drains the debounce and holds input through host acknowledgement", async () => {
  open(snapshot("closing", "before"));
  edit("pending");
  let finish!: (snapshot: RuntimeSnapshot) => void;
  invoke.mockReturnValueOnce(new Promise<RuntimeSnapshot>(resolve => { finish = resolve; }));
  const pending = prepareEditorRelease();
  expect(wb.editorView!.state.readOnly).toBe(true);
  expect(invoke.mock.calls[0][1].payload.content).toBe("pending");
  expect(wb.saveDebounceTimer).toBeNull();
  finish(snapshot("closing", "pending"));
  const release = await pending;
  expect(release).toBeTypeOf("function");
  expect(wb.editorView!.state.readOnly).toBe(true);
  release!();
  expect(wb.editorView!.state.readOnly).toBe(false);
});

test("a conflict or a parked edit vetoes release without deleting the draft", async () => {
  open(snapshot("refusing", "before"));
  edit("mine");
  invoke.mockResolvedValueOnce({ error: "conflict", snapshot: snapshot("refusing", "other") });
  expect(await prepareEditorRelease()).toBeNull();
  expect(body()).toBe("mine");
  expect(wb.editorView!.state.readOnly).toBe(false);
  open(snapshot("other", "another"));
  expect(await prepareEditorRelease()).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(1);
  open(snapshot("refusing", "other"));
  expect(body()).toBe("mine");
});

async function mockReleaseEvents() {
  type Handler = (event: { payload: string }) => void | Promise<void>;
  const handlers = new Map<string, Handler>();
  const listen = async (name: string, handler: Handler) => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  };
  vi.stubGlobal("__TAURI__", { core: { invoke }, event: { listen } });
  await listenForWindowRelease();
  return {
    request: (payload: string) => handlers.get("ks://prepare-window-release")!({ payload }),
    cancel: (payload: string) => handlers.get("ks://cancel-window-release")!({ payload }),
  };
}

test("native close acknowledges only after saving and only a matching cancellation restores input", async () => {
  const host = await mockReleaseEvents();
  open(snapshot("native", "disk"));
  edit("now");
  let finish!: (snapshot: RuntimeSnapshot) => void;
  invoke.mockReturnValueOnce(new Promise<RuntimeSnapshot>(resolve => { finish = resolve; })).mockResolvedValueOnce(true);
  const pending = host.request("one");
  await host.request("duplicate");
  expect(invoke.mock.calls.map(([, args]) => args.command)).toEqual(["save_markdown_file"]);
  expect(invoke.mock.calls[0][1].payload.content).toBe("now");
  finish(snapshot("native", "now"));
  await pending;
  expect(invoke.mock.lastCall).toEqual(["ack_window_release", { requestId: "one", saved: true }]);
  await host.cancel("expired");
  expect(wb.editorView!.state.readOnly).toBe(true);
  await host.cancel("one");
  expect(wb.editorView!.state.readOnly).toBe(false);
});

test("native close waits for conversations, vetoes failed writes and can retry", async () => {
  const host = await mockReleaseEvents();
  open(snapshot("transcript", "disk"));
  let fail!: (error: Error) => void;
  const blocked = new Promise<void>((_resolve, reject) => { fail = reject; });
  const flush = vi.spyOn(piAgentRuntime, "flushSessionWrites")
    .mockReturnValueOnce(blocked).mockResolvedValueOnce(undefined);
  invoke.mockResolvedValue(true);
  const pending = host.request("first");
  await vi.waitFor(() => expect(flush).toHaveBeenCalledOnce());
  expect(invoke).not.toHaveBeenCalled();
  fail(new Error("conversation not saved"));
  await pending;
  expect(invoke.mock.lastCall).toEqual(["ack_window_release", { requestId: "first", saved: false }]);
  expect(wb.editorView!.state.readOnly).toBe(false);
  await host.request("retry");
  expect(invoke.mock.lastCall).toEqual(["ack_window_release", { requestId: "retry", saved: true }]);
  await host.cancel("retry");
});

test.each(["conflict", "missing"])("a %s save response vetoes native release and allows a retry", async failure => {
  const host = await mockReleaseEvents();
  open(snapshot("native", "disk"));
  edit("mine");
  invoke.mockResolvedValueOnce(failure === "conflict" ? { snapshot: snapshot("native", "disk"), error: "conflict" } : null)
    .mockResolvedValueOnce(true);
  await host.request("first");
  expect(invoke.mock.lastCall).toEqual(["ack_window_release", { requestId: "first", saved: false }]);
  expect(body()).toBe("mine");
  expect(wb.editorView!.state.readOnly).toBe(false);
  invoke.mockResolvedValueOnce(snapshot("native", "mine")).mockResolvedValueOnce(true);
  await host.request("retry");
  expect(invoke.mock.calls[2][1].payload).toMatchObject({ expected_content: "disk", content: "mine" });
  expect(invoke.mock.lastCall).toEqual(["ack_window_release", { requestId: "retry", saved: true }]);
  await host.cancel("retry");
});

test("a timeout during a save releases input and invalidates the eventual acknowledgement", async () => {
  const host = await mockReleaseEvents();
  open(snapshot("native", "disk"));
  edit("pending");
  let finish!: (snapshot: RuntimeSnapshot) => void;
  invoke.mockReturnValueOnce(new Promise<RuntimeSnapshot>(resolve => { finish = resolve; }));
  const pending = host.request("old");
  await host.cancel("old");
  edit("newer");
  finish(snapshot("native", "pending"));
  await pending;
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(body()).toBe("newer");
  expect(wb.saveDebounceTimer).not.toBeNull();
});

test("a vetoed lightweight request leaves tray state and the editor in the workbench", async () => {
  const initial = wb.systemTrayUiState;
  open(snapshot("retained", "disk"));
  edit("my change");
  invoke.mockResolvedValueOnce({ snapshot_omitted: true, error: "unsaved" });
  expect(await enterLightweightMode()).toBe(false);
  expect(wb.systemTrayUiState).toBe(initial);
  expect(body()).toBe("my change");
});

test("an external refresh is not a user edit and changing file, branch or root resets history", () => {
  open(snapshot("p", "external-v1"));
  open(snapshot("p", "external-v2"));
  expect(body()).toBe("external-v2");
  expect(undo(wb.editorView!)).toBe(false);
  for (const next of [
    { active_file_path: "sources/b.md" },
    { active_file_path: "sources/b.md", active_branch_id: "what-if/s" },
    { active_file_path: "sources/b.md", active_branch_id: "what-if/s", active_project_root: "/moved" },
  ]) {
    edit("external-v2");
    open(snapshot("p", "external-v2", next));
    expect(undo(wb.editorView!)).toBe(false);
    expect(wb.saveDebounceTimer).toBeNull();
  }
});
