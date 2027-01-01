import { vi } from "vitest";
import { notifyToastProviderMounted, toastManager } from "../../lib/toast.ts";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createInitialWhatIfConfirmPopoverState } from "../../diffAndWhatIf.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { openWhatIfAddStepForBranch } from "../dock/whatIfDock.ts";
import { resetDockStoreForTest } from "../dock/dockStore.ts";
import { WhatIfDockIsland } from "./WhatIfDockIsland.tsx";

interface RecordedIpc {
  command: string;
  payload: Record<string, unknown>;
}

const prevSnap = wb.SNAP;
const prevShowAll = wb.showAllWhatIfBranches;
const prevPopoverState = wb.whatIfConfirmPopoverState;

let calls: RecordedIpc[] = [];
let hostError: "full" | "slim" | "missing" | "offline" | null = null;

function makeSnapshot(opts: {
  activeBranchId?: string;
  baselineChanged?: boolean;
  readOnlyNewerFormat?: boolean;
} = {}): RuntimeSnapshot {
  const activeBranchId = opts.activeBranchId ?? "main";
  return {
    active_project_id: "proj-wi",
    active_project_root: "/vault",
    active_branch_id: activeBranchId,
    active_file_path: "cases/case-1.md",
    read_only_newer_format: Boolean(opts.readOnlyNewerFormat),
    vault_files: [{ id: "case-1", rel_path: "cases/case-1.md", title: "Case 1", kind: "case" }],
    scene: {
      nodes: [
        {
          node_id: "#d-1",
          case_id: "case-1",
          branch_id: "main",
          kind: "decision",
          class: "decision",
          status: "active",
          content: "Baseline decision",
          x: 0,
          y: 0,
          z: 0,
        },
        {
          node_id: "#w-1",
          case_id: "case-1",
          branch_id: "what-if/escrow",
          kind: "decision",
          class: "decision",
          status: "active",
          content: "Escrow step one",
          x: 100,
          y: 120,
          z: 0,
        },
        {
          node_id: "#w-2",
          case_id: "case-1",
          branch_id: "what-if/escrow",
          kind: "claim",
          class: "claim",
          status: "active",
          content: "Escrow step two",
          x: 200,
          y: 120,
          z: 0,
        },
      ],
      edges: [
        {
          source_id: "#w-1",
          target_id: "#d-1",
          relation: "falsifies",
          branch_id: "what-if/escrow",
        },
      ],
    },
    overview: {
      branches: ["main", "what-if/escrow"],
      what_if_details: [
        {
          branch_id: "what-if/escrow",
          generation_id: "initial",
          case_id: "case-1",
          pivot_node_id: "#d-1",
          title: "分阶段托管",
          hypothesis: "先托管再放款",
          node_count: 2,
          baseline_changed: Boolean(opts.baselineChanged),
        },
      ],
      recent_mutations: [],
    },
  } as unknown as RuntimeSnapshot;
}

function applySnap(snap: RuntimeSnapshot): void {
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
}

beforeEach(() => {
  calls = [];
  hostError = null;
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");
  wb.showAllWhatIfBranches = false;
  wb.whatIfConfirmPopoverState = createInitialWhatIfConfirmPopoverState();
  resetDockStoreForTest();

  document.body.innerHTML = `
    <div id="aeon-scrubber-dock" data-active-dock-tab="what-if">
      <div class="aeon-dock-sheet">
        <div id="bottom-dock-header">
          <div id="bottom-dock-tabs">
            <button id="bottom-dock-tab-whatif"><span class="aeon-dock-tab-badge" id="whatif-tab-count-pill" hidden></span></button>
          </div>
          <div id="bottom-dock-summary">
            <div class="aeon-dock-summary-slot" id="bottom-dock-summary-whatif" data-bottom-dock-summary-for="what-if" data-react-island="whatif-summary"></div>
          </div>
        </div>
        <div id="bottom-dock-content-drawer">
          <div class="aeon-dock-panel active" id="bottom-dock-panel-whatif" data-bottom-dock-panel="what-if" data-react-island="whatif-dock"></div>
        </div>
      </div>
    </div>
    <div class="doc-whatif-sandbox-bar" id="doc-whatif-sandbox-bar" data-whatif-sandbox-bar="true" data-react-island="whatif-sandbox-bar" hidden></div>
    <div id="ks-react-portal"></div>
  `;

  (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "dispatch_ipc") {
          calls.push({
            command: String(args.command ?? ""),
            payload: (args.payload ?? {}) as Record<string, unknown>,
          });
          if (hostError === "missing") return null;
          if (hostError === "offline") throw new Error("IPC offline");
          if (hostError === "full") return { snapshot: makeSnapshot(), error: "Conflict" };
          return { snapshot_omitted: true, result: null, error: hostError && "Conflict" };
        }
        return wb.SNAP;
      },
    },
  };
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  wb.SNAP = prevSnap;
  wb.showAllWhatIfBranches = prevShowAll;
  wb.whatIfConfirmPopoverState = prevPopoverState;
  resetDockStoreForTest();
});

test("WhatIfDockIsland renders branch cards, opens confirm popover, and promotes a branch", async () => {
  const snap = makeSnapshot({ activeBranchId: "main" });
  snap.overview.what_if_details![0].generation_id = "escrow-original";
  snap.scene.what_if_steps = {
    "what-if/escrow": [
      { node_id: "w-1", promoted_id: "w-promoted-01", kind: "decision", content: "Escrow step one", references: [] },
      { node_id: "w-2", promoted_id: "w-promoted-02", kind: "claim", content: "Escrow step two", references: [] },
    ],
  };
  applySnap(snap);
  render(<WhatIfDockIsland />);

  expect(document.getElementById("whatif-tab-count-pill")?.textContent).toBe("1");
  expect(document.getElementById("whatif-active-branch-text")?.textContent).toContain("主线");
  expect(document.getElementById("doc-whatif-sandbox-bar")?.hidden).toBe(true);

  const card = document.querySelector<HTMLElement>('.whatif-branch-card[data-whatif-branch="what-if/escrow"]');
  expect(card).not.toBeNull();

  // Clicking promote opens #whatif-confirm-popover inside .aeon-dock-sheet
  const promoteBtn = card!.querySelector<HTMLButtonElement>('[data-whatif-promote="what-if/escrow"]')!;
  fireEvent.click(promoteBtn);

  const popover = document.querySelector<HTMLElement>(".aeon-dock-sheet #whatif-confirm-popover");
  expect(popover).not.toBeNull();
  expect(popover?.getAttribute("data-open")).toBe("true");
  expect(popover?.getAttribute("data-confirm-action")).toBe("promote");
  expect(Array.from(popover!.querySelectorAll(".whatif-confirm-preview-id"), (item) => item.textContent))
    .toEqual(["[decision] #w-promoted-01", "[claim] #w-promoted-02"]);

  // Confirming dispatches promote_what_if_branch and closes popover
  fireEvent.click(document.getElementById("whatif-confirm-submit-btn")!);
  await waitFor(() =>
    expect(
      calls.some((c) => c.command === "promote_what_if_branch" && c.payload.branch_id === "what-if/escrow"),
    ).toBe(true),
  );
  expect(calls.find((c) => c.command === "promote_what_if_branch")?.payload.generation_id).toBe("escrow-original");
  expect(calls.find((c) => c.command === "promote_what_if_branch")?.payload._origin).toEqual({
    project_id: "proj-wi", project_root: "/vault", branch_id: "main",
  });
  expect(document.getElementById("whatif-confirm-popover")).toBeNull();
});

test.each(["escrow-original", ""])("a replacement or missing branch identity cannot authorize discard (%s)", async initial => {
  const snap = makeSnapshot({ activeBranchId: "main" });
  snap.overview.what_if_details![0].generation_id = initial;
  applySnap(snap);
  render(<WhatIfDockIsland />);
  fireEvent.click(document.querySelector<HTMLButtonElement>('[data-whatif-discard="what-if/escrow"]')!);
  snap.overview.what_if_details![0].generation_id = "escrow-recreated";
  await act(async () => { fireEvent.click(document.getElementById("whatif-confirm-submit-btn")!); });
  expect(calls.some(c => c.command === "discard_what_if_branch")).toBe(false);
  expect(document.getElementById("whatif-confirm-popover")).not.toBeNull();
});

test("WhatIfDockIsland enforces baseline_changed guard and renders #doc-whatif-sandbox-bar when branch is active", async () => {
  applySnap(makeSnapshot({ activeBranchId: "what-if/escrow", baselineChanged: true }));
  render(<WhatIfDockIsland />);

  const card = document.querySelector<HTMLElement>('.whatif-branch-card[data-whatif-branch="what-if/escrow"]')!;
  expect(card.classList.contains("active")).toBe(true);
  expect(card.getAttribute("data-baseline-changed")).toBe("true");
  expect(card.querySelector<HTMLButtonElement>('[data-whatif-promote="what-if/escrow"]')?.disabled).toBe(true);

  // Sandbox drawer bar reveals with both steps and disabled promote button
  const sandboxBar = document.getElementById("doc-whatif-sandbox-bar")!;
  expect(sandboxBar.hidden).toBe(false);
  expect(sandboxBar.querySelectorAll(".wi-sb-step-item").length).toBe(2);
  expect(sandboxBar.querySelector<HTMLButtonElement>('[data-wi-sb-action="promote"]')?.disabled).toBe(true);

  // Clicking Return to Mainline dispatches set_active_branch main
  fireEvent.click(sandboxBar.querySelector<HTMLButtonElement>('[data-wi-sb-action="return-main"]')!);
  await waitFor(() =>
    expect(
      calls.some((c) => c.command === "set_active_branch" && c.payload.branch_id === "main"),
    ).toBe(true),
  );

  // Switching snapshot back to main hides sandbox bar
  act(() => {
    applySnap(makeSnapshot({ activeBranchId: "main" }));
  });
  expect(sandboxBar.hidden).toBe(true);
});

test("the What-If tab drops its badge when the last branch disappears", () => {
  applySnap(makeSnapshot());
  render(<WhatIfDockIsland />);
  const badge = document.getElementById("whatif-tab-count-pill")!;
  expect(badge.hidden).toBe(false);
  expect(badge.textContent).toBe("1");

  const empty = makeSnapshot();
  empty.overview.branches = ["main"];
  empty.overview.what_if_details = [];
  act(() => applySnap(empty));
  expect(badge.hidden).toBe(true);
  expect(badge.textContent).toBe("");

  act(() => applySnap(makeSnapshot()));
  expect(badge.hidden).toBe(false);
  expect(badge.textContent).toBe("1");
});

test("WhatIfDockIsland empty state provides manual create and prefill-only AI button without firing LLM turn", () => {
  const emptySnap = {
    ...makeSnapshot({ activeBranchId: "main" }),
    overview: {
      branches: ["main"],
      what_if_details: [],
      recent_mutations: [],
    },
  } as unknown as RuntimeSnapshot;

  const composerInput = document.createElement("textarea");
  composerInput.id = "agent-composer-input";
  document.body.append(composerInput);

  const prevFocused = wb.focusedNodeId;
  const prevRightView = wb.rightPanelView;
  try {
    wb.focusedNodeId = "d-1";
    applySnap(emptySnap);
    render(<WhatIfDockIsland />);

    const emptyBanner = document.querySelector<HTMLElement>('[data-whatif-empty="true"]');
    expect(emptyBanner).not.toBeNull();
    expect(document.querySelector('[data-whatif-open-create="true"]')).not.toBeNull();

    const askAiBtn = document.querySelector<HTMLButtonElement>('[data-whatif-ask-ai="true"]')!;
    expect(askAiBtn.querySelector('svg[data-mgc="mgc_bot_line"]')).not.toBeNull();
    expect(askAiBtn.querySelector('svg[data-mgc="mgc_sparkles_2_line"]')).toBeNull();
    fireEvent.click(askAiBtn);

    expect(composerInput.value).toBe("/whatif #d-1 ");
    expect(wb.rightPanelView).toBe("agent");
    expect(calls.length).toBe(0);
  } finally {
    wb.focusedNodeId = prevFocused;
    wb.rightPanelView = prevRightView;
  }
});

test("WhatIfDockIsland disables sandbox bar edit and delete buttons when vault is read-only", () => {
  applySnap(makeSnapshot({ activeBranchId: "what-if/escrow", readOnlyNewerFormat: true }));
  render(<WhatIfDockIsland />);

  const sandboxBar = document.getElementById("doc-whatif-sandbox-bar")!;
  expect(sandboxBar.hidden).toBe(false);
  expect(sandboxBar.querySelector<HTMLButtonElement>('[data-wi-sb-action="add-step"]')?.disabled).toBe(true);
  expect(sandboxBar.querySelector<HTMLButtonElement>('[data-wi-edit-node="w-1"]')?.disabled).toBe(true);
  expect(sandboxBar.querySelector<HTMLButtonElement>('[data-wi-delete-node="w-1"]')?.disabled).toBe(true);
  expect(sandboxBar.querySelector<HTMLButtonElement>('[data-wi-sb-action="edit-meta"]')?.disabled).toBe(true);
  expect(sandboxBar.querySelector<HTMLButtonElement>('[data-wi-sb-action="clone"]')?.disabled).toBe(true);
  expect(sandboxBar.querySelector<HTMLButtonElement>('[data-wi-sb-action="discard"]')?.disabled).toBe(true);
});

test("WhatIfDockIsland renders compare-all metrics strip and clones branches cleanly", async () => {
  const base = makeSnapshot({ activeBranchId: "main" });
  const compareSnap = {
    ...base,
    scene: {
      nodes: [
        ...base.scene.nodes,
        {
          node_id: "#d-1",
          case_id: "case-1",
          branch_id: "what-if/escrow",
          kind: "decision",
          class: "decision",
          status: "falsified",
          content: "Baseline decision",
          x: 0,
          y: 0,
          z: 0,
        },
      ],
      edges: base.scene.edges,
    },
  } as unknown as RuntimeSnapshot;

  applySnap(compareSnap);
  render(<WhatIfDockIsland />);

  // The selected mode stays available to readers when the visual cue changes.
  const main = document.getElementById("whatif-main-branch-btn")!;
  const compare = document.getElementById("whatif-show-all-toggle-btn")!;
  expect(main.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(compare);
  await waitFor(() => {
    expect(document.querySelector('[data-whatif-compare-metrics="what-if/escrow"]')).not.toBeNull();
  });
  expect(main.getAttribute("aria-pressed")).toBe("false");
  expect(compare.getAttribute("aria-pressed")).toBe("true");
  const metricsRow = document.querySelector<HTMLElement>(
    '[data-whatif-compare-metrics="what-if/escrow"]',
  )!;
  expect(metricsRow.querySelector('[data-metric="falsified"]')?.textContent).toContain("1");
  expect(metricsRow.querySelector('.ks-status-chip[data-metric="falsified"]')?.getAttribute("data-tone")).toBe("falsified");
  expect(metricsRow.querySelector('.ks-status-chip[data-metric="stale"]')?.getAttribute("data-tone")).toBe("neutral");
  expect(metricsRow.querySelector('.ks-status-chip[data-metric="baseline"]')?.getAttribute("data-tone")).toBe("active");

  // Click clone button on branch card
  fireEvent.click(document.querySelector('[data-whatif-clone="what-if/escrow"]')!);
  await waitFor(() => {
    expect(
      calls.some(
        (c) => c.command === "clone_what_if_branch" && c.payload.source_branch_id === "what-if/escrow",
      ),
    ).toBe(true);
  });
});

test("dock confirmation targets the project where its popover opened", async () => {
  applySnap(makeSnapshot());
  render(<WhatIfDockIsland />);
  fireEvent.click(document.querySelector('[data-whatif-promote="what-if/escrow"]')!);
  act(() => applySnap({ ...makeSnapshot(), active_project_id: "another" }));
  await act(async () => { fireEvent.click(document.getElementById("whatif-confirm-submit-btn")!); });
  expect(calls).toEqual([]);
});

test.each([
  ["promote", "full"], ["promote", "slim"], ["discard", "full"], ["discard", "slim"],
  ["promote", "missing"], ["discard", "offline"],
] as const)("%s rejection with a %s reply retains the confirmation and comparison view", async (action, reply) => {
  applySnap(makeSnapshot());
  wb.showAllWhatIfBranches = true;
  wb.hoveredWhatIfBranchId = "what-if/escrow";
  render(<WhatIfDockIsland />);
  fireEvent.click(document.querySelector(`[data-whatif-${action}="what-if/escrow"]`)!);
  hostError = reply;
  const submit = () => document.getElementById("whatif-confirm-submit-btn") as HTMLButtonElement;
  const release = notifyToastProviderMounted();
  const add = vi.spyOn(toastManager, "add");
  try {
    await act(async () => {
      fireEvent.click(submit());
      fireEvent.click(submit());
    });
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0]![0].type).toBe("error");
  } finally {
    release();
    add.mockRestore();
  }
  expect(calls.map(c => c.command)).toEqual([`${action}_what_if_branch`]);
  expect(wb.showAllWhatIfBranches).toBe(true);
  expect(wb.hoveredWhatIfBranchId).toBe("what-if/escrow");
  expect(submit().disabled).toBe(false);
  expect(wb.whatIfConfirmPopoverState.isOpen).toBe(true);
});

test.each(["/vault", "/other"])("add-step opens only after navigating within the same project root (%s)", async (root) => {
  applySnap(makeSnapshot());
  try {
    const opening = openWhatIfAddStepForBranch("what-if/escrow");
    applySnap({ ...makeSnapshot({ activeBranchId: "what-if/escrow" }), active_project_root: root });
    await opening;
    const step = dialogStore.getState().whatIfStep;
    expect(step.open).toBe(root === "/vault");
    if (step.open) {
      expect(step.scope).toEqual({
        project_id: "proj-wi", project_root: "/vault", branch_id: "what-if/escrow", targetGeneration: "initial",
      });
    }
  } finally {
    dialogStore.getState().closeWhatIfStep();
  }
});
