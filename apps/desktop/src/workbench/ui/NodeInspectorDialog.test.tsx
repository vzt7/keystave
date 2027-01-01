import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { localDateString } from "../../lib/localDate.ts";
import { getBuiltinModeSchema, listModeCompletionKinds } from "../../modeCatalog.ts";
import { hudStore } from "../core/hudStore.ts";
import { closeAllKsModals, isModalOpen } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { openNodeInspectorModal } from "../editor/nodeInspectorModal.ts";
import { HUD_ROOT_ID, renderRootSync } from "../hudRoot.tsx";
import {
  resetEntityAvatarStoreForTest,
  setEntityAvatarSelection,
} from "../sidebar/entityAvatarStore.ts";
import { ActionConfirmDialog } from "./ActionConfirmDialog.tsx";
import { NodeInspectorDialog } from "./NodeInspectorDialog.tsx";

interface DispatchCall {
  command: string;
  payload: Record<string, unknown>;
}

const calls: DispatchCall[] = [];
let hostError: string | null = null;
let fullError = false;
let portal: HTMLElement;
let rootEl: HTMLElement;
let unmountRoot: (() => void) | null = null;

function makeSnapshot(opts?: { readOnlyNewerFormat?: boolean }): RuntimeSnapshot {
  return {
    active_project_id: "proj-ni",
    active_project_root: "/vault",
    active_branch_id: "main",
    active_theme_id: "studio",
    active_dimension: "2d",
    active_file_path: "cases/case-alpha.md",
    active_file_content: [
      "# Case Alpha",
      "- [fact] #fa-101 @2026-07-01 Base fact",
      "- [decision] #de-201 @2026-07-02 folded Active decision",
    ].join("\n"),
    read_only_newer_format: Boolean(opts?.readOnlyNewerFormat),
    projects: [{ project_id: "proj-ni", name: "Inspector Lab" }],
    vault_files: [
      { id: "case-alpha", kind: "case", rel_path: "cases/case-alpha.md", title: "Case Alpha" },
    ],
    entity_names: ["Vendor A", "Team B"],
    overview: {
      active_mode: "decision_os",
      branches: ["main"],
      what_if_details: [],
      recent_mutations: [],
    },
    active_mode_schema: getBuiltinModeSchema("decision_os"),
    scene: {
      nodes: [
        {
          node_id: "#fa-101",
          branch_id: "main",
          case_id: "case-alpha",
          tier: "case",
          kind: "fact",
          class: "evidence",
          maturity: "settled",
          status: "active",
          event_time: "2026-07-01",
          content: "Base fact",
          line_number: 2,
          sources: [],
          pos_2d: { x: 0, y: 0, z: 0 },
          pos_2_5d: { x: 0, y: 0, z: 0 },
          pos_3d: { x: 0, y: 0, z: 0 },
        },
        {
          node_id: "#de-201",
          branch_id: "main",
          case_id: "case-alpha",
          tier: "case",
          kind: "decision",
          class: "decision",
          maturity: "working",
          status: "active",
          event_time: "2026-07-02",
          content: "Active decision",
          line_number: 3,
          sources: ['sources/notes.md#L1-L4 "Memo"'],
          pos_2d: { x: 100, y: 0, z: 0 },
          pos_2_5d: { x: 100, y: 0, z: 0 },
          pos_3d: { x: 100, y: 0, z: 0 },
        },
        {
          node_id: "#ou-301",
          branch_id: "main",
          case_id: "case-alpha",
          tier: "case",
          kind: "outcome",
          class: "outcome",
          maturity: "draft",
          status: "active",
          event_time: "2026-07-03",
          content: "Projected outcome",
          line_number: 4,
          sources: [],
          pos_2d: { x: 200, y: 0, z: 0 },
          pos_2_5d: { x: 200, y: 0, z: 0 },
          pos_3d: { x: 200, y: 0, z: 0 },
        },
      ],
      edges: [
        {
          source_id: "#fa-101",
          target_id: "#de-201",
          relation: "causes",
          branch_id: "main",
        },
        {
          source_id: "#de-201",
          target_id: "#ou-301",
          relation: "falsifies",
          branch_id: "main",
        },
      ],
      entity_ribbons: [
        {
          entity_name: "Vendor A",
          node_ids: ["#de-201"],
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
        if (hostError) return fullError ? { snapshot: makeSnapshot(), error: hostError } : { snapshot_omitted: true, error: hostError };
        if (args.command === "upsert_structured_node") {
          const { id } = args.payload.node as { id: string };
          if (id === "f-hidden") return { snapshot_omitted: true, error: "Node already exists" };
          return { snapshot_omitted: true, result: { node_id: id || "f-207" } };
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
  calls.length = 0;
  hostError = null;
  fullError = false;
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
      <NodeInspectorDialog />
      <ActionConfirmDialog />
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

test("edge candidates follow the mounted inspector and the scene, independent of file switches", () => {
  const publish = (snapshot: RuntimeSnapshot) => act(() => {
    wb.SNAP = snapshot;
    hudStore.getState().setSnapshot(snapshot);
  });
  const snap = makeSnapshot();
  let reads = 0;
  const first = snap.scene.nodes[0];
  snap.scene.nodes[0] = { ...first, get content() { reads++; return first.content; } };
  publish(snap);
  expect(reads).toBe(0);

  act(() => openNodeInspectorModal({ mode: "create", caseId: "case-alpha" }));
  const target = document.getElementById("node-inspector-edge-target")!;
  expect(target.textContent).toContain("Base fact");
  expect(reads).toBeGreaterThan(0);
  reads = 0;
  const content = document.getElementById("node-inspector-content") as HTMLTextAreaElement;
  fireEvent.change(content, { target: { value: "Unsaved inspector draft" } });
  publish({ ...snap, active_file_path: "cases/b.md" });
  expect(reads).toBe(0);

  const updated = makeSnapshot();
  updated.scene.nodes[0].content = "Revised fact";
  publish(updated);
  expect(target.textContent).toContain("Revised fact");
  expect(content.value).toBe("Unsaved inspector draft");
});

test("NodeInspectorDialog creates structured nodes with local date, edges, entities, sources, and folded state", async () => {
  const snap = makeSnapshot();
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  act(() => {
    openNodeInspectorModal({ mode: "create", caseId: "case-alpha" });
  });

  const modal = portal.querySelector<HTMLElement>("#node-inspector-modal");
  expect(modal).not.toBeNull();
  expect(modal?.dataset.nodeInspectorDialog).toBe("true");
  expect(isModalOpen()).toBe(true);

  const idInput = document.getElementById("node-inspector-id") as HTMLInputElement;
  expect(idInput.readOnly).toBe(false);
  expect(idInput.value).toBe("");
  expect(idInput.required).toBe(false);

  const dateInput = document.getElementById("node-inspector-date") as HTMLInputElement;
  expect(dateInput.value).toBe(localDateString());

  expect(document.getElementById("node-inspector-delete-btn")).toBeNull();
  expect(document.getElementById("node-inspector-promote-btn")).toBeNull();

  // Add first candidate edge (#fa-101 via causes)
  fireEvent.click(document.getElementById("node-inspector-edge-add-btn") as HTMLButtonElement);
  expect(
    portal.querySelectorAll('#node-inspector-edges-list [data-edge-chip="true"]').length,
  ).toBe(1);

  fireEvent.change(document.getElementById("node-inspector-entities") as HTMLInputElement, {
    target: { value: "@Vendor A, Team B" },
  });
  fireEvent.change(document.getElementById("node-inspector-content") as HTMLTextAreaElement, {
    target: { value: "Verify supplier contingency reserve" },
  });
  fireEvent.change(document.getElementById("node-inspector-sources") as HTMLTextAreaElement, {
    target: { value: '- @source: sources/audit.md#L2-L8 "Audit"' },
  });
  fireEvent.click(document.getElementById("node-inspector-folded") as HTMLButtonElement);
  fireEvent.submit(document.getElementById("node-inspector-form") as HTMLFormElement);

  await waitFor(() => {
    expect(calls.some((c) => c.command === "upsert_structured_node")).toBe(true);
  });
  const call = calls.find((c) => c.command === "upsert_structured_node");
  const expectedDefaultKind = listModeCompletionKinds(snap.active_mode_schema)[0]?.tag ?? "fact";
  expect(call?.payload).toEqual({
    _origin: { project_id: "proj-ni", project_root: "/vault", branch_id: "main" },
    case_id: "case-alpha",
    branch_id: "main",
    create_only: true,
    node: {
      id: idInput.value,
      kind: expectedDefaultKind,
      maturity: "working",
      event_time: localDateString(),
      is_folded: true,
      entities: ["Vendor", "A", "Team", "B"],
      sources: ['sources/audit.md#L2-L8 "Audit"'],
      content: "Verify supplier contingency reserve",
      causes: ["#fa-101"],
      supports: [],
      depends_on: [],
      links: [],
      falsifies: [],
      supersedes: [],
    },
  });
  expect(isModalOpen()).toBe(false);
});

test("an explicit create id cannot turn a conflict with a hidden node into an edit", async () => {
  const snap = makeSnapshot();
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  act(() => openNodeInspectorModal({ mode: "create", caseId: "case-alpha" }));
  fireEvent.change(document.getElementById("node-inspector-id")!, { target: { value: "#f-hidden" } });
  const content = document.getElementById("node-inspector-content") as HTMLTextAreaElement;
  fireEvent.change(content, { target: { value: "Keep my draft" } });
  fireEvent.submit(document.getElementById("node-inspector-form")!);
  await waitFor(() => expect(calls[0]?.payload).toMatchObject({
    create_only: true, node: { id: "f-hidden" },
  }));
  expect(isModalOpen()).toBe(true);
  expect(content.value).toBe("Keep my draft");
});

test("editing sends only changed fields and explicit edge removals, never the visible subset", async () => {
  const snap = makeSnapshot();
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  act(() => openNodeInspectorModal({ mode: "edit", nodeId: "#de-201", caseId: "case-alpha" }));
  fireEvent.click(portal.querySelector('[data-remove-edge-idx="0"]')!);
  fireEvent.change(document.getElementById("node-inspector-content")!, { target: { value: "Revised" } });
  fireEvent.submit(document.getElementById("node-inspector-form")!);
  await waitFor(() => expect(calls[0]?.payload).toEqual({
    _origin: { project_id: "proj-ni", project_root: "/vault", branch_id: "main" },
    case_id: "case-alpha",
    branch_id: "main",
    create_only: false,
    expected_content: "Active decision", expected_kind: "decision",
    remove_edges: ["causes:fa-101"],
    node: { id: "de-201", kind: "decision", content: "Revised" },
  }));
});

test("NodeInspectorDialog edit mode reconstructs edges and layers delete/promote confirmations cleanly", async () => {
  const snap = makeSnapshot();
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  act(() => {
    openNodeInspectorModal({ mode: "edit", nodeId: "#de-201", caseId: "case-alpha" });
  });

  const idInput = document.getElementById("node-inspector-id") as HTMLInputElement;
  expect(idInput.readOnly).toBe(true);
  expect(idInput.value).toBe("de-201");
  expect((document.getElementById("node-inspector-entities") as HTMLInputElement).value).toBe(
    "Vendor A",
  );
  expect((document.getElementById("node-inspector-content") as HTMLTextAreaElement).value).toBe(
    "Active decision",
  );
  expect((document.getElementById("node-inspector-folded") as HTMLInputElement).checked).toBe(
    true,
  );
  expect(
    portal.querySelector('[data-slot="switch"]')?.getAttribute("aria-checked"),
  ).toBe("true");

  // Reconstructed edges: incoming causes (#fa-101) + outgoing falsifies (#ou-301)
  const chips = Array.from(
    portal.querySelectorAll<HTMLElement>('#node-inspector-edges-list [data-edge-chip="true"]'),
  );
  expect(chips.length).toBe(2);
  expect(chips.map((chip) => chip.firstElementChild?.textContent?.trim()).sort()).toEqual(["causes", "falsifies"]);
  expect(chips.some((c) => c.dataset.edgeNegative === "true" && c.textContent?.includes("#ou-301"))).toBe(true);

  // Removing a chip drops it immediately
  fireEvent.click(
    portal.querySelector('[data-remove-edge-idx="0"]') as HTMLButtonElement,
  );
  expect(
    portal.querySelectorAll('#node-inspector-edges-list [data-edge-chip="true"]').length,
  ).toBe(1);

  // Trigger Delete -> opens ActionConfirmDialog on top; cancelling keeps inspector open
  fireEvent.click(document.getElementById("node-inspector-delete-btn") as HTMLButtonElement);
  expect(portal.querySelector("#ks-action-confirm-modal:not([data-closed])")).not.toBeNull();
  fireEvent.click(document.getElementById("cancel-action-confirm-modal-btn") as HTMLButtonElement);
  await waitFor(() => {
    expect(portal.querySelector("#ks-action-confirm-modal:not([data-closed])")).toBeNull();
  });
  expect(portal.querySelector("#node-inspector-modal:not([data-closed])")).not.toBeNull();

  // Trigger Promote -> confirming dispatches promote_node_to_principle and closes inspector
  fireEvent.click(document.getElementById("node-inspector-promote-btn") as HTMLButtonElement);
  expect(portal.querySelector("#ks-action-confirm-modal:not([data-closed])")).not.toBeNull();
  fireEvent.click(document.getElementById("submit-action-confirm-modal-btn") as HTMLButtonElement);

  await waitFor(() => {
    expect(calls.some((c) => c.command === "promote_node_to_principle")).toBe(true);
  });
  expect(calls.find((c) => c.command === "promote_node_to_principle")?.payload).toEqual({
    _origin: { project_id: "proj-ni", project_root: "/vault", branch_id: "main" },
    case_id: "case-alpha",
    node_id: "de-201",
  });
  expect(isModalOpen()).toBe(false);

  // Re-open edit and confirm Delete -> dispatches delete_structured_node
  act(() => {
    openNodeInspectorModal({ mode: "edit", nodeId: "#de-201", caseId: "case-alpha" });
  });
  await waitFor(() => {
    expect(portal.querySelector("#node-inspector-modal:not([data-closed])")).not.toBeNull();
  });
  fireEvent.click(document.getElementById("node-inspector-delete-btn") as HTMLButtonElement);
  await waitFor(() => {
    expect(portal.querySelector("#ks-action-confirm-modal:not([data-closed])")).not.toBeNull();
  });
  fireEvent.click(document.getElementById("submit-action-confirm-modal-btn") as HTMLButtonElement);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "delete_structured_node")).toBe(true);
  });
  expect(calls.find((c) => c.command === "delete_structured_node")?.payload).toEqual({
    _origin: { project_id: "proj-ni", project_root: "/vault", branch_id: "main" },
    case_id: "case-alpha",
    node_id: "de-201",
    branch_id: "main",
  });
  expect(isModalOpen()).toBe(false);
});

test("openNodeInspectorModal refuses to open when project is read_only_newer_format", () => {
  const snap = makeSnapshot({ readOnlyNewerFormat: true });
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  act(() => {
    openNodeInspectorModal({ mode: "create", caseId: "case-alpha" });
  });
  expect(portal.querySelector("#node-inspector-modal")).toBeNull();
  expect(isModalOpen()).toBe(false);
});

test("NodeInspectorDialog renders live entity avatar chips and quick-pick suggestions synced with entityAvatarStore", () => {
  resetEntityAvatarStoreForTest();
  const snap = makeSnapshot();
  snap.entity_names = ["Alice", "Bob"];
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  try {
    act(() => {
      openNodeInspectorModal({ mode: "create", caseId: "case-alpha" });
    });

    // Existing project entities render as quick-pick avatar buttons
    const aliceQuickBtn = portal.querySelector<HTMLButtonElement>(
      '[data-inspector-entity-quick-pick="Alice"]',
    );
    expect(aliceQuickBtn).not.toBeNull();
    expect(aliceQuickBtn?.querySelector("img")?.getAttribute("src")).toMatch(
      /^data:image\/svg\+xml;charset=utf-8,/,
    );

    // Clicking quick-pick appends Alice to input and promotes it to an active preview chip
    fireEvent.click(aliceQuickBtn!);
    expect((document.getElementById("node-inspector-entities") as HTMLInputElement).value).toBe(
      "Alice",
    );
    const aliceChip = portal.querySelector<HTMLElement>('[data-inspector-entity-chip="Alice"]');
    expect(aliceChip).not.toBeNull();
    expect(aliceChip?.querySelector("[data-avatar-style]")?.getAttribute("data-avatar-style")).toBe(
      "dicebear-gaze",
    );

    // Changing Alice's built-in avatar updates the preview chip immediately
    act(() => {
      setEntityAvatarSelection("proj-ni", "Alice", {
        styleId: "rings",
        presetSeed: "ks-preset-04",
      });
    });
    expect(
      portal
        .querySelector<HTMLElement>('[data-inspector-entity-chip="Alice"] [data-avatar-style]')
        ?.getAttribute("data-avatar-style"),
    ).toBe("dicebear-rings");

    // Removing the chip clears it from the text input
    fireEvent.click(
      portal.querySelector<HTMLButtonElement>('[data-remove-inspector-entity="Alice"]')!,
    );
    expect((document.getElementById("node-inspector-entities") as HTMLInputElement).value).toBe("");
    expect(portal.querySelector('[data-inspector-entity-chip="Alice"]')).toBeNull();
  } finally {
    resetEntityAvatarStoreForTest();
  }
});

test.each([
  { active_project_id: "another-project" },
  { active_project_root: "/moved" },
  { active_branch_id: "what-if/other" },
])("inspector keeps the draft and refuses old actions after %o", async (change) => {
  const snap = makeSnapshot();
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  act(() => openNodeInspectorModal({ mode: "edit", nodeId: "#de-201" }));
  const draft = document.getElementById("node-inspector-content") as HTMLTextAreaElement;
  fireEvent.change(draft, { target: { value: "Private draft" } });
  act(() => {
    wb.SNAP = { ...snap, ...change };
    hudStore.getState().setSnapshot(wb.SNAP);
  });

  for (const action of ["delete", "promote"]) {
    fireEvent.click(document.getElementById(`node-inspector-${action}-btn`)!);
    expect(portal.querySelector("#ks-action-confirm-modal:not([data-closed])")).toBeNull();
  }
  await act(async () => { fireEvent.submit(document.getElementById("node-inspector-form")!); });
  expect(calls).toEqual([]);
  expect(isModalOpen()).toBe(true);
  expect(draft.value).toBe("Private draft");
});

test.each([false, true])("the inspector binds edits and deletions to the initial sandbox (replaced %s)", async replaced => {
  const branchId = "what-if/probe";
  const snap = makeSnapshot();
  snap.scene.nodes[1].branch_id = branchId;
  snap.overview.what_if_details = [{
    branch_id: branchId, generation_id: "first", case_id: "case-alpha",
    title: "Probe", pivot_node_id: "fa-101", node_count: 1, parent_branch_id: "main", hypothesis: "",
  }];
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  act(() => openNodeInspectorModal({ mode: "edit", nodeId: "#de-201", branchId }));
  const draft = document.getElementById("node-inspector-content") as HTMLTextAreaElement;
  fireEvent.change(draft, { target: { value: "Private draft" } });
  if (replaced) snap.overview.what_if_details[0].generation_id = "second";
  hostError = "Conflict";
  await act(async () => { fireEvent.submit(document.getElementById("node-inspector-form")!); });
  fireEvent.click(document.getElementById("node-inspector-delete-btn")!);
  await act(async () => { fireEvent.click(document.getElementById("submit-action-confirm-modal-btn")!); });
  expect(calls.map(c => c.command)).toEqual(replaced ? [] : ["upsert_structured_node", "delete_structured_node"]);
  for (const { payload } of calls) {
    expect(payload).toMatchObject({ branch_id: branchId, generation_id: "first", _origin: { branch_id: "main" } });
  }
  expect(draft.value).toBe("Private draft");
  expect(isModalOpen()).toBe(true);
});

test.each(["full", "slim"])("%s rejection keeps the node draft through save, delete and promotion", async (reply) => {
  wb.SNAP = makeSnapshot();
  hudStore.getState().setSnapshot(wb.SNAP);
  act(() => openNodeInspectorModal({ mode: "edit", nodeId: "#de-201" }));
  const draft = () => document.getElementById("node-inspector-content") as HTMLTextAreaElement;
  fireEvent.change(draft(), { target: { value: "Private draft" } });
  fullError = reply === "full";
  hostError = "Conflict";
  await act(async () => { fireEvent.submit(document.getElementById("node-inspector-form")!); });
  expect(draft().value).toBe("Private draft");
  for (const action of ["delete", "promote"]) {
    fireEvent.click(document.getElementById(`node-inspector-${action}-btn`)!);
    await act(async () => { fireEvent.click(document.getElementById("submit-action-confirm-modal-btn")!); });
    expect(portal.querySelector("#node-inspector-modal:not([data-closed])")).not.toBeNull();
    expect(draft().value).toBe("Private draft");
  }
  expect(calls.map(c => c.command)).toEqual(["upsert_structured_node", "delete_structured_node", "promote_node_to_principle"]);
});

test.each([true, false])("the clone owns its draft regardless of main row order (%s)", async mainFirst => {
  const snap = makeSnapshot();
  const branchId = "what-if/clone";
  const clone = { ...snap.scene.nodes[1], branch_id: branchId, content: "Clone only", is_branch_step: true };
  if (mainFirst) snap.scene.nodes.push(clone);
  else snap.scene.nodes.unshift(clone);
  snap.overview.what_if_details = [{
    branch_id: branchId, generation_id: "live", case_id: "case-alpha",
    title: "Clone", pivot_node_id: "fa-101", node_count: 1, parent_branch_id: "main", hypothesis: "",
  }];
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  act(() => openNodeInspectorModal({ mode: "edit", nodeId: "#de-201", branchId }));
  const draft = document.getElementById("node-inspector-content") as HTMLTextAreaElement;
  expect(draft.value).toBe("Clone only");
  fireEvent.change(draft, { target: { value: "Clone only\nMore" } });
  fireEvent.submit(document.getElementById("node-inspector-form")!);
  expect(calls).toHaveLength(0);
  fireEvent.change(draft, { target: { value: "Clone only" } });
  await act(async () => { fireEvent.submit(document.getElementById("node-inspector-form")!); });
  expect(calls[0].payload).toMatchObject({
    expected_content: "Clone only", expected_kind: "decision",
    branch_id: branchId, generation_id: "live", node: { id: "de-201", content: "Clone only" },
  });
});

test("only changed node drafts ask before dismissal and cancellation preserves the edit", async () => {
  const snap = makeSnapshot();
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  act(() => openNodeInspectorModal({ mode: "edit", nodeId: "#de-201", caseId: "case-alpha" }));
  const input = document.getElementById("node-inspector-content") as HTMLTextAreaElement;
  const original = input.value;
  const cancel = document.getElementById("cancel-node-inspector-btn")!;
  fireEvent.change(input, { target: { value: "unsaved" } });
  fireEvent.click(cancel);
  fireEvent.click(document.getElementById("cancel-action-confirm-modal-btn")!);
  await waitFor(() => expect(portal.querySelector("#ks-action-confirm-modal:not([data-closed])")).toBeNull());
  expect(input.value).toBe("unsaved");
  fireEvent.change(input, { target: { value: original } });
  fireEvent.click(cancel);
  expect(isModalOpen()).toBe(false);
  expect(calls).toEqual([]);
});
