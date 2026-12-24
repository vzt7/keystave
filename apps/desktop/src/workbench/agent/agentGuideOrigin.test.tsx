import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getCurrentCanvasSelectionState, syncCanvasSelectionState } from "../canvas/selection.ts";
import { hooks } from "../core/hooks.ts";
import { installHeadlessSnapshot } from "../core/ipcSnapshots.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { applyScrubberIndex, buildTimelinePoints, waitForScrubberIdle } from "../dock/timeline.ts";
import { captureAgentGuideOrigin, restoreAgentGuideOrigin } from "./agentGuideOrigin.ts";

const alt = "what-if/alternate";
const twin = "h::" + alt;
const selection = { selectedNodeIds: ["h", twin], pinnedDetailNodeIds: [twin, "h"], focusedNodeId: "h" };
const manual = { selectedNodeIds: ["b"], pinnedDetailNodeIds: [], focusedNodeId: "b" };
const keep = () => true;
const day = "2026-09-09";

function project(): RuntimeSnapshot {
  const h = {
    node_id: "h", case_id: "incident", branch_id: "main", kind: "fact", content: "Cause", status: "active",
    class: "evidence", event_time: day, recorded_at: day, invalidated_at: null, line_number: 3,
  };
  return {
    active_project_id: "adr", active_project_root: "/adr", active_file_path: "cases/incident.md",
    active_branch_id: "main", active_dimension: "2d", show_what_if_overlay: true,
    entity_names: ["Redis"], highlighted_entity: "Redis", scrubber_timestamp: day,
    projects: [], overview: { branches: ["main", alt], what_if_details: [{ branch_id: alt, generation_id: "1" }] },
    vault_files: [
      { id: "incident", rel_path: "cases/incident.md", kind: "case", title: "Incident" },
      { id: "note", rel_path: "sources/note.md", kind: "source", title: "Note" },
    ],
    scene: { nodes: [h, { ...h, is_branch_step: true, branch_id: alt }, { ...h, node_id: "b" }], edges: [] },
  } as unknown as RuntimeSnapshot;
}

interface Dispatch {
  command: string;
  payload: { branch_id: string; timestamp: string | null; entity_name: string | null; rel_path: string; dimension: "2d" | "3d" };
}
const invoke = vi.fn(async (_: string, { command, payload: p }: Dispatch) => {
  const snapshot = { ...wb.SNAP! };
  switch (command) {
    case "set_active_branch": snapshot.active_branch_id = p.branch_id; break;
    case "set_scrubber_timestamp": snapshot.scrubber_timestamp = p.timestamp; break;
    case "highlight_entity_thread": snapshot.highlighted_entity = p.entity_name; break;
    case "open_markdown_file": snapshot.active_file_path = p.rel_path; break;
    case "set_viewport_dimension": snapshot.active_dimension = p.dimension; break;
    default: throw new Error("Unexpected command " + command);
  }
  return { snapshot };
});

beforeEach(() => {
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  installHeadlessSnapshot(project());
  wb.activeViewPreset = "2d_workflow";
  wb.activeViewMode = "2d";
  wb.canvasScope = "file";
  wb.activeStageMode = "canvas";
  wb.activeBottomDockTab = "timeline";
  wb.bottomDockOpenState = { hoverOpen: false, isOpen: false, pinnedByClick: false };
  wb.rightPanelView = "agent";
  wb.canvasDrawerState = "expanded";
  wb.showAllWhatIfBranches = true;
  wb.pendingScrubberTimestamp = undefined;
  wb.zoom = wb.targetZoom = 1.1;
  wb.targetPanX = 220;
  wb.targetPanY = -160;
  wb.targetCameraYaw = 0.35;
  wb.targetCameraPitch = 0.72;
  syncCanvasSelectionState(selection);
});
afterEach(() => {
  installHeadlessSnapshot(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  invoke.mockClear();
  wb.timelinePoints = [];
  wb.agentPinnedContext = [];
  wb.showAllWhatIfBranches = false;
  syncCanvasSelectionState({ selectedNodeIds: [], focusedNodeId: null, pinnedDetailNodeIds: [] });
});

test("a guide returns to the comparison, original tab, pins, date, entity, file, scope, view and camera", async () => {
  const origin = captureAgentGuideOrigin()!;
  wb.SNAP = { ...wb.SNAP!, active_branch_id: alt, active_file_path: "sources/note.md",
    scrubber_timestamp: null, highlighted_entity: null, active_dimension: "3d" };
  wb.canvasScope = "project";
  wb.rightPanelView = "doc";
  wb.activeViewMode = "3d";
  wb.activeViewPreset = "3d_iso";
  wb.showAllWhatIfBranches = false;
  wb.targetZoom = 0.3;
  wb.targetPanX = -20;
  wb.targetCameraYaw = 0;
  wb.agentPinnedContext = [{ key: "doc:sources/note.md", kind: "doc", label: "Note", value: "sources/note.md", removable: true }];
  syncCanvasSelectionState(manual);
  const prepare = vi.spyOn(hooks, "prepareEditorNavigation");
  expect(await restoreAgentGuideOrigin(origin, keep)).toBe(true);
  expect(prepare.mock.calls.map(([command]) => command)).toEqual([
    "set_active_branch", "set_scrubber_timestamp", "highlight_entity_thread", "open_markdown_file", "set_viewport_dimension",
  ]);
  expect(wb.SNAP).toMatchObject({ active_branch_id: "main", scrubber_timestamp: day,
    highlighted_entity: "Redis", active_file_path: "cases/incident.md" });
  expect(getCurrentCanvasSelectionState()).toEqual(selection);
  expect(wb).toMatchObject({ showAllWhatIfBranches: true, canvasScope: "file", targetZoom: 1.1, targetPanX: 220,
    targetCameraYaw: 0.35, activeViewMode: "2d", rightPanelView: "agent" });
  expect(wb.agentPinnedContext[0]?.value).toBe("sources/note.md");
});

test("the original project root, target generation and active file are checked before navigation", async () => {
  wb.SNAP!.active_branch_id = alt;
  const origin = captureAgentGuideOrigin()!;
  wb.SNAP = { ...project(), active_project_root: "/other" };
  expect(await restoreAgentGuideOrigin(origin, keep)).toBe(false);
  wb.SNAP = project();
  wb.SNAP!.overview.what_if_details![0].generation_id = "2";
  expect(await restoreAgentGuideOrigin(origin, keep)).toBe(false);
  wb.SNAP = { ...project(), active_file_path: "sources/note.md", vault_files: [] };
  expect(await restoreAgentGuideOrigin(origin, keep)).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
});

test("returning to a sandbox restores the Chat stage and dismisses the dock opened by the guide", async () => {
  wb.activeStageMode = "preview";
  wb.showAllWhatIfBranches = false;
  wb.SNAP!.active_branch_id = alt;
  wb.focusedNodeKey = twin;
  const origin = captureAgentGuideOrigin()!;
  wb.SNAP = project();
  syncCanvasSelectionState(manual);
  wb.rightPanelView = "doc";
  wb.activeStageMode = "canvas";
  wb.activeBottomDockTab = "what-if";
  wb.bottomDockOpenState = { isOpen: true, hoverOpen: false, pinnedByClick: true };
  expect(await restoreAgentGuideOrigin(origin, keep)).toBe(true);
  expect(wb.SNAP.active_branch_id).toBe(alt);
  expect(wb.focusedNodeKey).toBe(twin);
  expect(wb.activeStageMode).toBe("preview");
  expect(wb.rightPanelView).toBe("agent");
  expect(wb.activeBottomDockTab).toBe("timeline");
  expect(wb.bottomDockOpenState.isOpen).toBe(false);
});

test("removing and recreating a compared branch cannot revive its old pinned twin", async () => {
  wb.focusedNodeKey = twin;
  const origin = captureAgentGuideOrigin()!;
  wb.SNAP = project();
  wb.SNAP.overview.what_if_details![0].generation_id = "2";
  syncCanvasSelectionState(manual);
  expect(await restoreAgentGuideOrigin(origin, keep)).toBe(true);
  expect(getCurrentCanvasSelectionState()).toEqual({
    selectedNodeIds: ["h"], pinnedDetailNodeIds: ["h"], focusedNodeId: "h",
  });
});

test("a takeover or an editor veto while returning never applies the late camera and selection", async () => {
  const origin = captureAgentGuideOrigin()!;
  wb.SNAP!.active_file_path = "sources/note.md";
  wb.targetPanX = 800;
  syncCanvasSelectionState(manual);
  vi.spyOn(hooks, "prepareEditorNavigation").mockResolvedValueOnce({ error: "editor veto" });
  expect(await restoreAgentGuideOrigin(origin, keep)).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
  let current = true;
  invoke.mockImplementationOnce(async () => {
    current = false;
    return { snapshot: project() };
  });
  expect(await restoreAgentGuideOrigin(origin, () => current)).toBe(false);
  expect(wb.targetPanX).toBe(800);
  expect(getCurrentCanvasSelectionState()).toEqual(manual);
});

test("return waits for the scrubber's trailing date and handles bridge rejection", async () => {
  const origin = captureAgentGuideOrigin()!;
  wb.timelinePoints = buildTimelinePoints(wb.SNAP!.scene.nodes, { liveTick: "Live", liveSummary: "Now" });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  invoke.mockImplementationOnce(async () => {
    await gate;
    return { snapshot: project() };
  });
  applyScrubberIndex(1, true);
  applyScrubberIndex(0, true);
  applyScrubberIndex(1, true);
  const returning = restoreAgentGuideOrigin(origin, keep);
  expect(invoke).toHaveBeenCalledTimes(1);
  release();
  expect(await returning).toBe(true);
  expect(invoke.mock.calls.map(([, { payload }]) => payload.timestamp)).toEqual([null, null, day]);
  expect(wb.pendingScrubberTimestamp).toBeUndefined();
  expect(wb.SNAP!.scrubber_timestamp).toBe(day);
  invoke.mockRejectedValueOnce(new Error("host closed"));
  applyScrubberIndex(1, true);
  expect(await waitForScrubberIdle()).toBe(false);
  expect(wb.pendingScrubberTimestamp).toBeUndefined();
});

test("a trailing guide date is never dispatched against a different project root", async () => {
  wb.timelinePoints = buildTimelinePoints(wb.SNAP!.scene.nodes, { liveTick: "Live", liveSummary: "Now" });
  const replacement = { ...project(), active_project_root: "/copied", scrubber_timestamp: null };
  invoke.mockResolvedValueOnce({ snapshot: replacement });
  applyScrubberIndex(1, true);
  applyScrubberIndex(0, true);
  expect(await waitForScrubberIdle()).toBe(false);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(wb.SNAP?.scrubber_timestamp).toBeNull();
  expect(wb.pendingScrubberTimestamp).toBeUndefined();
});
