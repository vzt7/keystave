// The create-document dialog's source tab: what it sends the host on submit
// (docs/modules/drawer-and-editor.md §9, `create_source_file` in docs/architecture/host-and-ipc.md §3).
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { RuntimeSnapshot } from "../core/types.ts";
import { wb } from "../core/state.ts";
import { wireCreateDocModal } from "./createDocModal.ts";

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
    <button type="button" id="new-case-btn"></button>
    <button type="button" id="new-source-btn"></button>
    <div class="ks-modal-backdrop" id="create-doc-modal" data-doc-modal-kind="case">
      <form class="ks-modal-card" id="create-doc-form">
        <span id="create-doc-kind-hint"></span>
        <button type="button" data-doc-kind-tab="case"></button>
        <button type="button" data-doc-kind-tab="source"></button>
        <input type="text" id="new-doc-title" />
        <span id="new-doc-path-preview"></span>
        <span id="new-doc-path-prefix"></span>
        <input type="text" id="new-doc-slug" />
        <div id="new-doc-source-fields">
          <select id="new-doc-linked-case"></select>
          <textarea id="new-doc-body"></textarea>
        </div>
        <button type="button" id="close-doc-modal-btn"></button>
        <button type="button" id="cancel-doc-modal-btn"></button>
        <button type="submit" id="submit-doc-modal-btn"><span id="submit-doc-modal-label"></span></button>
      </form>
    </div>`;
  // The desktop shell's bridge; a slim answer leaves the snapshot as it is.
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
    active_project_id: "p",
    active_file_path: "cases/q4-plan.md",
    vault_files: [{ id: "q4-plan", kind: "case", rel_path: "cases/q4-plan.md", title: "Q4 plan" }],
    projects: [],
    scene: { nodes: [] },
    entity_names: [],
  } as unknown as RuntimeSnapshot;
});

async function submitSourceNote(body: string): Promise<DispatchCall> {
  byId("new-source-btn").click();
  byId<HTMLInputElement>("new-doc-title").value = "Board notes";
  byId<HTMLInputElement>("new-doc-slug").value = "board-notes";
  byId<HTMLTextAreaElement>("new-doc-body").value = body;
  byId<HTMLFormElement>("create-doc-form").dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => {
    if (!calls.some((c) => c.command === "create_source_file")) throw new Error("not sent yet");
  });
  const call = calls.find((c) => c.command === "create_source_file");
  if (!call) throw new Error("create_source_file not sent");
  return call;
}

test("a typed first note reaches the host as the file content", async () => {
  const { payload } = await submitSourceNote("  Escrow before any joint venture.  ");

  expect(payload).not.toHaveProperty("body_markdown");
  expect(payload).toMatchObject({ source_id: "board-notes", title: "Board notes", linked_case_id: "q4-plan" });
  const content = String(payload.content);
  expect(content).toMatch(/^# Board notes\n/);
  expect(content).toContain("`cases/q4-plan.md`");
  expect(content).toMatch(/## \d{4}-\d{2}-\d{2} 原始记录\n\nEscrow before any joint venture\.\n$/);
});

test("without a first note the host writes its own template", async () => {
  const { payload } = await submitSourceNote("   ");

  expect(payload).not.toHaveProperty("content");
  expect(payload).toMatchObject({ source_id: "board-notes", title: "Board notes", linked_case_id: "q4-plan" });
});
