import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { consumePendingBoardViewIntent, setPendingBoardViewIntent } from "../../plugins/boardViewModel.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { HUD_ROOT_ID, renderRootSync } from "../hudRoot.tsx";
import {
  applyProjectOverviewState,
  projectOverviewStore,
  renderProjectOverviewDrawer,
} from "../overview/projectOverview.ts";
import { ProjectOverviewIsland } from "./ProjectOverviewIsland.tsx";

interface DispatchCall {
  command: string;
  payload: Record<string, unknown>;
}

const calls: DispatchCall[] = [];
let drawerEl: HTMLElement;
let toggleBtn: HTMLButtonElement;
let rootEl: HTMLElement;
let unmountRoot: (() => void) | null = null;

function makeSnapshot(): RuntimeSnapshot {
  return {
    active_project_id: "proj-ov",
    active_branch_id: "main",
    active_theme_id: "studio",
    active_dimension: "2d",
    active_file_path: "cases/c1.md",
    active_file_content: "",
    projects: [
      {
        project_id: "proj-ov",
        name: "Supply Chain Review",
        mode: "venture_decision",
        description: "Evaluate dual-sourcing options",
        case_count: 1,
        node_count: 3,
        edge_count: 1,
      },
    ],
    vault_files: [
      { id: "notes", kind: "source", rel_path: "sources/notes.md", title: "Field Notes" },
      { id: "c1", kind: "case", rel_path: "cases/c1.md", title: "Vendor Risk" },
      { id: "core", kind: "principle", rel_path: "principles/core.md", title: "Core Principles" },
    ],
    entity_names: [],
    overview: {
      total_cases: 1,
      active_nodes: 2,
      stale_nodes: 1,
      falsified_nodes: 0,
      total_edges: 1,
      total_principles: 1,
      branches: ["main"],
      recent_mutations: [],
    },
    scene: {
      nodes: [
        {
          node_id: "#n-1",
          branch_id: "main",
          case_id: "c1",
          tier: "case",
          kind: "fact",
          status: "active",
          content: "Lead time rose 40%",
          line_number: 2,
          sources: ['sources/notes.md#L1-L5 "Field"'],
          pos_2d: { x: 0, y: 0, z: 0 },
          pos_2_5d: { x: 0, y: 0, z: 0 },
          pos_3d: { x: 0, y: 0, z: 0 },
        },
        {
          node_id: "#n-2",
          branch_id: "main",
          case_id: "c1",
          tier: "case",
          kind: "decision",
          status: "stale",
          content: "Keep single supplier",
          line_number: 3,
          sources: [],
          pos_2d: { x: 100, y: 0, z: 0 },
          pos_2_5d: { x: 100, y: 0, z: 0 },
          pos_3d: { x: 100, y: 0, z: 0 },
        },
        {
          node_id: "#p-1",
          branch_id: "main",
          case_id: "core",
          tier: "principle",
          kind: "principle",
          status: "active",
          content: "Never rely on a single critical supplier",
          line_number: 2,
          sources: [],
          pos_2d: { x: 200, y: 0, z: 0 },
          pos_2_5d: { x: 200, y: 0, z: 0 },
          pos_3d: { x: 200, y: 0, z: 0 },
        },
      ],
      edges: [
        {
          source_id: "#n-1",
          target_id: "#p-1",
          relation: "supports",
          branch_id: "main",
        },
      ],
    },
  } as unknown as RuntimeSnapshot;
}

beforeAll(() => {
  (window as unknown as { __TAURI__: unknown }).__TAURI__ = {
    core: {
      invoke: async (_cmd: string, args: DispatchCall) => {
        calls.push({ command: args.command, payload: args.payload });
        return { snapshot_omitted: true };
      },
    },
  };
});

afterAll(() => {
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
});

beforeEach(() => {
  calls.length = 0;
  projectOverviewStore.getState().reset();
  wb.showProjectOverviewDrawer = false;
  wb.canvasScope = "project";
  wb.currentLang = "zh";
  wb.pluginHost = null;
  hudStore.getState().setLang("zh");

  toggleBtn = document.createElement("button");
  toggleBtn.id = "toggle-project-overview-btn";
  document.body.append(toggleBtn);

  drawerEl = document.createElement("div");
  drawerEl.id = "project-overview-drawer";
  drawerEl.className = "project-overview-drawer";
  drawerEl.dataset.reactIsland = "project-overview";
  document.body.append(drawerEl);

  rootEl = document.createElement("div");
  rootEl.id = HUD_ROOT_ID;
  rootEl.hidden = true;
  document.body.append(rootEl);

  const snap = makeSnapshot();
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  const root = renderRootSync(rootEl, <ProjectOverviewIsland />);
  unmountRoot = () => root.unmount();
});

afterEach(() => {
  unmountRoot?.();
  unmountRoot = null;
  wb.pluginHost = null;
  cleanup();
  document.body.replaceChildren();
});

test("ProjectOverviewIsland renders ordered cards, cross-doc KPIs, plugin KPIs, and scope dimming", () => {
  const onPluginKpiClick = vi.fn();
  wb.pluginHost = {
    slots: { map: () => new Map([["risk", {}]]) },
    getRegistryVersion: () => 2,
    evaluateOverviewKpis: () => [
      {
        id: "risk-radar",
        label: "Risk Score",
        value: "2",
        tone: "danger",
        onClick: onPluginKpiClick,
      },
    ],
  } as unknown as typeof wb.pluginHost;

  act(() => {
    applyProjectOverviewState("click_toggle");
    renderProjectOverviewDrawer(true);
  });

  expect(drawerEl.classList.contains("open")).toBe(true);
  expect(drawerEl.getAttribute("data-open-source")).toBe("pinned");
  expect(toggleBtn.getAttribute("data-overview-pinned")).toBe("true");

  expect(drawerEl.querySelector("h3")?.textContent).toBe("Supply Chain Review");
  const kpiVals = Array.from(drawerEl.querySelectorAll(".proj-kpi-box .kpi-val")).map(
    (el) => el.textContent,
  );
  // docs=3, active=2, stale=1, falsified=0, crossLinks=1, plugin risk=2
  expect(kpiVals).toEqual(["3", "2", "1", "0", "1", "2"]);

  // Cards ordered: case -> principle -> source
  const cardPaths = Array.from(drawerEl.querySelectorAll<HTMLElement>(".proj-doc-card")).map(
    (el) => el.dataset.relPath,
  );
  expect(cardPaths).toEqual(["cases/c1.md", "principles/core.md", "sources/notes.md"]);

  // Source card counts 1 citation from #n-1
  const sourceCard = drawerEl.querySelector<HTMLElement>('[data-rel-path="sources/notes.md"]');
  expect(sourceCard?.textContent).toContain("1 引用");

  // File scope dims non-current docs
  act(() => {
    wb.canvasScope = "file";
    renderProjectOverviewDrawer(true);
  });
  expect(
    drawerEl.querySelector('[data-rel-path="cases/c1.md"]')?.classList.contains("active"),
  ).toBe(true);
  expect(
    drawerEl
      .querySelector('[data-rel-path="principles/core.md"]')
      ?.classList.contains("is-dimmed-doc"),
  ).toBe(true);

  // Clicking plugin KPI dismisses overview and invokes plugin callback
  fireEvent.click(drawerEl.querySelector('[data-plugin-kpi-id="risk-radar"]') as HTMLElement);
  expect(onPluginKpiClick).toHaveBeenCalledTimes(1);
  expect(drawerEl.classList.contains("open")).toBe(false);
});

test("ProjectOverviewIsland card click dispatches open_markdown_file and reacts to language changes", async () => {
  act(() => {
    applyProjectOverviewState("hover_enter");
    wb.currentLang = "en";
    hudStore.getState().setLang("en");
  });

  const sourceCard = drawerEl.querySelector<HTMLElement>('[data-rel-path="sources/notes.md"]');
  expect(sourceCard?.textContent).toContain("1 Refs");
  expect(sourceCard?.textContent).toContain("Open Document →");

  fireEvent.click(sourceCard!.parentElement!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "open_markdown_file")).toBe(true);
  });
  expect(calls.find((c) => c.command === "open_markdown_file")?.payload).toEqual({
    rel_path: "sources/notes.md",
  });
  expect(drawerEl.classList.contains("open")).toBe(false);
});

test("ProjectOverviewIsland supports KPI/tier/search filtering, clickable preview node jumps, and Board View bridges", async () => {
  setPendingBoardViewIntent(null);
  act(() => {
    applyProjectOverviewState("hover_enter");
    renderProjectOverviewDrawer(true);
  });

  // 1. Clicking 'stale' KPI pins hover-open overview and filters grid to docs containing stale nodes
  const staleKpi = drawerEl.querySelector<HTMLElement>('[data-kpi-filter="stale"]')!;
  fireEvent.click(staleKpi);
  expect(drawerEl.getAttribute("data-open-source")).toBe("pinned");
  expect(staleKpi.getAttribute("data-active")).toBe("true");
  const stalePaths = Array.from(drawerEl.querySelectorAll<HTMLElement>(".proj-doc-card")).map(
    (el) => el.dataset.relPath,
  );
  expect(stalePaths).toEqual(["cases/c1.md"]);

  // Toggle stale KPI back off -> shows all 3 docs
  fireEvent.click(staleKpi);
  expect(drawerEl.querySelectorAll(".proj-doc-card").length).toBe(3);

  // 2. Tier filter tab slider + directional grid transition + tier (`source`) + live search (`supplier`)
  expect(drawerEl.querySelector(".proj-filter-tabs .proj-filter-tab-slider")).not.toBeNull();
  fireEvent.click(drawerEl.querySelector<HTMLElement>('[data-overview-tier="source"]')!);
  expect(drawerEl.querySelector(".proj-doc-grid")?.getAttribute("data-grid-transition")).toBe(
    "from-right",
  );
  expect(
    Array.from(drawerEl.querySelectorAll<HTMLElement>(".proj-doc-card")).map(
      (el) => el.dataset.relPath,
    ),
  ).toEqual(["sources/notes.md"]);

  fireEvent.click(drawerEl.querySelector<HTMLElement>('[data-overview-tier="all"]')!);
  expect(drawerEl.querySelector(".proj-doc-grid")?.getAttribute("data-grid-transition")).toBe(
    "from-left",
  );
  const searchInput = drawerEl.querySelector<HTMLInputElement>(".proj-overview-search-input")!;
  fireEvent.change(searchInput, { target: { value: "single critical supplier" } });
  expect(
    Array.from(drawerEl.querySelectorAll<HTMLElement>(".proj-doc-card")).map(
      (el) => el.dataset.relPath,
    ),
  ).toEqual(["principles/core.md"]);
  fireEvent.change(searchInput, { target: { value: "" } });

  // 3. Semantic class pill sets pending Board View intent and dismisses overview
  const decisionClassPill = drawerEl.querySelector<HTMLElement>('[data-overview-class="decision"]')!;
  expect(decisionClassPill).not.toBeNull();
  fireEvent.click(decisionClassPill);
  expect(drawerEl.classList.contains("open")).toBe(false);
  expect(consumePendingBoardViewIntent()).toEqual({
    groupBy: "flow",
    focusColumnId: "decision",
  });

  // 4. Re-open and click a preview node (#n-2) inside cases/c1.md -> selects #n-2 and closes overview
  act(() => {
    applyProjectOverviewState("click_toggle");
  });
  const previewBtn = drawerEl.querySelector<HTMLElement>('[data-overview-preview-node="n-2"]')!;
  expect(previewBtn).not.toBeNull();
  fireEvent.click(previewBtn);
  expect(drawerEl.classList.contains("open")).toBe(false);
  expect(Array.from(wb.selectedNodeIds)).toEqual(["n-2"]);
});
