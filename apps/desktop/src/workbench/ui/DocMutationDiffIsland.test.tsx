import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { dialogStore } from "../core/dialogStore.ts";
import { hudStore } from "../core/hudStore.ts";
import { closeActionConfirmModal } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { resetDrawerStoreForTest } from "../drawer/drawerStore.ts";
import { openMutationDiffInDrawer } from "../drawer/mutationDiff.ts";
import { resetSidebarStoreForTest } from "../sidebar/sidebarStore.ts";
import { DocMutationDiffIsland } from "./DocMutationDiffIsland.tsx";

const prevSnap = wb.SNAP;
const prevDiffId = wb.activeDiffMutationId;

beforeEach(() => {
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");
  wb.activeDiffMutationId = null;
  resetDrawerStoreForTest();
  resetSidebarStoreForTest();
  closeActionConfirmModal();

  document.body.innerHTML = `
    <div class="drawer-view drawer-view-doc" data-diff-open="false">
      <div class="doc-mutation-diff-panel" id="doc-mutation-diff-panel" data-mutation-diff-view="true" data-react-island="doc-mutation-diff" hidden></div>
    </div>
  `;

  wb.SNAP = {
    active_project_id: "proj-diff",
    active_project_root: "/tmp/p",
    active_branch_id: "main",
    active_file_path: "cases/c1.md",
    active_file_content: "# Case 1\n- [decision] #d-1 Updated line\n",
    projects: [{ project_id: "proj-diff", name: "Proj Diff", root_path: "/tmp/p", case_count: 1 }],
    vault_files: [{ id: "c1", rel_path: "cases/c1.md", title: "Case 1", kind: "case" }],
    scene: { nodes: [], edges: [] },
    overview: {
      recent_mutations: [
        {
          mutation_id: "mut-42",
          case_id: "c1",
          file_path: "cases/c1.md",
          source_channel: "mcp-cursor",
          summary: "Upsert #d-1 in cases/c1.md",
          created_at: "2026-04-01T10:20:30Z",
          previous_markdown: "# Case 1\n- [decision] #d-1 Original line\n",
        },
      ],
    },
  } as unknown as RuntimeSnapshot;
  hudStore.getState().setSnapshot(wb.SNAP);
});

afterEach(() => {
  cleanup();
  wb.SNAP = prevSnap;
  wb.activeDiffMutationId = prevDiffId;
  resetDrawerStoreForTest();
  resetSidebarStoreForTest();
  closeActionConfirmModal();
});

test("DocMutationDiffIsland opens line diff, routes revert to ActionConfirmDialog, and closes cleanly", async () => {
  render(<DocMutationDiffIsland />);

  await act(async () => {
    await openMutationDiffInDrawer("mut-42");
  });

  const docView = document.querySelector<HTMLElement>(".drawer-view-doc")!;
  expect(docView.getAttribute("data-diff-open")).toBe("true");
  expect(document.getElementById("diff-mut-channel")?.textContent).toBe("mcp-cursor");
  expect(document.getElementById("diff-mut-stats")?.textContent).toBe("+1 / -1");
  expect(document.querySelectorAll("#doc-mutation-diff-body .diff-line-add").length).toBe(1);
  expect(document.querySelectorAll("#doc-mutation-diff-body .diff-line-del").length).toBe(1);

  // Clicking revert opens the ActionConfirmDialog store
  fireEvent.click(document.getElementById("diff-revert-mutation-btn")!);
  expect(dialogStore.getState().actionConfirm.isOpen).toBe(true);

  // Clicking exit returns to editor mode
  fireEvent.click(document.getElementById("diff-close-btn")!);
  expect(docView.getAttribute("data-diff-open")).toBe("false");
  expect(wb.activeDiffMutationId).toBeNull();
  expect(document.querySelectorAll("#doc-mutation-diff-body .diff-line").length).toBe(0);
});

test("a diff cannot be reverted after opening the same mutation id in a moved project", async () => {
  render(<DocMutationDiffIsland />);
  await act(async () => { await openMutationDiffInDrawer("mut-42"); });
  act(() => {
    wb.SNAP = { ...wb.SNAP!, active_project_root: "/other" };
    hudStore.getState().setSnapshot(wb.SNAP);
  });
  fireEvent.click(document.getElementById("diff-revert-mutation-btn")!);
  expect(dialogStore.getState().actionConfirm.isOpen).toBe(false);
  expect(wb.activeDiffMutationId).toBeNull();
});

test("opening a diff is cancelled if file navigation crosses branches", async () => {
  wb.SNAP = { ...wb.SNAP!, active_file_path: "cases/c2.md" };
  const opening = openMutationDiffInDrawer("mut-42");
  wb.SNAP = { ...wb.SNAP, active_branch_id: "what-if/other" };
  await opening;
  expect(wb.activeDiffMutationId).toBeNull();
});
