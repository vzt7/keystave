// Streamlined create-document dialog (`<CreateDocDialog />`, `#create-doc-modal`) tests
// (docs/modules/workbench-and-editor.md §9, `create_source_file` in docs/standards/ipc-and-mcp-contracts.md §3).
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { hudStore } from "../core/hudStore.ts";
import { closeAllKsModals, isModalOpen } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { HUD_ROOT_ID, renderRootSync } from "../hudRoot.tsx";
import { CreateDocDialog } from "../ui/CreateDocDialog.tsx";
import { openCreateDocumentDialog, wireCreateDocModal } from "./createDocModal.ts";

interface DispatchCall {
  command: string;
  payload: Record<string, unknown>;
}

const calls: DispatchCall[] = [];
let hostError: string | null = null;
let portal: HTMLElement;
let rootEl: HTMLElement;
let unmountRoot: (() => void) | null = null;

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
}

beforeAll(() => {
  (window as unknown as { __TAURI__: unknown }).__TAURI__ = {
    core: {
      invoke: async (_cmd: string, args: DispatchCall) => {
        calls.push({ command: args.command, payload: args.payload });
        return { snapshot_omitted: true, error: hostError };
      },
    },
  };
});

afterAll(() => {
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
});

beforeEach(() => {
  hostError = null;
  calls.length = 0;
  document.body.innerHTML = `
    <section id="ks-editor-pane" data-drawer-state="closed"></section>
    <button type="button" id="new-source-btn"></button>
  `;
  portal = document.createElement("div");
  portal.id = HUD_PORTAL_ID;
  document.body.append(portal);

  rootEl = document.createElement("div");
  rootEl.id = HUD_ROOT_ID;
  rootEl.hidden = true;
  document.body.append(rootEl);

  const snap = {
    active_project_id: "proj-8f3a2c",
    active_project_root: "/ResearchVault",
    active_branch_id: "main",
    active_file_path: "cases/q4-plan.md",
    vault_files: [{ id: "q4-plan", kind: "case", rel_path: "cases/q4-plan.md", title: "Q4 plan" }],
    projects: [{ project_id: "proj-8f3a2c", name: "ResearchVault" }],
    scene: { nodes: [], edges: [] },
    entity_names: [],
  } as unknown as RuntimeSnapshot;
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  wireCreateDocModal();
  const root = renderRootSync(rootEl, <CreateDocDialog />);
  unmountRoot = () => root.unmount();
});

afterEach(() => {
  closeAllKsModals();
  unmountRoot?.();
  unmountRoot = null;
  cleanup();
  document.body.replaceChildren();
});

async function submitDocument(body: string, parentDir = ""): Promise<DispatchCall> {
  act(() => {
    if (parentDir) {
      openCreateDocumentDialog(parentDir);
    } else {
      byId("new-source-btn").click();
    }
  });
  expect(isModalOpen()).toBe(true);
  fireEvent.change(byId<HTMLInputElement>("new-doc-title"), { target: { value: "Board notes" } });
  fireEvent.change(byId<HTMLInputElement>("new-doc-slug"), { target: { value: "board-notes" } });
  fireEvent.change(byId<HTMLTextAreaElement>("new-doc-body"), { target: { value: body } });
  fireEvent.submit(byId<HTMLFormElement>("create-doc-form"));

  await waitFor(() => {
    expect(calls.some((c) => c.command === "create_source_file")).toBe(true);
  });
  const call = calls.find((c) => c.command === "create_source_file");
  if (!call) throw new Error("create_source_file not sent");
  return call;
}

test("a typed initial body reaches the host as clean Markdown without pre-binding a case", async () => {
  const { payload } = await submitDocument("  Escrow before any joint venture.  ");

  expect(payload).not.toHaveProperty("body_markdown");
  expect(payload).not.toHaveProperty("linked_case_id");
  expect(payload).toMatchObject({ source_id: "board-notes", title: "Board notes" });
  expect(payload.content).toBe("# Board notes\n\nEscrow before any joint venture.\n");
  expect(isModalOpen()).toBe(false);
});

test("without initial content the host writes its own template, and subfolder context scopes parent_dir", async () => {
  act(() => {
    openCreateDocumentDialog("interviews/q3");
  });
  expect(byId("new-doc-path-prefix").textContent).toBe("ResearchVault/sources/interviews/q3/");
  expect(byId("new-doc-path-preview").textContent).toContain("ResearchVault/sources/interviews/q3/");

  const { payload } = await submitDocument("   ", "interviews/q3");

  expect(payload).not.toHaveProperty("content");
  expect(payload).toEqual({
    _origin: { project_id: "proj-8f3a2c", project_root: "/ResearchVault", branch_id: "main" },
    project_id: "proj-8f3a2c", project_root: "/ResearchVault", branch_id: "main",
    source_id: "board-notes",
    title: "Board notes",
    parent_dir: "interviews/q3",
  });
});

test("a conflicting create retains the draft and the binding used at dialog open", async () => {
  hostError = "Document already exists: sources/board-notes.md";
  const { payload } = await submitDocument("Unpublished notes");
  expect(payload).toMatchObject({ project_id: "proj-8f3a2c", project_root: "/ResearchVault", branch_id: "main" });
  expect(isModalOpen()).toBe(true);
  expect(byId<HTMLTextAreaElement>("new-doc-body").value).toBe("Unpublished notes");
  expect(byId<HTMLInputElement>("new-doc-slug").value).toBe("board-notes");
});

test("changing projects with a document draft never sends its content to the new project", async () => {
  act(() => openCreateDocumentDialog("interviews"));
  const body = byId<HTMLTextAreaElement>("new-doc-body");
  fireEvent.change(body, { target: { value: "Unpublished notes" } });
  act(() => {
    wb.SNAP = { ...wb.SNAP!, active_project_root: "/OtherVault" };
    hudStore.getState().setSnapshot(wb.SNAP);
  });
  await act(async () => { fireEvent.submit(byId("create-doc-form")); });
  expect(calls).toEqual([]);
  expect(body.value).toBe("Unpublished notes");
  expect(isModalOpen()).toBe(true);
});

test("dismissed notes keep their title, explicit filename and body in the original folder only", async () => {
  const open = (folder: string) => act(() => openCreateDocumentDialog(folder));
  const body = () => byId<HTMLTextAreaElement>("new-doc-body").value;
  open("notes");
  fireEvent.change(byId("new-doc-title"), { target: { value: "My draft" } });
  fireEvent.change(byId("new-doc-slug"), { target: { value: "manual" } });
  fireEvent.change(byId("new-doc-body"), { target: { value: "Unfinished" } });
  fireEvent.click(byId("cancel-doc-modal-btn"));
  open("other");
  expect(body()).toBe("");
  const project = wb.SNAP!;
  wb.SNAP = { ...project, active_project_root: "/Elsewhere" };
  open("notes");
  expect(body()).toBe("");
  wb.SNAP = project;
  open("notes");
  expect(body()).toBe("Unfinished");
  expect(byId<HTMLInputElement>("new-doc-title").value).toBe("My draft");
  fireEvent.change(byId("new-doc-title"), { target: { value: "Renamed" } });
  expect(byId<HTMLInputElement>("new-doc-slug").value).toBe("manual");
  fireEvent.click(byId("discard-doc-draft-btn"));
  expect(body()).toBe("");
  expect(calls).toHaveLength(0);

  await submitDocument("complete", "notes");
  open("notes");
  expect(body()).toBe("");
});
