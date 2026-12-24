import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { installHeadlessSnapshot } from "../../core/ipcSnapshots.ts";
import { wb } from "../../core/state.ts";
import type { RuntimeSnapshot } from "../../core/types.ts";
import { getCurrentCanvasSelectionState, setSingleCanvasNodeSelection } from "../selection.ts";
import { wireCanvasBoxSelect } from "./boxSelect.ts";
import { wireCanvasClick } from "./canvasClick.ts";
import { CanvasPointerState } from "./pointerState.ts";

let canvas: HTMLCanvasElement;
let button: HTMLButtonElement;
let box: HTMLElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  document.body.innerHTML = `<div id="ks-graph-pane">
    <canvas></canvas><button id="canvas-box-select-btn">框选</button>
    <div id="canvas-selection-box" hidden></div></div>`;
  canvas = document.querySelector("canvas")!;
  button = document.querySelector("button")!;
  box = document.getElementById("canvas-selection-box")!;
  canvas.getBoundingClientRect = () => new DOMRect(30, 40, 900, 650);
  wb.activeCanvasViewId = "builtin";
  wb.activeStageMode = "canvas";
  wb.sidebarPinnedOpen = false;
  wb.canvasScope = "project";
  wb.showAllWhatIfBranches = false;
  wb.zoom = 2;
  wb.panX = 10;
  wb.panY = 20;
  const nodes = ["a", "b", "future", "dimmed", "outside", "a", "elsewhere"].map((node_id, i) => ({
    node_id, branch_id: i === 5 ? "what-if/test" : "main", is_branch_step: i === 5,
    case_id: node_id === "elsewhere" ? "two" : "one",
    recorded_at: node_id === "future" ? "2026-10-01" : "2026-09-01", line_number: i + 1,
  }));
  installHeadlessSnapshot({
    active_project_id: "example", active_project_root: "/project", active_branch_id: "main",
    active_file_path: "cases/one.md", scrubber_timestamp: "2026-09-09",
    vault_files: ["one", "two"].map(id => ({ id, kind: "case", rel_path: "cases/" + id + ".md" })),
    overview: { branches: ["main", "what-if/test"] }, scene: { nodes, edges: [] },
  } as unknown as RuntimeSnapshot);
  wb.renderedNodeHitBoxes = nodes.map(node => ({
    ...node, nodeWx: -999, nodeWy: -999, nodeWz: 120, isActiveDoc: node.case_id === "one",
    isSelectable: node.node_id !== "dimmed", wx: node.node_id === "outside" ? 250 : 100,
    wy: 70, ww: 20, wh: 30,
  }));
  setSingleCanvasNodeSelection("outside");
  const pointer = new CanvasPointerState();
  dispose = wireCanvasBoxSelect(canvas, pointer);
  wireCanvasClick(canvas, pointer);
});

afterEach(() => {
  dispose?.();
  installHeadlessSnapshot(null);
  setSingleCanvasNodeSelection(null);
  document.body.replaceChildren();
});

const start = { pointerId: 1, clientX: 270, clientY: 240, button: 0 };
const end = { pointerId: 1, clientX: 250, clientY: 220 };

test("one drag around projected centers selects once and filters disabled, future and hidden-branch hits", () => {
  fireEvent.click(button);
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(fireEvent.pointerDown(canvas, start)).toBe(false);
  fireEvent.pointerMove(canvas, end);
  expect(box.hidden).toBe(false);
  expect([box.style.left, box.style.top, box.style.width, box.style.height]).toEqual(["220px", "180px", "20px", "20px"]);
  expect(wb.focusedNodeKey).toBe("outside");
  fireEvent.pointerUp(canvas, end);
  fireEvent.click(canvas, end);
  expect(getCurrentCanvasSelectionState()).toEqual({
    selectedNodeIds: ["a", "b", "elsewhere"], pinnedDetailNodeIds: ["a", "b", "elsewhere"], focusedNodeId: "elsewhere",
  });
  expect(box.hidden).toBe(true);
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(fireEvent.pointerDown(canvas, { ...start, shiftKey: true })).toBe(true);
});

test("modifier shortcuts preserve duplicate IDs across branches and Shift adds without toggling existing nodes", () => {
  wb.showAllWhatIfBranches = true;
  wb.canvasScope = "file";
  fireEvent.pointerDown(canvas, { ...start, ctrlKey: true, shiftKey: true });
  fireEvent.pointerUp(canvas, end);
  expect([...wb.selectedNodeIds]).toEqual(["outside", "a", "b", "a::what-if/test"]);
  fireEvent.pointerDown(canvas, { ...start, metaKey: true, shiftKey: true });
  fireEvent.pointerUp(canvas, end);
  expect([...wb.selectedNodeIds]).toEqual(["outside", "a", "b", "a::what-if/test"]);
  fireEvent.pointerDown(canvas, { ...start, metaKey: true });
  fireEvent.pointerUp(canvas, { ...start, clientX: 285, clientY: 245 });
  expect(wb.selectedNodeIds.size).toBe(0);
});

test("keyboard toggling, empty additive rectangles and an inactive spatial view leave selection alone", () => {
  fireEvent.click(button);
  fireEvent.keyDown(button, { key: "Enter" });
  fireEvent.click(button);
  expect(button.getAttribute("aria-pressed")).toBe("false");
  fireEvent.pointerDown(canvas, { ...start, metaKey: true, shiftKey: true });
  fireEvent.pointerUp(canvas, { ...start, clientX: 285, clientY: 245 });
  wb.activeCanvasViewId = "ext.board-view";
  expect(fireEvent.pointerDown(canvas, { ...start, ctrlKey: true })).toBe(true);
  expect([...wb.selectedNodeIds]).toEqual(["outside"]);
});

test.each(["Escape", "blur", "pointercancel", "switch-project"])("%s aborts without losing the current selection", reason => {
  fireEvent.click(button);
  fireEvent.pointerDown(canvas, start);
  fireEvent.pointerMove(canvas, end);
  expect(document.body.classList.contains("ks-canvas-dragging")).toBe(true);
  if (reason === "Escape") expect(fireEvent.keyDown(canvas, { key: "Escape" })).toBe(false);
  if (reason === "blur") window.dispatchEvent(new Event("blur"));
  if (reason === "pointercancel") fireEvent.pointerCancel(canvas, start);
  if (reason === "switch-project") installHeadlessSnapshot({ ...wb.SNAP!, active_project_root: "/other" });
  fireEvent.pointerUp(canvas, end);
  fireEvent.click(canvas, end);
  expect(document.body.classList.contains("ks-canvas-dragging")).toBe(false);
  expect(box.hidden).toBe(true);
  expect([...wb.selectedNodeIds]).toEqual(["outside"]);
});
