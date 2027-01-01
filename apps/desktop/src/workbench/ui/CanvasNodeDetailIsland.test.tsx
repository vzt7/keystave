import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  CANVAS_NODE_DETAIL_HOST_ID,
  NODE_INSPECTOR_FRESH_REVEAL_MS,
  notifyCanvasNodePointerHover,
  notifyCanvasNodePointerLeave,
  releaseHoverPeekGestureSuppression,
  resetNodeDetailStore,
  suppressHoverPeekForGesture,
  syncNodeDetailSelection,
} from "../canvas/detailCard/nodeDetailStore.ts";
import { computeAgentContextItems } from "../agent/agentContext.ts";
import { piAgentRuntime } from "../agent/agentRuntime.ts";
import { filterAndOverlayCounterfactualScene } from "../../diffAndWhatIf.ts";
import { statusAsOf } from "../canvas/asOfTime.ts";
import { wireCanvasClick } from "../canvas/interaction/canvasClick.ts";
import { CanvasPointerState } from "../canvas/interaction/pointerState.ts";
import { findNodeHitBox, nodeSelectionKey, selectedDocumentIds, selectionBranchId } from "../canvas/nodeIdentity.ts";
import { getCurrentCanvasSelectionState, pruneHistoricalSelection, syncCanvasSelectionState } from "../canvas/selection.ts";
import { resolveStaleReviewActions, resolveStructuredInspectorActions } from "../canvas/detailCard/detailCardModel.ts";
import { closeActionConfirmModal, confirmActionConfirmModal } from "../core/modals.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { findSceneNode, findSnapNode } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { setOptimisticHighlightedEntity } from "../sidebar/sidebarStore.ts";
import { CanvasNodeDetailIsland } from "./CanvasNodeDetailIsland.tsx";

function buildFixtureSnapshot(): RuntimeSnapshot {
  const mkNode = (
    id: string,
    kind: string,
    cls: "goal" | "decision" | "evidence" | "claim" | "outcome",
    content: string,
    line: number,
    status = "active",
  ) => ({
    node_id: id,
    branch_id: "main",
    case_id: "launch-review",
    track: "Core",
    rank: 2,
    kind,
    class: cls,
    status,
    mesh_shape: "monolith",
    event_time: "2026-09-06",
    recorded_at: "2026-09-06T08:00:00Z",
    invalidated_at: status === "falsified" ? "2026-09-10T08:00:00Z" : null,
    content,
    line_number: line,
    sources: ['sources/notes.md#L10-L24 "Design Critique"'],
    pos_2d: { x: 0, y: 0, z: 0 },
    pos_2_5d: { x: 0, y: 0, z: 0 },
    pos_3d: { x: 0, y: 0, z: 0 },
  });

  return {
    active_project_id: "proj-a1",
    projects: [{ project_id: "proj-a1", name: "Alpha", mode: "decision_os" }],
    active_dimension: "3d",
    active_theme_id: "studio",
    active_branch_id: "main",
    show_what_if_overlay: false,
    scrubber_timestamp: null,
    highlighted_entity: null,
    active_file_path: "cases/launch-review.md",
    active_file_content: "",
    vault_files: [
      {
        rel_path: "cases/launch-review.md",
        id: "launch-review",
        title: "Launch Review",
        kind: "case",
      },
    ],
    entity_names: ["Alice", "Bob"],
    overview: {
      total_cases: 1,
      active_nodes: 5,
      falsified_nodes: 0,
      stale_nodes: 1,
      total_edges: 5,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [],
    },
    latest_frame: {
      frame_time_micros: 0,
      node_count: 6,
      edge_count: 5,
      active_visible_nodes_at_scrubber: 6,
      restored_falsified_nodes_at_scrubber: 0,
    },
    scene: {
      nodes: [
        mkNode("d-301", "decision", "decision", "Adopt adaptive A1 inspector with hover dwell.", 18),
        mkNode("c-201", "claim", "claim", "Upstream reason 1", 10),
        mkNode("c-202", "claim", "claim", "Upstream reason 2", 12),
        mkNode("c-203", "claim", "claim", "Upstream reason 3", 14),
        mkNode("c-204", "claim", "claim", "Upstream reason 4 beyond legacy 3-row cap", 16),
        mkNode("o-405", "outcome", "outcome", "Downstream stale outcome needing review", 24, "stale"),
      ],
      edges: [
        { source_id: "c-201", target_id: "d-301", branch_id: "main", polarity: "positive", relation: "supports" },
        { source_id: "c-202", target_id: "d-301", branch_id: "main", polarity: "positive", relation: "supports" },
        { source_id: "c-203", target_id: "d-301", branch_id: "main", polarity: "positive", relation: "causes" },
        { source_id: "c-204", target_id: "d-301", branch_id: "main", polarity: "positive", relation: "causes" },
        { source_id: "d-301", target_id: "o-405", branch_id: "main", polarity: "positive", relation: "causes" },
      ],
      entity_ribbons: {
        Alice: { entity_name: "Alice", node_ids: ["d-301", "o-405"] },
        Bob: { entity_name: "Bob", node_ids: ["d-301"] },
      },
    },
  } as unknown as RuntimeSnapshot;
}

function mountStageDom(opts?: {
  stageMode?: "canvas" | "preview";
  drawerState?: "closed" | "expanded";
  canvasWidth?: number;
  canvasView?: string;
}): { stage: HTMLElement; pane: HTMLElement; host: HTMLElement } {
  const stage = document.createElement("div");
  stage.id = "unified-main-stage";
  stage.setAttribute("data-stage-mode", opts?.stageMode ?? "canvas");
  stage.setAttribute("data-drawer-state", opts?.drawerState ?? "closed");

  const pane = document.createElement("section");
  pane.id = "ks-graph-pane";
  pane.setAttribute("data-canvas-view", opts?.canvasView ?? "builtin");
  pane.dataset.testCanvasWidth = String(opts?.canvasWidth ?? 1120);
  pane.dataset.testCanvasHeight = "760";

  const host = document.createElement("div");
  host.id = CANVAS_NODE_DETAIL_HOST_ID;
  host.dataset.reactIsland = "canvas-node-detail";

  pane.append(host);
  stage.append(pane);
  document.body.append(stage);
  return { stage, pane, host };
}

afterEach(() => {
  cleanup();
  resetNodeDetailStore();
  setOptimisticHighlightedEntity(undefined);
  wb.selectedNodeIds.clear();
  wb.pinnedDetailNodeIds.clear();
  wb.focusedNodeId = null;
  document.body.replaceChildren();
});

test("inspector and tooltips share lookups and resolve branches at read time", () => {
  const prev = wb.SNAP;
  try {
    const snap = buildFixtureSnapshot();
    const main = snap.scene.nodes[0];
    const alternate = { ...main, node_id: "#d-301", branch_id: "what-if/other", content: "Alternate" };
    const unrelated = snap.scene.nodes[2];
    const reads = vi.fn(() => "another-id");
    Object.defineProperty(unrelated, "node_id", { get: reads });
    const nodes = [alternate, unrelated, main];
    wb.SNAP = { ...snap, scene: { ...snap.scene, nodes } };
    expect(findSnapNode("#d-301")).toBe(main);
    expect(findSceneNode(nodes, "d-301", "what-if/other", "main", "inspector")).toBe(alternate);
    expect(findSceneNode(nodes, "missing", null, "main", "relation")).toBeUndefined();
    wb.SNAP = { ...wb.SNAP, active_branch_id: alternate.branch_id };
    expect(findSnapNode("d-301", "not-in-scene")).toBe(alternate);
    expect(findSnapNode("d-301", "main")).toBe(main);
    expect(reads).toHaveBeenCalledTimes(1);
    const otherProject = { ...main, content: "New content" };
    wb.SNAP = { ...snap, scene: { ...snap.scene, nodes: [otherProject, unrelated, alternate] } };
    expect(findSnapNode("#d-301")).toBe(otherProject);
    expect(reads).toHaveBeenCalledTimes(2);
  } finally {
    wb.SNAP = prev;
  }
});

test("a simulated cascade on a mainline node has the same history in canvas, inspector and agent", () => {
  const { SNAP, showAllWhatIfBranches } = wb;
  const prevHud = hudStore.getState().snapshot;
  try {
    mountStageDom();
    const snap = buildFixtureSnapshot();
    const main = snap.scene.nodes[0];
    const branch = "what-if/alternate";
    snap.scene.nodes.push({
      ...main, branch_id: branch, is_branch_step: false, status: "stale",
      status_changes: [{ day: "2026-09-10", status: "stale" }],
    });
    wb.showAllWhatIfBranches = false;
    wb.SNAP = { ...snap, active_branch_id: branch };
    hudStore.getState().setSnapshot(wb.SNAP);
    syncCanvasSelectionState({ selectedNodeIds: ["d-301"], pinnedDetailNodeIds: ["d-301"], focusedNodeId: "d-301" });
    render(<CanvasNodeDetailIsland />);
    const check = (active: string, day: string | null, expected: string) => {
      act(() => {
        wb.SNAP = { ...snap, active_branch_id: active, scrubber_timestamp: day };
        hudStore.getState().setSnapshot(wb.SNAP);
      });
      const tone = document.querySelector("#ks-node-detail-inspector .ks-nd-status")?.getAttribute("data-tone");
      expect(tone).toBe(expected);
      const { renderableNodes } = filterAndOverlayCounterfactualScene(snap.scene.nodes, [], active, false);
      expect(statusAsOf(renderableNodes[0], day)).toBe(expected);
      const chip = computeAgentContextItems().find(item => item.kind === "node");
      expect(chip).toMatchObject({ key: "node:d-301", branchId: "main", status: expected });
      const prompt = piAgentRuntime.describeEvalSurface().systemPrompt;
      expect(prompt).toContain(`Focused node: #d-301 [decision, ${expected},`);
    };
    check(branch, null, "stale");
    check(branch, "2026-09-09", "active");
    check(branch, "2026-09-10", "stale");
    check("main", null, "active");
    expect(main.status).toBe("active");
  } finally {
    wb.SNAP = SNAP;
    wb.showAllWhatIfBranches = showAllWhatIfBranches;
    act(() => { hudStore.setState({ snapshot: prevHud }); });
  }
});

test("rewinding removes future inspector tabs, future peers and the later invalidation date", () => {
  const prev = wb.SNAP;
  const prevHud = hudStore.getState().snapshot;
  try {
    mountStageDom();
    const snap = buildFixtureSnapshot();
    const decision = snap.scene.nodes[0];
    decision.invalidated_at = "2026-09-10";
    decision.status = "falsified";
    snap.scene.nodes[1].recorded_at = "2026-09-10";
    snap.scene.nodes[5].event_time = "2026-09-11";
    wb.SNAP = snap;
    hudStore.getState().setSnapshot(snap);
    const ids = ["d-301", "o-405"];
    syncCanvasSelectionState({ selectedNodeIds: ids, pinnedDetailNodeIds: ids, focusedNodeId: ids[1] });
    render(<CanvasNodeDetailIsland />);
    const inspector = () => document.querySelector<HTMLElement>("#ks-node-detail-inspector")!;
    expect(inspector().dataset.nodeId).toBe("o-405");
    act(() => {
      wb.SNAP = { ...snap, scrubber_timestamp: "2026-09-09" };
      hudStore.getState().setSnapshot(wb.SNAP);
      pruneHistoricalSelection();
    });
    expect([...wb.selectedNodeIds]).toEqual(["d-301"]);
    expect([...wb.pinnedDetailNodeIds]).toEqual(["d-301"]);
    expect(wb.focusedNodeKey).toBe("d-301");
    expect(inspector().dataset.nodeId).toBe("d-301");
    expect(inspector().textContent).not.toMatch(/Upstream reason 1|Downstream stale|2026-09-10/);
    expect(inspector().textContent).toContain("Upstream reason 2");
    act(() => {
      wb.SNAP = snap;
      hudStore.getState().setSnapshot(snap);
    });
    expect(inspector().textContent).toContain("Upstream reason 1");
  } finally {
    wb.SNAP = prev;
    act(() => { hudStore.setState({ snapshot: prevHud }); });
  }
});

test("relation text and hover titles follow the focused branch and same-size scene replacements", () => {
  const prev = wb.SNAP;
  const prevHud = hudStore.getState().snapshot;
  try {
    mountStageDom();
    const snap = buildFixtureSnapshot();
    const branch = "what-if/alternate";
    const focus = { ...snap.scene.nodes[0], branch_id: branch, content: "Alternative plan" };
    const peer = { ...snap.scene.nodes[1], branch_id: branch, content: "Alternative reason" };
    const scene = {
      ...snap.scene,
      nodes: [...snap.scene.nodes, focus, peer],
      edges: [...snap.scene.edges, { ...snap.scene.edges[0], branch_id: branch }],
    };
    const publish = (next: RuntimeSnapshot) => {
      wb.SNAP = next;
      hudStore.getState().setSnapshot(next);
    };
    publish({ ...snap, scene, active_branch_id: branch });
    syncNodeDetailSelection({ selectedNodeIds: ["d-301"], focusedNodeId: "d-301" });
    render(<CanvasNodeDetailIsland />);
    const row = () => document.querySelector<HTMLButtonElement>('[data-nd-rel-peer="c-201"]')!;
    expect(row().textContent).toContain("Alternative reason");
    expect(row().title).toContain("Alternative reason");
    act(() => publish({ ...snap, scene }));
    expect(row().textContent).toContain("Upstream reason 1");
    expect(row().title).toContain("Upstream reason 1");
    const nodes = scene.nodes.map(n => n === peer ? { ...peer, content: "Revised reason" } : n);
    act(() => publish({ ...snap, scene: { ...scene, nodes }, active_branch_id: branch }));
    expect(row().textContent).toContain("Revised reason");
    expect(row().title).toContain("Revised reason");
  } finally {
    wb.SNAP = prev;
    act(() => { hudStore.setState({ snapshot: prevHud }); });
  }
});

test("a canvas click and Shift-click preserve same-ID branch steps across inspector tabs", () => {
  const discuss = vi.spyOn(hooks, "discussNodesWithAgent").mockImplementation(() => {});
  const { agentPinnedContext } = wb;
  const { SNAP, renderedNodeHitBoxes, showAllWhatIfBranches, zoom, panX, panY } = wb;
  const prevHud = hudStore.getState().snapshot;
  try {
    const { pane } = mountStageDom();
    const snap = buildFixtureSnapshot();
    const main = snap.scene.nodes[0];
    const branch = "what-if/clone";
    const clone = { ...main, branch_id: branch, is_branch_step: true, content: "Simulated decision" };
    snap.scene.nodes.push(clone, { ...snap.scene.nodes[1], branch_id: branch, is_branch_step: false });
    snap.scene.edges.push({ ...snap.scene.edges[0], branch_id: branch });
    snap.overview.branches.push(branch);
    wb.SNAP = snap;
    wb.showAllWhatIfBranches = true;
    wb.zoom = 1;
    wb.panX = wb.panY = 0;
    wb.renderedNodeHitBoxes = [main, clone].map((node, i) => ({
      ...node, wx: i * 100, wy: 0, ww: 80, wh: 80, nodeWx: 0, nodeWy: 0, isActiveDoc: true, isSelectable: true,
    }));
    hudStore.getState().setSnapshot(snap);
    render(<CanvasNodeDetailIsland />);
    const inspector = document.getElementById("ks-node-detail-inspector")!;
    const canvas = document.createElement("canvas");
    pane.append(canvas);
    wireCanvasClick(canvas, new CanvasPointerState());
    const click = (clientX: number, shiftKey = false) => fireEvent.click(canvas, { clientX, clientY: 20, shiftKey });
    click(120);
    const summary = () => inspector.querySelector(".ks-nd-selection")!.textContent;
    expect(summary()).toContain("Shift");
    expect(summary()).toContain("Esc");
    expect(summary()).toContain("1");
    fireEvent.click(inspector.querySelector('[data-nd-action="discuss"]')!);
    expect(discuss).toHaveBeenCalledWith(["d-301::what-if/clone"]);
    expect(inspector.textContent).toContain(clone.content);
    expect(inspector.querySelector('[data-nd-action="open-doc"], [data-nd-open-doc]')).toBeNull();
    expect(wb.pendingCanvasEditorJump).toBeNull();
    expect(wb.focusedNodeId).toBe(main.node_id);
    const pivot = () => findNodeHitBox(wb.renderedNodeHitBoxes, wb.focusedNodeId!, selectionBranchId(wb.focusedNodeKey!));
    expect(pivot()?.wx).toBe(100);
    expect(findNodeHitBox(wb.renderedNodeHitBoxes, main.node_id, "what-if/absent")).toBeUndefined();
    click(20, true);
    expect(summary()).toContain("2");
    fireEvent.click(inspector.querySelector('[data-nd-action="discuss"]')!);
    expect(discuss).toHaveBeenLastCalledWith(["d-301::what-if/clone", "d-301"]);
    fireEvent.click(inspector.querySelector('[data-nd-action="mcp"]')!);
    expect(JSON.parse(dialogStore.getState().mcpSelection!.text).selection).toEqual([
      { node_id: "d-301", branch_id: branch, path: "what-if/clone.md" },
      { node_id: "d-301", branch_id: "main", path: "cases/launch-review.md" },
    ]);
    dialogStore.getState().closeAll();
    expect(inspector.querySelector('[data-nd-action="open-doc"]')).not.toBeNull();
    expect(pivot()?.wx).toBe(0);
    expect(getCurrentCanvasSelectionState().pinnedDetailNodeIds).toHaveLength(2);
    expect(selectedDocumentIds(wb.selectedNodeIds)).toEqual([main.node_id]);
    const tabs = inspector.querySelectorAll("[data-nd-tab]");
    expect(tabs).toHaveLength(2);
    expect(tabs[0]?.textContent).toContain("Simulated");
    expect(tabs[1]?.getAttribute("data-active")).toBe("true");
    fireEvent.click(tabs[0]!);
    expect(inspector.textContent).toContain(clone.content);
    click(120, true);
    expect(inspector.textContent).toContain(main.content);
    expect(getCurrentCanvasSelectionState().pinnedDetailNodeIds).toEqual([main.node_id]);
    click(120, true);
    fireEvent.click(inspector.querySelector(".ks-nd-tab-remove")!);
    expect(wb.focusedNodeKey).toBe(nodeSelectionKey(main.node_id, branch));
    expect(getCurrentCanvasSelectionState().pinnedDetailNodeIds).toEqual([wb.focusedNodeKey]);
    click(20);
    expect(wb.focusedNodeKey).toBe(main.node_id);
    expect(wb.pinnedDetailNodeIds.size).toBe(0);
    click(120, true);
    const pin = { key: "node:d-301", kind: "node", label: main.content, value: main.node_id, pinned: true, removable: true } as const;
    wb.agentPinnedContext = [pin];
    fireEvent.click(inspector.querySelector('[data-nd-action="clear"]')!);
    expect(getCurrentCanvasSelectionState()).toEqual({
      selectedNodeIds: [], pinnedDetailNodeIds: [], focusedNodeId: null,
    });
    expect(inspector.dataset.open).toBe("false");
    expect(wb.agentPinnedContext).toEqual([pin]);
    expect(discuss).toHaveBeenCalledTimes(2);
  } finally {
    wb.agentPinnedContext = agentPinnedContext;
    dialogStore.setState({ mcpSelection: null });
    discuss.mockRestore();
    Object.assign(wb, { SNAP, renderedNodeHitBoxes, showAllWhatIfBranches, zoom, panX, panY });
    act(() => { hudStore.setState({ snapshot: prevHud }); });
  }
});

test("Adaptive A1 inspector docks right when drawer is closed and yields to bottom dual-column when drawer opens or canvas narrows", async () => {
  const prevSnap = wb.SNAP;
  const prevLang = wb.currentLang;
  try {
    const { stage, pane } = mountStageDom({
      stageMode: "canvas",
      drawerState: "closed",
      canvasWidth: 1120,
    });
    const snap = buildFixtureSnapshot();
    wb.SNAP = snap;
    wb.currentLang = "zh";
    hudStore.getState().setSnapshot(snap);
    hudStore.getState().setLang("zh");
    syncNodeDetailSelection({ selectedNodeIds: ["d-301"], focusedNodeId: "d-301" });

    render(<CanvasNodeDetailIsland />);

    const inspector = document.getElementById("ks-node-detail-inspector")!;
    expect(inspector.getAttribute("data-open")).toBe("true");
    expect(inspector.getAttribute("data-dock-mode")).toBe("right");
    expect(inspector.getAttribute("data-node-id")).toBe("d-301");
    expect(inspector.querySelectorAll(".ks-nd-close-btn")).toHaveLength(1);
    expect(inspector.querySelector(".ks-nd-selection [data-nd-action='clear']")?.id).toBe("ks-node-inspector-close-btn");
    expect(inspector.querySelector(".ks-nd-header .ks-nd-close-btn")).toBeNull();

    // Shows all 4 upstream + 1 downstream causal rows without truncating at 3
    expect(inspector.querySelectorAll(".ks-nd-rel-row").length).toBe(5);
    expect(inspector.textContent).toContain("Upstream reason 4 beyond legacy 3-row cap");
    const incoming = inspector.querySelector<HTMLButtonElement>('[data-nd-rel-peer="c-203"]')!;
    const outgoing = inspector.querySelector<HTMLButtonElement>('[data-nd-rel-peer="o-405"]')!;
    expect(incoming.querySelector(".ks-nd-rel-word")?.textContent).toBe("导致");
    expect(incoming.querySelector('[data-mgc="mgc_arrow_left_line"]')).not.toBeNull();
    expect(incoming.getAttribute("aria-label")).toBe("由 Upstream reason 3 导致");
    expect(incoming.title).toContain("由 Upstream reason 3 导致");
    expect(outgoing.querySelector('[data-mgc="mgc_arrow_right_line"]')).not.toBeNull();
    expect(outgoing.getAttribute("aria-label")).toBe("导致 Downstream stale outcome needing review");

    // Expanding the right drawer automatically yields inspector to bottom dual-column mode
    await act(async () => {
      stage.setAttribute("data-drawer-state", "expanded");
      await Promise.resolve();
    });
    expect(inspector.getAttribute("data-dock-mode")).toBe("bottom");
    const bottomGrid = inspector.querySelector(".ks-nd-bottom-grid");
    expect(bottomGrid).not.toBeNull();
    expect(bottomGrid?.querySelector("[data-nd-open-doc] .ks-nd-mono")?.textContent).toBe("(L18)");
    // Bottom mode keeps actions in the shared full-width footer rather than a divider-split right column
    expect(inspector.querySelector(".ks-nd-bottom-col-right .ks-nd-actions-inline")).toBeNull();
    expect(inspector.querySelector(".ks-nd-bottom-col-right .ks-nd-action-btn")).toBeNull();
    const bottomFooterActions = inspector.querySelector(".ks-nd-swap > .ks-nd-actions");
    expect(bottomFooterActions).not.toBeNull();
    expect(bottomFooterActions?.querySelectorAll(".ks-nd-action-btn").length).toBeGreaterThan(0);

    // Hovering a peer near the lower canvas clears above the open bottom inspector instead of overlapping it
    act(() => {
      notifyCanvasNodePointerHover(
        "c-201",
        "main",
        { left: 160, top: 500, right: 260, bottom: 540, cx: 210, cy: 520 },
        { immediate: true },
      );
    });
    const peekInBottomMode = document.getElementById("ks-node-hover-peek")!;
    expect(peekInBottomMode.getAttribute("data-visible")).toBe("true");
    const transformMatch = /translate3d\([^,]+,\s*(-?\d+(?:\.\d+)?)px/.exec(
      peekInBottomMode.style.transform,
    );
    expect(transformMatch).not.toBeNull();
    const peekY = Number(transformMatch![1]);
    expect(peekY).toBeLessThan(360);
    act(() => {
      notifyCanvasNodePointerLeave(true);
    });

    // Closing drawer returns to right-docked mode when canvas >= 820px
    await act(async () => {
      stage.setAttribute("data-drawer-state", "closed");
      await Promise.resolve();
    });
    expect(inspector.getAttribute("data-dock-mode")).toBe("right");

    // Narrowing canvas below 820px also yields to bottom mode even while drawer is closed
    await act(async () => {
      pane.dataset.testCanvasWidth = "740";
      await Promise.resolve();
    });
    expect(inspector.getAttribute("data-dock-mode")).toBe("bottom");

    // Switching stage to preview (Chat) hides the inspector cleanly
    await act(async () => {
      stage.setAttribute("data-stage-mode", "preview");
      await Promise.resolve();
    });
    expect(inspector.getAttribute("data-open")).toBe("false");
  } finally {
    wb.SNAP = prevSnap;
    wb.currentLang = prevLang;
    hudStore.getState().setLang(prevLang);
  }
});

test("Gliding hover peek avoids duplicating the inspected node, hides during gestures, and supports multi-select tabs", async () => {
  const prevSnap = wb.SNAP;
  const prevLang = wb.currentLang;
  try {
    mountStageDom({ stageMode: "canvas", drawerState: "closed", canvasWidth: 1120 });
    const snap = buildFixtureSnapshot();
    wb.SNAP = snap;
    wb.currentLang = "en";
    hudStore.getState().setSnapshot(snap);
    hudStore.getState().setLang("en");
    syncNodeDetailSelection({ selectedNodeIds: ["d-301", "o-405"], focusedNodeId: "d-301" });

    render(<CanvasNodeDetailIsland />);

    const inspector = document.getElementById("ks-node-detail-inspector")!;
    const peek = document.getElementById("ks-node-hover-peek")!;
    const anchor = { left: 200, top: 200, right: 320, bottom: 260, cx: 260, cy: 230 };
    const deselect = inspector.querySelector<HTMLButtonElement>('[data-nd-action="clear"]')!;
    expect(deselect.textContent).toContain("Deselect all");
    expect(deselect.title).toBe("Deselect all nodes and keep pinned references in Chat");

    // Multi-select renders compact humanized summary tabs (not bare `#id`) with rich hover explanation
    const tabs = inspector.querySelectorAll("[data-nd-tab]");
    expect(tabs.length).toBe(2);
    expect(tabs[0]?.getAttribute("data-active")).toBe("true");
    expect(tabs[0]?.textContent).not.toContain("#d-301");
    expect(tabs[0]?.textContent).toContain("Adopt adap");
    expect(tabs[0]?.getAttribute("title")).toContain("#d-301");
    expect(tabs[0]?.getAttribute("title")).toContain("Launch Review");

    // Top-right `#id` copy button provides a full anchor explanation on hover
    const idCopyBtn = inspector.querySelector<HTMLButtonElement>('[data-nd-copy-id="#d-301"]')!;
    expect(idCopyBtn.getAttribute("title")).toContain("#d-301");
    expect(idCopyBtn.getAttribute("title")).toContain("Launch Review");
    expect(idCopyBtn.getAttribute("title")).toContain("launch-review.md, line 18");
    expect(idCopyBtn.getAttribute("title")).not.toContain("·");

    // Keep the line visible even when the filename would push it past the card edge.
    const location = inspector.querySelector<HTMLButtonElement>("[data-nd-open-doc]")!;
    expect(location.textContent).toBe("Launch Review(L18)");
    expect(location.getAttribute("aria-label")).toBe("Launch Review (launch-review.md:L18)");
    expect(location.dataset.ksTooltip).toContain("Launch Review (launch-review.md:L18)");
    expect(inspector.querySelector('[data-nd-rel-peer="c-201"]')?.getAttribute("aria-label"))
      .toBe("supported by Upstream reason 1");

    // Hovering the SAME node currently inspected does not show a duplicate peek card
    act(() => {
      notifyCanvasNodePointerHover("d-301", "main", anchor, { immediate: true });
    });
    expect(peek.getAttribute("data-visible")).toBe("false");

    // Hovering a DIFFERENT node shows the whisper-light peek card alongside the open inspector
    act(() => {
      notifyCanvasNodePointerHover("c-201", "main", anchor, { immediate: true });
    });
    expect(peek.getAttribute("data-visible")).toBe("true");
    expect(peek.getAttribute("data-peek-node")).toBe("c-201");
    expect(peek.textContent).toContain("Upstream reason 1");
    expect(peek.querySelector(".ks-nd-dot")).toBeNull();

    // Starting a pan/orbit/zoom gesture immediately suppresses the transient hover peek while keeping the inspector open
    act(() => {
      suppressHoverPeekForGesture(0);
    });
    expect(peek.getAttribute("data-visible")).toBe("false");
    expect(inspector.getAttribute("data-open")).toBe("true");
    releaseHoverPeekGestureSuppression();

    // Clicking the second multi-select tab switches focus smoothly to #o-405 (stale node shows review actions with tinted MingCute icons)
    fireEvent.click(tabs[1]!);
    expect(inspector.getAttribute("data-node-id")).toBe("o-405");
    expect(inspector.querySelector(".ks-nd-dot, .ks-nd-action-dot, .ks-nd-wi-dot")).toBeNull();
    const revalidateBtn = inspector.querySelector('[data-nd-action="revalidate-stale"]')!;
    expect(revalidateBtn).not.toBeNull();
    expect(revalidateBtn.querySelector('.ks-nd-action-icon svg[data-mgc="mgc_check_line"]')).not.toBeNull();
    expect(
      inspector.querySelector('[data-nd-action="cascade-invalidate"] .ks-nd-action-icon svg[data-mgc="mgc_alert_octagon_line"]'),
    ).not.toBeNull();
    expect(
      inspector.querySelector('[data-nd-action="what-if"] .ks-nd-action-icon svg[data-mgc="mgc_git_branch_line"]'),
    ).not.toBeNull();
    expect(
      inspector.querySelector('[data-nd-action="edit-node"] .ks-nd-action-icon svg[data-mgc="mgc_edit_2_line"]'),
    ).not.toBeNull();
    expect(
      inspector.querySelector('[data-nd-action="open-doc"] .ks-nd-action-icon svg[data-mgc="mgc_document_2_line"]'),
    ).not.toBeNull();

    // Clicking an @entity chip shifts the right inspector below #ks-entity-filter-pill
    const aliceChip = inspector.querySelector<HTMLButtonElement>('[data-nd-entity="Alice"]')!;
    fireEvent.click(aliceChip);
    expect(inspector.getAttribute("data-below-entity-pill")).toBe("true");

    // Clicking close button clears selection and dismisses the inspector
    fireEvent.click(document.getElementById("ks-node-inspector-close-btn")!);
    expect(inspector.getAttribute("data-open")).toBe("false");
  } finally {
    wb.SNAP = prevSnap;
    wb.currentLang = prevLang;
    hudStore.getState().setLang(prevLang);
  }
});

test("Node detail inspector surfaces direct-record provenance when @source is absent and marks dangling peer links clearly", () => {
  const prevSnap = wb.SNAP;
  const prevLang = wb.currentLang;
  try {
    mountStageDom({ stageMode: "canvas", drawerState: "closed", canvasWidth: 1120 });
    const snap = buildFixtureSnapshot();
    // Remove @source from c-201, add an agent mutation channel, and add a dangling edge to ghost-99
    const targetNode = snap.scene.nodes.find((n) => n.node_id === "c-201")!;
    targetNode.sources = [];
    snap.overview.recent_mutations = [
      {
        mutation_id: "mut-c201",
        case_id: "launch-review",
        file_path: "cases/launch-review.md",
        source_channel: "agent",
        summary: "Upserted #c-201 into launch-review",
        created_at: "2026-09-06T08:05:00Z",
        previous_markdown: "",
        undone: false,
      },
    ];
    snap.scene.edges.push({
      source_id: "c-201",
      target_id: "ghost-99",
      branch_id: "main",
      polarity: "positive",
      relation: "depends_on",
    });

    wb.SNAP = snap;
    wb.currentLang = "zh";
    hudStore.getState().setSnapshot(snap);
    hudStore.getState().setLang("zh");
    syncNodeDetailSelection({ selectedNodeIds: ["c-201"], focusedNodeId: "c-201" });

    render(<CanvasNodeDetailIsland />);
    const inspector = document.getElementById("ks-node-detail-inspector")!;

    const originHint = inspector.querySelector('[data-nd-origin-hint="true"]');
    expect(originHint).not.toBeNull();
    expect(originHint?.textContent).toContain("内置 AI 助理");
    expect(originHint?.textContent).toContain("暂无外部原文引用");
    expect(originHint?.textContent).not.toContain("·");

    const missingRow = inspector.querySelector<HTMLButtonElement>('[data-nd-rel-peer="ghost-99"]')!;
    expect(missingRow.getAttribute("data-missing")).toBe("true");
    expect(missingRow.disabled).toBe(true);
    expect(missingRow.textContent).toContain("未找到关联节点 (#ghost-99)");
    expect(missingRow.getAttribute("title")).toContain("断链引用");
  } finally {
    wb.SNAP = prevSnap;
    wb.currentLang = prevLang;
    hudStore.getState().setLang(prevLang);
  }
});

test("Pinned sidebar width is subtracted when resolving bottom dock and narrow single-column stacking", async () => {
  const prevSnap = wb.SNAP;
  const prevLang = wb.currentLang;
  try {
    const workspace = document.createElement("div");
    workspace.className = "ks-workspace";
    workspace.setAttribute("data-sidebar-state", "pinned");
    workspace.style.setProperty("--sidebar-width", "248px");
    document.body.append(workspace);

    const { stage, pane } = mountStageDom({
      stageMode: "canvas",
      drawerState: "closed",
      canvasWidth: 960,
    });
    workspace.append(stage);

    const snap = buildFixtureSnapshot();
    wb.SNAP = snap;
    wb.currentLang = "zh";
    hudStore.getState().setSnapshot(snap);
    hudStore.getState().setLang("zh");
    syncNodeDetailSelection({ selectedNodeIds: ["d-301"], focusedNodeId: "d-301" });

    render(<CanvasNodeDetailIsland />);
    const inspector = document.getElementById("ks-node-detail-inspector")!;

    // 960 - 248 = 712 (< 820) yields to bottom dual-column mode instead of crowding the pinned sidebar
    expect(inspector.getAttribute("data-dock-mode")).toBe("bottom");
    expect(inspector.getAttribute("data-narrow")).toBe("false");

    // 720 - 248 = 472 (< 560) flips to stacked narrow mode even though raw canvas width >= 560
    await act(async () => {
      pane.dataset.testCanvasWidth = "720";
      await Promise.resolve();
    });
    expect(inspector.getAttribute("data-dock-mode")).toBe("bottom");
    expect(inspector.getAttribute("data-narrow")).toBe("true");

    // Unpinning the sidebar restores usable width (720 >= 560) back to two-column bottom mode
    await act(async () => {
      workspace.setAttribute("data-sidebar-state", "closed");
      await Promise.resolve();
    });
    expect(inspector.getAttribute("data-narrow")).toBe("false");
  } finally {
    wb.SNAP = prevSnap;
    wb.currentLang = prevLang;
    hudStore.getState().setLang(prevLang);
  }
});

test("Floating Inspector and Hover Peek remain active on ext.board-view plugin canvas view", async () => {
  const prevSnap = wb.SNAP;
  const prevLang = wb.currentLang;
  try {
    const { pane } = mountStageDom({
      stageMode: "canvas",
      drawerState: "closed",
      canvasWidth: 1120,
      canvasView: "ext.board-view",
    });
    const snap = buildFixtureSnapshot();
    wb.SNAP = snap;
    wb.currentLang = "zh";
    hudStore.getState().setSnapshot(snap);
    hudStore.getState().setLang("zh");
    syncNodeDetailSelection({ selectedNodeIds: ["d-301"], focusedNodeId: "d-301" });

    render(<CanvasNodeDetailIsland />);
    const inspector = document.getElementById("ks-node-detail-inspector")!;
    expect(inspector.getAttribute("data-open")).toBe("true");
    expect(inspector.getAttribute("data-dock-mode")).toBe("right");
    expect(inspector.getAttribute("data-node-id")).toBe("d-301");
    expect(inspector.querySelector(".ks-nd-selection")).toBeNull();
    expect(inspector.querySelector(".ks-nd-header #ks-node-inspector-close-btn")?.getAttribute("aria-label"))
      .toContain("关闭节点详情");

    // In non-builtin canvas views (e.g. Kanban), #ks-entity-filter-pill docks inside .pane-tab-bar
    // rather than floating top-right, so data-below-entity-pill stays false. Multi-select marks data-multi-select.
    act(() => {
      wb.SNAP = { ...snap, highlighted_entity: "Alice" };
      hudStore.getState().setSnapshot(wb.SNAP);
      syncNodeDetailSelection({
        selectedNodeIds: ["d-301", "c-201"],
        focusedNodeId: "d-301",
      });
    });
    expect(inspector.getAttribute("data-below-entity-pill")).toBe("false");
    expect(inspector.getAttribute("data-multi-select")).toBe("true");

    act(() => {
      syncNodeDetailSelection({ selectedNodeIds: ["d-301"], focusedNodeId: "d-301" });
    });

    act(() => {
      notifyCanvasNodePointerHover(
        "c-201",
        "main",
        { left: 120, top: 100, right: 320, bottom: 210, cx: 220, cy: 155 },
        { immediate: true },
      );
    });
    const peek = document.getElementById("ks-node-hover-peek")!;
    expect(peek.getAttribute("data-visible")).toBe("true");
    expect(peek.getAttribute("data-peek-node")).toBe("c-201");
    expect(pane.getAttribute("data-canvas-view")).toBe("ext.board-view");
  } finally {
    wb.SNAP = prevSnap;
    wb.currentLang = prevLang;
    hudStore.getState().setLang(prevLang);
  }
});

test("Inspector lists all attached pivot branches as individual chips alongside a New What-If action", () => {
  const prevSnap = wb.SNAP;
  const prevLang = wb.currentLang;
  try {
    mountStageDom({ stageMode: "canvas", drawerState: "closed", canvasWidth: 1120 });
    const base = buildFixtureSnapshot();
    const multiPivotSnap = {
      ...base,
      overview: {
        ...base.overview,
        branches: ["main", "what-if/scenario-1", "what-if/scenario-2"],
        what_if_details: [
          {
            branch_id: "what-if/scenario-1",
            case_id: "launch-review",
            pivot_node_id: "#d-301",
            title: "保守稳妥版",
            hypothesis: "分阶段发布",
            node_count: 2,
          },
          {
            branch_id: "what-if/scenario-2",
            case_id: "launch-review",
            pivot_node_id: "#d-301",
            title: "激进加速版",
            hypothesis: "全量灰度发布",
            node_count: 1,
          },
        ],
      },
    } as unknown as RuntimeSnapshot;

    wb.SNAP = multiPivotSnap;
    wb.currentLang = "zh";
    hudStore.getState().setSnapshot(multiPivotSnap);
    hudStore.getState().setLang("zh");
    syncNodeDetailSelection({ selectedNodeIds: ["d-301"], focusedNodeId: "d-301" });

    render(<CanvasNodeDetailIsland />);
    const inspector = document.getElementById("ks-node-detail-inspector")!;
    const chips = inspector.querySelectorAll<HTMLElement>("[data-nd-whatif-branch]");
    expect(chips.length).toBe(2);
    expect(chips[0].dataset.ndWhatifBranch).toBe("what-if/scenario-1");
    expect(chips[0].textContent).toContain("保守稳妥版");
    expect(chips[1].dataset.ndWhatifBranch).toBe("what-if/scenario-2");
    expect(chips[1].textContent).toContain("激进加速版");
    expect(inspector.querySelector('[data-nd-action="what-if-create"]')).not.toBeNull();
  } finally {
    wb.SNAP = prevSnap;
    wb.currentLang = prevLang;
    hudStore.getState().setLang(prevLang);
  }
});

test("Floating inspector animates in at full clarity before settling semi-transparent and wakes on hover", () => {
  const candidates = [
    resolve(process.cwd(), "src/styles/node-detail.css"),
    resolve(process.cwd(), "apps/desktop/src/styles/node-detail.css"),
  ];
  const cssPath = candidates.find((p) => existsSync(p))!;
  const nodeDetailCss = readFileSync(cssPath, "utf8");
  expect(nodeDetailCss).not.toMatch(/border-left\s*:/i);
  expect(nodeDetailCss).not.toMatch(/gradient\(/i);

  const openMatch = /\.ks-nd-inspector\[data-open="true"\]\s*\{([^}]+)\}/.exec(nodeDetailCss);
  expect(openMatch).not.toBeNull();
  const restOpacityMatch = /opacity:\s*([0-9.]+)\s*;/.exec(openMatch![1]);
  expect(restOpacityMatch).not.toBeNull();
  const restOpacity = Number(restOpacityMatch![1]);
  expect(restOpacity).toBeGreaterThanOrEqual(0.4);
  expect(restOpacity).toBeLessThan(0.9);
  expect(openMatch![1]).toContain("--ks-nd-inspector-settle-transition");

  expect(nodeDetailCss).toContain(
    '.ks-graph-pane[data-canvas-view="ext.board-view"] .ks-nd-inspector[data-open="true"],',
  );
  const activeRuleMatch =
    /\.ks-nd-inspector\[data-open="true"\]\[data-fresh="true"\],\s*\.ks-nd-inspector\[data-open="true"\]:hover[\s\S]*?\{([^}]+)\}/.exec(
      nodeDetailCss,
    );
  expect(activeRuleMatch).not.toBeNull();
  expect(activeRuleMatch![1]).toMatch(/opacity:\s*1\s*;/);
  expect(activeRuleMatch![1]).toContain("--ks-nd-inspector-transition");

  const prevSnap = wb.SNAP;
  const prevLang = wb.currentLang;
  vi.useFakeTimers();
  try {
    mountStageDom({ stageMode: "canvas", drawerState: "closed", canvasWidth: 1120 });
    const snap = buildFixtureSnapshot();
    wb.SNAP = snap;
    wb.currentLang = "zh";
    hudStore.getState().setSnapshot(snap);
    hudStore.getState().setLang("zh");
    syncNodeDetailSelection({ selectedNodeIds: ["d-301"], focusedNodeId: "d-301" });

    render(<CanvasNodeDetailIsland />);
    const inspector = document.getElementById("ks-node-detail-inspector")!;
    expect(inspector.getAttribute("data-open")).toBe("true");
    expect(inspector.getAttribute("data-fresh")).toBe("true");

    act(() => {
      vi.advanceTimersByTime(NODE_INSPECTOR_FRESH_REVEAL_MS);
    });
    expect(inspector.getAttribute("data-open")).toBe("true");
    expect(inspector.getAttribute("data-fresh")).toBe("false");

    // Selecting another node re-arms the full-opacity entrance reveal before fading down
    act(() => {
      syncNodeDetailSelection({ selectedNodeIds: ["o-405"], focusedNodeId: "o-405" });
    });
    expect(inspector.getAttribute("data-fresh")).toBe("true");
    act(() => {
      vi.advanceTimersByTime(NODE_INSPECTOR_FRESH_REVEAL_MS);
    });
    expect(inspector.getAttribute("data-fresh")).toBe("false");

    // Closing dismisses cleanly and clears `data-fresh`
    fireEvent.click(document.getElementById("ks-node-inspector-close-btn")!);
    expect(inspector.getAttribute("data-open")).toBe("false");
    expect(inspector.getAttribute("data-fresh")).toBe("false");
  } finally {
    vi.useRealTimers();
    wb.SNAP = prevSnap;
    wb.currentLang = prevLang;
    hudStore.getState().setLang(prevLang);
  }
});

test("cached card actions cannot open a new confirmation after the project directory changes", async () => {
  const prevSnap = wb.SNAP;
  try {
    wb.SNAP = { ...buildFixtureSnapshot(), active_project_root: "/first" };
    const actions = [
      ...resolveStaleReviewActions({ cleanId: "o-405", caseId: "launch-review", branchId: "main" }),
      ...resolveStructuredInspectorActions({ node: { ...wb.SNAP.scene.nodes[0], class: "principle" } }),
    ];
    wb.SNAP = { ...wb.SNAP, active_project_root: "/second" };
    for (const action of actions) {
      await action.onActivate();
      expect(wb.actionConfirmModalState.isOpen).toBe(false);
    }
  } finally {
    closeActionConfirmModal();
    wb.SNAP = prevSnap;
  }
});

test("a rejected stale-node review does not change the displayed node status", async () => {
  const prevSnap = wb.SNAP;
  const invoke = vi.fn(async () => ({ snapshot_omitted: true, error: "Project changed" }));
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  try {
    wb.SNAP = { ...buildFixtureSnapshot(), active_project_root: "/first" };
    const target = wb.SNAP.scene.nodes.find((node) => node.node_id === "o-405")!;
    const actions = resolveStaleReviewActions({ cleanId: "o-405", caseId: "launch-review", branchId: "main" });
    for (const action of actions) {
      await action.onActivate();
      await confirmActionConfirmModal();
      expect(target.status).toBe("stale");
    }
    expect(invoke).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
    closeActionConfirmModal();
    wb.SNAP = prevSnap;
  }
});

test.each(["granted", "rejected", "unavailable", "switched", "focus moved"])(
  "node ID copy feedback follows the actual clipboard result (%s)",
  async outcome => {
    const prevSnap = wb.SNAP;
    const prevLang = wb.currentLang;
    const oldClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    let complete!: () => void;
    let refuse!: () => void;
    const writeText = vi.fn(() => new Promise<void>((resolve, reject) => {
      complete = resolve;
      refuse = () => reject(new Error("denied"));
    }));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true, value: outcome === "unavailable" ? undefined : { writeText },
    });
    vi.useFakeTimers();
    try {
      mountStageDom({ stageMode: "canvas", drawerState: "closed", canvasWidth: 1120 });
      const snap = buildFixtureSnapshot();
      wb.SNAP = snap;
      wb.currentLang = "en";
      hudStore.getState().setSnapshot(snap);
      hudStore.getState().setLang("en");
      syncNodeDetailSelection({ selectedNodeIds: ["d-301"], focusedNodeId: "d-301" });
      render(<CanvasNodeDetailIsland />);
      const inspector = document.getElementById("ks-node-detail-inspector")!;
      const copy = inspector.querySelector<HTMLButtonElement>("[data-nd-copy-id]")!;
      const id = copy.querySelector(".ks-nd-id-value");
      const mark = copy.querySelector(".ks-copy-mark");
      expect(id?.textContent).toBe("#d-301");
      expect(mark?.querySelector('[data-mgc="mgc_copy_2_line"]')).not.toBeNull();
      expect(mark?.querySelector('[data-mgc="mgc_check_line"]')).not.toBeNull();
      fireEvent.click(copy);
      expect(copy.dataset.copied).toBe("false");
      expect(inspector.textContent).not.toContain("Copied");
      if (outcome === "unavailable") {
        await act(async () => { await Promise.resolve(); });
      } else {
        expect(writeText).toHaveBeenCalledWith("#d-301");
        expect(copy.getAttribute("aria-busy")).toBe("true");
        if (outcome === "focus moved") inspector.querySelector<HTMLButtonElement>("#ks-node-inspector-close-btn")!.focus();
        if (outcome === "switched") {
          act(() => syncNodeDetailSelection({ selectedNodeIds: ["o-405"], focusedNodeId: "o-405" }));
        }
        await act(async () => { if (outcome === "granted") complete(); else refuse(); });
      }
      const manual = inspector.querySelector<HTMLInputElement>(".ks-nd-id-manual input");
      if (outcome === "granted") {
        expect(copy.textContent).toBe("Copied #d-301");
        expect(copy.dataset.copied).toBe("true");
        expect(copy.getAttribute("aria-label")).toBe("Copied #d-301");
        expect(copy.querySelector(".ks-nd-id-value")).toBe(id);
        expect(copy.querySelector(".ks-copy-mark")).toBe(mark);
        expect(manual).toBeNull();
        act(() => { vi.advanceTimersByTime(1200); });
        fireEvent.click(copy);
        await act(async () => { complete(); });
        act(() => { vi.advanceTimersByTime(400); });
        expect(copy.dataset.copied).toBe("true");
        act(() => { vi.advanceTimersByTime(1200); });
        expect(copy.dataset.copied).toBe("false");
        expect(copy.textContent).toBe("#d-301");
        expect(copy.querySelector(".ks-nd-id-value")).toBe(id);
        expect(copy.querySelector(".ks-copy-mark")).toBe(mark);
      } else if (outcome === "focus moved") {
        expect(document.activeElement?.id).toBe("ks-node-inspector-close-btn");
        expect(manual).toBeNull();
      } else if (outcome === "switched") {
        expect(inspector.querySelector("[data-nd-copy-id]")?.textContent).toBe("#o-405");
        expect(manual).toBeNull();
      } else {
        expect(inspector.textContent).not.toContain("Copied");
        expect(manual?.value).toBe("#d-301");
        expect(document.activeElement).toBe(manual);
        expect([manual?.selectionStart, manual?.selectionEnd]).toEqual([0, 6]);
        fireEvent.keyDown(manual!, { key: "Escape" });
        expect(inspector.querySelector("[data-nd-copy-id]")?.textContent).toBe("#d-301");
      }
    } finally {
      vi.useRealTimers();
      if (oldClipboard) Object.defineProperty(navigator, "clipboard", oldClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
      wb.SNAP = prevSnap;
      wb.currentLang = prevLang;
      hudStore.getState().setLang(prevLang);
    }
  },
);
