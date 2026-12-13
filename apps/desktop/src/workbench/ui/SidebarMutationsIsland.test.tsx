import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { hudStore } from "../core/hudStore.ts";
import { closeAllKsModals } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";

type MutationLogEntry = RuntimeSnapshot["overview"]["recent_mutations"][number];
import { closeMutationDiffInDrawer, openMutationDiffInDrawer } from "../drawer/mutationDiff.ts";
import { resetSidebarStoreForTest } from "../sidebar/sidebarStore.ts";
import { ActionConfirmDialog } from "./ActionConfirmDialog.tsx";
import { SidebarMutationsIsland } from "./SidebarMutationsIsland.tsx";

interface RecordedIpc {
  command: string;
  payload: Record<string, unknown>;
}

let calls: RecordedIpc[] = [];

function makeSnapshot(mutations: MutationLogEntry[]): RuntimeSnapshot {
  return {
    active_project_id: "mut-proj",
    active_branch_id: "main",
    active_theme_id: "studio",
    active_dimension: "2d",
    active_file_path: "cases/case-1.md",
    active_file_content: "# Case\n- [fact] #n-1 @2026-06-01 Alpha\n",
    projects: [],
    vault_files: [{ id: "case-1", rel_path: "cases/case-1.md", title: "Case 1", kind: "case" }],
    entity_names: [],
    overview: {
      total_cases: 1,
      active_nodes: 1,
      stale_nodes: 0,
      falsified_nodes: 0,
      total_edges: 0,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: mutations,
    },
    scene: { nodes: [], edges: [] },
  } as unknown as RuntimeSnapshot;
}

beforeEach(() => {
  calls = [];
  wb.currentLang = "zh";
  wb.activeDiffMutationId = null;
  hudStore.getState().setLang("zh");
  resetSidebarStoreForTest();
  closeAllKsModals();

  document.body.innerHTML = `
    <section class="sidebar-tab-panel sidebar-primary-mutations" id="sidebar-panel-mutations" data-tab-panel="mutations" data-react-island="sidebar-mutations"></section>
    <div class="drawer-view drawer-view-doc" data-diff-open="false"></div>
    <div id="${HUD_PORTAL_ID}"></div>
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
  closeAllKsModals();
  cleanup();
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  wb.SNAP = null;
  wb.activeDiffMutationId = null;
  resetSidebarStoreForTest();
});

test("SidebarMutationsIsland preserves keyed row DOM nodes when prepending a mutation, tracks active-diff, and confirms undo", async () => {
  const mut1: MutationLogEntry = {
    mutation_id: "mut-1",
    case_id: "case-1",
    file_path: "cases/case-1.md",
    source_channel: "mcp",
    summary: "Upsert node #n-1",
    undone: false,
    created_at: "2026-11-13 09:00:00",
  };
  const snap1 = makeSnapshot([mut1]);
  wb.SNAP = snap1;
  hudStore.getState().setSnapshot(snap1);

  render(
    <>
      <SidebarMutationsIsland />
      <ActionConfirmDialog />
    </>,
  );

  expect(document.getElementById("sidebar-mutation-count-pill")?.textContent).toBe("1");
  expect(document.getElementById("sidebar-mutation-latest-label")?.textContent).toBe("mcp");
  const mut1NodeBefore = document.querySelector<HTMLElement>('.mutation-card[data-mut-id="mut-1"]');
  expect(mut1NodeBefore).not.toBeNull();

  // Open diff on mut-1 -> active-diff class derives from sidebarStore
  await act(async () => {
    await openMutationDiffInDrawer("mut-1");
  });
  expect(mut1NodeBefore?.classList.contains("active-diff")).toBe(true);

  // Prepend a second mutation -> mut-1 keeps its exact DOM node AND active-diff highlight!
  const mut2: MutationLogEntry = {
    mutation_id: "mut-2",
    case_id: "case-1",
    file_path: "cases/case-1.md",
    source_channel: "editor-cm6",
    summary: "Save markdown cases/case-1.md",
    undone: false,
    created_at: "2026-11-13 09:05:00",
  };
  const snap2 = makeSnapshot([mut2, mut1]);
  act(() => {
    wb.SNAP = snap2;
    hudStore.getState().setSnapshot(snap2);
  });

  expect(document.getElementById("sidebar-mutation-count-pill")?.textContent).toBe("2");
  expect(document.getElementById("sidebar-mutation-latest-label")?.textContent).toBe("editor-cm6");
  const mut1NodeAfter = document.querySelector<HTMLElement>('.mutation-card[data-mut-id="mut-1"]');
  expect(mut1NodeAfter).toBe(mut1NodeBefore);
  expect(mut1NodeAfter?.classList.contains("active-diff")).toBe(true);

  // Closing diff clears active-diff
  act(() => {
    closeMutationDiffInDrawer();
  });
  expect(mut1NodeAfter?.classList.contains("active-diff")).toBe(false);

  // Clicking Undo opens ActionConfirmDialog and confirming dispatches undo_last_mutation
  const undoBtn = document.querySelector<HTMLButtonElement>('.mut-undo-btn[data-mut-id="mut-2"]')!;
  fireEvent.click(undoBtn);
  expect(document.getElementById("ks-action-confirm-modal")).not.toBeNull();

  fireEvent.click(document.getElementById("submit-action-confirm-modal-btn")!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "undo_last_mutation")).toBe(true);
  });
  expect(calls.find((c) => c.command === "undo_last_mutation")?.payload).toMatchObject({
    mutation_id: "mut-2",
  });

  // Clicking Clear opens ActionConfirmDialog and confirming dispatches clear_mutation_log
  const clearBtn = document.querySelector<HTMLButtonElement>('[data-sidebar-clear-mutations="true"]')!;
  expect(clearBtn).not.toBeNull();
  fireEvent.click(clearBtn);
  expect(document.getElementById("ks-action-confirm-modal")).not.toBeNull();

  fireEvent.click(document.getElementById("submit-action-confirm-modal-btn")!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "clear_mutation_log")).toBe(true);
  });
});
