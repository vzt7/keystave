import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { closeAgentQuickConfirmPopover, confirmAgentQuickConfirmPopover } from "../agent/agentSkills.ts";
import { agentStore } from "../agent/agentStore.ts";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { drawerStore, resetDrawerStoreForTest } from "../drawer/drawerStore.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { AgentQuickConfirmPopoverPortal } from "./AgentLaunchpadIsland.tsx";
import { CanvasEmptyIsland } from "./CanvasEmptyIsland.tsx";

vi.mock("../drawer/rightDrawer.ts", async importOriginal => ({
  ...await importOriginal<typeof import("../drawer/rightDrawer.ts")>(),
  expandRightDrawer: vi.fn(),
}));

const originalSnap = wb.SNAP;
const originalLang = wb.currentLang;

function snapshot() {
  return {
    has_active_project: true,
    active_project_id: "bookshop",
    active_project_root: "/tmp/books",
    active_branch_id: "main",
    projects: [{ project_id: "bookshop", name: "Bookshop", node_count: 0 }],
    vault_files: [
      { id: "n", kind: "source", rel_path: "sources/notes.md" },
      { id: "i", kind: "source", rel_path: "sources/interviews/notes.txt" },
      { id: "p", kind: "principle", rel_path: "principles/core.md" },
    ],
    scene: { nodes: [], edges: [] },
    overview: { recent_mutations: [] },
    byok: { byok_configured: true },
  } as unknown as RuntimeSnapshot;
}

function apply(snap: RuntimeSnapshot) {
  act(() => {
    wb.SNAP = snap;
    hudStore.getState().setSnapshot(snap);
  });
}

beforeEach(() => {
  document.body.innerHTML = '<div id="canvas-empty-guide"></div><div id="scope-note-review"></div><div id="canvas-note-review"></div>';
  vi.spyOn(hooks, "extractBatchSourcesViaAgent").mockResolvedValue(undefined);
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");
  apply(snapshot());
});

afterEach(() => {
  cleanup();
  closeAgentQuickConfirmPopover();
  resetDrawerStoreForTest();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  wb.SNAP = originalSnap;
  wb.currentLang = originalLang;
  hudStore.setState({ snapshot: originalSnap, lang: originalLang });
  document.body.innerHTML = "";
});

test("only an empty, writable mainline with pending notes offers review", () => {
  render(<CanvasEmptyIsland />);
  expect(screen.getByRole("heading").textContent).toBe("2 篇笔记待提炼");
  const s = snapshot();
  for (const change of [
    { has_active_project: false }, { active_branch_id: "what-if/test" },
    { read_only_newer_format: true }, { scrubber_timestamp: "2026-06-01" },
    { highlighted_entity: "a" }, { vault_files: s.vault_files.slice(2) },
    { projects: [{ ...s.projects[0], node_count: 1 }] },
    { scene: { nodes: [{ id: "visible" }] } },
  ]) {
    apply({ ...s, ...change } as RuntimeSnapshot);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByRole("menuitem")).toBeNull();
  }
});

test("only the confirmed selection queues a priority batch, and editing it expires confirmation", () => {
  render(<CanvasEmptyIsland />);
  fireEvent.click(screen.getByRole("button", { name: "查看待提炼笔记" }));
  expect(expandRightDrawer).toHaveBeenCalledWith(expect.objectContaining({ view: "agent" }));
  expect(document.querySelector('.canvas-review-tools [data-mgc="mgc_list_check_3_line"]')).not.toBeNull();
  expect(document.querySelector('.canvas-review-tools [data-mgc*="sparkles"]')).toBeNull();
  const [first, second] = screen.getAllByRole("checkbox") as HTMLInputElement[];
  expect(first.checked && second.checked).toBe(true);
  const preview = screen.getByRole("button", { name: "提炼所选笔记" }) as HTMLButtonElement;
  fireEvent.click(preview);
  expect(agentStore.getState().agentQuickConfirm.payload).toMatchObject({
    kind: "confirm_agent_turn", tone: "write", description: expect.stringContaining("笔记全文"), submitLabel: "优先提炼",
  });
  expect(hooks.extractBatchSourcesViaAgent).not.toHaveBeenCalled();
  fireEvent.click(first);
  expect(agentStore.getState().agentQuickConfirm.isOpen).toBe(false);
  fireEvent.click(second);
  expect(preview.disabled).toBe(true);
  fireEvent.click(second);
  fireEvent.click(preview);
  act(() => confirmAgentQuickConfirmPopover());
  expect(hooks.extractBatchSourcesViaAgent).toHaveBeenCalledExactlyOnceWith({
    sourcePaths: ["sources/interviews/notes.txt"],
  });
  expect(drawerStore.getState().canvasReview).toBeNull();
});

test("switching to read-only invalidates a pending manual extraction", () => {
  render(<CanvasEmptyIsland />);
  fireEvent.click(screen.getByRole("menuitem"));
  const review = screen.getByRole("button", { name: "提炼所选笔记" }) as HTMLButtonElement;
  fireEvent.click(review);
  apply({ ...snapshot(), agent_permission: "read_only" });
  expect(review.disabled).toBe(true);
  expect(agentStore.getState().agentQuickConfirm.isOpen).toBe(false);
  act(() => confirmAgentQuickConfirmPopover());
  expect(hooks.extractBatchSourcesViaAgent).not.toHaveBeenCalled();
});

test("a changed root or newly populated graph invalidates the drawer and pending request", () => {
  render(<CanvasEmptyIsland />);
  for (const change of [
    { active_project_root: "/tmp/other" },
    { projects: [{ ...snapshot().projects[0], node_count: 1 }] },
  ]) {
    fireEvent.click(screen.getByRole("menuitem"));
    fireEvent.click(screen.getByRole("button", { name: "提炼所选笔记" }));
    apply({ ...snapshot(), ...change });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(agentStore.getState().agentQuickConfirm.isOpen).toBe(false);
    act(() => confirmAgentQuickConfirmPopover());
    expect(hooks.extractBatchSourcesViaAgent).not.toHaveBeenCalled();
    apply(snapshot());
  }
});

test("external-only review falls back to the exact selected prompt if copying is denied", async () => {
  const writeText = vi.fn().mockRejectedValue(new Error("denied"));
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    const s = snapshot();
    s.byok!.byok_configured = false;
    apply(s);
    render(<CanvasEmptyIsland />);
    fireEvent.click(screen.getByRole("menuitem"));
    const [first] = screen.getAllByRole("checkbox");
    fireEvent.click(first);
    expect(screen.getByRole("heading", { name: "提炼 1 篇笔记" })).toBeTruthy();
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "复制 MCP 指令" }));
    const fallback = await screen.findByRole("textbox") as HTMLTextAreaElement;
    expect(fallback.value).toBe(writeText.mock.calls[0][0]);
    expect(fallback.value).toContain("sources/interviews/notes.txt");
    expect(fallback.value).not.toContain("sources/notes.md");
    fireEvent.click(first);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(hooks.extractBatchSourcesViaAgent).not.toHaveBeenCalled();
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

test("preview focuses cancel and restores its trigger without starting a turn", async () => {
  render(<><CanvasEmptyIsland /><AgentQuickConfirmPopoverPortal /></>);
  fireEvent.click(screen.getByRole("button", { name: "查看待提炼笔记" }));
  const preview = screen.getByRole("button", { name: "提炼所选笔记" });
  fireEvent.click(preview);
  const cancel = document.querySelector<HTMLButtonElement>('[data-quick-confirm-action="cancel"]')!;
  await waitFor(() => expect(document.activeElement).toBe(cancel));
  fireEvent.click(cancel);
  await waitFor(() => expect(document.activeElement).toBe(preview));
  expect(agentStore.getState().agentQuickConfirm.isOpen).toBe(false);
  expect(hooks.extractBatchSourcesViaAgent).not.toHaveBeenCalled();
});
