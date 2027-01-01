import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { dialogStore } from "../core/dialogStore.ts";
import { hudStore } from "../core/hudStore.ts";
import { resolveStaleReviewActions } from "../canvas/detailCard/detailCardModel.ts";
import { closeAllKsModals, confirmActionConfirmModal, isModalOpen } from "../core/modals.ts";
import { applyReply, beginSnapshotRequest } from "../core/ipcSnapshots.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import {
  openCreateWhatIfModal,
  openEditWhatIfMetaModal,
  openWhatIfConfirmModal,
  openWhatIfStepModal,
} from "../dock/whatIfModals.ts";
import { HUD_ROOT_ID, renderRootSync } from "../hudRoot.tsx";
import {
  CreateWhatIfDialog,
  EditWhatIfMetaDialog,
  WhatIfConfirmDialog,
  WhatIfStepDialog,
} from "./WhatIfDialogs.tsx";

interface DispatchCall {
  command: string;
  payload: Record<string, unknown>;
}

const calls: DispatchCall[] = [];
let rejected: "full" | "slim" | undefined;
let portal: HTMLElement;
let rootEl: HTMLElement;
let unmountRoot: (() => void) | null = null;

function makeSnapshot(withWhatIf: boolean): RuntimeSnapshot {
  return {
    active_project_id: "proj-wi",
    active_project_root: "/vault",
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
              generation_id: "first",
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
        if (rejected === "full") return { snapshot: makeSnapshot(true), error: "Conflict" };
        if (rejected === "slim") return { snapshot_omitted: true, error: "Conflict" };
        if (args.command === "upsert_what_if_node") {
          return { snapshot_omitted: true, result: { node_id: args.payload.node_id ?? "wi-2" } };
        }
        if (args.command === "create_what_if_branch") {
          return { snapshot_omitted: true, result: {
            project_id: wb.SNAP?.active_project_id,
            branch_id: `what-if/${args.payload.branch_slug}`,
            pivot_node_id: args.payload.pivot_node_id ?? "",
            inserted_node_ids: ["w-hyp-01", "w-dec-01"],
          } };
        }
        return { snapshot_omitted: true };
      },
    },
  };
});

afterAll(() => {
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
});

beforeEach(() => {
  rejected = undefined;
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
      <EditWhatIfMetaDialog />
      <WhatIfConfirmDialog />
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

test("pivot labels are built on open and refresh live without clearing the scenario draft", () => {
  const publish = (snapshot: RuntimeSnapshot) => act(() => {
    wb.SNAP = snapshot;
    hudStore.getState().setSnapshot(snapshot);
  });
  const snap = makeSnapshot(false);
  const pivot = snap.scene.nodes[0];
  let reads = 0;
  snap.scene.nodes[0] = { ...pivot, get content() { reads++; return pivot.content; } };
  publish(snap);
  expect(reads).toBe(0);

  act(() => openCreateWhatIfModal("#n-1"));
  const picker = document.getElementById("whatif-pivot-select")!;
  expect(picker.textContent).toContain("Raise enterprise floor price");
  expect(reads).toBeGreaterThan(0);
  reads = 0;
  const title = document.getElementById("whatif-title-input") as HTMLInputElement;
  fireEvent.change(title, { target: { value: "Unsaved scenario" } });
  publish({ ...snap, active_file_path: "cases/other.md" });
  expect(reads).toBe(0);

  const updated = makeSnapshot(false);
  updated.scene.nodes[0].content = "Reduce enterprise floor price";
  publish(updated);
  expect(picker.textContent).toContain("Reduce enterprise floor price");
  expect(title.value).toBe("Unsaved scenario");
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
  expect(modal?.className).toContain("min-w-0");
  expect(modal?.className).toContain("max-h-[calc(100dvh-2rem)]");
  expect(modal?.className).toContain("overflow-x-hidden");
  expect(document.getElementById("create-whatif-form")?.className).toContain("min-w-0");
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
    _origin: { project_id: "proj-wi", project_root: "/vault", branch_id: "main" },
    expected_project_id: "proj-wi",
    expected_branch_id: "main",
    branch_slug: "escrow-guard",
    case_id: "c1",
    pivot_node_id: "#n-1",
    title: "Cap phase-1 release at 15%",
    hypothesis: "Cap phase-1 release at 15%",
    decision_content: "Freeze phase-2 if KPI misses",
    initial_relation: "causes",
  });
  expect(isModalOpen()).toBe(false);
});

test.each(["full", "slim"] as const)("%s rejection keeps step and branch drafts editable", async (reply) => {
  wb.SNAP = makeSnapshot(true);
  hudStore.getState().setSnapshot(wb.SNAP);
  rejected = reply;
  for (const [form, field, open] of [
    ["whatif-step-form", "whatif-step-content-input", () => openWhatIfStepModal({ editNodeId: "#wi-1" })],
    ["edit-whatif-meta-form", "whatif-edit-title-input", () => openEditWhatIfMetaModal("what-if/alt-pricing")],
  ] as const) {
    act(open);
    const input = () => document.getElementById(field) as HTMLInputElement;
    fireEvent.change(input(), { target: { value: "Keep my draft" } });
    await act(async () => { fireEvent.submit(document.getElementById(form)!); });
    expect(input().value).toBe("Keep my draft");
    expect(input().disabled).toBe(false);
    expect(isModalOpen()).toBe(true);
    act(() => closeAllKsModals());
  }
  expect(calls.map(c => c.command)).toEqual(["upsert_what_if_node", "update_what_if_branch_meta"]);
});

test.each([false, true])("status confirmations bind the original sandbox from main (replaced %s)", async (replaced) => {
  const snap = makeSnapshot(true);
  snap.active_branch_id = "main";
  wb.SNAP = snap;
  const branchId = "what-if/alt-pricing";
  const actions = resolveStaleReviewActions({ cleanId: "wi-1", caseId: "c1", branchId });
  for (const action of actions) {
    await act(async () => { await action.onActivate(); });
    if (replaced) snap.overview.what_if_details![0].generation_id = "second";
    await act(async () => { await confirmActionConfirmModal(); });
  }
  expect(calls.map((c) => c.command)).toEqual(replaced ? [] : ["revalidate_stale_node", "invalidate_node"]);
  for (const { payload } of calls) {
    expect(payload).toMatchObject({
      branch_id: branchId, generation_id: "first", _origin: { branch_id: "main" },
    });
  }
});

test("a step draft cannot follow a same-name sandbox replacement", async () => {
  wb.SNAP = makeSnapshot(true);
  hudStore.getState().setSnapshot(wb.SNAP);
  act(() => openWhatIfStepModal({ branchId: "what-if/alt-pricing", editNodeId: "#wi-1" }));
  const replacement = makeSnapshot(true);
  replacement.overview.what_if_details![0].generation_id = "second";
  act(() => {
    wb.SNAP = replacement;
    hudStore.getState().setSnapshot(replacement);
  });
  await act(async () => { fireEvent.submit(document.getElementById("whatif-step-form")!); });
  expect(calls.filter((c) => c.command === "upsert_what_if_node")).toHaveLength(0);
  expect(isModalOpen()).toBe(true);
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
  const branch = document.getElementById("whatif-step-branch-pill")!;
  expect(branch.firstElementChild?.textContent).toBe("Alt Pricing");
  expect(branch.textContent).toContain("what-if/alt-pricing");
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
    previous_target_node_id: "n-1",
    previous_relation: "causes",
    relation: "falsifies",
  });
  expect(isModalOpen()).toBe(false);
});

test("WhatIfStepDialog text edits omit untouched fields and never attach a fallback target", async () => {
  const snap = makeSnapshot(true);
  snap.scene.edges[0] = {
    ...snap.scene.edges[0],
    source_id: "#wi-1",
    target_id: "#n-1",
    relation: "LINKS",
  };
  const step = snap.scene.nodes[1];
  step.event_time = "2026-09-03T11:25:00Z";
  step.entities = ["Alice", "Team Blue"];
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  const open = () => act(() => {
    openWhatIfStepModal({ branchId: "what-if/alt-pricing", editNodeId: "#wi-1" });
  });
  const submit = () => fireEvent.submit(document.getElementById("whatif-step-form")!);
  open();
  expect((document.getElementById("whatif-step-entities-input") as HTMLInputElement).value)
    .toBe("Alice, @[Team Blue]");
  fireEvent.change(document.getElementById("whatif-step-content-input")!, {
    target: { value: "Only wording changed" },
  });
  submit();
  await waitFor(() => expect(isModalOpen()).toBe(false));
  const writes = () => calls.filter((c) => c.command === "upsert_what_if_node");
  expect(writes()[0].payload).toEqual({
    _origin: { project_id: "proj-wi", project_root: "/vault", branch_id: "what-if/alt-pricing" },
    branch_id: "what-if/alt-pricing",
    generation_id: "first",
    case_id: "c1",
    node_id: "wi-1",
    require_existing: true,
    expected_content: "Keep legacy tier with usage add-on", expected_kind: "outcome",
    kind: "outcome",
    content: "Only wording changed",
  });

  open();
  for (const id of ["whatif-step-date-input", "whatif-step-entities-input"]) {
    fireEvent.change(document.getElementById(id)!, { target: { value: "" } });
  }
  submit();
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(writes()[1].payload).toMatchObject({ event_time: "", entities: [] });
});

test("CreateWhatIfDialog derives unique ASCII scenario slug from Chinese title, omits blank decision, and sets falsifies relation + pivot case_id", async () => {
  const multiSnap = {
    ...makeSnapshot(false),
    active_file_path: "cases/c1.md",
    vault_files: [
      { id: "c1", kind: "case", rel_path: "cases/c1.md", title: "Pricing Case" },
      { id: "c2", kind: "case", rel_path: "cases/c2.md", title: "Supply Chain Case" },
    ],
    overview: {
      branches: ["main", "what-if/scenario-1"],
      what_if_details: [
        {
          branch_id: "what-if/scenario-1",
          case_id: "c1",
          title: "已有推演一",
          pivot_node_id: "#n-1",
          node_count: 1,
        },
      ],
      recent_mutations: [],
    },
    scene: {
      nodes: [
        ...makeSnapshot(false).scene.nodes,
        {
          node_id: "#s-20",
          branch_id: "main",
          case_id: "c2",
          kind: "fact",
          class: "fact",
          status: "active",
          content: "Primary chip supplier lead time extends 4 weeks",
          line_number: 6,
          pos_2d: { x: 20, y: 20, z: 0 },
          pos_2_5d: { x: 20, y: 20, z: 0 },
          pos_3d: { x: 20, y: 20, z: 0 },
        },
      ],
      edges: [],
    },
  } as unknown as RuntimeSnapshot;

  wb.SNAP = multiSnap;
  hudStore.getState().setSnapshot(multiSnap);

  act(() => {
    openCreateWhatIfModal("#s-20");
  });

  // Pure-Chinese title auto-allocates scenario-2 because scenario-1 already exists
  fireEvent.change(document.getElementById("whatif-title-input") as HTMLInputElement, {
    target: { value: "供应商延期压测" },
  });
  expect(document.getElementById("whatif-branch-preview")?.textContent).toBe("what-if/scenario-2");

  // Filter pivot search input stays functional
  const searchInput = document.getElementById("whatif-pivot-search") as HTMLInputElement;
  expect(searchInput).not.toBeNull();
  fireEvent.change(searchInput, { target: { value: "Supply Chain" } });

  // Switch starting relation mode to falsifies & leave decision blank
  fireEvent.click(document.querySelector('[data-whatif-rel-mode="falsifies"]')!);
  fireEvent.change(document.getElementById("whatif-hypothesis-input") as HTMLInputElement, {
    target: { value: "假设交期承诺失效" },
  });
  fireEvent.submit(document.getElementById("create-whatif-form") as HTMLFormElement);

  await waitFor(() => {
    expect(calls.some((c) => c.command === "create_what_if_branch")).toBe(true);
  });
  const call = calls.find((c) => c.command === "create_what_if_branch")!;
  expect(call.payload).toEqual({
    _origin: { project_id: "proj-wi", project_root: "/vault", branch_id: "main" },
    expected_project_id: "proj-wi",
    expected_branch_id: "main",
    branch_slug: "scenario-2",
    case_id: "c2",
    pivot_node_id: "#s-20",
    title: "供应商延期压测",
    hypothesis: "假设交期承诺失效",
    initial_relation: "falsifies",
  });
  expect("decision_content" in call.payload).toBe(false);
});

test("WhatIfStepDialog starts new steps with empty content and reads mode kinds from active_mode_schema", async () => {
  const base = makeSnapshot(true);
  const modeSnap = {
    ...base,
    active_mode_id: "custom_mode",
    active_mode_schema: {
      id: "custom_mode",
      label: { zh: "自定义", en: "Custom" },
      kinds: {
        milestone: { class: "outcome", label: { zh: "关键里程碑", en: "Milestone" } },
      },
    },
  } as unknown as RuntimeSnapshot;

  wb.SNAP = modeSnap;
  hudStore.getState().setSnapshot(modeSnap);

  act(() => {
    openWhatIfStepModal({ branchId: "what-if/alt-pricing", defaultTargetNodeId: "#n-1" });
  });

  const textarea = document.getElementById("whatif-step-content-input") as HTMLTextAreaElement;
  expect(textarea.value).toBe("");
  expect(textarea.placeholder.length).toBeGreaterThan(0);

  // Open kind selector dropdown and check custom domain mode kind appears
  fireEvent.click(document.getElementById("whatif-step-type-select")!);
  expect(document.body.textContent).toContain("milestone");

  fireEvent.change(textarea, { target: { value: "Simulate Q1 escrow condition" } });
  fireEvent.change(document.getElementById("whatif-step-date-input") as HTMLInputElement, {
    target: { value: "2027-01-15" },
  });
  fireEvent.change(document.getElementById("whatif-step-entities-input") as HTMLInputElement, {
    target: { value: "@Alice, Bob" },
  });
  fireEvent.submit(document.getElementById("whatif-step-form") as HTMLFormElement);

  await waitFor(() => {
    expect(calls.some((c) => c.command === "upsert_what_if_node")).toBe(true);
  });
  const call = calls.find((c) => c.command === "upsert_what_if_node")!;
  expect(call.payload).toMatchObject({
    branch_id: "what-if/alt-pricing",
    content: "Simulate Q1 escrow condition",
    event_time: "2027-01-15",
    entities: ["Alice", "Bob"],
  });
});

test("EditWhatIfMetaDialog updates branch title and hypothesis via update_what_if_branch_meta", async () => {
  const snap = makeSnapshot(true);
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  act(() => {
    openEditWhatIfMetaModal("what-if/alt-pricing");
  });

  const modal = portal.querySelector<HTMLElement>("#edit-whatif-meta-modal");
  expect(modal).not.toBeNull();
  expect(modal?.textContent).toContain("what-if/alt-pricing");
  expect(modal?.querySelector("span.rounded-full:empty")).toBeNull();
  const titleInput = document.getElementById("whatif-edit-title-input") as HTMLInputElement;
  expect(titleInput.value).toBe("Alt Pricing");
  fireEvent.change(titleInput, { target: { value: "Usage-Based Pricing Plan B" } });
  fireEvent.change(document.getElementById("whatif-edit-hypothesis-input") as HTMLTextAreaElement, {
    target: { value: "Keep legacy floor and add metered overage" },
  });
  fireEvent.submit(document.getElementById("edit-whatif-meta-form") as HTMLFormElement);

  await waitFor(() => {
    expect(calls.some((c) => c.command === "update_what_if_branch_meta")).toBe(true);
  });
  expect(calls.find((c) => c.command === "update_what_if_branch_meta")?.payload).toEqual({
    _origin: { project_id: "proj-wi", project_root: "/vault", branch_id: "what-if/alt-pricing" },
    branch_id: "what-if/alt-pricing",
    generation_id: "first",
    title: "Usage-Based Pricing Plan B",
    hypothesis: "Keep legacy floor and add metered overage",
  });
});

test.each(["promote", "discard"] as const)("WhatIfConfirmDialog uses host step IDs for %s with the overlay hidden", (action) => {
  const snap = makeSnapshot(true);
  snap.scene.nodes = snap.scene.nodes.filter((n) => n.branch_id === "main");
  snap.scene.edges = [];
  const branchId = "what-if/alt-pricing";
  snap.scene.what_if_steps = {
    [branchId]: [
      { node_id: "first", promoted_id: "w-promoted-01", kind: "fact", content: "Premise", references: [] },
      { node_id: "next", promoted_id: "w-promoted-02", kind: "decision", content: "Edited",
        references: [{ target_id: "first", relation: "CAUSES" }] },
    ],
  };
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  act(() => { openWhatIfConfirmModal(action, branchId); });
  const preview = document.getElementById("whatif-impact-preview-list")?.textContent;
  expect(preview).toContain(action === "promote" ? "[decision] #w-promoted-02" : "[decision] #next");
  expect(preview).toContain(action === "promote" ? "<- #w-promoted-01" : "<- #first");
  expect(preview).toContain("Edited");
});

test("WhatIfConfirmDialog previews added steps, falsified/stale counts, target file, and dispatches promote", async () => {
  const base = makeSnapshot(true);
  const impactSnap = {
    ...base,
    scene: {
      nodes: [
        ...base.scene.nodes,
        {
          node_id: "#n-1",
          branch_id: "what-if/alt-pricing",
          case_id: "c1",
          kind: "decision",
          class: "decision",
          status: "falsified",
          content: "Raise enterprise floor price",
          line_number: 5,
          pos_2d: { x: 0, y: 0, z: 0 },
          pos_2_5d: { x: 0, y: 0, z: 0 },
          pos_3d: { x: 0, y: 0, z: 0 },
        },
        {
          node_id: "#o-2",
          branch_id: "main",
          case_id: "c1",
          kind: "outcome",
          class: "outcome",
          status: "active",
          content: "Revenue target",
          line_number: 6,
          pos_2d: { x: 50, y: 0, z: 0 },
          pos_2_5d: { x: 50, y: 0, z: 0 },
          pos_3d: { x: 50, y: 0, z: 0 },
        },
        {
          node_id: "#o-2",
          branch_id: "what-if/alt-pricing",
          case_id: "c1",
          kind: "outcome",
          class: "outcome",
          status: "stale",
          content: "Revenue target",
          line_number: 6,
          pos_2d: { x: 50, y: 0, z: 0 },
          pos_2_5d: { x: 50, y: 0, z: 0 },
          pos_3d: { x: 50, y: 0, z: 0 },
        },
      ],
      edges: base.scene.edges,
    },
  } as unknown as RuntimeSnapshot;

  wb.SNAP = impactSnap;
  hudStore.getState().setSnapshot(impactSnap);

  act(() => {
    openWhatIfConfirmModal("promote", "what-if/alt-pricing");
  });

  const modal = portal.querySelector<HTMLElement>("#whatif-impact-confirm-modal")!;
  expect(modal).not.toBeNull();
  expect(modal.textContent).toContain("Alt Pricing");
  expect(modal.querySelector("span.rounded-full:empty")).toBeNull();
  expect(document.getElementById("whatif-impact-target-path")?.textContent).toContain("cases/c1.md");
  expect(modal.querySelector('[data-impact-pill="falsified"]')).not.toBeNull();
  expect(modal.querySelector('[data-impact-pill="stale"]')).not.toBeNull();
  expect(document.getElementById("whatif-impact-preview-list")?.textContent).toContain(
    "Keep legacy tier with usage add-on",
  );

  fireEvent.click(document.getElementById("submit-whatif-impact-confirm-btn")!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "promote_what_if_branch")).toBe(true);
  });
  expect(calls.find((c) => c.command === "promote_what_if_branch")?.payload).toEqual({
    _origin: { project_id: "proj-wi", project_root: "/vault", branch_id: "what-if/alt-pricing" },
    branch_id: "what-if/alt-pricing",
    generation_id: "first",
    case_id: "c1",
  });
});

test.each([
  ["create-whatif-form", "whatif-slug-input", () => openCreateWhatIfModal("#n-1")],
  ["whatif-step-form", "whatif-step-content-input", () => openWhatIfStepModal({ editNodeId: "#wi-1" })],
  ["edit-whatif-meta-form", "whatif-edit-title-input", () => openEditWhatIfMetaModal("what-if/alt-pricing")],
] as const)("%s cannot submit a draft into a different root with the same ids", async (form, field, open) => {
  const snap = makeSnapshot(true);
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  act(open);
  const input = document.getElementById(field) as HTMLInputElement;
  fireEvent.change(input, { target: { value: "keep-draft" } });
  act(() => {
    const next = makeSnapshot(true);
    next.active_project_root = "/other";
    next.overview.what_if_details![0].title = "Unrelated title";
    wb.SNAP = next;
    hudStore.getState().setSnapshot(next);
  });
  await act(async () => { fireEvent.submit(document.getElementById(form)!); });
  expect(calls).toEqual([]);
  expect(isModalOpen()).toBe(true);
  expect(input.value).toBe("keep-draft");
});

test.each(["promote", "discard"] as const)("old %s confirmation cannot follow the active branch", async (action) => {
  const snap = makeSnapshot(true);
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  act(() => openWhatIfConfirmModal(action, "what-if/alt-pricing"));
  act(() => {
    wb.SNAP = { ...snap, active_branch_id: "main" };
    hudStore.getState().setSnapshot(wb.SNAP);
  });
  await act(async () => { fireEvent.click(document.getElementById("submit-whatif-impact-confirm-btn")!); });
  expect(calls).toEqual([]);
});

test("a published host switch clears pending branch confirmations but preserves edit drafts", () => {
  const snap = makeSnapshot(true);
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  act(() => openWhatIfConfirmModal("discard", "what-if/alt-pricing"));
  const switched = { ...snap, active_project_root: "/other" };
  act(() => {
    expect(applyReply(switched, "snapshot_state", beginSnapshotRequest())).toBe(true);
  });
  expect(dialogStore.getState().whatIfConfirm.open).toBe(false);
  act(() => openEditWhatIfMetaModal("what-if/alt-pricing"));
  const title = document.getElementById("whatif-edit-title-input") as HTMLInputElement;
  fireEvent.change(title, { target: { value: "Keep draft" } });
  act(() => {
    expect(applyReply(snap, "snapshot_state", beginSnapshotRequest())).toBe(true);
  });
  expect(title.value).toBe("Keep draft");
  expect(dialogStore.getState().editWhatIfMeta.open).toBe(true);
});

test.each([
  ["createWhatIf", "whatif-hypothesis-input", "cancel-whatif-modal-btn"],
  ["whatIfStep", "whatif-step-content-input", "cancel-whatif-step-btn"],
  ["editWhatIfMeta", "whatif-edit-title-input", "cancel-whatif-meta-btn"],
] as const)("%s keeps its draft until discard is explicitly confirmed", async (editor, field, cancel) => {
  const snap = makeSnapshot(editor !== "createWhatIf");
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  act(() => {
    if (editor === "createWhatIf") openCreateWhatIfModal();
    else if (editor === "whatIfStep") openWhatIfStepModal({ branchId: "what-if/alt-pricing" });
    else openEditWhatIfMetaModal("what-if/alt-pricing");
  });
  fireEvent.change(document.getElementById(field)!, { target: { value: "Draft B" } });
  fireEvent.click(document.getElementById(cancel)!);
  expect(dialogStore.getState().actionConfirm.isOpen).toBe(true);
  expect(dialogStore.getState()[editor].open).toBe(true);
  await act(async () => { await confirmActionConfirmModal(); });
  expect(dialogStore.getState()[editor].open).toBe(false);
  expect(calls).toEqual([]);
});
