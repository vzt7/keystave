import { redo, undo } from "@codemirror/commands";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { hooks } from "../core/hooks.ts";
import { callIpcResult } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { syncEditorDocument } from "../workspaceSync.ts";
import { initCodeMirrorEditor, syncEditorReadOnlyState } from "./codeMirrorSetup.ts";
import { saveMarkdownNow } from "./documentSession.ts";

const invoke = vi.fn();
const path = "sources/notes.md";

function snapshot(project: string, body: string, changes: Partial<RuntimeSnapshot> = {}) {
  return {
    has_active_project: true,
    active_project_id: project, active_project_root: "/" + project, active_branch_id: "main",
    active_file_path: path, active_file_content: body,
    projects: [], entity_names: [], vault_files: [], scene: { nodes: [], edges: [] },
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
  window.removeEventListener("selectionchange", stopSynchronousSelection, true);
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
