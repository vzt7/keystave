import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { notifyToastProviderMounted, toastManager } from "../../lib/toast.ts";
import { HUD_PORTAL_ID } from "#lib/portal";
import { hudStore } from "../core/hudStore.ts";
import {
  closeAllKsModals,
  confirmActionConfirmModal,
  requestUndoMutationWithConfirm,
} from "../core/modals.ts";
import { undoConfirmedMutation } from "../core/undo.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";

type MutationLogEntry = RuntimeSnapshot["overview"]["recent_mutations"][number];
import { piAgentRuntime } from "../agent/agentRuntime.ts";
import { closeMutationDiffInDrawer, openMutationDiffInDrawer } from "../drawer/mutationDiff.ts";
import { setActiveSidebarTab } from "../sidebar/leftSidebar.ts";
import { resetSidebarStoreForTest } from "../sidebar/sidebarStore.ts";
import { ActionConfirmDialog } from "./ActionConfirmDialog.tsx";
import { SidebarMutationsIsland } from "./SidebarMutationsIsland.tsx";

interface RecordedIpc {
  command: string;
  payload: Record<string, unknown>;
}

let calls: RecordedIpc[] = [];
let undoError: string | null = null;
let clearError: string | null = null;

function makeSnapshot(mutations: MutationLogEntry[], byokEnabled = true): RuntimeSnapshot {
  return {
    active_project_id: "mut-proj",
    active_project_root: "/mut-proj",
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
    byok: {
      byok_configured: byokEnabled,
      effective_config: {
        enabled: byokEnabled,
        provider: "openai",
        model: "gpt-4.1",
        models: ["gpt-4.1"],
        base_url: "https://api.openai.com/v1",
        api_key_set: byokEnabled,
      },
    },
    scene: {
      nodes: [
        {
          node_id: "#n-1",
          case_id: "case-1",
          branch_id: "main",
          kind: "fact",
          class: "evidence",
          status: "active",
          content: "Alpha",
          line_number: 2,
        },
      ],
      edges: [],
    },
  } as unknown as RuntimeSnapshot;
}

beforeEach(() => {
  calls = [];
  undoError = null;
  clearError = null;
  wb.currentLang = "zh";
  wb.activeDiffMutationId = null;
  wb.agentUnreadActivity = 0;
  wb.agentPinnedContext = [];
  wb.agentDismissedContext = new Set();
  wb.focusedNodeId = null;
  wb.rightPanelView = "doc";
  wb.activeSidebarTab = "docs";
  hudStore.getState().setLang("zh");
  resetSidebarStoreForTest();
  closeAllKsModals();

  document.body.innerHTML = `
    <div id="ks-ribbon">
      <div class="ribbon-icon" id="ribbon-mutations-btn" data-sidebar-tab="mutations">
        <span class="ribbon-mutations-unread-dot" id="ribbon-mutations-unread-dot" hidden></span>
      </div>
    </div>
    <section class="sidebar-tab-panel sidebar-primary-mutations" id="sidebar-panel-mutations" data-tab-panel="mutations" data-react-island="sidebar-mutations"></section>
    <section id="ks-editor-pane" data-drawer-state="closed" data-right-view="doc">
      <div class="drawer-view drawer-view-doc" data-diff-open="false"></div>
      <div id="agent-panel-view" data-byok-ready="true">
        <div id="agent-chat-feed"></div>
        <div class="ap-composer">
          <div class="ap-composer-box">
            <div class="ap-context-bar empty" id="agent-context-bar"></div>
            <textarea id="agent-composer-input" rows="1"></textarea>
            <span class="ap-intent-hint intent-ask" id="agent-intent-hint"></span>
          </div>
        </div>
      </div>
    </section>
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
          const error = args.command === "undo_last_mutation" ? undoError :
            args.command === "clear_mutation_log" ? clearError : null;
          return { snapshot_omitted: true, result: null, error };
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
  wb.agentUnreadActivity = 0;
  wb.agentPinnedContext = [];
  wb.agentDismissedContext = new Set();
  wb.focusedNodeId = null;
  resetSidebarStoreForTest();
});

test("SidebarMutationsIsland preserves keyed row DOM nodes when prepending a mutation, tracks active-diff, and confirms undo", async () => {
  const mut1: MutationLogEntry = {
    mutation_id: "mut-1",
    case_id: "case-1",
    file_path: "cases/case-1.md",
    source_channel: "mcp",
    summary: "Upserted 1 node(s) into case-1",
    canvas_target: { branch_id: "main", generation_id: "", node_ids: ["n-1"], principle_ids: [], principles_set: "" },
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
  expect(document.getElementById("sidebar-mutation-latest-label")).toBeNull();
  const mut1NodeBefore = document.querySelector<HTMLElement>('.mutation-card[data-mut-id="mut-1"]');
  expect(mut1NodeBefore).not.toBeNull();
  const mut1MetaChildren = Array.from(mut1NodeBefore!.querySelector(".mut-meta-info")!.children);
  expect(mut1MetaChildren.map((el) => el.className)).toEqual(["mut-channel", "mut-time"]);
  expect(mut1NodeBefore?.querySelector(".mut-channel")?.textContent).toBe("mcp");
  expect(mut1NodeBefore?.querySelector('.mut-channel svg[data-mgc="mgc_plug_line"]')).not.toBeNull();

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
  expect(document.getElementById("sidebar-mutation-latest-label")).toBeNull();
  const mut1NodeAfter = document.querySelector<HTMLElement>('.mutation-card[data-mut-id="mut-1"]');
  expect(mut1NodeAfter).toBe(mut1NodeBefore);
  expect(mut1NodeAfter?.classList.contains("active-diff")).toBe(true);
  const mut2Node = document.querySelector<HTMLElement>('.mutation-card[data-mut-id="mut-2"]');
  const mut2MetaChildren = Array.from(mut2Node!.querySelector(".mut-meta-info")!.children);
  expect(mut2MetaChildren.map((el) => el.className)).toEqual(["mut-channel", "mut-time"]);
  expect(mut2Node?.querySelector(".mut-channel")?.textContent).toBe("editor-cm6");
  expect(mut2Node?.querySelector('.mut-channel svg[data-mgc="mgc_document_2_line"]')).not.toBeNull();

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

  // Clicking Clear opens ActionConfirmDialog, dispatches clear_mutation_log, and clears ribbon unread dot
  wb.agentUnreadActivity = 2;
  document.getElementById("ribbon-mutations-unread-dot")!.hidden = false;
  const clearBtn = document.querySelector<HTMLButtonElement>('[data-sidebar-clear-mutations="true"]')!;
  expect(clearBtn.getAttribute("aria-label")).toBe("清空所有变更历史");
  expect(clearBtn.dataset.ksTooltip).toBe("清空所有变更历史");
  clearError = "The project or branch changed";
  fireEvent.click(clearBtn);
  await act(async () => { await confirmActionConfirmModal(); });
  expect(wb.agentUnreadActivity).toBe(2);
  expect(document.getElementById("ribbon-mutations-unread-dot")?.hidden).toBe(false);
  calls = [];
  clearError = null;
  fireEvent.click(clearBtn);
  expect(document.getElementById("ks-action-confirm-modal")).not.toBeNull();

  fireEvent.click(document.getElementById("submit-action-confirm-modal-btn")!);
  await waitFor(() => {
    expect(calls.find((c) => c.command === "clear_mutation_log")?.payload).toEqual({
      _origin: { project_id: "mut-proj", project_root: "/mut-proj", branch_id: "main" },
      project_id: "mut-proj", project_root: "/mut-proj", branch_id: "main",
    });
  });
  expect(wb.agentUnreadActivity).toBe(0);
  expect(document.getElementById("ribbon-mutations-unread-dot")?.hidden).toBe(true);
});

test("SidebarMutationsIsland supports MCP filtering, undone badges, node locate, Agent Discuss prefill, and unread reset on tab open", async () => {
  const mutExt: MutationLogEntry = {
    mutation_id: "mut-ext-1",
    case_id: "case-1",
    file_path: "cases/case-1.md",
    source_channel: "mcp:cursor",
    summary: "Upserted 1 node(s) into case-1",
    canvas_target: { branch_id: "main", generation_id: "", node_ids: ["n-1"], principle_ids: [], principles_set: "" },
    undone: false,
    created_at: "2026-11-13 09:00:00",
  };
  const mutLocalUndone: MutationLogEntry = {
    mutation_id: "mut-local-2",
    case_id: "case-1",
    file_path: "cases/case-1.md",
    source_channel: "editor-cm6",
    summary: "Edit cases/case-1.md",
    undone: true,
    created_at: "2026-11-13 09:05:00",
  };
  const snap = makeSnapshot([mutExt, mutLocalUndone], true);
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  render(<SidebarMutationsIsland />);

  // 1. Source filter tabs partition external MCP vs local mutations and reset cleanly
  expect(document.querySelectorAll("#sidebar-mutation-list .mutation-card").length).toBe(2);
  const extCardMetaChildren = Array.from(
    document.querySelector('.mutation-card[data-mut-id="mut-ext-1"] .mut-meta-info')!.children,
  );
  expect(extCardMetaChildren.map((el) => el.className)).toEqual(["mut-channel", "mut-time"]);
  expect(
    document.querySelector('.mutation-card[data-mut-id="mut-ext-1"] .mut-channel')?.textContent,
  ).toBe("mcp:cursor");
  expect(
    document.querySelector('.mutation-card[data-mut-id="mut-ext-1"] .mut-channel svg[data-mgc="mgc_plug_line"]'),
  ).not.toBeNull();
  fireEvent.click(document.querySelector('[data-mut-filter="external"]')!);
  expect(document.querySelectorAll("#sidebar-mutation-list .mutation-card").length).toBe(1);
  expect(document.querySelector("#sidebar-mutation-list .mutation-card")?.getAttribute("data-mut-id")).toBe("mut-ext-1");
  fireEvent.click(document.querySelector('[data-mut-filter="local"]')!);
  expect(document.querySelectorAll("#sidebar-mutation-list .mutation-card").length).toBe(1);
  const undoneCard = document.querySelector<HTMLElement>('.mutation-card[data-mut-id="mut-local-2"]')!;
  expect(undoneCard.classList.contains("is-undone")).toBe(true);
  expect(undoneCard.querySelector(".mut-undone-badge")).not.toBeNull();
  expect(undoneCard.querySelector(".mut-undo-btn")).toBeNull();
  fireEvent.click(document.querySelector('[data-mut-filter="all"]')!);
  expect(document.querySelectorAll("#sidebar-mutation-list .mutation-card").length).toBe(2);

  // Filtered empty state resets to all
  const onlyLocalSnap = makeSnapshot([mutLocalUndone], true);
  wb.SNAP = onlyLocalSnap;
  act(() => {
    hudStore.getState().setSnapshot(onlyLocalSnap);
  });
  fireEvent.click(document.querySelector('[data-mut-filter="external"]')!);
  expect(document.querySelector('[data-mut-filter-reset="true"]')).not.toBeNull();
  fireEvent.click(document.querySelector('[data-mut-filter-reset="true"]')!);
  expect(document.querySelectorAll("#sidebar-mutation-list .mutation-card").length).toBe(1);

  wb.SNAP = snap;
  act(() => {
    hudStore.getState().setSnapshot(snap);
  });

  // 2. Locate button focuses node on canvas without triggering mutation diff
  const focusBtn = document.querySelector<HTMLButtonElement>('[data-mut-focus="n-1"]')!;
  expect(focusBtn).not.toBeNull();
  fireEvent.click(focusBtn);
  expect(wb.focusedNodeId).toBe("n-1");
  expect(calls.some((c) => c.command === "mutation_diff")).toBe(false);

  // 3. Discuss opens Agent view, deduplicate-pins #n-1, and prefills composer without invoking piAgentRuntime.runPrompt
  const origHasProvider = piAgentRuntime.hasLlmProvider.bind(piAgentRuntime);
  const origRunPrompt = piAgentRuntime.runPrompt.bind(piAgentRuntime);
  let runPromptCalls = 0;
  piAgentRuntime.hasLlmProvider = () => true;
  piAgentRuntime.runPrompt = async (prompt: string) => {
    runPromptCalls++;
    return {
      userText: prompt,
      assistantMarkdown: "ok",
      traces: [],
      toolDetails: [],
      providerUsed: "openai",
      modelUsed: "gpt-4.1",
      totalDurationMs: 1,
      sessionBranchKey: "mut-proj::main",
      messageCount: 1,
    };
  };

  try {
    const discussBtn = document.querySelector<HTMLButtonElement>('[data-mut-discuss="mut-ext-1"]')!;
    fireEvent.click(discussBtn);
    await waitFor(() => {
      const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
      expect(input.value).toContain("解释这次写入的影响");
    });
    expect(wb.rightPanelView).toBe("agent");
    expect(wb.agentPinnedContext.filter((c) => c.key === "node:n-1").length).toBe(1);
    fireEvent.click(discussBtn);
    expect(wb.agentPinnedContext.filter((c) => c.key === "node:n-1").length).toBe(1);
    expect(runPromptCalls).toBe(0);

    // When BYOK is explicitly disabled, Discuss skips composer prefill
    const offSnap = makeSnapshot([mutExt, mutLocalUndone], false);
    wb.SNAP = offSnap;
    act(() => {
      hudStore.getState().setSnapshot(offSnap);
    });
    wb.agentPinnedContext = [];
    const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
    input.value = "";
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-mut-discuss="mut-ext-1"]')!);
    expect(wb.agentPinnedContext.length).toBe(0);
    expect(input.value).toBe("");
    expect(runPromptCalls).toBe(0);
  } finally {
    piAgentRuntime.hasLlmProvider = origHasProvider;
    piAgentRuntime.runPrompt = origRunPrompt;
  }

  // 4. Opening the mutations sidebar tab clears unread activity badge
  wb.agentUnreadActivity = 4;
  document.getElementById("ribbon-mutations-unread-dot")!.hidden = false;
  setActiveSidebarTab("mutations", false);
  expect(wb.agentUnreadActivity).toBe(0);
  expect(document.getElementById("ribbon-mutations-unread-dot")?.hidden).toBe(true);
});

test("SidebarMutationsIsland places channel icon + label before timestamp for built-in agent entries", () => {
  const mutAgent: MutationLogEntry = {
    mutation_id: "mut-agent-1",
    case_id: "case-1",
    file_path: "cases/case-1.md",
    source_channel: "agent",
    summary: "Upsert node #n-1",
    undone: false,
    created_at: "2026-11-13 09:10:00",
  };
  const snap = makeSnapshot([mutAgent], true);
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  render(<SidebarMutationsIsland />);

  expect(document.getElementById("sidebar-mutation-latest-label")).toBeNull();
  const agentCard = document.querySelector<HTMLElement>('.mutation-card[data-mut-id="mut-agent-1"]');
  expect(agentCard).not.toBeNull();
  const metaChildren = Array.from(agentCard!.querySelector(".mut-meta-info")!.children);
  expect(metaChildren.map((el) => el.className)).toEqual(["mut-channel", "mut-time"]);
  expect(agentCard?.querySelector(".mut-channel")?.textContent).toBe("agent");
  expect(agentCard?.querySelector('.mut-channel svg[data-mgc="mgc_bot_line"]')).not.toBeNull();
});

test("a missing history image blocks its own undo and both affected previews without navigating", async () => {
  const edit: MutationLogEntry = {
    mutation_id: "missing", case_id: "case-1", file_path: "cases/case-1.md",
    source_channel: "organizer", summary: "Update #n-1", undone: false, created_at: "2026-11-13 09:00:00",
  };
  wb.SNAP = makeSnapshot([
    { ...edit, snapshot_unavailable: true, previous_markdown: "" },
    { ...edit, mutation_id: "sandbox", file_path: "what-if/other.md", previous_markdown: "branch" },
    { ...edit, mutation_id: "previous", previous_markdown: "before" },
    { ...edit, mutation_id: "older", previous_markdown: "" },
  ]);
  hudStore.getState().setSnapshot(wb.SNAP);
  render(<><SidebarMutationsIsland /><ActionConfirmDialog /></>);
  const row = (id: string) => document.querySelector<HTMLElement>(`.mutation-card[data-mut-id="${id}"]`)!;
  expect(row("missing").textContent).toContain("无法预览");
  expect(row("missing").querySelector(".mut-undo-btn")).toBeNull();
  expect(row("previous").textContent).toContain("无法预览");
  expect(row("previous").querySelector(".mut-undo-btn")).not.toBeNull();
  expect(row("sandbox").querySelector(".mut-diff-hint")).not.toBeNull();
  expect(row("older").querySelector(".mut-diff-hint")).not.toBeNull();
  const unmountToasts = notifyToastProviderMounted();
  const toast = vi.spyOn(toastManager, "add");
  try {
    fireEvent.click(row("missing"));
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: expect.stringContaining("无法预览或撤销") }));
    fireEvent.click(row("previous"));
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: expect.stringContaining("下一次变更") }));
    requestUndoMutationWithConfirm({ onConfirm: () => { throw new Error("Unexpected undo"); } });
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: expect.stringContaining("无法预览或撤销") }));
    expect(wb.activeDiffMutationId).toBeNull();
    expect(document.getElementById("submit-action-confirm-modal-btn")).toBeNull();
    expect(calls).toEqual([]);
    await act(async () => openMutationDiffInDrawer("older"));
    expect(wb.activeDiffMutationId).toBe("older");
    act(() => closeMutationDiffInDrawer());
  } finally {
    toast.mockRestore();
    unmountToasts();
  }
});

test("a rejected undo reports the conflict and leaves the selected diff open", async () => {
  const mutation: MutationLogEntry = {
    mutation_id: "conflict", case_id: "case-1", file_path: "cases/case-1.md",
    source_channel: "mcp", summary: "Update #n-1", undone: false, created_at: "2026-11-13 09:00:00",
  };
  wb.SNAP = makeSnapshot([mutation]);
  hudStore.getState().setSnapshot(wb.SNAP);
  render(<><SidebarMutationsIsland /><ActionConfirmDialog /></>);
  await act(async () => openMutationDiffInDrawer(mutation.mutation_id));
  undoError = "Undo conflict: cases/case-1.md";
  const unmountToasts = notifyToastProviderMounted();
  const toast = vi.spyOn(toastManager, "add");
  try {
    fireEvent.click(document.querySelector<HTMLButtonElement>('.mut-undo-btn[data-mut-id="conflict"]')!);
    fireEvent.click(document.getElementById("submit-action-confirm-modal-btn")!);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      type: "error", title: undoError,
    })));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(wb.activeDiffMutationId).toBe(mutation.mutation_id);
  } finally {
    toast.mockRestore();
    unmountToasts();
  }
});

test("default undo confirmation targets the pending entry shown before a new edit arrives", async () => {
  const pending: MutationLogEntry = {
    mutation_id: "shown", case_id: "case-1", file_path: "cases/case-1.md",
    source_channel: "mcp", summary: "Update #n-1", undone: false, created_at: "2026-11-13 09:00:00",
  };
  wb.SNAP = makeSnapshot([{ ...pending, mutation_id: "spent", undone: true }, pending]);
  requestUndoMutationWithConfirm({
    onConfirm: async (id) => {
      await undoConfirmedMutation(id);
    },
  });
  wb.SNAP = makeSnapshot([{ ...pending, mutation_id: "new" }, pending]);
  await confirmActionConfirmModal();
  expect(calls.find((c) => c.command === "undo_last_mutation")?.payload).toMatchObject({
    mutation_id: "shown",
  });
});
