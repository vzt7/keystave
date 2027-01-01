// Bundled Read-Only Document Board (`ext.board-view`, `docs/modules/canvas-engine.md`):
// covers columns & document line order, semantic tokens, scope/scrubber/entity/what-if/risk-radar
// linkages, mouse & keyboard navigation, all reveal targets, `stress-10k` windowing/perf, and XSS-safe DOM.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Window } from "happy-dom";
import {
  BOARD_COL_STRIDE,
  BOARD_PAD_X,
  buildBoardProjectIndex,
  type CanvasViewApi,
  computeSnapshotStructuralHash,
  computeBoardVisibleCardRange,
  computeBoardVisibleColumnRange,
  createBoardViewExtensionPlugin,
  createRiskRadarExtensionPlugin,
  KeystavePluginHost,
  type PluginHostEnvironment,
} from "../pluginSystem.ts";
import type { NodeSpatialLayout, SceneEdge, WorkbenchSnapshot } from "../types.ts";
import { dialogStore } from "../workbench/core/dialogStore.ts";
import { NODE_CLASS_COLORS } from "../workbench/canvas/drawPrimitives.ts";
import {
  nodeDetailStore,
  notifyCanvasNodePointerHover,
  resetNodeDetailStore,
} from "../workbench/canvas/detailCard/nodeDetailStore.ts";
import { setHeadlessTestSnapshot } from "../workbench/canvas/headlessSnapshot.ts";
import { wireCanvasPointerRelease } from "../workbench/canvas/interaction/pointerDrag.ts";
import { wireCanvasMouseMove } from "../workbench/canvas/interaction/pointerHover.ts";
import { CanvasPointerState } from "../workbench/canvas/interaction/pointerState.ts";
import { syncCanvasSelectionState } from "../workbench/canvas/selection.ts";
import { revealOnCanvas } from "../workbench/canvasView/reveal.ts";
import {
  activateCanvasView,
  buildCanvasViewState,
  notifyCanvasViewHostChange,
  resetCanvasViewHostForTest,
  setCanvasViewHostElementForTest,
  syncCanvasViewsWithHost,
} from "../workbench/canvasView/viewHost.ts";
import { hooks } from "../workbench/core/hooks.ts";
import { wb } from "../workbench/core/state.ts";
import {
  resetEntityAvatarStoreForTest,
  setEntityAvatarSelection,
} from "../workbench/sidebar/entityAvatarStore.ts";

function makeNode(over: Partial<NodeSpatialLayout> & { node_id: string; case_id: string }): NodeSpatialLayout {
  return {
    branch_id: "main",
    tier: "case",
    track: "main",
    kind: "fact",
    class: "evidence",
    maturity: "working",
    rank: 1,
    status: "active",
    mesh_shape: "box",
    event_time: "2026-06-05",
    recorded_at: "2026-06-05T09:00:00Z",
    invalidated_at: null,
    content: "Default content",
    line_number: 10,
    sources: [],
    pos_2d: { x: 0, y: 0, z: 0 },
    pos_2_5d: { x: 0, y: 0, z: 0 },
    pos_3d: { x: 0, y: 0, z: 0 },
    ...over,
  };
}

function createHostEnv(): PluginHostEnvironment {
  return {
    getSnapshot: () => (wb.SNAP ?? {}) as unknown as WorkbenchSnapshot,
    getLang: () => (wb.currentLang === "en" ? "en" : "zh"),
    getSelectedNodeIds: () => Array.from(wb.selectedNodeIds),
    getHoveredNodeId: () => wb.hoveredNodeId,
    getViewportState: () => ({
      mode: "3d",
      zoom: 1,
      panX: 0,
      panY: 0,
      layoutAlgo: "dag_layered",
      themeId: wb.SNAP?.active_theme_id ?? "cosmos",
    }),
    focusNode() {},
    focusTerritory() {},
    selectNodes(ids, opts) {
      syncCanvasSelectionState({
        selectedNodeIds: ids,
        pinnedDetailNodeIds: opts?.pinDetailCard ? ids : [],
        focusedNodeId: ids[ids.length - 1] ?? null,
      });
    },
    pulseNodes() {},
    setSpotlight(ids) {
      wb.pluginSpotlightSet = ids ? new Set(ids) : null;
      notifyCanvasViewHostChange();
    },
    getSpotlight: () => wb.pluginSpotlightSet,
    setViewportDimension() {},
    setLayoutAlgorithm() {},
    openFile: async () => {},
    scrollToNode() {},
    openAgentWithPrompt() {},
    showToast() {},
    activateSidebarTab() {},
    activateBottomDockTab() {},
    activateRightDrawerTab() {},
    onSlotsChanged: () => syncCanvasViewsWithHost(),
  };
}

function buildSampleBoardSnapshot(): WorkbenchSnapshot {
  return {
    active_project_id: "proj-board",
    projects: [
      {
        project_id: "proj-board",
        name: "Board Proj",
        mode: "general",
        description: "Board test",
        case_count: 2,
        node_count: 6,
        edge_count: 3,
      },
    ],
    active_dimension: "3d",
    active_theme_id: "cosmos",
    active_branch_id: "main",
    show_what_if_overlay: false,
    scrubber_timestamp: null,
    highlighted_entity: null,
    active_file_path: "cases/case-1.md",
    active_file_content: "# Case 1",
    vault_files: [
      { id: "source-1", rel_path: "sources/notes.md", title: "Source Notes", kind: "source" },
      { id: "case-1", rel_path: "cases/case-1.md", title: "Alpha Investigation", kind: "case" },
      { id: "empty-case", rel_path: "cases/empty.md", title: "Empty Case", kind: "case" },
      { id: "case-2", rel_path: "cases/case-2.md", title: "Beta Analysis", kind: "case" },
      { id: "prin-1", rel_path: "principles/core.md", title: "Core Principles", kind: "principle" },
    ],
    entity_names: ["Alice", "Bob", "Carol", "Dave"],
    overview: {
      total_cases: 2,
      active_nodes: 4,
      falsified_nodes: 1,
      stale_nodes: 1,
      branches: ["main", "what-if/alt"],
      what_if_details: [
        {
          branch_id: "what-if/alt",
          parent_branch_id: "main",
          pivot_node_id: "f1",
          case_id: "case-1",
          title: "Alt Plan",
          hypothesis: "Alternate reasoning path",
          node_count: 1,
        },
      ],
      recent_mutations: [],
    },
    scene: {
      nodes: [
        // Deliberately unsorted by line_number to verify board sorts by Markdown line_number
        makeNode({
          node_id: "#d1",
          case_id: "case-1",
          rank: 4,
          kind: "decision",
          class: "decision",
          status: "stale",
          event_time: "2026-06-10",
          recorded_at: "2026-06-10T10:00:00Z",
          line_number: 25,
          content: "Line 1 decision @Alice @Bob @Carol @Dave\nLine 2 extra detail\nLine 3 clipped @source: sources/notes.md#L1-L4",
          sources: ["sources/notes.md#L1-L4", "sources/notes.md#L8-L9"],
        }),
        makeNode({
          node_id: "#f1",
          case_id: "case-1",
          rank: 1,
          kind: "fact",
          class: "evidence",
          status: "active",
          event_time: "2026-06-01",
          recorded_at: "2026-06-01T10:00:00Z",
          line_number: 8,
          content: "First fact written at line 8 with @Alice",
          sources: ["sources/notes.md#L2-L3"],
        }),
        makeNode({
          node_id: "#n1",
          case_id: "case-1",
          rank: 2,
          kind: "note",
          class: "claim",
          status: "falsified",
          event_time: "2026-06-06",
          recorded_at: "2026-06-06T10:00:00Z",
          invalidated_at: "2026-06-12T10:00:00Z",
          line_number: 16,
          content: "Falsified assumption with <img src=x onerror=alert(1)> raw text",
          sources: [],
        }),
        makeNode({
          node_id: "#w1",
          case_id: "case-1",
          branch_id: "what-if/alt",
          rank: 2,
          kind: "hypothesis",
          class: "claim",
          status: "active",
          event_time: "2026-06-11",
          recorded_at: "2026-06-11T10:00:00Z",
          line_number: 99,
          content: "Counterfactual hypothesis step in alt branch",
          sources: [],
        }),
        makeNode({
          node_id: "#f2",
          case_id: "case-2",
          rank: 1,
          kind: "fact",
          class: "evidence",
          status: "active",
          event_time: "2026-06-03",
          recorded_at: "2026-06-03T10:00:00Z",
          line_number: 12,
          content: "Second doc fact mentioning @Bob",
          sources: ["sources/notes.md#L5-L6"],
        }),
        makeNode({
          node_id: "#p1",
          case_id: "prin-1",
          tier: "principle",
          rank: 6,
          kind: "principle",
          class: "principle",
          status: "active",
          event_time: "2026-06-04",
          recorded_at: "2026-06-04T10:00:00Z",
          line_number: 6,
          content: "Never ship without source traceability",
          sources: ["sources/notes.md#L7-L8"],
        }),
      ],
      edges: [
        { source_id: "#f1", target_id: "#n1", branch_id: "main", polarity: "positive", relation: "causes" },
        { source_id: "#n1", target_id: "#d1", branch_id: "main", polarity: "positive", relation: "causes" },
        { source_id: "#f1", target_id: "#f2", branch_id: "main", polarity: "positive", relation: "links" },
      ],
    },
  };
}

function buildStress10kSnapshot(): WorkbenchSnapshot {
  const numCols = 120;
  const totalNodes = 10000;
  const vaultFiles: WorkbenchSnapshot["vault_files"] = [];
  const nodes: NodeSpatialLayout[] = [];
  const edges: SceneEdge[] = [];

  for (let c = 0; c < numCols; c++) {
    const kind = c >= 117 ? "principle" : "case";
    vaultFiles!.push({
      id: `doc-${c}`,
      rel_path: `${kind === "principle" ? "principles" : "cases"}/doc-${c}.md`,
      title: `Document ${c}`,
      kind,
    });
  }

  for (let i = 0; i < totalNodes; i++) {
    const colIdx = i % numCols;
    const rowIdx = Math.floor(i / numCols);
    const status = i % 37 === 0 ? "falsified" : i % 19 === 0 ? "stale" : "active";
    nodes.push(
      makeNode({
        node_id: `#n-${i}`,
        case_id: `doc-${colIdx}`,
        tier: colIdx >= 117 ? "principle" : "case",
        rank: (i % 6) + 1,
        kind: colIdx >= 117 ? "principle" : status === "falsified" ? "decision" : "fact",
        class: colIdx >= 117 ? "principle" : status === "falsified" ? "decision" : "evidence",
        status,
        line_number: 5 + rowIdx * 2,
        content: `Node ${i} event @Alice @Bob in doc-${colIdx}`,
        sources: i % 3 === 0 ? ["sources/Notes.md#L1"] : [],
      }),
    );
    if (i > 0) {
      edges.push({
        source_id: `#n-${i - 1}`,
        target_id: `#n-${i}`,
        branch_id: "main",
        polarity: "positive",
        relation: "causes",
      });
      if (i > 2) {
        edges.push({
          source_id: `#n-${i - 2}`,
          target_id: `#n-${i}`,
          branch_id: "main",
          polarity: "positive",
          relation: "supports",
        });
      }
    }
  }

  return {
    active_project_id: "proj-stress-10k",
    projects: [
      {
        project_id: "proj-stress-10k",
        name: "Stress 10K",
        mode: "general",
        description: "Synthetic stress-10k",
        case_count: numCols,
        node_count: totalNodes,
        edge_count: edges.length,
      },
    ],
    active_dimension: "3d",
    active_theme_id: "cosmos",
    active_branch_id: "main",
    show_what_if_overlay: false,
    scrubber_timestamp: null,
    highlighted_entity: null,
    active_file_path: "cases/doc-0.md",
    active_file_content: "# doc-0",
    vault_files: vaultFiles,
    entity_names: ["Alice", "Bob"],
    overview: {
      total_cases: numCols,
      active_nodes: 9000,
      falsified_nodes: 270,
      stale_nodes: 520,
      branches: ["main"],
      recent_mutations: [],
    },
    scene: {
      nodes,
      edges,
    },
  };
}

function setElementDimensions(el: HTMLElement, width: number, height: number): void {
  Object.defineProperty(el, "clientWidth", { value: width, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: height, configurable: true });
}

test("pure board windowing helpers compute bounded column and row ranges", () => {
  const c0 = computeBoardVisibleColumnRange(0, 1280, 120);
  assert.equal(c0.startCol, 0);
  assert.ok(c0.endCol > 4 && c0.endCol <= 10, `expected <=10 cols at 1280px, got ${c0.endCol}`);

  const cMid = computeBoardVisibleColumnRange(BOARD_PAD_X + BOARD_COL_STRIDE * 40, 1280, 120);
  assert.equal(cMid.startCol, 38);
  assert.ok(cMid.endCol - cMid.startCol <= 10);

  const r0 = computeBoardVisibleCardRange(0, 620, 100);
  assert.equal(r0.startRow, 0);
  assert.ok(r0.endRow <= 12);

  const index = buildBoardProjectIndex(buildSampleBoardSnapshot());
  assert.deepEqual(
    index.docs.map((d) => d.id),
    ["case-1", "case-2", "prin-1"],
    "sources and 0-node cases are omitted; populated cases come first then principles",
  );
  assert.deepEqual(
    index.docs[0].cards.map((c) => c.cleanId),
    ["f1", "n1", "d1", "w1"],
    "cards inside a document sort by Markdown line_number",
  );
});

test("ext.board-view renders document columns/cards, tokens, workbench linkages, inputs, reveals, and XSS-safe DOM", async () => {
  const win = new Window({ width: 1280, height: 720 });
  const doc = win.document as unknown as Document;
  const hostEl = doc.createElement("div") as unknown as HTMLElement;
  setElementDimensions(hostEl, 1280, 720);

  const prevPluginHost = wb.pluginHost;
  const prevSnap = wb.SNAP;
  const prevLang = wb.currentLang;
  const prevScope = wb.canvasScope;
  const prevHovered = wb.hoveredNodeId;
  const prevSpotlight = wb.pluginSpotlightSet;
  const prevShowAllBranches = wb.showAllWhatIfBranches;
  const prevScrubber = wb.pendingScrubberTimestamp;
  const origDoc = (globalThis as any).document;

  try {
    // Allow viewHost/dom helpers to inspect the happy-dom document when needed
    (globalThis as any).document = doc;
    setCanvasViewHostElementForTest(hostEl);
    setHeadlessTestSnapshot(buildSampleBoardSnapshot() as any);
    wb.currentLang = "zh";
    wb.canvasScope = "project";
    wb.showAllWhatIfBranches = false;
    wb.pendingScrubberTimestamp = null;

    const host = new KeystavePluginHost(createHostEnv());
    wb.pluginHost = host;
    host.registerBuiltinPlugins([
      createRiskRadarExtensionPlugin(),
      createBoardViewExtensionPlugin(),
    ]);

    assert.equal(activateCanvasView("ext.board-view", { persist: false, announce: false }), true);
    const viewport = hostEl.querySelector(".ks-board-viewport") as HTMLElement;
    assert.ok(viewport, "viewport should be mounted");
    setElementDimensions(viewport, 1280, 720);

    // Default grouping is Reasoning Flow (`flow`)
    const rootEl = hostEl.querySelector(".ks-board-root") as HTMLElement;
    assert.equal(rootEl.getAttribute("data-board-group"), "flow");
    const flowColIds = Array.from(viewport.querySelectorAll<HTMLElement>(".ks-board-col")).map(
      (c) => c.getAttribute("data-col-id"),
    );
    assert.deepEqual(flowColIds, ["evidence", "claim", "decision", "principle"]);

    // Switch to Document Columns (`document`) for document-order & scope verification
    const docGroupBtn = hostEl.querySelector('[data-board-group="document"]') as HTMLElement;
    docGroupBtn.dispatchEvent(new (win as any).MouseEvent("click", { bubbles: true }));
    assert.equal(rootEl.getAttribute("data-board-group"), "document");

    // 1. Columns order, header counts, and Markdown line_number card order
    const cols = Array.from(viewport.querySelectorAll(".ks-board-col")) as HTMLElement[];
    assert.deepEqual(
      cols.map((c) => c.dataset.caseId),
      ["case-1", "case-2", "prin-1"],
    );
    const col1Cards = Array.from(cols[0].querySelectorAll(".ks-board-card")) as HTMLElement[];
    assert.deepEqual(
      col1Cards.map((c) => c.dataset.nodeId),
      ["f1", "n1", "d1"],
      "what-if branch w1 is hidden on main branch and mainline cards follow line_number order",
    );

    const headerCounts = Array.from(cols[0].querySelectorAll(".ks-board-count-pill")).map((el) => el.textContent);
    assert.deepEqual(headerCounts, ["3", "1", "1"], "col 1 shows total 3, stale 1, falsified 1");

    // 2. Card anatomy: node type and status colors, max 3 @entities, @SRC count, literal textContent
    const d1El = col1Cards[2];
    assert.equal(d1El.dataset.status, "stale");
    assert.equal(d1El.querySelectorAll(".ks-board-chip").length, 3, "caps inline entity chips at 3");
    assert.equal(d1El.querySelector(".ks-board-src")?.textContent, "@SRC 2");

    const n1El = col1Cards[1];
    assert.equal(n1El.dataset.status, "falsified");
    assert.equal(n1El.querySelectorAll("img").length, 0, "HTML inside node content must not parse");
    assert.ok(n1El.querySelector(".ks-board-card-body")?.textContent?.includes("<img src=x"));
    assert.equal(cols[0].querySelector(".ks-board-dot, .ks-board-count-dot, .ks-board-tier-dot"), null);
    assert.ok(col1Cards[0].querySelector<HTMLElement>(".ks-board-type")?.style.getPropertyValue("--board-type"));
    for (const status of ["stale", "falsified"]) {
      const target = cols[0].querySelector(`[data-jump-status="${status}"]`);
      assert.ok(target?.querySelector("svg"));
      assert.match(target?.getAttribute("aria-label") ?? "", /\(1\)/);
    }
    assert.equal(NODE_CLASS_COLORS.evidence, "#A29F9B");

    // 3. Risk Radar decorator badge/border & spotlight linkage
    const risk = n1El.querySelector<HTMLElement>(".ks-board-decorator.ks-status-chip:not([hidden])");
    assert.ok(risk, "falsified card keeps the Risk Radar mark");
    assert.ok(risk.textContent?.includes("RISK"));
    assert.ok(risk.style.getPropertyValue("--status-chip-accent"));
    assert.equal(risk.style.color, "");
    assert.equal(risk.style.borderColor, "");
    assert.equal(n1El.querySelectorAll(".ks-board-card-tail .ks-status-chip:not([hidden])").length, 2);
    wb.pluginSpotlightSet = new Set(["n1"]);
    notifyCanvasViewHostChange();
    assert.equal(n1El.getAttribute("data-spotlight-hit"), "true");
    assert.equal(col1Cards[0].getAttribute("data-spotlight-dim"), "true");
    wb.pluginSpotlightSet = null;
    notifyCanvasViewHostChange();

    // 4. File scope filters the board to only the active document's column & counts (Option A)
    wb.canvasScope = "file";
    notifyCanvasViewHostChange();
    const scopedCols = Array.from(viewport.querySelectorAll(".ks-board-col")) as HTMLElement[];
    assert.deepEqual(
      scopedCols.map((c) => c.dataset.caseId),
      ["case-1"],
      "file scope keeps only the active document column in Kanban",
    );
    const scopedAllCount = hostEl.querySelector('[data-board-filter="all"] .ks-board-filter-count')?.textContent;
    assert.equal(scopedAllCount, "3", "quick-filter total counts only the active document's cards");
    wb.canvasScope = "project";
    notifyCanvasViewHostChange();
    const restoredCols = Array.from(viewport.querySelectorAll(".ks-board-col")) as HTMLElement[];
    assert.equal(restoredCols.length, 3, "returning to project scope restores all document columns");

    // 5. Highlighted entity marks matching cards and chips
    wb.SNAP!.highlighted_entity = "Bob";
    notifyCanvasViewHostChange();
    const refreshedCol1Cards = Array.from(
      (viewport.querySelector('.ks-board-col[data-case-id="case-1"]') as HTMLElement).querySelectorAll(
        ".ks-board-card",
      ),
    ) as HTMLElement[];
    const refreshedD1El = refreshedCol1Cards[2]!;
    assert.equal(refreshedD1El.getAttribute("data-entity-match"), "true");
    assert.equal(refreshedCol1Cards[0]!.getAttribute("data-entity-dim"), "true");
    wb.SNAP!.highlighted_entity = null;
    notifyCanvasViewHostChange();

    // 6. Time slice scrubber hides future nodes and restores pre-invalidation status
    wb.pendingScrubberTimestamp = "2026-06-08";
    notifyCanvasViewHostChange();
    const sliceCol1Cards = Array.from(
      (viewport.querySelector('.ks-board-col[data-case-id="case-1"]') as HTMLElement).querySelectorAll(
        ".ks-board-card",
      ),
    ) as HTMLElement[];
    assert.deepEqual(
      sliceCol1Cards.map((c) => c.dataset.nodeId),
      ["f1", "n1"],
      "d1 recorded 2026-06-10 is hidden at 2026-06-08",
    );
    assert.equal(
      sliceCol1Cards[1]!.dataset.status,
      "active",
      "n1 invalidated 2026-06-12 renders as active at 2026-06-08",
    );
    wb.pendingScrubberTimestamp = null;
    notifyCanvasViewHostChange();

    // 7. Switching to what-if branch reveals counterfactual card
    wb.SNAP!.active_branch_id = "what-if/alt";
    notifyCanvasViewHostChange();
    const wiCol1Cards = Array.from(
      (viewport.querySelector('.ks-board-col[data-case-id="case-1"]') as HTMLElement).querySelectorAll(
        ".ks-board-card",
      ),
    ) as HTMLElement[];
    assert.deepEqual(
      wiCol1Cards.map((c) => c.dataset.nodeId),
      ["f1", "n1", "d1", "w1"],
    );
    wb.SNAP!.active_branch_id = "main";
    notifyCanvasViewHostChange();

    // 8. Theme switch updates board CSS variables without structural index rebuild
    const buildsBeforeTheme = viewport.getAttribute("data-structural-builds");
    wb.SNAP!.active_theme_id = "sky";
    notifyCanvasViewHostChange();
    assert.ok(viewport.style.getPropertyValue("--ks-board-ground"));
    assert.equal(viewport.getAttribute("data-structural-builds"), buildsBeforeTheme);

    // 9. Interactions: click, Shift+click, hover, keyboard arrows, background click clear
    const f1El = viewport.querySelector('.ks-board-card[data-node-id="f1"]') as HTMLElement;
    const f2El = viewport.querySelector('.ks-board-card[data-node-id="f2"]') as HTMLElement;
    f1El.dispatchEvent(new (win as any).MouseEvent("click", { bubbles: true }));
    assert.deepEqual(Array.from(wb.selectedNodeIds), ["f1"]);
    assert.equal(f1El.getAttribute("data-selected"), "true");

    f2El.dispatchEvent(new (win as any).MouseEvent("click", { bubbles: true, shiftKey: true }));
    assert.deepEqual(Array.from(wb.selectedNodeIds), ["f1", "f2"]);

    f2El.dispatchEvent(new (win as any).MouseEvent("mouseover", { bubbles: true }));
    assert.equal(wb.hoveredNodeId, "f2");
    viewport.dispatchEvent(new (win as any).MouseEvent("mouseleave", { bubbles: false }));
    assert.equal(wb.hoveredNodeId, null);

    // Arrow navigation: down -> up -> right -> left
    f1El.dispatchEvent(new (win as any).MouseEvent("click", { bubbles: true }));
    viewport.dispatchEvent(new (win as any).KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    assert.deepEqual(Array.from(wb.selectedNodeIds), ["n1"]);
    viewport.dispatchEvent(new (win as any).KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    assert.deepEqual(Array.from(wb.selectedNodeIds), ["f1"]);
    viewport.dispatchEvent(new (win as any).KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    assert.deepEqual(Array.from(wb.selectedNodeIds), ["f2"]);
    viewport.dispatchEvent(new (win as any).KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    assert.deepEqual(Array.from(wb.selectedNodeIds), ["f1"]);

    // Background click clears selection
    viewport.dispatchEvent(new (win as any).MouseEvent("click", { bubbles: true }));
    assert.deepEqual(Array.from(wb.selectedNodeIds), []);

    // 10. All 6 reveal targets
    revealOnCanvas({ kind: "node", nodeId: "d1" });
    assert.equal(
      viewport.querySelector('.ks-board-card[data-node-id="d1"]')?.getAttribute("data-pulsed"),
      "true",
    );
    revealOnCanvas({ kind: "territory", caseId: "case-2" });
    revealOnCanvas({ kind: "entity", entity: "Bob" });
    revealOnCanvas({ kind: "whatIf", focus: { kind: "branch", branchId: "what-if/alt" } });
    revealOnCanvas({ kind: "timeSlice", point: undefined });
    revealOnCanvas({ kind: "fit" });
    assert.equal(viewport.scrollLeft, 0);

    // 11. Verify openNode & openDocument actions on double-click, Enter, and column header click
    const boardViewExt = host.slots.map("canvas.view").get("ext.board-view")!.ext;
    const directHost = doc.createElement("div") as unknown as HTMLElement;
    setElementDimensions(directHost, 1280, 720);
    const openedNodes: string[] = [];
    const openedDocs: string[] = [];
    let selectedSpy: string[] = ["f1"];
    const spyApi: CanvasViewApi = {
      vault: host.slots.map("canvas.view").size ? (createHostEnv() as any) : ({} as any),
      getSnapshot: () => buildSampleBoardSnapshot(),
      getState: () => ({
        projectId: "proj-board",
        branchId: "main",
        showAllWhatIfBranches: false,
        scrubberTimestamp: null,
        highlightedEntity: null,
        scope: "project",
        activeFilePath: "cases/case-1.md",
        selectedNodeIds: selectedSpy,
        focusedNodeId: selectedSpy[0] ?? null,
        hoveredNodeId: null,
        spotlight: null,
        lang: "zh",
      }),
      onChange: () => ({ dispose() {} }),
      select(ids) {
        selectedSpy = [...ids];
      },
      hover() {},
      openNode: async (nodeId) => {
        openedNodes.push(nodeId);
      },
      openDocument: async (relPath) => {
        openedDocs.push(relPath);
      },
      getTokens: () => ({
        themeId: "cosmos",
        theme: {
          "canvas.ground": "#0D0D11",
          "canvas.grid": "#1B1B22",
          "accent.primary": "#38BDF8",
          "accent.core": "#BAE6FD",
          "surface.wall": "#141418",
          "surface.wallPrinciple": "#1F1A12",
          "surface.deck": "#191920",
          "surface.deckPrinciple": "#262015",
          "surface.plate3d": "#141413",
          "surface.card": "#141413",
          "surface.cardRaised": "#1C1B19",
          "caption.pillFill": "#141413",
          "caption.pillStroke": null,
          "tier.principle": "#F59E0B",
          "ink.primary": "#FAF9F5",
          "ink.body": "#D4D2CA",
          "ink.muted": "#A09D96",
          "ink.faint": "#6C6A64",
          "branch.palette": "auto",
          "motion.transitionSec": "0.3",
          "material.accentMix": "0.65",
        },
        classes: NODE_CLASS_COLORS,
        status: { active: "#38BDF8", stale: "#F59E0B", falsified: "#F43F5E", folded: "#6C6A64" },
        relations: {
          causes: { widthScale: 1, dash: null, fixedHex: null },
          supports: { widthScale: 0.7, dash: null, fixedHex: null },
          depends_on: { widthScale: 0.9, dash: { period: 4.2, duty: 0.42 }, fixedHex: null },
          links: { widthScale: 1, dash: null, fixedHex: null },
          falsifies: { widthScale: 1, dash: { period: 10, duty: 0.6 }, fixedHex: "#F43F5E" },
          supersedes: { widthScale: 0.9, dash: { period: 10, duty: 0.6 }, fixedHex: "#A1A1AA" },
        },
        branches: [],
      }),
      getNodeDecorators: () => [],
      evaluateDocScope: () => ({ isActiveDoc: true, isDimmedOtherDoc: false, isSelectable: true }),
      isNodeKnownAtCurrentTime: () => true,
      isNodeVisibleInActiveBranch: () => true,
      getNodeStatusAtCurrentTime: (n) => n.status,
      createNodeDecoratorResolver: () => () => [],
      getWhatIfBranches: () => [],
    };
    const spyHandle = boardViewExt.mount(directHost, spyApi);
    (directHost.querySelector('[data-board-group="document"]') as HTMLElement).dispatchEvent(
      new (win as any).MouseEvent("click", { bubbles: true }),
    );
    const directViewport = directHost.querySelector(".ks-board-viewport") as HTMLElement;
    const directColHead = directViewport.querySelector(".ks-board-col-head") as HTMLElement;
    const directCard = directViewport.querySelector('.ks-board-card[data-node-id="f1"]') as HTMLElement;
    directColHead.dispatchEvent(new (win as any).MouseEvent("click", { bubbles: true }));
    directCard.dispatchEvent(new (win as any).MouseEvent("dblclick", { bubbles: true }));
    directViewport.dispatchEvent(new (win as any).KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    assert.deepEqual(openedDocs, ["cases/case-1.md"]);
    assert.deepEqual(openedNodes, ["f1", "f1"]);
    spyHandle.dispose();
  } finally {
    resetCanvasViewHostForTest();
    setHeadlessTestSnapshot(null);
    wb.pluginHost = prevPluginHost;
    wb.SNAP = prevSnap;
    wb.currentLang = prevLang;
    wb.canvasScope = prevScope;
    wb.hoveredNodeId = prevHovered;
    wb.pluginSpotlightSet = prevSpotlight;
    wb.showAllWhatIfBranches = prevShowAllBranches;
    wb.pendingScrubberTimestamp = prevScrubber;
    wb.selectedNodeIds.clear();
    wb.pinnedDetailNodeIds.clear();
    wb.focusedNodeId = null;
    if (origDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = origDoc;
    win.close();
  }
});

test("board separates case and principle documents with the same ID and tracks ownership-only changes", () => {
  const snap = buildSampleBoardSnapshot();
  snap.vault_files!.find(f => f.kind === "principle")!.id = "case-1";
  snap.scene!.nodes.find(n => n.tier === "principle")!.case_id = "case-1";
  const cards = buildBoardProjectIndex(snap).allCards;
  assert.equal(cards.find(c => c.cleanId === "p1")?.docRelPath, "principles/core.md");
  assert.equal(cards.find(c => c.cleanId === "f1")?.docRelPath, "cases/case-1.md");
  const step = snap.scene!.nodes.find(n => n.node_id === "#w1")!;
  step.is_branch_step = true;
  const before = computeSnapshotStructuralHash(snap);
  step.is_branch_step = false;
  assert.notEqual(computeSnapshotStructuralHash(snap), before);
});

test("board and host keep mainline and local twins separate through hover, selection, open and locate", () => {
  const win = new Window({ width: 1280, height: 720 });
  const hostEl = win.document.createElement("div") as unknown as HTMLElement;
  setElementDimensions(hostEl, 1280, 720);
  const previous = { host: wb.pluginHost, snap: wb.SNAP, hover: wb.hoveredNodeId };
  const branch = "what-if/alt";
  const snap = buildSampleBoardSnapshot();
  const { nodes, edges } = snap.scene!;
  snap.vault_files!.find(f => f.kind === "principle")!.id = "case-1";
  nodes.find(n => n.tier === "principle")!.case_id = "case-1";
  const twin = makeNode({
    node_id: "#f1", case_id: "case-1", branch_id: branch, is_branch_step: true, line_number: 9,
  });
  nodes.push(twin, makeNode({
    node_id: "#f2", case_id: "case-2", branch_id: branch, is_branch_step: false, status: "stale",
  }));
  edges.push({ source_id: "#f2", target_id: "#f1", branch_id: branch, relation: "supports", polarity: "positive" });
  const selectedBranch = buildBoardProjectIndex(snap, { branchId: branch, showAllWhatIfBranches: false });
  assert.equal(selectedBranch.allCards.filter(c => c.cleanId === "f2").length, 1);
  assert.equal(selectedBranch.allCards.find(c => c.cleanId === "f2")?.node.status, "stale");
  assert.equal(selectedBranch.causalNeighborsById.get("f1::what-if/alt")?.get("f2"), "upstream");
  assert.equal(selectedBranch.causalNeighborsById.get("f1")?.get("f2"), "downstream");
  try {
    setCanvasViewHostElementForTest(hostEl);
    setHeadlessTestSnapshot(snap as never, { showAllWhatIf: true, canvasScopeMode: "project" });
    const host = new KeystavePluginHost(createHostEnv());
    wb.pluginHost = host;
    host.registerBuiltinPlugins([createBoardViewExtensionPlugin()]);
    assert.ok(activateCanvasView("ext.board-view", { persist: false, announce: false }));
    const viewport = hostEl.querySelector<HTMLElement>(".ks-board-viewport")!;
    const main = viewport.querySelector<HTMLElement>('[data-node-id="f1"][data-branch-id="main"]')!;
    const step = viewport.querySelector<HTMLElement>('[data-node-id="f1"][data-branch-id="what-if/alt"]')!;
    const principle = viewport.querySelector<HTMLElement>('[data-node-id="p1"]')!;
    revealOnCanvas({ kind: "territory", caseId: "case-1", relPath: "principles/core.md", widenScope: false });
    assert.equal(principle.dataset.pulsed, "true");
    assert.equal(main.dataset.pulsed, "false");
    revealOnCanvas({ kind: "territory", caseId: "case-1" });
    assert.equal(main.dataset.pulsed, "true");
    assert.equal(principle.dataset.pulsed, "false");
    const mouse = (el: HTMLElement, type: string, shiftKey = false) =>
      el.dispatchEvent(new win.MouseEvent(type, { bubbles: true, shiftKey }) as unknown as MouseEvent);
    mouse(main, "mouseover");
    mouse(step, "mouseover");
    assert.equal(main.dataset.hovered, "false");
    assert.equal(step.dataset.hovered, "true");
    assert.equal(main.dataset.causalRel, "dim");
    assert.equal(step.dataset.causalRel, "self");
    assert.deepEqual(buildCanvasViewState().hoveredNode, { nodeId: "f1", branchId: branch });
    assert.equal(buildCanvasViewState().hoveredNodeId, "f1");
    mouse(main, "click");
    mouse(step, "click");
    assert.equal(main.dataset.selected, "false");
    assert.equal(step.dataset.focused, "true");
    assert.equal(wb.focusedNodeKey, "f1::what-if/alt");
    viewport.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }) as unknown as KeyboardEvent);
    assert.equal(wb.focusedNodeKey, "f1");
    mouse(step, "dblclick");
    assert.deepEqual([...wb.pinnedDetailNodeIds], ["f1::what-if/alt"]);
    mouse(main, "click", true);
    const state = buildCanvasViewState();
    assert.deepEqual(state.selectedNodeIds, ["f1"]);
    assert.deepEqual(state.selectedNodes, [
      { nodeId: "f1", branchId: branch }, { nodeId: "f1", branchId: "main" },
    ]);
    assert.match(hostEl.querySelector(".ks-board-sel-count")!.textContent!, /2/);
    const discuss = hooks.discussNodesWithAgent;
    const discussed: Array<readonly string[]> = [];
    try {
      hooks.discussNodesWithAgent = ids => discussed.push(ids);
      mouse(hostEl.querySelector<HTMLElement>('[data-board-sel-action="discuss"]')!, "click");
      assert.deepEqual(discussed, [["f1::what-if/alt", "f1"]]);
      mouse(hostEl.querySelector<HTMLElement>('[data-board-sel-action="mcp"]')!, "click");
      assert.deepEqual(JSON.parse(dialogStore.getState().mcpSelection!.text).selection, [
        { node_id: "f1", branch_id: branch, path: "what-if/alt.md" },
        { node_id: "f1", branch_id: "main", path: "cases/case-1.md" },
      ]);
      assert.equal(discussed.length, 1);
    } finally {
      dialogStore.setState({ mcpSelection: null });
      hooks.discussNodesWithAgent = discuss;
    }
    mouse(hostEl.querySelector<HTMLElement>('[data-board-sel-action="locate"]')!, "click");
    assert.equal(wb.activeCanvasViewId, "builtin");
    assert.deepEqual([...wb.selectedNodeIds], ["f1::what-if/alt", "f1"]);
    assert.deepEqual([...wb.pinnedDetailNodeIds], ["f1::what-if/alt", "f1"]);
  } finally {
    resetCanvasViewHostForTest();
    setHeadlessTestSnapshot(null);
    resetNodeDetailStore();
    wb.pluginHost = previous.host;
    wb.SNAP = previous.snap;
    wb.hoveredNodeId = previous.hover;
    win.close();
  }
});

test("ext.board-view keeps DOM bounded and responsive (<16ms per interaction) on stress-10k (120 columns / 10,000 nodes)", () => {
  const win = new Window({ width: 1280, height: 720 });
  const doc = win.document as unknown as Document;
  const hostEl = doc.createElement("div") as unknown as HTMLElement;
  setElementDimensions(hostEl, 1280, 720);

  const prevPluginHost = wb.pluginHost;
  const prevSnap = wb.SNAP;
  const prevScope = wb.canvasScope;
  const prevHovered = wb.hoveredNodeId;
  const prevSpotlight = wb.pluginSpotlightSet;

  try {
    setCanvasViewHostElementForTest(hostEl);
    setHeadlessTestSnapshot(buildStress10kSnapshot() as any);
    wb.canvasScope = "project";

    const host = new KeystavePluginHost(createHostEnv());
    wb.pluginHost = host;
    host.registerBuiltinPlugins([createBoardViewExtensionPlugin()]);

    assert.equal(activateCanvasView("ext.board-view", { persist: false, announce: false }), true);
    const viewport = hostEl.querySelector(".ks-board-viewport") as HTMLElement;
    setElementDimensions(viewport, 1280, 720);
    (hostEl.querySelector('[data-board-group="document"]') as HTMLElement).dispatchEvent(
      new (win as any).MouseEvent("click", { bubbles: true }),
    );

    // Trigger resize so viewport dimensions match 1280x720 window
    hostEl.dispatchEvent(new (win as any).Event("resize"));
    const mountedCols = viewport.querySelectorAll(".ks-board-col");
    const mountedCards = viewport.querySelectorAll(".ks-board-card");
    assert.ok(mountedCols.length <= 12, `expected <=12 mounted columns, got ${mountedCols.length}`);
    assert.ok(mountedCards.length <= 160, `expected <=160 mounted cards, got ${mountedCards.length}`);

    // Scroll column 0 vertically, scroll far right so col 0 unmounts, then scroll back -> scrollTop preserved
    const col0Scroll = mountedCols[0].querySelector(".ks-board-col-scroll") as HTMLElement;
    setElementDimensions(col0Scroll, 284, 620);
    col0Scroll.scrollTop = 1400;
    col0Scroll.dispatchEvent(new (win as any).Event("scroll"));

    // Warm up JIT + happy-dom recycling path, then benchmark distant jumps (best of 5, ending at col 60)
    viewport.scrollLeft = BOARD_PAD_X + BOARD_COL_STRIDE * 30;
    viewport.dispatchEvent(new (win as any).Event("scroll"));
    let hScrollMs = Number.POSITIVE_INFINITY;
    for (const targetCol of [45, 75, 25, 90, 60]) {
      const t0 = performance.now();
      viewport.scrollLeft = BOARD_PAD_X + BOARD_COL_STRIDE * targetCol;
      viewport.dispatchEvent(new (win as any).Event("scroll"));
      hScrollMs = Math.min(hScrollMs, performance.now() - t0);
    }
    assert.ok(hScrollMs < 16, `horizontal scroll took ${hScrollMs.toFixed(2)}ms (>= 16ms)`);

    const midCols = viewport.querySelectorAll(".ks-board-col");
    assert.ok(midCols.length <= 12);
    assert.ok(
      Array.from(midCols).every((c) => (c as HTMLElement).dataset.caseId !== "doc-0"),
      "col doc-0 unmounts once scrolled far off-screen",
    );

    let selMs = Number.POSITIVE_INFINITY;
    for (const targetId of ["n-59", "n-61", "n-58", "n-62", "n-60"]) {
      const t1 = performance.now();
      syncCanvasSelectionState({
        selectedNodeIds: [targetId],
        pinnedDetailNodeIds: [],
        focusedNodeId: targetId,
      });
      selMs = Math.min(selMs, performance.now() - t1);
    }
    assert.ok(selMs < 16, `selection sync took ${selMs.toFixed(2)}ms (>= 16ms)`);

    viewport.scrollLeft = 0;
    viewport.dispatchEvent(new (win as any).Event("scroll"));
    const restoredCol0Scroll = viewport.querySelector('.ks-board-col[data-case-id="doc-0"] .ks-board-col-scroll') as HTMLElement;
    assert.equal(restoredCol0Scroll.scrollTop, 1400, "per-column scrollTop is preserved across unmounts");

    // Structural index must NOT rebuild across scroll, select, hover, scope, spotlight, or theme changes
    wb.hoveredNodeId = "n-0";
    notifyCanvasViewHostChange();
    wb.canvasScope = "file";
    notifyCanvasViewHostChange();
    wb.pluginSpotlightSet = new Set(["n-0"]);
    notifyCanvasViewHostChange();
    wb.SNAP!.active_theme_id = "sky";
    notifyCanvasViewHostChange();
    assert.equal(
      viewport.getAttribute("data-structural-builds"),
      "1",
      "structural index builds only once across non-graph changes",
    );
  } finally {
    resetCanvasViewHostForTest();
    setHeadlessTestSnapshot(null);
    wb.pluginHost = prevPluginHost;
    wb.SNAP = prevSnap;
    wb.canvasScope = prevScope;
    wb.hoveredNodeId = prevHovered;
    wb.pluginSpotlightSet = prevSpotlight;
    wb.selectedNodeIds.clear();
    wb.pinnedDetailNodeIds.clear();
    wb.focusedNodeId = null;
    win.close();
  }
});

test("ext.board-view keeps zero innerHTML calls and respects Editorial Obsidian CSS rules", () => {
  const pluginSrc = readFileSync(new URL("./boardViewPlugin.ts", import.meta.url), "utf8");
  const modelSrc = readFileSync(new URL("./boardViewModel.ts", import.meta.url), "utf8");
  assert.equal(
    pluginSrc.includes("innerHTML") || modelSrc.includes("innerHTML"),
    false,
    "boardViewPlugin.ts & boardViewModel.ts must construct all DOM safely without innerHTML",
  );

  const boardCss = readFileSync(new URL("../styles/board-view.css", import.meta.url), "utf8");
  assert.equal(/\bborder-left\b/.test(boardCss), false, "no left-border highlights in board-view.css");
  assert.equal(/\b999px\b/.test(boardCss), false, "no 999px stadium pills in board-view.css");
  assert.match(boardCss, /\.ks-board-card\s*\{[^}]*border-radius:\s*6px;/, "cards use 6px radius matching DESIGN.md");
});

test("ext.board-view file scope blocks unselectable cards and lets modifier shortcuts pass through", () => {
  const win = new Window({ width: 1280, height: 720 });
  const doc = win.document as unknown as Document;
  const hostEl = doc.createElement("div") as unknown as HTMLElement;
  setElementDimensions(hostEl, 1280, 720);

  const ext = createBoardViewExtensionPlugin();
  let capturedView: any = null;
  ext.activate({
    registerCanvasView(viewExt: any) {
      capturedView = viewExt;
      return { dispose() {} };
    },
  } as any);

  const openedDocs: string[] = [];
  const openedNodes: string[] = [];
  let selectedSpy: string[] = ["f1"];
  let hoveredSpy: string | null = null;
  let listener: ((ev: any) => void) | null = null;
  const sampleSnap = buildSampleBoardSnapshot();

  const api: CanvasViewApi = {
    vault: {} as any,
    getSnapshot: () => sampleSnap,
    getState: () => ({
      projectId: "proj-board",
      branchId: "main",
      showAllWhatIfBranches: false,
      scrubberTimestamp: null,
      highlightedEntity: null,
      scope: "file",
      activeFilePath: "cases/case-1.md",
      selectedNodeIds: selectedSpy,
      focusedNodeId: selectedSpy[0] ?? null,
      hoveredNodeId: hoveredSpy,
      spotlight: null,
      lang: "en",
    }),
    onChange: (cb) => {
      listener = cb;
      return {
        dispose() {
          listener = null;
        },
      };
    },
    select(ids) {
      selectedSpy = [...ids];
      listener?.({ state: api.getState(), graphChanged: false, themeChanged: false });
    },
    hover(id) {
      hoveredSpy = id;
      listener?.({ state: api.getState(), graphChanged: false, themeChanged: false });
    },
    openNode: async (nodeId) => {
      openedNodes.push(nodeId);
    },
    openDocument: async (relPath) => {
      openedDocs.push(relPath);
    },
    getTokens: () => ({
      themeId: "cosmos",
      theme: {
        "canvas.ground": "#0D0D11",
        "canvas.grid": "#1B1B22",
        "accent.primary": "#38BDF8",
        "accent.core": "#BAE6FD",
        "surface.wall": "#141418",
        "surface.wallPrinciple": "#1F1A12",
        "surface.deck": "#191920",
        "surface.deckPrinciple": "#262015",
        "surface.plate3d": "#141413",
        "surface.card": "#141413",
        "surface.cardRaised": "#1C1B19",
        "caption.pillFill": "#141413",
        "caption.pillStroke": null,
        "tier.principle": "#F59E0B",
        "ink.primary": "#FAF9F5",
        "ink.body": "#D4D2CA",
        "ink.muted": "#A09D96",
        "ink.faint": "#6C6A64",
        "branch.palette": "auto",
        "motion.transitionSec": "0.3",
        "material.accentMix": "0.65",
      },
      classes: NODE_CLASS_COLORS,
      status: { active: "#38BDF8", stale: "#F59E0B", falsified: "#F43F5E", folded: "#6C6A64" },
      relations: {
        causes: { widthScale: 1, dash: null, fixedHex: null },
        supports: { widthScale: 0.7, dash: null, fixedHex: null },
        depends_on: { widthScale: 0.9, dash: { period: 4.2, duty: 0.42 }, fixedHex: null },
        links: { widthScale: 1, dash: null, fixedHex: null },
        falsifies: { widthScale: 1, dash: { period: 10, duty: 0.6 }, fixedHex: "#F43F5E" },
        supersedes: { widthScale: 0.9, dash: { period: 10, duty: 0.6 }, fixedHex: "#A1A1AA" },
      },
      branches: [],
    }),
    getNodeDecorators: () => [],
    evaluateDocScope: (caseId) => ({
      isActiveDoc: caseId === "case-1",
      isDimmedOtherDoc: caseId !== "case-1",
      isSelectable: caseId === "case-1",
    }),
    isNodeKnownAtCurrentTime: () => true,
    isNodeVisibleInActiveBranch: () => true,
    getNodeStatusAtCurrentTime: (n) => n.status,
    createNodeDecoratorResolver: () => () => [],
    getWhatIfBranches: () => [],
  };

  const handle = capturedView.mount(hostEl, api);
  try {
    (hostEl.querySelector('[data-board-group="document"]') as HTMLElement).dispatchEvent(
      new (win as any).MouseEvent("click", { bubbles: true }),
    );
    const viewport = hostEl.querySelector(".ks-board-viewport") as HTMLElement;
    const case1Col = viewport.querySelector('.ks-board-col[data-case-id="case-1"]') as HTMLElement;
    const case2Col = viewport.querySelector('.ks-board-col[data-case-id="case-2"]') as HTMLElement | null;
    assert.ok(case1Col, "active document column renders in file scope");
    assert.equal(case1Col.getAttribute("data-selectable"), "true");
    assert.equal(case2Col, null, "non-active document columns are filtered out of Kanban in file scope");
    assert.equal(
      hostEl.querySelector('[data-board-filter="all"] .ks-board-filter-count')?.textContent,
      "4",
      "file-scope quick-filter counts only case-1's 4 cards (excluding case-2 and principles)",
    );

    const case1Head = case1Col.querySelector(".ks-board-col-head") as HTMLElement;
    case1Head.dispatchEvent(new (win as any).MouseEvent("click", { bubbles: true }));
    assert.deepEqual(openedDocs, ["cases/case-1.md"], "active column header remains clickable in file scope");

    // ArrowRight stays on case-1 since no other columns are shown in file scope
    viewport.dispatchEvent(new (win as any).KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    assert.deepEqual(selectedSpy, ["f1"]);

    // Modifier-held shortcuts pass through without defaultPrevented or changing selection/opening nodes
    const altLeft = new (win as any).KeyboardEvent("keydown", {
      key: "ArrowLeft",
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    viewport.dispatchEvent(altLeft);
    assert.equal(altLeft.defaultPrevented, false);

    const metaEnter = new (win as any).KeyboardEvent("keydown", {
      key: "Enter",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    viewport.dispatchEvent(metaEnter);
    assert.equal(metaEnter.defaultPrevented, false);
    assert.deepEqual(selectedSpy, ["f1"]);
    assert.deepEqual(openedNodes, []);
  } finally {
    handle.dispose();
    win.close();
  }
});

test("ext.board-view matches @entity boundaries strictly, pulses branch-specific reveals, and refreshes status colors", () => {
  // 1. Entity extraction avoids false substring hits on short known names like `Al`
  const entitySnap: WorkbenchSnapshot = {
    active_project_id: "proj-entity",
    active_branch_id: "main",
    show_what_if_overlay: true,
    vault_files: [{ id: "case-1", rel_path: "cases/case-1.md", title: "Case 1", kind: "case" }],
    entity_names: ["Al", "Alice"],
    scene: {
      nodes: [
        makeNode({
          node_id: "#m1",
          case_id: "case-1",
          line_number: 5,
          content: "Algorithm mentions Al without prefix and @Alice",
        }),
        makeNode({
          node_id: "#m2",
          case_id: "case-1",
          line_number: 8,
          status: "stale",
          content: "Compare @Al, with mainline",
        }),
        makeNode({
          node_id: "#m2",
          case_id: "case-1",
          branch_id: "what-if/alt",
          is_branch_step: true,
          line_number: 12,
          status: "stale",
          content: "Branch variant for @Al.",
        }),
        makeNode({
          node_id: "#m3",
          case_id: "case-1",
          line_number: 15,
          content: "Contact user@Al.com for details",
        }),
      ],
      edges: [],
    },
  };
  const indexed = buildBoardProjectIndex(entitySnap);
  assert.deepEqual(indexed.docs[0].cards[0].entities, ["Alice"], "plain 'Algorithm'/'Al' must not match entity 'Al'");
  assert.deepEqual(indexed.docs[0].cards[1].entities, ["Al"]);
  assert.deepEqual(indexed.docs[0].cards[2].entities, ["Al"]);
  assert.deepEqual(indexed.docs[0].cards[3].entities, [], "email address must not match '@Al' entity");

  // 2. Branch-specific reveal pulses only target branch card, and status badge updates color on theme change
  const win = new Window({ width: 1280, height: 720 });
  const doc = win.document as unknown as Document;
  const hostEl = doc.createElement("div") as unknown as HTMLElement;
  setElementDimensions(hostEl, 1280, 720);

  const ext = createBoardViewExtensionPlugin();
  let capturedView: any = null;
  ext.activate({
    registerCanvasView(viewExt: any) {
      capturedView = viewExt;
      return { dispose() {} };
    },
  } as any);

  let staleHex = "#F59E0B";
  const changeListeners = new Set<(ev: any) => void>();
  const api: CanvasViewApi = {
    vault: {} as any,
    getSnapshot: () => entitySnap,
    getState: () => ({
      projectId: "proj-entity",
      branchId: "main",
      showAllWhatIfBranches: true,
      scrubberTimestamp: null,
      highlightedEntity: null,
      scope: "project",
      activeFilePath: "cases/case-1.md",
      selectedNodeIds: [],
      focusedNodeId: null,
      hoveredNodeId: null,
      spotlight: null,
      lang: "en",
    }),
    onChange: (cb) => {
      changeListeners.add(cb);
      return {
        dispose() {
          changeListeners.delete(cb);
        },
      };
    },
    select() {},
    hover() {},
    openNode: async () => {},
    openDocument: async () => {},
    getTokens: () => ({
      themeId: "cosmos",
      theme: {
        "canvas.ground": "#0D0D11",
        "canvas.grid": "#1B1B22",
        "accent.primary": "#38BDF8",
        "accent.core": "#BAE6FD",
        "surface.wall": "#141418",
        "surface.wallPrinciple": "#1F1A12",
        "surface.deck": "#191920",
        "surface.deckPrinciple": "#262015",
        "surface.plate3d": "#141413",
        "surface.card": "#141413",
        "surface.cardRaised": "#1C1B19",
        "caption.pillFill": "#141413",
        "caption.pillStroke": null,
        "tier.principle": "#F59E0B",
        "ink.primary": "#FAF9F5",
        "ink.body": "#D4D2CA",
        "ink.muted": "#A09D96",
        "ink.faint": "#6C6A64",
        "branch.palette": "auto",
        "motion.transitionSec": "0.3",
        "material.accentMix": "0.65",
      },
      classes: NODE_CLASS_COLORS,
      status: { active: "#38BDF8", stale: staleHex, falsified: "#F43F5E", folded: "#6C6A64" },
      relations: {
        causes: { widthScale: 1, dash: null, fixedHex: null },
        supports: { widthScale: 0.7, dash: null, fixedHex: null },
        depends_on: { widthScale: 0.9, dash: { period: 4.2, duty: 0.42 }, fixedHex: null },
        links: { widthScale: 1, dash: null, fixedHex: null },
        falsifies: { widthScale: 1, dash: { period: 10, duty: 0.6 }, fixedHex: "#F43F5E" },
        supersedes: { widthScale: 0.9, dash: { period: 10, duty: 0.6 }, fixedHex: "#A1A1AA" },
      },
      branches: [],
    }),
    getNodeDecorators: () => [],
    evaluateDocScope: () => ({ isActiveDoc: true, isDimmedOtherDoc: false, isSelectable: true }),
    isNodeKnownAtCurrentTime: () => true,
    isNodeVisibleInActiveBranch: () => true,
    getNodeStatusAtCurrentTime: (n) => n.status,
    createNodeDecoratorResolver: () => () => [],
    getWhatIfBranches: () => [],
  };

  const handle = capturedView.mount(hostEl, api);
  try {
    handle.reveal({ kind: "node", nodeId: "m2", branchId: "what-if/alt" });
    const mainM2 = hostEl.querySelector('.ks-board-card[data-node-id="m2"][data-branch-id="main"]') as HTMLElement;
    const branchM2 = hostEl.querySelector('.ks-board-card[data-node-id="m2"][data-branch-id="what-if/alt"]') as HTMLElement;
    assert.equal(mainM2.getAttribute("data-pulsed"), "false");
    assert.equal(branchM2.getAttribute("data-pulsed"), "true");

    const badgeBefore = mainM2.querySelector(".ks-board-badge:not([hidden])") as HTMLElement;
    assert.ok(badgeBefore, "stale card renders visible status badge");
    assert.ok(badgeBefore.classList.contains("ks-status-chip"));
    assert.equal(badgeBefore.style.getPropertyValue("--status-chip-accent"), staleHex);

    staleHex = "#22D3EE";
    for (const cb of changeListeners) {
      cb({ state: api.getState(), graphChanged: false, themeChanged: true });
    }
    assert.equal(badgeBefore.style.getPropertyValue("--status-chip-accent"), staleHex, "the label follows the canvas theme");
    assert.equal(badgeBefore.style.color, "");
    assert.equal(badgeBefore.style.borderColor, "");
  } finally {
    handle.dispose();
    win.close();
  }
});

test("ext.board-view renders built-in entity avatar thumbnails on chips and refreshes live on avatar change", () => {
  const win = new Window({ width: 1280, height: 720 });
  const doc = win.document as unknown as Document;
  const hostEl = doc.createElement("div") as unknown as HTMLElement;
  Object.defineProperty(hostEl, "clientWidth", { value: 1280, configurable: true });
  Object.defineProperty(hostEl, "clientHeight", { value: 720, configurable: true });

  const prevPluginHost = wb.pluginHost;
  const prevSnap = wb.SNAP;
  resetEntityAvatarStoreForTest();
  resetCanvasViewHostForTest();

  try {
    const snap = buildSampleBoardSnapshot();
    setHeadlessTestSnapshot(snap as any);
    wb.SNAP = snap as any;
    setCanvasViewHostElementForTest(hostEl);

    const host = new KeystavePluginHost(createHostEnv());
    wb.pluginHost = host;
    host.registerPlugin(createBoardViewExtensionPlugin());
    syncCanvasViewsWithHost();

    assert.equal(activateCanvasView("ext.board-view"), true);
    const f1Card = hostEl.querySelector('.ks-board-card[data-node-id="f1"]') as HTMLElement;
    assert.ok(f1Card, "f1 card renders in board view");
    const chip = f1Card.querySelector(".ks-board-chip") as HTMLElement;
    assert.ok(chip, "f1 card renders @Alice chip");
    assert.equal(chip.textContent, "@Alice", "chip textContent remains clean @Alice");

    const avatarImg = chip.querySelector<HTMLImageElement>(".ks-board-chip-avatar-img");
    assert.ok(avatarImg, "chip embeds entity avatar img");
    const initialSrc = avatarImg.getAttribute("src") ?? "";
    assert.match(initialSrc, /^data:image\/svg\+xml;charset=utf-8,/);

    setEntityAvatarSelection("proj-board", "Alice", {
      styleId: "voxel-bot",
      presetSeed: "ks-preset-05",
    });
    notifyCanvasViewHostChange({ skipGraphHash: true });

    const updatedSrc = avatarImg.getAttribute("src") ?? "";
    assert.match(updatedSrc, /^data:image\/svg\+xml;charset=utf-8,/);
    assert.notEqual(updatedSrc, initialSrc, "board chip avatar refreshes immediately when entityAvatarStore changes");
    const viewport = hostEl.querySelector(".ks-board-viewport") as HTMLElement;
    assert.equal(
      viewport.getAttribute("data-structural-builds"),
      "1",
      "avatar refresh does not rebuild structural board index",
    );
  } finally {
    resetEntityAvatarStoreForTest();
    resetCanvasViewHostForTest();
    setHeadlessTestSnapshot(null);
    wb.pluginHost = prevPluginHost;
    wb.SNAP = prevSnap;
    win.close();
  }
});

test("ext.board-view supports triage/maturity lanes, filters, search, sort, density, causal spotlight, interactive pills, DnD, and empty states", async () => {
  const win = new Window({ width: 1440, height: 760 });
  const doc = win.document as unknown as Document;
  const hostEl = doc.createElement("div") as unknown as HTMLElement;
  setElementDimensions(hostEl, 1440, 760);

  const ext = createBoardViewExtensionPlugin();
  let capturedView: any = null;
  ext.activate({
    registerCanvasView(viewExt: any) {
      capturedView = viewExt;
      return { dispose() {} };
    },
  } as any);

  const sampleSnap = buildSampleBoardSnapshot();
  // Add a negative edge and extra columns to exercise causal falsifies badge & jump rail
  sampleSnap.scene!.edges.push({
    source_id: "#f1",
    target_id: "#n1",
    branch_id: "main",
    polarity: "negative",
    relation: "falsifies",
  });
  let selectedSpy: string[] = [];
  let hoveredSpy: string | null = null;
  let listener: ((ev: any) => void) | null = null;
  const entityToggles: string[] = [];
  const sourceOpens: Array<{ src: string; nodeId?: string }> = [];
  const inspectorOpens: any[] = [];
  const revalidates: any[] = [];
  const fieldUpdates: any[] = [];
  const discussedGroups: Array<readonly string[]> = [];
  const locatedGroups: Array<readonly string[]> = [];
  let lang: "zh" | "en" = "zh";
  let visibilityChecks = 0;

  const api: CanvasViewApi = {
    vault: {} as any,
    getSnapshot: () => sampleSnap,
    getState: () => ({
      projectId: "proj-ux",
      branchId: "main",
      showAllWhatIfBranches: false,
      scrubberTimestamp: null,
      highlightedEntity: null,
      scope: "project",
      activeFilePath: "cases/case-1.md",
      selectedNodeIds: selectedSpy,
      focusedNodeId: selectedSpy[selectedSpy.length - 1] ?? null,
      hoveredNodeId: hoveredSpy,
      spotlight: null,
      lang,
    }),
    onChange: (cb) => {
      listener = cb;
      return {
        dispose() {
          listener = null;
        },
      };
    },
    select(ids) {
      selectedSpy = [...ids];
      listener?.({ state: api.getState(), graphChanged: false, themeChanged: false });
    },
    hover(id) {
      hoveredSpy = id;
      listener?.({ state: api.getState(), graphChanged: false, themeChanged: false });
    },
    openNode: async () => {},
    openDocument: async () => {},
    getTokens: () => ({
      themeId: "cosmos",
      theme: {
        "canvas.ground": "#0D0D11",
        "canvas.grid": "#1B1B22",
        "accent.primary": "#38BDF8",
        "accent.core": "#BAE6FD",
        "surface.wall": "#141418",
        "surface.wallPrinciple": "#1F1A12",
        "surface.deck": "#191920",
        "surface.deckPrinciple": "#262015",
        "surface.plate3d": "#141413",
        "surface.card": "#141413",
        "surface.cardRaised": "#1C1B19",
        "caption.pillFill": "#141413",
        "caption.pillStroke": null,
        "tier.principle": "#F59E0B",
        "ink.primary": "#FAF9F5",
        "ink.body": "#D4D2CA",
        "ink.muted": "#A09D96",
        "ink.faint": "#6C6A64",
        "branch.palette": "auto",
        "motion.transitionSec": "0.3",
        "material.accentMix": "0.65",
      },
      classes: NODE_CLASS_COLORS,
      status: { active: "#38BDF8", stale: "#F59E0B", falsified: "#F43F5E", folded: "#6C6A64" },
      relations: {
        causes: { widthScale: 1, dash: null, fixedHex: null },
        supports: { widthScale: 0.7, dash: null, fixedHex: null },
        depends_on: { widthScale: 0.9, dash: { period: 4.2, duty: 0.42 }, fixedHex: null },
        links: { widthScale: 1, dash: null, fixedHex: null },
        falsifies: { widthScale: 1, dash: { period: 10, duty: 0.6 }, fixedHex: "#F43F5E" },
        supersedes: { widthScale: 0.9, dash: { period: 10, duty: 0.6 }, fixedHex: "#A1A1AA" },
      },
      branches: [],
    }),
    getNodeDecorators: () => [],
    evaluateDocScope: () => ({ isActiveDoc: true, isDimmedOtherDoc: false, isSelectable: true }),
    isNodeKnownAtCurrentTime: () => {
      visibilityChecks++;
      return true;
    },
    isNodeVisibleInActiveBranch: () => true,
    getNodeStatusAtCurrentTime: (n) => n.status,
    createNodeDecoratorResolver: () => () => [],
    getWhatIfBranches: () => [],
    toggleEntityFilter: (ent) => entityToggles.push(ent),
    openSourceCitation: async (src, nodeId) => {
      sourceOpens.push({ src, nodeId });
    },
    openNodeInspector: (opts) => inspectorOpens.push(opts),
    revalidateStaleNode: (params) => revalidates.push(params),
    updateNodeField: async (params) => {
      fieldUpdates.push(params);
      return true;
    },
    discussNodesWithAgent: (ids) => discussedGroups.push(ids),
    locateOnSpatialCanvas: (ids) => locatedGroups.push(ids),
  };

  const handle = capturedView.mount(hostEl, api);
  try {
    const rootEl = hostEl.querySelector(".ks-board-root") as HTMLElement;
    const viewport = hostEl.querySelector(".ks-board-viewport") as HTMLElement;
    const trackEl = hostEl.querySelector(".ks-board-track") as HTMLElement;
    assert.ok(hostEl.querySelector(".ks-board-seg-slider"));
    assert.ok(hostEl.querySelector(".ks-board-filter-slider"));

    // 1. Causal spotlight on hovering #n1 marks #f1 (falsifies), #d1 (downstream), and dims #f2
    const checksAfterMount = visibilityChecks;
    assert.ok(checksAfterMount > 0);
    const n1Card = viewport.querySelector('.ks-board-card[data-node-id="n1"]') as HTMLElement;
    n1Card.dispatchEvent(new (win as any).MouseEvent("mouseover", { bubbles: true }));
    assert.equal(n1Card.getAttribute("data-causal-rel"), "self");
    const d1Card = viewport.querySelector('.ks-board-card[data-node-id="d1"]') as HTMLElement;
    assert.equal(d1Card.getAttribute("data-causal-rel"), "downstream");
    const f1Card = viewport.querySelector('.ks-board-card[data-node-id="f1"]') as HTMLElement;
    assert.equal(f1Card.getAttribute("data-causal-rel"), "falsifies");
    const f2Card = viewport.querySelector('.ks-board-card[data-node-id="f2"]') as HTMLElement;
    assert.equal(f2Card.getAttribute("data-causal-rel"), "dim");
    assert.equal(viewport.getAttribute("data-structural-builds"), "1", "causal spotlight never rebuilds index");
    assert.equal(visibilityChecks, checksAfterMount, "hover reuses the projected columns");

    // 2. Interactive sub-elements: @entity chip, @SRC button, hover revalidate, + create
    const aliceChip = f1Card.querySelector(".ks-board-chip") as HTMLElement;
    aliceChip.dispatchEvent(new (win as any).MouseEvent("click", { bubbles: true }));
    assert.deepEqual(entityToggles, ["Alice"]);

    const srcBtn = d1Card.querySelector(".ks-board-src") as HTMLElement;
    srcBtn.dispatchEvent(new (win as any).MouseEvent("click", { bubbles: true }));
    assert.equal(sourceOpens.length, 1);
    assert.equal(sourceOpens[0]!.nodeId, "d1");

    const revalidateBtn = d1Card.querySelector('[data-card-action="revalidate"]') as HTMLElement;
    assert.equal(revalidateBtn.hidden, false);
    revalidateBtn.dispatchEvent(new (win as any).MouseEvent("click", { bubbles: true }));
    assert.equal(revalidates.length, 1);
    assert.equal(revalidates[0].nodeId, "d1");

    const decisionCol = viewport.querySelector('.ks-board-col[data-col-id="decision"]') as HTMLElement;
    const addBtn = decisionCol.querySelector("[data-col-add='true']") as HTMLElement;
    addBtn.dispatchEvent(new (win as any).MouseEvent("click", { bubbles: true }));
    assert.equal(inspectorOpens.length, 1);
    assert.equal(inspectorOpens[0].defaultKind, "抉择");

    // 3. Show the next gesture after one click, then keep all selection actions available.
    const selBar = hostEl.querySelector(".ks-board-selection-bar") as HTMLElement;
    f1Card.dispatchEvent(new (win as any).MouseEvent("click", { bubbles: true }));
    assert.equal(selBar.hidden, false);
    assert.match(selBar.textContent!, /已选 1 项.*Shift 点击多选.*带入助理讨论.*取消选择.*Esc/);
    const deselect = selBar.querySelector<HTMLElement>('[data-board-sel-action="clear"]')!;
    assert.equal(deselect.title, "取消选择，保留对话中已固定的引用");
    d1Card.dispatchEvent(new (win as any).MouseEvent("click", { bubbles: true, shiftKey: true }));
    assert.equal(visibilityChecks, checksAfterMount, "selection reuses the projected columns");
    assert.match(selBar.textContent!, /已选 2 项.*Shift 点击增减/);
    (selBar.querySelector('[data-board-sel-action="discuss"]') as HTMLElement).dispatchEvent(
      new (win as any).MouseEvent("click", { bubbles: true }),
    );
    assert.deepEqual(discussedGroups, [["f1", "d1"]]);
    (selBar.querySelector('[data-board-sel-action="locate"]') as HTMLElement).dispatchEvent(
      new (win as any).MouseEvent("click", { bubbles: true }),
    );
    assert.deepEqual(locatedGroups, [["f1", "d1"]]);
    lang = "en";
    handle.resize({ width: 560, height: 760, dpr: 1 });
    assert.equal(selBar.dataset.compact, "true");
    assert.match(deselect.textContent!, /Deselect all.*Esc/);
    handle.resize({ width: 400, height: 760, dpr: 1 });
    assert.equal(selBar.dataset.tight, "true");
    lang = "zh";
    handle.resize({ width: 280, height: 760, dpr: 1 });
    assert.equal(selBar.dataset.tight, "true");
    deselect.click();
    assert.deepEqual(selectedSpy, []);
    assert.equal(selBar.hidden, true);
    handle.resize({ width: 1440, height: 760, dpr: 1 });

    // 4. Triage mode + Stale quick filter + Live search + Empty state reset
    (hostEl.querySelector('[data-board-group="triage"]') as HTMLElement).dispatchEvent(
      new (win as any).MouseEvent("click", { bubbles: true }),
    );
    assert.equal(trackEl.getAttribute("data-tab-transition"), "from-right");
    assert.equal(
      (viewport.querySelector('.ks-board-card[data-node-id="f1"] .ks-board-drag-grip') as HTMLElement).hidden,
      true,
      "Cards in non-DnD triage view should hide the drag grip",
    );
    const triageColIds = Array.from(viewport.querySelectorAll<HTMLElement>(".ks-board-col")).map(
      (c) => c.getAttribute("data-col-id"),
    );
    assert.deepEqual(triageColIds, [
      "triage:stale",
      "triage:risk",
      "triage:healthy",
      "triage:falsified",
    ]);
    assert.ok(
      viewport.querySelector('.ks-board-col[data-col-id="triage:risk"] [data-node-id="w1"]'),
      "Active ungrounded claim #w1 should triage into Ungrounded & Risk",
    );

    (hostEl.querySelector('[data-board-filter="stale"]') as HTMLElement).dispatchEvent(
      new (win as any).MouseEvent("click", { bubbles: true }),
    );
    assert.equal(trackEl.getAttribute("data-tab-transition"), "fade");
    assert.equal(viewport.querySelectorAll(".ks-board-card").length, 1);

    const searchInput = hostEl.querySelector(".ks-board-search-input") as HTMLInputElement;
    assert.equal(handle.canAutoReveal(), false, "MCP should preserve the quick filter");
    searchInput.value = "nomatch-xyz";
    searchInput.dispatchEvent(new (win as any).Event("input", { bubbles: true }));
    const emptyBox = hostEl.querySelector(".ks-board-empty") as HTMLElement;
    assert.equal(emptyBox.hidden, false);
    (emptyBox.querySelector('[data-board-empty-action="reset-filters"]') as HTMLElement).dispatchEvent(
      new (win as any).MouseEvent("click", { bubbles: true }),
    );
    assert.equal(emptyBox.hidden, true);

    assert.equal(handle.canAutoReveal(), true, "external guidance can resume once filters clear");
    searchInput.value = "nomatch-xyz";
    searchInput.dispatchEvent(new (win as any).Event("input", { bubbles: true }));
    assert.equal(handle.canAutoReveal(), false, "do not discard a board search on an external write");
    searchInput.value = "";
    searchInput.dispatchEvent(new (win as any).Event("input", { bubbles: true }));

    // 5. Maturity lanes & safe pointer-based drag-and-drop (no native draggable="true" to avoid WKWebView interception)
    (hostEl.querySelector('[data-board-group="maturity"]') as HTMLElement).dispatchEvent(
      new (win as any).MouseEvent("click", { bubbles: true }),
    );
    assert.equal(trackEl.getAttribute("data-tab-transition"), "from-right");
    const workingCard = viewport.querySelector('.ks-board-card[data-node-id="f1"]') as HTMLElement;
    const staleCardInMaturity = viewport.querySelector('.ks-board-card[data-node-id="d1"]') as HTMLElement;
    assert.equal(workingCard.getAttribute("data-draggable"), "true");
    assert.equal(workingCard.draggable, false);
    assert.equal(staleCardInMaturity.getAttribute("data-draggable"), "false");
    assert.equal((workingCard.querySelector(".ks-board-drag-grip") as HTMLElement).hidden, false);
    assert.equal((staleCardInMaturity.querySelector(".ks-board-drag-grip") as HTMLElement).hidden, true);

    const workingCol = viewport.querySelector('.ks-board-col[data-col-id="maturity:working"]') as HTMLElement;
    const settledCol = viewport.querySelector('.ks-board-col[data-col-id="maturity:settled"]') as HTMLElement;
    const falsifiedCol = viewport.querySelector('.ks-board-col[data-col-id="maturity:falsified"]') as HTMLElement;
    const dragGuideEl = hostEl.querySelector(".ks-board-drag-guide") as HTMLElement;
    assert.equal(dragGuideEl.hidden, true);

    // Sub-threshold pointer press/release does not start drag
    workingCard.dispatchEvent(
      new (win as any).MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }),
    );
    workingCard.dispatchEvent(
      new (win as any).MouseEvent("pointermove", { bubbles: true, clientX: 102, clientY: 102 }),
    );
    assert.equal(dragGuideEl.hidden, true);
    workingCard.dispatchEvent(
      new (win as any).MouseEvent("pointerup", { bubbles: true, button: 0, clientX: 102, clientY: 102 }),
    );
    assert.equal(fieldUpdates.length, 0);

    // Reusing the same card IDs after a project relocation cannot redirect the drop.
    const oldRoot = sampleSnap.active_project_root;
    workingCard.dispatchEvent(
      new (win as any).MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }),
    );
    workingCard.dispatchEvent(
      new (win as any).MouseEvent("pointermove", { bubbles: true, clientX: 160, clientY: 112 }),
    );
    sampleSnap.active_project_root = "/relocated";
    settledCol.dispatchEvent(
      new (win as any).MouseEvent("pointerup", { bubbles: true, button: 0, clientX: 400, clientY: 112 }),
    );
    sampleSnap.active_project_root = oldRoot;
    assert.equal(fieldUpdates.length, 0);
    assert.equal(dragGuideEl.hidden, true);

    // Full pointer drag >= 6px threshold shows ghost, banners, and guide; dropping onto eligible column updates node
    workingCard.dispatchEvent(
      new (win as any).MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }),
    );
    workingCard.dispatchEvent(
      new (win as any).MouseEvent("pointermove", { bubbles: true, clientX: 160, clientY: 112 }),
    );
    assert.equal(rootEl.getAttribute("data-board-dragging"), "true");
    assert.ok(hostEl.querySelector(".ks-board-drag-ghost"));
    assert.equal(dragGuideEl.hidden, false);
    assert.equal(workingCol.getAttribute("data-drop-state"), "source");
    assert.equal(settledCol.getAttribute("data-drop-state"), "eligible");
    assert.equal((settledCol.querySelector(".ks-board-col-drop-banner") as HTMLElement).hidden, false);
    assert.equal(falsifiedCol.getAttribute("data-drop-state"), "disabled");

    falsifiedCol.dispatchEvent(
      new (win as any).MouseEvent("pointermove", { bubbles: true, clientX: 280, clientY: 112 }),
    );
    assert.equal(dragGuideEl.getAttribute("data-guide-tone"), "blocked");
    assert.ok(dragGuideEl.textContent?.includes("证伪"));

    settledCol.dispatchEvent(
      new (win as any).MouseEvent("pointermove", { bubbles: true, clientX: 400, clientY: 112 }),
    );
    assert.equal(settledCol.getAttribute("data-drop-target"), "true");
    assert.equal(dragGuideEl.getAttribute("data-guide-tone"), "ready");
    assert.ok(settledCol.querySelector(".ks-board-col-drop-banner")?.textContent?.includes("已定稿"));

    settledCol.dispatchEvent(
      new (win as any).MouseEvent("pointerup", { bubbles: true, button: 0, clientX: 400, clientY: 112 }),
    );
    assert.equal(fieldUpdates.length, 1);
    assert.equal(fieldUpdates[0].nodeId, "f1");
    assert.equal(fieldUpdates[0].maturity, "settled");
    assert.equal(hostEl.querySelector(".ks-board-drag-ghost"), null);
    assert.equal(dragGuideEl.hidden, true);
    assert.equal(rootEl.getAttribute("data-board-dragging"), null);

    // Pressing Escape mid-drag cancels cleanly without mutating
    workingCard.dispatchEvent(
      new (win as any).MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }),
    );
    workingCard.dispatchEvent(
      new (win as any).MouseEvent("pointermove", { bubbles: true, clientX: 180, clientY: 120 }),
    );
    assert.equal(dragGuideEl.hidden, false);
    doc.dispatchEvent(new (win as any).KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.equal(dragGuideEl.hidden, true);
    assert.equal(hostEl.querySelector(".ks-board-drag-ghost"), null);
    assert.equal(fieldUpdates.length, 1);

    // Switch left to `flow` -> directional reverse transition (`from-left`)
    (hostEl.querySelector('[data-board-group="flow"]') as HTMLElement).dispatchEvent(
      new (win as any).MouseEvent("click", { bubbles: true }),
    );
    assert.equal(trackEl.getAttribute("data-tab-transition"), "from-left");

    // 6. Density toggle & sort cycle
    (hostEl.querySelector('[data-board-action="toggle-density"]') as HTMLElement).dispatchEvent(
      new (win as any).MouseEvent("click", { bubbles: true }),
    );
    assert.equal(rootEl.getAttribute("data-board-density"), "compact");
    (hostEl.querySelector('[data-board-action="cycle-sort"]') as HTMLElement).dispatchEvent(
      new (win as any).MouseEvent("click", { bubbles: true }),
    );
    assert.ok(hostEl.querySelector('[data-board-action="cycle-sort"]')?.textContent);
  } finally {
    handle.dispose();
    win.close();
  }
});

test("Causal Board hover highlights clear reliably on every exit path without built-in canvas clobbering (PIT-53)", async () => {
  const win = new Window({ width: 1280, height: 720 });
  const doc = win.document as unknown as Document;
  const graphPane = doc.createElement("section") as unknown as HTMLElement;
  graphPane.id = "ks-graph-pane";
  const canvas = doc.createElement("canvas") as unknown as HTMLCanvasElement;
  canvas.id = "bitemporal-graph-canvas";
  const hostEl = doc.createElement("div") as unknown as HTMLElement;
  hostEl.id = "ks-canvas-view-host";
  setElementDimensions(hostEl, 1280, 720);
  graphPane.append(canvas as unknown as HTMLElement, hostEl);
  doc.body.appendChild(graphPane);

  const prevPluginHost = wb.pluginHost;
  const prevSnap = wb.SNAP;
  const prevLang = wb.currentLang;
  const prevScope = wb.canvasScope;
  const prevHovered = wb.hoveredNodeId;
  const prevSpotlight = wb.pluginSpotlightSet;
  const origWin = (globalThis as any).window;
  const origDoc = (globalThis as any).document;

  try {
    (globalThis as any).window = win;
    (globalThis as any).document = doc;
    resetNodeDetailStore();
    setCanvasViewHostElementForTest(hostEl);
    setHeadlessTestSnapshot(buildSampleBoardSnapshot() as any);
    wb.currentLang = "zh";
    wb.canvasScope = "project";

    const pointer = new CanvasPointerState();
    wireCanvasMouseMove(canvas, () => {}, pointer);
    wireCanvasPointerRelease(canvas, () => {}, pointer);

    const host = new KeystavePluginHost(createHostEnv());
    wb.pluginHost = host;
    host.registerBuiltinPlugins([
      createRiskRadarExtensionPlugin(),
      createBoardViewExtensionPlugin(),
    ]);

    assert.equal(activateCanvasView("ext.board-view", { persist: false, announce: false }), true);
    const viewport = hostEl.querySelector(".ks-board-viewport") as HTMLElement;
    const toolbar = hostEl.querySelector(".ks-board-toolbar") as HTMLElement;
    setElementDimensions(viewport, 1280, 720);

    const n1Card = viewport.querySelector('.ks-board-card[data-node-id="n1"]') as HTMLElement;
    const f1Card = viewport.querySelector('.ks-board-card[data-node-id="f1"]') as HTMLElement;
    const d1Card = viewport.querySelector('.ks-board-card[data-node-id="d1"]') as HTMLElement;
    const f2Card = viewport.querySelector('.ks-board-card[data-node-id="f2"]') as HTMLElement;
    const colEl = n1Card.closest(".ks-board-col") as HTMLElement;
    const colScroll = n1Card.closest(".ks-board-col-scroll") as HTMLElement;

    const assertCleared = async (label: string) => {
      assert.equal(wb.hoveredNodeId, null, `${label}: wb.hoveredNodeId must be null`);
      assert.equal(n1Card.getAttribute("data-hovered"), "false", `${label}: data-hovered cleared`);
      for (const card of [n1Card, f1Card, d1Card, f2Card]) {
        assert.equal(card.hasAttribute("data-causal-rel"), false, `${label}: data-causal-rel removed`);
      }
      await new Promise((resolve) => setTimeout(resolve, 140));
      assert.equal(nodeDetailStore.getState().peekNodeId, null, `${label}: hover peek cleared`);
    };

    const hoverN1 = () => {
      n1Card.dispatchEvent(new (win as any).MouseEvent("mouseover", { bubbles: true }));
      notifyCanvasNodePointerHover(
        "n1",
        "main",
        { left: 40, top: 80, right: 240, bottom: 180, cx: 140, cy: 130 },
        { immediate: true },
      );
      assert.equal(wb.hoveredNodeId, "n1");
      assert.equal(n1Card.getAttribute("data-hovered"), "true");
      assert.equal(n1Card.getAttribute("data-causal-rel"), "self");
      assert.equal(f1Card.getAttribute("data-causal-rel"), "upstream");
      assert.equal(d1Card.getAttribute("data-causal-rel"), "downstream");
      assert.equal(f2Card.getAttribute("data-causal-rel"), "dim");
      assert.equal(nodeDetailStore.getState().peekNodeId, "n1");
    };

    // 1. Built-in canvas global mousemove over board DOM must NOT clobber wb.hoveredNodeId or peek
    hoverN1();
    n1Card.dispatchEvent(
      new (win as any).MouseEvent("mousemove", { bubbles: true, clientX: 140, clientY: 130 }),
    );
    assert.equal(wb.hoveredNodeId, "n1");
    assert.equal(n1Card.getAttribute("data-hovered"), "true");
    assert.equal(nodeDetailStore.getState().peekNodeId, "n1");

    // 2. mouseout to non-card column element clears immediately
    n1Card.dispatchEvent(
      new (win as any).MouseEvent("mouseout", { bubbles: true, relatedTarget: colEl }),
    );
    await assertCleared("mouseout-to-column");

    // 3. mouseenter on board toolbar clears immediately
    hoverN1();
    toolbar.dispatchEvent(new (win as any).MouseEvent("mouseenter", { bubbles: false }));
    await assertCleared("toolbar-mouseenter");

    // 4. scrolling a column clears hover immediately and resumes peek after suppression window
    hoverN1();
    colScroll.dispatchEvent(new (win as any).Event("scroll", { bubbles: false }));
    await assertCleared("column-scroll");
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(nodeDetailStore.getState().gestureSuppressed, false);

    // 5. window blur clears hover immediately
    hoverN1();
    win.dispatchEvent(new (win as any).Event("blur"));
    await assertCleared("window-blur");

    // 6. pointerleave on viewport clears hover immediately
    hoverN1();
    viewport.dispatchEvent(new (win as any).MouseEvent("pointerleave", { bubbles: false }));
    await assertCleared("viewport-pointerleave");

    // 7. switching away clears hover safely via viewHost
    hoverN1();
    activateCanvasView("builtin", { persist: false, announce: false });
    assert.equal(wb.hoveredNodeId, null);
    assert.equal(nodeDetailStore.getState().peekNodeId, null);
  } finally {
    resetCanvasViewHostForTest();
    resetNodeDetailStore();
    setHeadlessTestSnapshot(null);
    wb.pluginHost = prevPluginHost;
    wb.SNAP = prevSnap;
    wb.currentLang = prevLang;
    wb.canvasScope = prevScope;
    wb.hoveredNodeId = prevHovered;
    wb.pluginSpotlightSet = prevSpotlight;
    wb.selectedNodeIds.clear();
    wb.pinnedDetailNodeIds.clear();
    wb.focusedNodeId = null;
    if (origWin === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = origWin;
    if (origDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = origDoc;
    win.close();
  }
});

test("a simulated stale card cannot revalidate main, and opening a branch step cancels a delayed line jump", async () => {
  const win = new Window({ width: 1280, height: 720 });
  const hostEl = win.document.createElement("div") as unknown as HTMLElement;
  setElementDimensions(hostEl, 1280, 720);
  const previous = {
    pluginHost: wb.pluginHost, SNAP: wb.SNAP, editorView: wb.editorView, actionConfirmModalState: wb.actionConfirmModalState,
    actionConfirmPendingCallback: wb.actionConfirmPendingCallback, canvasScope: wb.canvasScope,
    showAllWhatIfBranches: wb.showAllWhatIfBranches, pendingScrubberTimestamp: wb.pendingScrubberTimestamp,
  };
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const snap = buildSampleBoardSnapshot();
  snap.active_branch_id = "what-if/alt";
  const main = snap.scene!.nodes.find(n => n.node_id === "#f2")!;
  snap.scene!.nodes.push({ ...main, branch_id: "what-if/alt", is_branch_step: false, status: "stale" });
  try {
    wb.pendingScrubberTimestamp = undefined;
    setCanvasViewHostElementForTest(hostEl);
    setHeadlessTestSnapshot(snap as never, { showAllWhatIf: false, canvasScopeMode: "project" });
    const host = new KeystavePluginHost(createHostEnv());
    wb.pluginHost = host;
    host.registerBuiltinPlugins([createBoardViewExtensionPlugin()]);
    assert.ok(activateCanvasView("ext.board-view", { persist: false, announce: false }));
    const card = (id: string) => hostEl.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!;
    const action = (id: string) => card(id).querySelector<HTMLElement>('[data-card-action="revalidate"]')!;
    const mouse = (el: HTMLElement, type: string) =>
      el.dispatchEvent(new win.MouseEvent(type, { bubbles: true }) as unknown as MouseEvent);
    assert.equal(card("f2").dataset.status, "stale");
    assert.equal(action("d1").hidden, false, "authored stale state remains actionable");
    assert.equal(action("f2").hidden, true);
    // Even a recycled or stale DOM button cannot authorize the host action.
    action("f2").hidden = false;
    mouse(action("f2"), "click");
    assert.equal(wb.actionConfirmPendingCallback, previous.actionConfirmPendingCallback);

    let finish!: (snapshot: WorkbenchSnapshot) => void;
    let opens = 0;
    const invoke = () => {
      opens++;
      return new Promise<WorkbenchSnapshot>(resolve => { finish = resolve; });
    };
    Object.defineProperty(globalThis, "window", { configurable: true, value: { __TAURI__: { core: { invoke } } } });
    let jumps = 0;
    wb.editorView = {
      state: { doc: { lines: 1, line: () => ({ from: 0, to: 1 }) } },
      dispatch: () => { jumps++; },
      focus: () => {},
    } as unknown as typeof wb.editorView;
    mouse(card("f2"), "dblclick");
    assert.equal(opens, 1);
    mouse(card("w1"), "dblclick");
    finish({ ...snap, active_file_path: "cases/case-2.md" });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(wb.SNAP?.active_file_path, "cases/case-2.md", "the older host reply was received");
    assert.equal(jumps, 0);
    assert.equal(opens, 1);
    assert.equal(wb.focusedNodeKey, "w1::what-if/alt");
    assert.deepEqual([...wb.pinnedDetailNodeIds], ["w1::what-if/alt"]);
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
    resetCanvasViewHostForTest();
    setHeadlessTestSnapshot(null);
    resetNodeDetailStore();
    Object.assign(wb, previous);
    win.close();
  }
});
