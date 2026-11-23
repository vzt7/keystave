// Streamlined create-document dialog (`#create-doc-modal`) tests
// (docs/modules/workbench-and-editor.md §9, `create_source_file` in docs/standards/ipc-and-mcp-contracts.md §3).
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { RuntimeSnapshot } from "../core/types.ts";
import { wb } from "../core/state.ts";
import { openCreateDocumentDialog, wireCreateDocModal } from "./createDocModal.ts";

interface DispatchCall {
  command: string;
  payload: Record<string, unknown>;
}

const calls: DispatchCall[] = [];

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
}

beforeAll(() => {
  document.body.innerHTML = `
    <section id="ks-editor-pane" data-drawer-state="closed"></section>
    <button type="button" id="new-source-btn"></button>
    <div class="ks-modal-backdrop" id="create-doc-modal">
      <form class="ks-modal-card" id="create-doc-form">
        <span id="create-doc-kind-hint"></span>
        <input type="text" id="new-doc-title" />
        <span id="new-doc-path-preview"></span>
        <span id="new-doc-path-prefix"></span>
        <input type="text" id="new-doc-slug" />
        <textarea id="new-doc-body"></textarea>
        <button type="button" id="close-doc-modal-btn"></button>
        <button type="button" id="cancel-doc-modal-btn"></button>
        <button type="submit" id="submit-doc-modal-btn"><span id="submit-doc-modal-label"></span></button>
      </form>
    </div>`;
  (window as unknown as { __TAURI__: unknown }).__TAURI__ = {
    core: {
      invoke: async (_cmd: string, args: DispatchCall) => {
        calls.push({ command: args.command, payload: args.payload });
        return { snapshot_omitted: true };
      },
    },
  };
  wireCreateDocModal();
});

afterAll(() => {
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
});

beforeEach(() => {
  calls.length = 0;
  wb.SNAP = {
    active_project_id: "proj-8f3a2c",
    active_file_path: "cases/q4-plan.md",
    vault_files: [{ id: "q4-plan", kind: "case", rel_path: "cases/q4-plan.md", title: "Q4 plan" }],
    projects: [{ project_id: "proj-8f3a2c", name: "ResearchVault" }],
    scene: { nodes: [] },
    entity_names: [],
  } as unknown as RuntimeSnapshot;
});

async function submitDocument(body: string, parentDir = ""): Promise<DispatchCall> {
  if (parentDir) {
    openCreateDocumentDialog(parentDir);
  } else {
    byId("new-source-btn").click();
  }
  byId<HTMLInputElement>("new-doc-title").value = "Board notes";
  byId<HTMLInputElement>("new-doc-slug").value = "board-notes";
  byId<HTMLInputElement>("new-doc-slug").dispatchEvent(new Event("input"));
  byId<HTMLTextAreaElement>("new-doc-body").value = body;
  byId<HTMLFormElement>("create-doc-form").dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => {
    if (!calls.some((c) => c.command === "create_source_file")) throw new Error("not sent yet");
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
});

test("without initial content the host writes its own template, and subfolder context scopes parent_dir", async () => {
  openCreateDocumentDialog("interviews/q3");
  expect(byId("new-doc-path-prefix").textContent).toBe("ResearchVault/sources/interviews/q3/");

  const { payload } = await submitDocument("   ", "interviews/q3");

  expect(payload).not.toHaveProperty("content");
  expect(payload).toEqual({
    source_id: "board-notes",
    title: "Board notes",
    parent_dir: "interviews/q3",
  });
});
