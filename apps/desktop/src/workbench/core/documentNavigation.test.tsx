import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createDocumentNavigation } from "./documentNavigation.ts";
import { wb } from "./state.ts";
import type { RuntimeSnapshot } from "./types.ts";

const original = {
  SNAP: wb.SNAP, activeStageMode: wb.activeStageMode, canvasDrawerState: wb.canvasDrawerState,
  rightPanelView: wb.rightPanelView, pendingCanvasEditorJump: wb.pendingCanvasEditorJump,
  focusedNodeKey: wb.focusedNodeKey,
};

beforeEach(() => {
  vi.useFakeTimers();
  wb.activeStageMode = "canvas";
  wb.canvasDrawerState = "expanded";
  wb.rightPanelView = "doc";
  wb.focusedNodeKey = null;
  wb.SNAP = {
    active_project_id: "project", active_project_root: "/project", active_branch_id: "main",
    active_file_path: "cases/start.md",
  } as RuntimeSnapshot;
});

afterEach(() => {
  vi.useRealTimers();
  Object.assign(wb, original);
});

function harness() {
  const opened: string[] = [], lines: number[] = [];
  const navigation = createDocumentNavigation(async ({ rel_path }) => {
    const path = String(rel_path);
    opened.push(path);
    const snapshot = { ...wb.SNAP!, active_file_path: path };
    wb.SNAP = snapshot;
    return { snapshot, result: null, error: null };
  });
  const click = (path: string, line: number) => navigation.navigate(path, "canvas", () => lines.push(line));
  return { navigation, click, opened, lines };
}

test("visible previews open immediately once and keep the last cross-file target during a burst", async () => {
  const { click, opened, lines } = harness();
  await click("cases/a.md", 1);
  const b = click("cases/b.md", 2);
  await vi.advanceTimersByTimeAsync(100);
  const c = click("principles/c.md", 3);
  await vi.advanceTimersByTimeAsync(100);
  expect(opened).toEqual(["cases/a.md"]);
  await vi.advanceTimersByTimeAsync(40);
  await Promise.all([b, c]);
  expect(opened).toEqual(["cases/a.md", "principles/c.md"]);
  expect(lines).toEqual([1, 3]);
});

test("continuous clicks cannot keep a visible preview pending indefinitely", async () => {
  const { click, opened } = harness();
  await click("cases/a.md", 1);
  const requests = [click("cases/b.md", 2)];
  for (let i = 0; i < 3; i++) {
    await vi.advanceTimersByTimeAsync(100);
    requests.push(click("cases/next.md", 3 + i));
  }
  expect(opened).toEqual(["cases/a.md"]);
  await vi.advanceTimersByTimeAsync(50);
  await Promise.all(requests);
  expect(opened).toEqual(["cases/a.md", "cases/next.md"]);
});

test("returning to the bound file drops the superseded open and explicit opens preserve order", async () => {
  const { navigation, click, opened, lines } = harness();
  await click("cases/a.md", 1);
  const superseded = click("cases/b.md", 2);
  const back = click("cases/a.md", 3);
  expect(vi.getTimerCount()).toBe(0);
  await Promise.all([superseded, back]);
  expect(opened).toEqual(["cases/a.md"]);
  expect(lines).toEqual([1, 3]);
  const next = click("cases/c.md", 4);
  const explicit = navigation.open({ rel_path: "sources/note.md" });
  await Promise.all([next, explicit]);
  expect(opened).toEqual(["cases/a.md", "cases/c.md", "sources/note.md"]);
  expect(lines).toEqual([1, 3]);
});

test("deferred canvas intents stop at the originating project and branch", async () => {
  const { click, opened, lines } = harness();
  await click("cases/a.md", 1);
  const deferred = click("cases/b.md", 2);
  wb.SNAP = { ...wb.SNAP!, active_branch_id: "what-if/other" };
  await vi.advanceTimersByTimeAsync(140);
  await deferred;
  expect(opened).toEqual(["cases/a.md"]);
  expect(lines).toEqual([1]);
});

test("a local selection without a document cancels a queued preview before it reaches the host", async () => {
  const { navigation, click, opened, lines } = harness();
  await click("cases/a.md", 1);
  const pending = click("cases/b.md", 2);
  expect(navigation.isSwitchingCanvasDocument()).toBe(true);
  await navigation.navigate("", "canvas");
  expect(navigation.isSwitchingCanvasDocument()).toBe(false);
  await pending;
  expect(opened).toEqual(["cases/a.md"]);
  expect(lines).toEqual([1]);
  expect(wb.SNAP?.active_file_path).toBe("cases/a.md");
});

test("clearing the focused node abandons its unsent preview", async () => {
  const { navigation, click, opened, lines } = harness();
  await click("cases/a.md", 1);
  wb.focusedNodeKey = "b";
  const pending = click("cases/b.md", 2);
  wb.focusedNodeKey = null;
  expect(navigation.isSwitchingCanvasDocument()).toBe(false);
  await vi.advanceTimersByTimeAsync(140);
  await pending;
  expect(opened).toEqual(["cases/a.md"]);
  expect(lines).toEqual([1]);
});
