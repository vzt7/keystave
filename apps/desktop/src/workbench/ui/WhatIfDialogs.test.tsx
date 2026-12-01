import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { hudStore } from "../core/hudStore.ts";
import { closeAllKsModals, isModalOpen } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { openCreateWhatIfModal, openWhatIfStepModal } from "../dock/whatIfModals.ts";
import { HUD_ROOT_ID, renderRootSync } from "../hudRoot.tsx";
import { CreateWhatIfDialog, WhatIfStepDialog } from "./WhatIfDialogs.tsx";

interface DispatchCall {
  command: string;
  payload: Record<string, unknown>;
}

const calls: DispatchCall[] = [];
let portal: HTMLElement;
let rootEl: HTMLElement;
let unmountRoot: (() => void) | null = null;

function makeSnapshot(withWhatIf: boolean): RuntimeSnapshot {
  return {
    active_project_id: "proj-wi",
    active_branch_id: withWhatIf ? "what-if/alt-pricing" : "main",
    active_theme_id: "studio",
    active_dimension: "2d",
    active_file_path: "cases/c1.md",
    active_file_content: "",
    projects: [{ project_id: "proj-wi", name: "Pricing Lab" }],
    vault_files: [{ id: "c1", kind: "case", rel_path: "cases/c1.md", title: "Pricing Case" }],
    entity_names: [],
    overview: {
      branches: withWhatIf ? ["main", "what-if/alt-pricing"] : ["main"],
      what_if_details: withWhatIf
        ? [
            {
              branch_id: "what-if/alt-pricing",
              case_id: "c1",
              title: "Alt Pricing",
              pivot_node_id: "#n-1",
              node_count: 1,
            },
          ]
        : [],
      recent_mutations: [],
    },
    scene: {
      nodes: [
        {
          node_id: "#n-1",
          branch_id: "main",
          case_id: "c1",
          kind: "decision",
          class: "decision",
          status: "active",
          content: "Raise enterprise floor price",
          line_number: 5,
          pos_2d: { x: 0, y: 0, z: 0 },
          pos_2_5d: { x: 0, y: 0, z: 0 },
          pos_3d: { x: 0, y: 0, z: 0 },
        },
        ...(withWhatIf
          ? [
              {
                node_id: "#wi-1",
                branch_id: "what-if/alt-pricing",
                case_id: "c1",
                kind: "outcome",
                class: "outcome",
                status: "active",
                content: "Keep legacy tier with usage add-on",
                line_number: 8,
                pos_2d: { x: 100, y: 0, z: 0 },
                pos_2_5d: { x: 100, y: 0, z: 0 },
                pos_3d: { x: 100, y: 0, z: 0 },
              },
            ]
          : []),
      ],
      edges: withWhatIf
        ? [
            {
              source_id: "#n-1",
              target_id: "#wi-1",
              relation: "causes",
              branch_id: "what-if/alt-pricing",
            },
          ]
        : [],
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
  portal = document.createElement("div");
  portal.id = HUD_PORTAL_ID;
  document.body.append(portal);

  rootEl = document.createElement("div");
  rootEl.id = HUD_ROOT_ID;
  rootEl.hidden = true;
  document.body.append(rootEl);

  const root = renderRootSync(
    rootEl,
    <>
      <CreateWhatIfDialog />
      <WhatIfStepDialog />
    </>,
  );
  unmountRoot = () => root.unmount();
});

afterEach(() => {
  closeAllKsModals();
  unmountRoot?.();
  unmountRoot = null;
  cleanup();
  document.body.replaceChildren();
});

test("CreateWhatIfDialog preselects pivot, updates live slug preview, and dispatches create_what_if_branch", async () => {
  const snap = makeSnapshot(false);
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  // Opening step modal when no what-if branch exists falls back to CreateWhatIfDialog
  act(() => {
    openWhatIfStepModal({ defaultTargetNodeId: "#n-1" });
  });

  const modal = portal.querySelector<HTMLElement>("#create-whatif-modal");
  expect(modal).not.toBeNull();
  expect(modal?.dataset.whatifDialog).toBe("true");
  expect(isModalOpen()).toBe(true);

  const slugInput = document.getElementById("whatif-slug-input") as HTMLInputElement;
  fireEvent.change(slugInput, { target: { value: "Escrow Guard!" } });
  expect(document.getElementById("whatif-branch-preview")?.textContent).toBe("what-if/escrow-guard");

  fireEvent.change(document.getElementById("whatif-hypothesis-input") as HTMLInputElement, {
    target: { value: "Cap phase-1 release at 15%" },
  });
  fireEvent.change(document.getElementById("whatif-decision-input") as HTMLTextAreaElement, {
    target: { value: "Freeze phase-2 if KPI misses" },
  });
  fireEvent.submit(document.getElementById("create-whatif-form") as HTMLFormElement);

  await waitFor(() => {
    expect(calls.some((c) => c.command === "create_what_if_branch")).toBe(true);
  });
  const call = calls.find((c) => c.command === "create_what_if_branch");
  expect(call?.payload).toEqual({
    branch_slug: "escrow-guard",
    pivot_node_id: "#n-1",
    title: "escrow-guard",
    hypothesis: "Cap phase-1 release at 15%",
    decision_content: "Freeze phase-2 if KPI misses",
  });
  expect(isModalOpen()).toBe(false);
});

test("WhatIfStepDialog supports appending and editing counterfactual steps via upsert_what_if_node", async () => {
  const snap = makeSnapshot(true);
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  act(() => {
    openWhatIfStepModal({
      branchId: "what-if/alt-pricing",
      editNodeId: "#wi-1",
      defaultRelation: "falsifies",
    });
  });

  const modal = portal.querySelector<HTMLElement>("#whatif-step-modal");
  expect(modal).not.toBeNull();
  expect(modal?.dataset.whatifStepDialog).toBe("true");
  expect(document.getElementById("whatif-step-branch-pill")?.textContent).toContain("Alt Pricing");
  expect((document.getElementById("whatif-step-content-input") as HTMLTextAreaElement).value).toBe(
    "Keep legacy tier with usage add-on",
  );

  fireEvent.change(document.getElementById("whatif-step-content-input") as HTMLTextAreaElement, {
    target: { value: "Falsifies enterprise floor price increase" },
  });
  fireEvent.submit(document.getElementById("whatif-step-form") as HTMLFormElement);

  await waitFor(() => {
    expect(calls.some((c) => c.command === "upsert_what_if_node")).toBe(true);
  });
  const call = calls.find((c) => c.command === "upsert_what_if_node");
  expect(call?.payload).toMatchObject({
    branch_id: "what-if/alt-pricing",
    case_id: "c1",
    node_id: "wi-1",
    kind: "outcome",
    content: "Falsifies enterprise floor price increase",
    relation: "falsifies",
  });
  expect(isModalOpen()).toBe(false);
});
