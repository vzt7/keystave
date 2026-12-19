// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createInitialWhatIfConfirmPopoverState } from "../../diffAndWhatIf.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { resetDockStoreForTest } from "../dock/dockStore.ts";
import { AgentBranchBarIsland } from "./AgentBranchBarIsland.tsx";

interface RecordedIpc {
  command: string;
  payload: Record<string, unknown>;
}

const prevSnap = wb.SNAP;
const prevShowAll = wb.showAllWhatIfBranches;
const prevPopover = wb.whatIfConfirmPopoverState;
const prevStage = wb.activeStageMode;

let calls: RecordedIpc[] = [];

function buildSnap(opts: {
  activeBranchId?: string;
  branchCount?: number;
  baselineChanged?: boolean;
  readOnlyNewerFormat?: boolean;
} = {}): RuntimeSnapshot {
  const count = opts.branchCount ?? 1;
  const activeBranchId = opts.activeBranchId ?? "main";
  const allDetails = Array.from({ length: count }, (_, idx) => {
    const n = idx + 1;
    const branchId = `what-if/scenario-${n}`;
    return {
      branch_id: branchId,
      generation_id: `generation-${branchId}`,
      case_id: "c1",
      pivot_node_id: "#d-1",
      title: `推演方案 ${n}`,
      hypothesis: `假设 ${n}`,
      node_count: 1,
      baseline_changed: Boolean(opts.baselineChanged && branchId === activeBranchId),
    };
  });

  return {
    active_project_id: "proj-chat",
    active_branch_id: activeBranchId,
    active_file_path: "cases/c1.md",
    read_only_newer_format: Boolean(opts.readOnlyNewerFormat),
    vault_files: [{ id: "c1", rel_path: "cases/c1.md", title: "Case 1", kind: "case" }],
    overview: {
      branches: ["main", ...allDetails.map((d) => d.branch_id)],
      what_if_details: allDetails,
      recent_mutations: [],
    },
    scene: {
      nodes: [
        {
          node_id: "#d-1",
          case_id: "c1",
          branch_id: "main",
          kind: "decision",
          class: "decision",
          status: "active",
          content: "Baseline decision",
          line_number: 5,
          pos_2d: { x: 0, y: 0, z: 0 },
          pos_2_5d: { x: 0, y: 0, z: 0 },
          pos_3d: { x: 0, y: 0, z: 0 },
        },
        ...(activeBranchId !== "main"
          ? [
              {
                node_id: "#d-1",
                case_id: "c1",
                branch_id: activeBranchId,
                kind: "decision",
                class: "decision",
                status: "falsified",
                content: "Baseline decision",
                line_number: 5,
                pos_2d: { x: 0, y: 0, z: 0 },
                pos_2_5d: { x: 0, y: 0, z: 0 },
                pos_3d: { x: 0, y: 0, z: 0 },
              },
              {
                node_id: "#o-2",
                case_id: "c1",
                branch_id: activeBranchId,
                kind: "outcome",
                class: "outcome",
                status: "stale",
                content: "Downstream outcome",
                line_number: 7,
                pos_2d: { x: 80, y: 0, z: 0 },
                pos_2_5d: { x: 80, y: 0, z: 0 },
                pos_3d: { x: 80, y: 0, z: 0 },
              },
              {
                node_id: "#w-1",
                case_id: "c1",
                branch_id: activeBranchId,
                kind: "note",
                class: "note",
                status: "active",
                content: "Stress test d-1",
                line_number: 1,
                pos_2d: { x: 0, y: 100, z: 0 },
                pos_2_5d: { x: 0, y: 100, z: 0 },
                pos_3d: { x: 0, y: 100, z: 0 },
              },
            ]
          : []),
      ],
      edges:
        activeBranchId !== "main"
          ? [
              {
                source_id: "#w-1",
                target_id: "#d-1",
                relation: "falsifies",
                branch_id: activeBranchId,
              },
              {
                source_id: "#d-1",
                target_id: "#o-2",
                relation: "causes",
                branch_id: activeBranchId,
              },
            ]
          : [],
    },
  } as unknown as RuntimeSnapshot;
}

beforeEach(() => {
  calls = [];
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");
  wb.showAllWhatIfBranches = false;
  wb.whatIfConfirmPopoverState = createInitialWhatIfConfirmPopoverState();
  wb.activeStageMode = "preview";
  resetDockStoreForTest();

  document.body.innerHTML = `
    <div id="aeon-scrubber-dock" data-active-dock-tab="what-if">
      <div class="aeon-dock-sheet"></div>
    </div>
    <div class="ap-branch-bar" id="agent-branch-bar" data-react-island="agent-branch-bar" hidden></div>
  `;

  (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "dispatch_ipc") {
          calls.push({
            command: String(args.command ?? ""),
            payload: (args.payload ?? {}) as Record<string, unknown>,
          });
          return { snapshot_omitted: true, result: null, error: null };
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
  wb.whatIfConfirmPopoverState = prevPopover;
  wb.activeStageMode = prevStage;
  resetDockStoreForTest();
  document.body.replaceChildren();
});

test("AgentBranchBarIsland stays hidden on mainline with zero what-if branches", () => {
  const snap = buildSnap({ activeBranchId: "main", branchCount: 0 });
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  render(<AgentBranchBarIsland />);
  const bar = document.getElementById("agent-branch-bar")!;
  expect(bar.hidden).toBe(true);
  expect(bar.children.length).toBe(0);
});

test("AgentBranchBarIsland lists up to 3 chips + overflow selector on mainline and switches branches on click", async () => {
  const snap = buildSnap({ activeBranchId: "main", branchCount: 4 });
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  render(<AgentBranchBarIsland />);
  const bar = document.getElementById("agent-branch-bar")!;
  expect(bar.hidden).toBe(false);
  expect(bar.querySelector('[data-branch-mode="main"]')).not.toBeNull();
  expect(bar.querySelectorAll(".ap-bb-chip").length).toBe(3);
  expect(bar.querySelector(".ap-bb-select-trigger")?.textContent).toContain("+1");

  fireEvent.click(bar.querySelector('[data-ap-bb-switch="what-if/scenario-2"]')!);
  await waitFor(() => {
    expect(
      calls.some(
        (c) => c.command === "set_active_branch" && c.payload.branch_id === "what-if/scenario-2",
      ),
    ).toBe(true);
  });
});

test("AgentBranchBarIsland shows active sandbox badge, impact counts, promote guard, and return-to-main", async () => {
  const snap = buildSnap({
    activeBranchId: "what-if/scenario-1",
    branchCount: 2,
    baselineChanged: true,
  });
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  render(<AgentBranchBarIsland />);
  const bar = document.getElementById("agent-branch-bar")!;
  expect(bar.hidden).toBe(false);
  const row = bar.querySelector<HTMLElement>('[data-branch-mode="what-if"]')!;
  expect(row.dataset.branchId).toBe("what-if/scenario-1");
  expect(row.querySelector('[data-baseline-changed="true"]')).not.toBeNull();
  expect(row.querySelector<HTMLButtonElement>('[data-ap-bb-action="promote"]')?.disabled).toBe(true);

  fireEvent.click(row.querySelector('[data-ap-bb-action="return-main"]')!);
  await waitFor(() => {
    expect(
      calls.some((c) => c.command === "set_active_branch" && c.payload.branch_id === "main"),
    ).toBe(true);
  });
});

test("AgentBranchBarIsland supports clone action and disables mutations when vault is read-only", async () => {
  const writableSnap = buildSnap({ activeBranchId: "what-if/scenario-1", branchCount: 1 });
  wb.SNAP = writableSnap;
  hudStore.getState().setSnapshot(writableSnap);
  render(<AgentBranchBarIsland />);

  const cloneBtn = document.querySelector<HTMLButtonElement>('[data-ap-bb-action="clone"]')!;
  fireEvent.click(cloneBtn);
  await waitFor(() => {
    expect(
      calls.some(
        (c) =>
          c.command === "clone_what_if_branch" && c.payload.source_branch_id === "what-if/scenario-1" &&
          c.payload.generation_id === "generation-what-if/scenario-1",
      ),
    ).toBe(true);
  });

  cleanup();
  const readOnlySnap = buildSnap({
    activeBranchId: "what-if/scenario-1",
    branchCount: 1,
    readOnlyNewerFormat: true,
  });
  wb.SNAP = readOnlySnap;
  hudStore.getState().setSnapshot(readOnlySnap);
  document.body.innerHTML = `<div class="ap-branch-bar" id="agent-branch-bar" hidden></div>`;
  render(<AgentBranchBarIsland />);
  expect(document.querySelector<HTMLButtonElement>('[data-ap-bb-action="edit-meta"]')?.disabled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>('[data-ap-bb-action="clone"]')?.disabled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>('[data-ap-bb-action="discard"]')?.disabled).toBe(true);
});
