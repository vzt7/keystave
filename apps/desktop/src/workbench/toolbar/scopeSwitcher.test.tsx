// Regression suite for the upgraded Document Scope switcher (`#scope-dropdown-wrap`) and
// cross-feature `wb.canvasScope` ("project" vs "file") linkages across toolbar, Kanban,
// spatial canvas hit-tests, camera focus, timeline, Risk Radar spotlight, jump return, and citations.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, cleanup, fireEvent } from "@testing-library/react";
import {
  filterScopeSwitcherDocs,
  listCanvasDocVaultFiles,
  resolveActiveCanvasDocMatch,
  SCOPE_SWITCHER_MAX_VISIBLE,
  SCOPE_SWITCHER_SEARCH_THRESHOLD,
} from "../core/hudModels.ts";
import { evaluateCurrentCanvasDocScope, rememberActiveCanvasDocIfApplicable, resolveCurrentActiveCanvasDoc } from "../core/canvasScope.ts";
import { wb } from "../core/state.ts";
import { hooks } from "../core/hooks.ts";
import { computeProjectSpatialLayout } from "../layout/projectLayout.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { hudStore } from "../core/hudStore.ts";
import { initKeystavePluginSystem } from "../pluginHostBootstrap.ts";
import { hitTestEdgeBundleBadge } from "../canvas/interaction/canvasHitTests.ts";
import { popJumpReturnPoint, pushJumpReturnPoint } from "../canvas/canvasNavigation.ts";
import { getActiveCausalWaveOriginId } from "../canvas/causalWave.ts";
import { computeActiveSpotlightSet } from "../canvas/nodeRenderModel.ts";
import { getOrBuildSceneStatic, resetSceneStaticCache } from "../canvas/sceneStatic.ts";
import { pruneOutOfScopeCanvasSelection, syncCanvasSelectionState } from "../canvas/selection.ts";
import { prepareWorkflowScene2D } from "../canvas/workflow2d/scene2d.ts";
import { prepareSandboxScene3D } from "../canvas/sandbox3d/scene3d.ts";
import { centerCameraOnTerritory, focusTimelineSliceOnCanvas } from "../canvas/cameraFocus.ts";
import { loadCanvasViewportStateFromStorage } from "../canvas/viewport.ts";
import { renderAeonTimelineRuler } from "../dock/timeline.ts";
import { dockStore } from "../dock/dockStore.ts";
import { modeLibraryStore } from "../settings/modeLibrarySettings.ts";
import { openSourceCitation } from "../editor/sourceCitations.ts";
import {
  resetScopeDocSearchQuery,
  setScopeDocSearchQuery,
  syncUnifiedToolbarDropdownUi,
} from "./toolbarUi.ts";
import { applyCanvasDocScope, focusCanvasScopeDocument, wireCanvasDocScopeToggle } from "./toolbarControls.ts";
import { TimelineOverlaysIsland } from "../ui/TimelineOverlaysIsland.tsx";
import { nodeDetailStore, resetNodeDetailStore } from "../canvas/detailCard/nodeDetailStore.ts";
import { setOptimisticHighlightedEntity, sidebarStore } from "../sidebar/sidebarStore.ts";
import { applySnapshotToWorkspace } from "../workspaceSync.ts";

function makeNode(
  id: string,
  caseId: string,
  opts: Partial<{
    tier: string;
    kind: string;
    class: string;
    status: string;
    event_time: string;
    recorded_at: string;
    invalidated_at: string | null;
    content: string;
    x: number;
    y: number;
  }> = {},
) {
  return {
    node_id: id,
    branch_id: "main",
    case_id: caseId,
    tier: opts.tier ?? "case",
    track: "main",
    kind: opts.kind ?? "fact",
    class: (opts.class ?? "evidence") as "evidence",
    maturity: "working" as const,
    rank: 0,
    status: opts.status ?? "active",
    mesh_shape: "cube",
    event_time: opts.event_time ?? "2026-06-05",
    recorded_at: opts.recorded_at ?? "2026-06-05T10:00:00Z",
    invalidated_at: opts.invalidated_at ?? null,
    content: opts.content ?? `Content for ${id}`,
    line_number: 5,
    sources: [],
    pos_2d: { x: opts.x ?? 100, y: opts.y ?? 100, z: 0 },
    pos_2_5d: { x: opts.x ?? 100, y: opts.y ?? 100, z: 0 },
    pos_3d: { x: opts.x ?? 100, y: opts.y ?? 100, z: 0 },
  };
}

function makeSnapshot(overrides: Partial<RuntimeSnapshot> = {}): RuntimeSnapshot {
  return {
    has_active_project: true,
    active_project_id: "proj-scope-test",
    active_project_root: "/tmp/proj-scope-test",
    active_branch_id: "main",
    active_file_path: "cases/case-a.md",
    active_file_content: "---\nid: case-a\n---\n- [fact:#f-a1] Alpha",
    active_theme_id: "studio",
    scrubber_timestamp: null,
    highlighted_entity: null,
    entity_names: [],
    projects: [
      {
        project_id: "proj-scope-test",
        name: "Scope Test",
        mode: "decision_os",
        description: "",
        case_count: 2,
        node_count: 4,
        edge_count: 0,
      },
    ],
    vault_files: [
      { id: "case-a", rel_path: "cases/case-a.md", title: "Alpha Case", kind: "case" },
      { id: "case-b", rel_path: "cases/case-b.md", title: "Beta Case", kind: "case" },
      { id: "core", rel_path: "principles/core.md", title: "Core Principles", kind: "principle" },
      { id: "raw-1", rel_path: "sources/raw-1.md", title: "Raw Interview 1", kind: "source" },
      { id: "raw-2", rel_path: "sources/raw-2.md", title: "Raw Interview 2", kind: "source" },
    ],
    source_dirs: [],
    scene: {
      nodes: [
        makeNode("f-a1", "case-a", { event_time: "2026-06-05", recorded_at: "2026-06-05T10:00:00Z" }),
        makeNode("f-a2", "case-a", {
          status: "falsified",
          event_time: "2026-06-06",
          recorded_at: "2026-06-06T10:00:00Z",
          invalidated_at: "2026-06-08T10:00:00Z",
        }),
        makeNode("f-b1", "case-b", { event_time: "2026-06-12", recorded_at: "2026-06-12T10:00:00Z", x: 900 }),
        makeNode("p-1", "core", {
          tier: "principle",
          kind: "principle",
          class: "principle",
          event_time: "2026-06-15",
          recorded_at: "2026-06-15T10:00:00Z",
          x: 1600,
        }),
      ],
      edges: [],
      entity_ribbons: {},
    },
    overview: {
      total_cases: 2,
      total_nodes: 4,
      active_nodes: 3,
      stale_nodes: 0,
      falsified_nodes: 1,
      branches: ["main"],
      what_if_details: [],
      recent_mutations: [],
    },
    latest_frame: {
      active_visible_nodes_at_scrubber: 4,
      restored_falsified_nodes_at_scrubber: 0,
    },
    revisions: {
      scene: 1,
      files: 1,
      overview: 1,
    },
    ...overrides,
  } as unknown as RuntimeSnapshot;
}

function applyWorkspaceSnapshot(snap: RuntimeSnapshot, command: string) {
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  applySnapshotToWorkspace(snap, command);
}

function mountScopeToolbarDom() {
  document.body.innerHTML = `
    <div id="ks-graph-pane" data-canvas-scope="project">
      <div class="ks-toolbar-dropdown" id="scope-dropdown-wrap">
        <button type="button" class="ks-toolbar-trigger-btn" id="scope-toggle-btn" data-canvas-scope="project">
          <span class="ks-trigger-label" id="scope-toggle-label">画布文档</span>
          <span class="scope-doc-count" id="scope-doc-count">0</span>
        </button>
        <div class="ks-toolbar-droplist ks-droplist-left" id="scope-droplist-menu" role="menu">
          <div class="ks-droplist-header">显示范围</div>
          <button type="button" class="ks-droplist-item active" data-scope-opt="project">
            <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span>画布文档</span></span>
            <span class="ks-droplist-tag" id="scope-opt-project-tag">0</span>
          </button>
          <button type="button" class="ks-droplist-item" data-scope-opt="file">
            <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span>当前文档</span></span>
            <span class="ks-droplist-tag" id="scope-opt-file-tag">0</span>
          </button>
          <div class="ks-scope-docs-section" id="scope-droplist-docs-section" hidden></div>
        </div>
      </div>
      <div id="aeon-scrubber-dock"><div class="aeon-dock-sheet"></div></div>
      <div id="timeline-metrics-strip"></div>
      <div id="aeon-timeline-ticks"></div>
      <input id="time-scrubber-input" type="range" min="0" max="1" value="1" />
    </div>
  `;
}

describe("Document Scope Switcher & Cross-Feature Linkages", () => {
  const prevSnap = wb.SNAP;
  const prevScope = wb.canvasScope;
  const prevLastDoc = wb.lastActiveCanvasDocRelPath;
  const prevBreadcrumb = wb.sourceReturnBreadcrumb;
  const prevJumpStack = wb.jumpReturnStack;
  const prevViewId = wb.activeCanvasViewId;
  const prevLang = wb.currentLang;
  const prevMutation = wb.lastKnownMutationId;
  const prevUnread = wb.agentUnreadActivity;

  beforeEach(() => {
    localStorage.clear();
    wb.currentLang = "zh";
    hudStore.getState().setLang("zh");
    wb.SNAP = makeSnapshot();
    hudStore.getState().setSnapshot(wb.SNAP);
    wb.canvasScope = "project";
    wb.lastActiveCanvasDocRelPath = null;
    wb.sourceReturnBreadcrumb = null;
    wb.jumpReturnStack = [];
    wb.activeCanvasViewId = "builtin";
    wb.selectedNodeIds.clear();
    wb.pinnedDetailNodeIds.clear();
    wb.focusedNodeId = null;
    wb.hoveredNodeId = null;
    wb.hoveredEntityName = null;
    wb.hoveredWhatIfBranchId = null;
    wb.pluginSpotlightSet = null;
    wb.hoveredTerritoryId = null;
    wb.hoveredTerritoryHeaderId = null;
    wb.hoveredEdgeBundleKey = null;
    wb.renderedEdgeBundleBadgeHitBoxes = [];
    wb.persistedProjectViewportMap.clear();
    resetNodeDetailStore();
    resetScopeDocSearchQuery();
    mountScopeToolbarDom();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    wb.SNAP = prevSnap;
    wb.canvasScope = prevScope;
    wb.lastActiveCanvasDocRelPath = prevLastDoc;
    wb.sourceReturnBreadcrumb = prevBreadcrumb;
    wb.jumpReturnStack = prevJumpStack;
    wb.activeCanvasViewId = prevViewId;
    wb.currentLang = prevLang;
    wb.lastKnownMutationId = prevMutation;
    wb.agentUnreadActivity = prevUnread;
    hudStore.getState().setLang(prevLang);
    resetScopeDocSearchQuery();
    document.body.innerHTML = "";
  });

  it("counts nodes by tier and set even for an empty principle file and a same-ID case", () => {
    const snap = makeSnapshot();
    snap.vault_files.push(
      { id: "case-a", rel_path: "principles/extra.md", title: "Extra", kind: "principle" },
      { id: "open", rel_path: "principles/open.md", title: "Pending", kind: "principle" },
    );
    snap.scene.nodes.push(makeNode("p-2", "case-a", { tier: "principle" }));
    wb.SNAP = snap;
    syncUnifiedToolbarDropdownUi();

    const count = (path: string) =>
      document.querySelector(`[data-scope-doc-path="${path}"] .ks-scope-doc-count`)?.textContent;
    expect(count("principles/open.md")).toBe("0 个节点");
    expect(count("principles/core.md")).toBe("1 个节点");
    expect(count("principles/extra.md")).toBe("1 个节点");
    expect(count("cases/case-a.md")).toBe("2 个节点");
    wb.currentLang = "en";
    syncUnifiedToolbarDropdownUi();
    expect(count("principles/core.md")).toBe("1 node");
    expect(count("cases/case-a.md")).toBe("2 nodes");
  });

  it("counts only canvas docs (excludes sources/), localizes tags, and shows focused doc title in file scope", () => {
    syncUnifiedToolbarDropdownUi();

    expect(document.getElementById("scope-doc-count")?.textContent).toBe("3");
    expect(document.getElementById("scope-opt-project-tag")?.textContent).toBe("3 篇");
    expect(document.getElementById("scope-opt-file-tag")?.textContent).toBe("1/3");
    expect(document.getElementById("scope-toggle-label")?.textContent).toBe("画布文档");

    // Switching to file scope surfaces the active doc title & full path tooltip
    wb.canvasScope = "file";
    syncUnifiedToolbarDropdownUi();
    expect(document.getElementById("scope-toggle-label")?.textContent).toBe("Alpha Case");
    expect(document.getElementById("scope-doc-count")?.textContent).toBe("1/3");
    expect(document.getElementById("scope-toggle-btn")?.title).toContain("cases/case-a.md");

    // English localization uses "3 Docs" / "1 Doc"
    wb.currentLang = "en";
    hudStore.getState().setLang("en");
    syncUnifiedToolbarDropdownUi();
    expect(document.getElementById("scope-opt-project-tag")?.textContent).toBe("3 Docs");

    // Zero canvas docs (only sources/) never renders "1/0"
    wb.SNAP = makeSnapshot({
      active_file_path: "sources/raw-1.md",
      vault_files: [{ id: "raw-1", rel_path: "sources/raw-1.md", title: "Raw", kind: "source" }],
    });
    syncUnifiedToolbarDropdownUi();
    expect(document.getElementById("scope-doc-count")?.textContent).toBe("0");
    expect(document.getElementById("scope-opt-file-tag")?.textContent).toBe("0");
    expect(document.getElementById("scope-droplist-docs-section")?.hidden).toBe(true);
  });

  it("keeps strict stable document order on switch (never jumps), preserves row DOM/scroll, and scales for 65+ docs", () => {
    // 3 canvas docs -> no search bar, stable order when switching between Case A, Case B, and Principles
    wb.canvasScope = "file";
    syncUnifiedToolbarDropdownUi();
    const searchWrapSmall = document.querySelector<HTMLElement>(".ks-scope-search-wrap");
    expect(searchWrapSmall?.hidden).toBe(true);

    const initialRows = Array.from(
      document.querySelectorAll<HTMLButtonElement>("#scope-droplist-docs-scroll .ks-scope-doc-item"),
    );
    expect(initialRows.map((r) => r.dataset.scopeDocPath)).toEqual([
      "cases/case-a.md",
      "cases/case-b.md",
      "principles/core.md",
    ]);
    expect(initialRows[0]?.classList.contains("active")).toBe(true);

    // Switch active doc to #2 and #3: order stays identical AND the existing button nodes are patched in-place
    wb.SNAP = makeSnapshot({ active_file_path: "cases/case-b.md" });
    syncUnifiedToolbarDropdownUi();
    const afterSwitchRows = Array.from(
      document.querySelectorAll<HTMLButtonElement>("#scope-droplist-docs-scroll .ks-scope-doc-item"),
    );
    expect(afterSwitchRows.map((r) => r.dataset.scopeDocPath)).toEqual([
      "cases/case-a.md",
      "cases/case-b.md",
      "principles/core.md",
    ]);
    expect(afterSwitchRows[1]).toBe(initialRows[1]); // in-place DOM reuse -> zero scroll/hover jump
    expect(afterSwitchRows[0]?.classList.contains("active")).toBe(false);
    expect(afterSwitchRows[1]?.classList.contains("active")).toBe(true);

    wb.SNAP = makeSnapshot({ active_file_path: "principles/core.md" });
    syncUnifiedToolbarDropdownUi();
    const afterThirdRows = Array.from(
      document.querySelectorAll<HTMLButtonElement>("#scope-droplist-docs-scroll .ks-scope-doc-item"),
    );
    expect(afterThirdRows.map((r) => r.dataset.scopeDocPath)).toEqual([
      "cases/case-a.md",
      "cases/case-b.md",
      "principles/core.md",
    ]);
    expect(afterThirdRows[2]?.classList.contains("active")).toBe(true);

    // 65 canvas docs -> search bar appears, list stays in strict canonical order (doc-1..doc-40),
    // and active doc beyond row 40 (#55) surfaces in the static bottom slot without reordering rows.
    const manyFiles = Array.from({ length: 65 }, (_, i) => ({
      id: `doc-${i + 1}`,
      rel_path: `cases/doc-${i + 1}.md`,
      title: `Case Study ${i + 1}`,
      kind: "case",
    }));
    const slice = filterScopeSwitcherDocs(manyFiles, "", "cases/doc-55.md");
    expect(slice.showSearch).toBe(true);
    expect(manyFiles.length).toBeGreaterThanOrEqual(SCOPE_SWITCHER_SEARCH_THRESHOLD);
    expect(slice.visibleDocs.length).toBe(SCOPE_SWITCHER_MAX_VISIBLE);
    expect(slice.hiddenCount).toBe(25);
    expect(slice.visibleDocs[0]?.rel_path).toBe("cases/doc-1.md");
    expect(slice.visibleDocs[39]?.rel_path).toBe("cases/doc-40.md");
    expect(slice.activeDocOutsideWindow?.rel_path).toBe("cases/doc-55.md");

    wb.SNAP = makeSnapshot({
      active_file_path: "cases/doc-55.md",
      vault_files: manyFiles,
    });
    wb.canvasScope = "file";
    syncUnifiedToolbarDropdownUi();

    const searchWrapLarge = document.querySelector<HTMLElement>(".ks-scope-search-wrap");
    expect(searchWrapLarge?.hidden).toBe(false);
    const rows = document.querySelectorAll("#scope-droplist-docs-scroll .ks-scope-doc-item");
    expect(rows.length).toBe(SCOPE_SWITCHER_MAX_VISIBLE);
    expect(rows[0]?.getAttribute("data-scope-doc-path")).toBe("cases/doc-1.md");
    expect(document.querySelector(".ks-scope-docs-more")?.textContent).toContain("25");
    const outsideWrap = document.getElementById("scope-droplist-active-outside");
    expect(outsideWrap?.hidden).toBe(false);
    const outsideBtn = outsideWrap?.querySelector<HTMLButtonElement>(".ks-scope-doc-item");
    expect(outsideBtn?.dataset.scopeDocPath).toBe("cases/doc-55.md");
    expect(outsideBtn?.classList.contains("active")).toBe(true);

    // Switching back to an in-window doc (#10) preserves scroll position & hides the outside footer
    const scrollEl = document.getElementById("scope-droplist-docs-scroll")!;
    scrollEl.scrollTop = 120;
    wb.SNAP = makeSnapshot({
      active_file_path: "cases/doc-10.md",
      vault_files: manyFiles,
    });
    syncUnifiedToolbarDropdownUi();
    expect(scrollEl.scrollTop).toBe(120);
    expect(document.getElementById("scope-droplist-active-outside")?.hidden).toBe(true);
    expect(
      document
        .querySelectorAll("#scope-droplist-docs-scroll .ks-scope-doc-item")[9]
        ?.classList.contains("active"),
    ).toBe(true);

    // Typing a query filters right down to the target doc
    setScopeDocSearchQuery("doc-64");
    const filteredRows = document.querySelectorAll("#scope-droplist-docs-scroll .ks-scope-doc-item");
    expect(filteredRows.length).toBe(1);
    expect(filteredRows[0]?.getAttribute("data-scope-doc-path")).toBe("cases/doc-64.md");

    wireCanvasDocScopeToggle();
    const search = document.getElementById("scope-doc-search-input")!;
    expect(fireEvent.keyDown(search, { key: "Enter", isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(search, { key: "Escape", keyCode: 229 })).toBe(true);
    expect(wb.SNAP.active_file_path).toBe("cases/doc-10.md");
    expect(fireEvent.keyDown(search, { key: "Escape" })).toBe(false);
  });

  it("publishes only document updates on an unchanged graph and releases project caches on root changes", () => {
    const prevHost = wb.pluginHost;
    const base = makeSnapshot({ revisions: { scene: 1, files: 1, mutations: 1, config: 1, tray: 1 } });
    applyWorkspaceSnapshot(base, "snapshot_state");
    computeProjectSpatialLayout({ mode: "3d" });
    const layout = [...wb.canonicalSpatialLayoutCache.values()][0];
    expect(layout?.sceneNodesRef).toBe(base.scene.nodes);
    const docs = sidebarStore.getState().docsRev;
    const syncView = vi.spyOn(hooks, "syncCanvasViewState");
    try {
      const host = initKeystavePluginSystem();
      const graphEvent = vi.spyOn(host, "emitGraphChange");
      const panels = vi.spyOn(host, "refreshActiveDynamicPanels");
      const slots = vi.spyOn(host, "syncDynamicDomSlots");
      syncView.mockClear();
      const next = { ...base, active_file_path: "cases/case-b.md", active_file_content: "Beta" };
      applyWorkspaceSnapshot(next, "open_markdown_file");
      expect(graphEvent).not.toHaveBeenCalled();
      expect(slots).not.toHaveBeenCalled();
      expect(panels).toHaveBeenCalledTimes(1);
      expect(syncView).toHaveBeenCalledTimes(1);
      expect(sidebarStore.getState().docsRev).toBe(docs);
      expect(wb.fileContentByRelPathCache.get(next.active_file_path)).toBe("Beta");
      applyWorkspaceSnapshot({ ...next, scene: { ...base.scene, nodes: [...base.scene.nodes] } }, "open_markdown_file");
      expect(graphEvent).toHaveBeenCalledOnce();
      expect([...wb.canonicalSpatialLayoutCache.values()]).not.toContain(layout);
    } finally {
      wb.pluginHost = prevHost;
    }
    computeProjectSpatialLayout({ mode: "2d" });
    wb.edgeSplineControlCache3D.set("old", { archLiftZ: 3, lateralShift: 0 });
    applyWorkspaceSnapshot({ ...base, active_project_root: "/tmp/copied" }, "switch_project");
    expect(wb.canonicalSpatialLayoutCache.size).toBe(0);
    expect(wb.lastSettledSpatialLayoutByMode.size).toBe(0);
    expect(wb.edgeSplineControlCache3D.size).toBe(0);
  });

  it("keeps project panels stable for a file delta and refreshes them on a changed scene or file scope", () => {
    const revisions = { scene: 1, files: 1, mutations: 1, config: 1, tray: 1 };
    const base = makeSnapshot({ revisions });
    applyWorkspaceSnapshot(base, "snapshot_state");
    const modes = modeLibraryStore.getState().revision;
    const branches = dockStore.getState().whatIfRev;
    const projectRow = document.querySelector<HTMLElement>('[data-scope-opt="project"]')!;
    const measure = vi.spyOn(projectRow, "offsetHeight", "get");
    const next = { ...base, active_file_path: "cases/case-b.md", revisions: { ...revisions, files: 2 } };
    applyWorkspaceSnapshot(next, "open_markdown_file");
    expect(measure).not.toHaveBeenCalled();
    expect(document.querySelector<HTMLElement>('[data-current-doc="true"]')?.dataset.scopeDocPath)
      .toBe("cases/case-b.md");
    document.getElementById("scope-dropdown-wrap")!.classList.add("open");
    syncUnifiedToolbarDropdownUi(true);
    expect(measure).toHaveBeenCalled();
    expect(wb.lastActiveCanvasDocRelPath).toBe("cases/case-b.md");
    expect(modeLibraryStore.getState().revision).toBe(modes);
    expect(dockStore.getState().whatIfRev).toBe(branches);

    const changed = { ...next, revisions: { ...next.revisions, mutations: 2 } };
    applyWorkspaceSnapshot(changed, "open_markdown_file");
    expect(modeLibraryStore.getState().revision).toBeGreaterThan(modes);
    const refreshed = dockStore.getState().whatIfRev;
    expect(refreshed).toBeGreaterThan(branches);
    wb.canvasScope = "file";
    applyWorkspaceSnapshot({ ...changed, active_file_path: base.active_file_path }, "open_markdown_file");
    expect(dockStore.getState().whatIfRev).toBeGreaterThan(refreshed);
  });

  it("resolves file scope once across cached 2D and 3D territories, including source anchors", () => {
    resetSceneStaticCache();
    try {
      wb.canvasScope = "file";
      const base = wb.SNAP!;
      // This source is filtered out once per vault scan and never matches a territory.
      const source = base.vault_files.at(-1)!;
      const readKind = vi.fn(() => source.kind);
      base.vault_files[base.vault_files.length - 1] = { ...source, get kind() { return readKind(); } };
      const flat = getOrBuildSceneStatic(base, "2d").activeModeStatic;
      const space = getOrBuildSceneStatic(base, "3d").activeModeStatic;
      const a = flat.territoryScopeById.get("case-a")!;
      const b = space.territoryScopeById.get("case-b")!;
      expect(a.isSelectable).toBe(true);
      expect(b.isSelectable).toBe(false);

      readKind.mockClear();
      wb.SNAP = { ...base, active_file_path: "cases/case-b.md" };
      const updated = getOrBuildSceneStatic(wb.SNAP, "3d");
      expect(readKind).toHaveBeenCalledTimes(1);
      expect(updated.mode2d).toBe(flat);
      expect(updated.mode3d).toBe(space);
      expect(a.isDimmedOtherDoc).toBe(true);
      expect(b.isSelectable).toBe(true);

      readKind.mockClear();
      wb.SNAP = { ...wb.SNAP, active_file_content: "Updated" };
      expect(getOrBuildSceneStatic(wb.SNAP, "2d").snap).toBe(wb.SNAP);
      expect(readKind).not.toHaveBeenCalled();

      wb.lastActiveCanvasDocRelPath = "principles/core.md";
      wb.SNAP = { ...wb.SNAP, active_file_path: "sources/raw-1.md" };
      getOrBuildSceneStatic(wb.SNAP, "2d");
      expect(space.territoryScopeById.get("core")!.isSelectable).toBe(true);
      expect(b.isSelectable).toBe(false);
      wb.sourceReturnBreadcrumb = { caseId: "case-a", caseRelPath: "cases/case-a.md", nodeId: "f-a1", lineNumber: 5 };
      getOrBuildSceneStatic(wb.SNAP, "3d");
      expect(a.isSelectable).toBe(true);
      expect(space.territoryScopeById.get("core")!.isSelectable).toBe(false);
    } finally {
      resetSceneStaticCache();
    }
  });

  it("keeps same-ID cases and principles separate in both layouts, file selections and source anchors", () => {
    resetSceneStaticCache();
    const snap = makeSnapshot({ active_file_path: "principles/custom-name.md" });
    const principle = { id: "case-a", rel_path: snap.active_file_path, title: "Principle A", kind: "principle" };
    snap.vault_files.push(principle);
    snap.scene.nodes.push(makeNode("p-a", "case-a", { tier: "principle" }));
    wb.SNAP = snap;
    wb.canvasScope = "file";
    try {
      expect(resolveCurrentActiveCanvasDoc().activeEntry).toBe(principle);
      expect(evaluateCurrentCanvasDocScope("case-a", "cases/case-a.md").isSelectable).toBe(false);
      expect(evaluateCurrentCanvasDocScope("case-a", undefined, snap, "file", "principle").isSelectable).toBe(true);
      for (const mode of ["2d", "3d"] as const) {
        syncCanvasSelectionState({ selectedNodeIds: ["f-a1", "p-a"], pinnedDetailNodeIds: ["f-a1", "p-a"], focusedNodeId: "p-a" });
        const scene = getOrBuildSceneStatic(snap, mode).activeModeStatic;
        const a = scene.mappedNodes.find((item) => item.meta.cleanId === "f-a1")!;
        const p = scene.mappedNodes.find((item) => item.meta.cleanId === "p-a")!;
        expect(a.territoryKey).not.toBe(p.territoryKey);
        expect(a.tinfo.rel_path).toBe("cases/case-a.md");
        expect(p.tinfo.rel_path).toBe(principle.rel_path);
        expect(a.scopeInfo.isSelectable).toBe(false);
        expect(p.scopeInfo.isSelectable).toBe(true);
        expect(computeActiveSpotlightSet(null, p.territoryKey)).toEqual(new Set(["p-a"]));
        if (mode === "2d") prepareWorkflowScene2D(snap);
        else prepareSandboxScene3D(snap);
        expect([...wb.selectedNodeIds]).toEqual(["p-a"]);
        expect([...wb.pinnedDetailNodeIds]).toEqual(["p-a"]);
        expect(pruneOutOfScopeCanvasSelection()).toBe(false);
      }
      wb.SNAP = { ...snap, active_file_path: "sources/raw-1.md" };
      wb.sourceReturnBreadcrumb = { caseId: "case-a", caseRelPath: principle.rel_path, nodeId: "p-a", lineNumber: 5 };
      const scene = getOrBuildSceneStatic(wb.SNAP, "3d").activeModeStatic;
      const p = scene.mappedNodes.find((item) => item.meta.cleanId === "p-a")!;
      expect(p.scopeInfo.isSelectable).toBe(true);
      wb.sourceReturnBreadcrumb = { caseId: "case-a", caseRelPath: "cases/case-a.md", nodeId: "f-a1", lineNumber: 5 };
      expect(getOrBuildSceneStatic(wb.SNAP, "3d").activeModeStatic).toBe(scene);
      expect(p.scopeInfo.isSelectable).toBe(false);
      expect(pruneOutOfScopeCanvasSelection()).toBe(true);
    } finally {
      resetSceneStaticCache();
    }
  });

  it("preserves lastActiveCanvasDocRelPath when opening a sources/ note instead of jumping to the 1st case", () => {
    wb.SNAP = makeSnapshot({ active_file_path: "cases/case-b.md" });
    rememberActiveCanvasDocIfApplicable(wb.SNAP);
    expect(wb.lastActiveCanvasDocRelPath).toBe("cases/case-b.md");

    // User opens a raw source note directly (no breadcrumb)
    wb.SNAP = makeSnapshot({ active_file_path: "sources/raw-1.md" });
    wb.sourceReturnBreadcrumb = null;
    rememberActiveCanvasDocIfApplicable(wb.SNAP);

    const matched = resolveActiveCanvasDocMatch(
      wb.SNAP.active_file_path,
      wb.SNAP.vault_files,
      wb.sourceReturnBreadcrumb,
      wb.lastActiveCanvasDocRelPath,
    );
    expect(matched.activeRelPath).toBe("cases/case-b.md");
    expect(matched.activeCaseId).toBe("case-b");

    // Even if a source note shares a filename stem with a case doc, it never collides by stem
    const stemMatch = resolveActiveCanvasDocMatch(
      "sources/case-a.md",
      wb.SNAP.vault_files,
      null,
      "cases/case-b.md",
    );
    expect(stemMatch.activeRelPath).toBe("cases/case-b.md");
  });

  it.each(["project", "file"] as const)("drops stale identities after a branch is recreated in %s scope", (scope) => {
    const branch = "what-if/reused";
    const key = "f-a1::" + branch;
    const snapshot = (generation: string) => {
      const s = makeSnapshot({ active_branch_id: branch });
      s.overview.branches.push(branch);
      s.overview.what_if_details = [{
        branch_id: branch, parent_branch_id: "main", case_id: "case-a", title: "Alternate",
        hypothesis: "Test", pivot_node_id: "f-a2", node_count: 1, generation_id: generation,
      }];
      s.scene.nodes.push({ ...makeNode("f-a1", "case-a"), branch_id: branch, is_branch_step: true });
      return s;
    };
    wb.canvasScope = scope;
    applyWorkspaceSnapshot(snapshot("first"), "snapshot_state");
    syncCanvasSelectionState({
      selectedNodeIds: ["f-a1", key], pinnedDetailNodeIds: ["f-a1", key], focusedNodeId: key,
    });
    applyWorkspaceSnapshot(snapshot("first"), "snapshot_state");
    expect(wb.focusedNodeKey).toBe(key);
    applyWorkspaceSnapshot(snapshot("replacement"), "snapshot_state");
    expect([...wb.pinnedDetailNodeIds]).toEqual(["f-a1"]);
    expect(wb.focusedNodeKey).toBe("f-a1");
  });

  it.each(["delete_structured_node", "delete_what_if_node", "discard_what_if_branch", "snapshot_state"])(
    "drops only the deleted branch step and keeps a same-ID mainline pin after %s", (command) => {
      const snap = makeSnapshot();
      const branch = "what-if/alternate";
      const selected = `f-a1::${branch}`;
      const step = { ...makeNode("f-a1", "case-a"), branch_id: branch, is_branch_step: true };
      snap.overview.branches.push(branch);
      snap.scene.nodes.push(step);
      applyWorkspaceSnapshot(snap, "snapshot_state");
      syncCanvasSelectionState({
        selectedNodeIds: ["f-a1", selected], pinnedDetailNodeIds: ["f-a1", selected], focusedNodeId: selected,
      });
      wb.hoveredNodeId = selected;
      const next = makeSnapshot();
      if (command !== "discard_what_if_branch") {
        next.overview.branches.push(branch);
        // Deleting the step can uncover a baseline copy under exactly the same branch key.
        next.scene.nodes.push({ ...step, is_branch_step: false });
      }
      applyWorkspaceSnapshot(next, command);
      expect([...wb.selectedNodeIds]).toEqual(["f-a1"]);
      expect([...wb.pinnedDetailNodeIds]).toEqual(["f-a1"]);
      expect(wb.focusedNodeKey).toBe("f-a1");
      expect(wb.hoveredNodeId).toBeNull();
      expect(nodeDetailStore.getState().focusedBranchId).toBe("main");
    },
  );

  it.each(["project", "file"] as const)("promotion does not transfer a sandbox selection to main in %s scope", (scope) => {
    const snap = makeSnapshot();
    const branch = "what-if/promote";
    const selected = `new-step::${branch}`;
    snap.overview.branches.push(branch);
    snap.scene.nodes.push({ ...makeNode("new-step", "case-a"), branch_id: branch, is_branch_step: true });
    applyWorkspaceSnapshot(snap, "snapshot_state");
    wb.canvasScope = scope;
    syncCanvasSelectionState({
      selectedNodeIds: [selected], pinnedDetailNodeIds: [selected], focusedNodeId: selected,
    });
    const promoted = makeSnapshot();
    promoted.scene.nodes.push(makeNode("new-step", "case-a"));
    applyWorkspaceSnapshot(promoted, "promote_what_if_branch");
    expect(wb.selectedNodeIds.size).toBe(0);
    expect(wb.pinnedDetailNodeIds.size).toBe(0);
    expect(wb.focusedNodeKey).toBeNull();
    expect(nodeDetailStore.getState().focusedNodeId).toBeNull();
    expect(computeActiveSpotlightSet()).toBeNull();
  });

  it.each([
    ["switch_project", { active_project_id: "other", active_project_root: "/tmp/other" }],
    ["open_or_init_project_directory", { active_project_root: "/tmp/another-copy" }],
    ["snapshot_state", { has_active_project: false, active_project_id: "" }],
  ] as const)("drops canvas selection and transient spotlights across project boundaries via %s", (command, next) => {
    applyWorkspaceSnapshot(makeSnapshot(), "snapshot_state");
    syncCanvasSelectionState({
      selectedNodeIds: ["f-a1", "f-b1"],
      pinnedDetailNodeIds: ["f-a1", "f-b1"],
      focusedNodeId: "f-b1",
    });
    applyWorkspaceSnapshot(makeSnapshot({ active_file_path: "sources/raw-1.md" }), "open_markdown_file");
    expect(computeActiveSpotlightSet()).toEqual(new Set(["f-a1", "f-b1"]));
    expect(nodeDetailStore.getState().focusedNodeId).toBe("f-b1");

    wb.hoveredNodeId = "f-a1";
    wb.hoveredTerritoryHeaderId = "case-a";
    wb.hoveredEntityName = "Alice";
    wb.hoveredWhatIfBranchId = "what-if/test";
    wb.pluginSpotlightSet = new Set(["p-1"]);
    wb.nodeSpotlightMixMap.set("f-a1", 1);
    wb.nodeLightMix3DMap.set("a", { spotMix: 0.1, emphMix: 0.9 });
    wb.edgeLightMix3DMap.set("a->b", { highlight: 1, particle: 0.4 });
    wb.sourceReturnBreadcrumb = { caseRelPath: "cases/case-b.md", caseId: "case-b", nodeId: "f-b1", lineNumber: 5 };
    setOptimisticHighlightedEntity("Alice");
    // An imported project can reuse every node ID. A switched project may share none.
    const incoming = makeSnapshot(next);
    if (command === "switch_project") incoming.scene.nodes = [makeNode("other-fact", "case-a")];
    if (!incoming.has_active_project) incoming.scene.nodes = [];
    applyWorkspaceSnapshot(incoming, command);
    expect(computeActiveSpotlightSet()).toBeNull();
    expect(sidebarStore.getState().optimisticHighlightedEntity).toBeUndefined();
    expect(wb.sourceReturnBreadcrumb).toBeNull();
    expect(wb.selectedNodeIds.size).toBe(0);
    expect(wb.pinnedDetailNodeIds.size).toBe(0);
    expect(wb.focusedNodeId).toBeNull();
    expect(wb.focusedChainMode).toBe(false);
    expect(wb.hoveredNodeId).toBeNull();
    expect(wb.hoveredTerritoryHeaderId).toBeNull();
    expect(wb.hoveredEntityName).toBeNull();
    expect(wb.hoveredWhatIfBranchId).toBeNull();
    expect(wb.pluginSpotlightSet).toBeNull();
    expect(wb.nodeSpotlightMixMap.size).toBe(0);
    expect(wb.nodeLightMix3DMap.size).toBe(0);
    expect(wb.edgeLightMix3DMap.size).toBe(0);
    expect(getActiveCausalWaveOriginId()).toBeNull();
    expect(nodeDetailStore.getState().selectedNodeIds).toEqual([]);
  });

  it.each([true, false])("only auto-focuses live MCP edits after an import with history=%s", (hasHistory) => {
    const edit = {
      canvas_target: { branch_id: "main", generation_id: "", node_ids: ["f-a1"], principle_ids: [], principles_set: "" },
      mutation_id: "imported-edit", case_id: "case-a", file_path: "cases/case-a.md",
      source_channel: "mcp", summary: "Updated #f-a1", undone: false, created_at: "2026-06-05",
    };
    applyWorkspaceSnapshot(makeSnapshot(), "snapshot_state");
    wb.activeStageMode = "canvas";
    wb.lastKnownMutationId = "previous-project";
    const copy = { active_project_root: "/tmp/copied-project" };
    const incoming = makeSnapshot(copy);
    if (hasHistory) incoming.overview.recent_mutations.push(edit);
    applyWorkspaceSnapshot(incoming, "open_or_init_project_directory");
    expect(wb.focusedNodeId).toBeNull();
    const updated = makeSnapshot(copy);
    updated.overview.recent_mutations.push({ ...edit, mutation_id: "new-edit" });
    applyWorkspaceSnapshot(updated, "snapshot_state");
    expect(wb.focusedNodeId).toBe("f-a1");
  });

  it("prunes cross-doc selection & Floating Inspector and persists canvasScope even when Kanban is active", async () => {
    wb.activeCanvasViewId = "ext.board-view";
    syncCanvasSelectionState({
      selectedNodeIds: ["f-b1"],
      pinnedDetailNodeIds: ["f-b1"],
      focusedNodeId: "f-b1",
    });
    expect(nodeDetailStore.getState().selectedNodeIds).toEqual(["f-b1"]);

    applyCanvasDocScope("file");

    expect(wb.canvasScope).toBe("file");
    expect(Array.from(wb.selectedNodeIds)).toEqual([]);
    expect(wb.focusedNodeId).toBeNull();
    expect(nodeDetailStore.getState().selectedNodeIds).toEqual([]);

    const saved = loadCanvasViewportStateFromStorage("proj-scope-test");
    expect(saved?.canvasScope).toBe("file");

    // Direct doc focus helper wires cleanly on dropdown click
    wireCanvasDocScopeToggle();
    await focusCanvasScopeDocument("cases/case-a.md", "case-a");
    expect(wb.lastActiveCanvasDocRelPath).toBe("cases/case-a.md");
    expect(pruneOutOfScopeCanvasSelection()).toBe(false);
  });

  it("scopes timeline ruler points and metrics strip to the active doc in file scope and never widens scope during scrub", () => {
    wb.canvasScope = "project";
    renderAeonTimelineRuler(null);
    expect(wb.timelinePoints.map((p) => p.date)).toEqual([
      "2026-06-05",
      "2026-06-06",
      "2026-06-08",
      "2026-06-12",
      "2026-06-15",
      null,
    ]);

    wb.canvasScope = "file";
    renderAeonTimelineRuler(null);
    expect(wb.timelinePoints.map((p) => p.date)).toEqual([
      "2026-06-05",
      "2026-06-06",
      "2026-06-08",
      null,
    ]);

    // Scrubbing camera follow on a date with another doc's node must NEVER destroy "file" scope
    focusTimelineSliceOnCanvas(
      {
        date: "2026-06-12",
        label: "06-12",
        summary: "Beta",
        factCount: 1,
        noteCount: 0,
        decisionCount: 0,
        falsifiedCount: 0,
        nodeIds: ["#f-b1"],
      },
      { persist: false },
    );
    expect(wb.canvasScope).toBe("file");

    // TimelineOverlaysIsland metrics strip counts only active doc nodes in file scope (2 visible, 1 falsified)
    act(() => {
      render(<TimelineOverlaysIsland />);
    });
    const metricsText = document.getElementById("timeline-metrics-strip")?.textContent ?? "";
    expect(metricsText).toContain("2");
    expect(metricsText).toContain("1");
  });

  it("blocks dimmed cross-doc edge bundle badges, widens territory reveals when needed, and restores scope on jump return", async () => {
    wb.canvasScope = "file";
    wb.renderedEdgeBundleBadgeHitBoxes = [
      {
        key: "case-b::core",
        caseA: "case-b",
        caseB: "core",
        count: 3,
        relationCounts: [{ relation: "causes", count: 3 }],
        endpointNodeIds: ["f-b1", "p-1"],
        cx: 120,
        cy: 120,
        wx: 100,
        wy: 100,
        ww: 40,
        wh: 20,
        isDimmed: true,
      },
    ];
    expect(hitTestEdgeBundleBadge(120, 120)).toBeNull();

    // Jump return saves "file" scope before widening and restores it on pop
    wb.focusedNodeId = "f-a1";
    wb.selectedNodeIds.add("f-a1");
    pushJumpReturnPoint("Alpha");
    expect(wb.jumpReturnStack[0]?.canvasScope).toBe("file");

    // Focusing another territory without `widenScope: false` auto-widens to "project"
    centerCameraOnTerritory("case-b", { overrideViewportW: 1280, overrideViewportH: 800 });
    expect(wb.canvasScope).toBe("project");

    await popJumpReturnPoint();
    expect(wb.canvasScope).toBe("file");

    // Opening a @source citation from principles/core.md records a valid principles/ breadcrumb
    wb.SNAP = makeSnapshot({ active_file_path: "principles/core.md" });
    await openSourceCitation("@source:sources/raw-1.md", "p-1");
    expect(wb.sourceReturnBreadcrumb?.caseRelPath).toBe("principles/core.md");
    expect(wb.sourceReturnBreadcrumb?.caseId).toBe("core");
    expect(listCanvasDocVaultFiles(wb.SNAP.vault_files).map((f) => f.id)).toEqual([
      "case-a",
      "case-b",
      "core",
    ]);

    // Risk Radar / plugin spotlight targeting a cross-doc node auto-widens "file" -> "project"
    const prevHost = wb.pluginHost;
    try {
      wb.SNAP = makeSnapshot({ active_file_path: "cases/case-a.md" });
      wb.canvasScope = "file";
      const host = initKeystavePluginSystem();
      (host as unknown as { env: { setSpotlight(ids: readonly string[] | null): void } }).env.setSpotlight(["f-b1"]);
      expect(wb.canvasScope).toBe("project");
    } finally {
      wb.pluginHost = prevHost;
      wb.pluginSpotlightSet = null;
    }
  });
});
