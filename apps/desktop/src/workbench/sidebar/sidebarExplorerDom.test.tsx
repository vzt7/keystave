import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { confirmActionConfirmModal } from "../core/modals.ts";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import { resolveI18nText } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { resetDrawerStoreForTest } from "../drawer/drawerStore.ts";
import {
  closeSourceExtractConfirmPopover,
  isSourceExtractConfirmPopoverOpen,
} from "../editor/sourceCitations.ts";
import { wireOutsideClickDismissal } from "../globalInput.ts";
import { SidebarDocsIsland } from "../ui/SidebarDocsIsland.tsx";
import {
  bindSidebarExternalFileDrop,
  closeTreeContextMenu,
  commitInlineTreeEdit,
  isTreeContextMenuOpen,
  openExplorerDocumentContextMenu,
  startInlineTreeCreate,
  startInlineTreeRename,
} from "./sidebarExplorer.ts";
import { resetSidebarStoreForTest } from "./sidebarStore.ts";

interface RecordedIpc {
  command: string;
  payload: Record<string, unknown>;
}

const prevSnap = wb.SNAP;
const prevFilter = wb.activeSidebarFolderFilter;
const prevDocsViewMode = wb.activeSidebarDocsViewMode;
const prevCollapsed = wb.collapsedSidebarFolders;
const prevExpanded = wb.expandedSourceSubdirs;
const prevInlineEdit = wb.treeInlineEdit;
const prevCanvasScope = wb.canvasScope;
const prevExtractHook = hooks.extractSourceViaAgent;
const prevBatchExtractHook = hooks.extractBatchSourcesViaAgent;

let calls: RecordedIpc[] = [];
let moveFailure: string | Error | undefined;
let singleExtractCalls: Array<{ sourcePath?: string; rawExcerpt?: string; lineRange?: string }> = [];
let batchExtractCalls: Array<{ sourcePaths?: string[] }> = [];

function makeSampleSnap(activeFilePath: string): RuntimeSnapshot {
  return {
    has_active_project: true,
    active_project_id: "demo",
    active_project_root: "/tmp/demo-vault",
    active_branch_id: "main",
    active_file_path: activeFilePath,
    active_file_content: "## Timeline\n- [#n-1] @2026-04-01 Key decision\n",
    projects: [
      {
        project_id: "demo",
        name: "Demo Vault",
        root_path: "/tmp/demo-vault",
        mode: "decision_os",
        case_count: 1,
      },
    ],
    vault_files: [
      { id: "01-kickoff", rel_path: "cases/01-kickoff.md", title: "Kickoff", kind: "case" },
      { id: "alpha", rel_path: "sources/alpha.md", title: "Alpha", kind: "source" },
      { id: "beta", rel_path: "sources/beta.md", title: "Beta", kind: "source" },
      {
        id: "deep",
        rel_path: "sources/research/deep.md",
        title: "Deep Note",
        kind: "source",
      },
    ],
    source_dirs: ["sources/research"],
    scene: {
      nodes: [
        {
          node_id: "#n-1",
          clean_id: "01-kickoff:#n-1",
          case_id: "01-kickoff",
          branch_id: "main",
          node_kind: "decision",
          status: "active",
          event_time: "2026-04-01",
          line_number: 2,
          content: "Ship React Islands migration",
        },
      ],
      edges: [],
    },
    overview: { recent_mutations: [] },
  } as unknown as RuntimeSnapshot;
}

function applySnap(snap: RuntimeSnapshot): void {
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
}

beforeEach(() => {
  calls = [];
  moveFailure = undefined;
  singleExtractCalls = [];
  batchExtractCalls = [];
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");
  resetSidebarStoreForTest();
  resetDrawerStoreForTest();
  closeSourceExtractConfirmPopover("close");
  hooks.extractSourceViaAgent = async (opts) => {
    singleExtractCalls.push(opts ?? {});
  };
  hooks.extractBatchSourcesViaAgent = async (opts) => {
    batchExtractCalls.push(opts ?? {});
  };
  wb.activeSidebarFolderFilter = "all";
  wb.activeSidebarDocsViewMode = "files";
  wb.canvasScope = "project";
  wb.collapsedSidebarFolders = new Set();
  wb.expandedSourceSubdirs = new Set();
  wb.treeInlineEdit = null;

  document.body.innerHTML = `
    <section class="sidebar-tab-panel sidebar-primary-docs" id="sidebar-panel-docs" data-tab-panel="docs" data-react-island="sidebar-docs"></section>
    <div id="ks-react-portal"></div>
  `;

  (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "dispatch_ipc") {
          calls.push({
            command: String(args.command ?? ""),
            payload: (args.payload ?? {}) as Record<string, unknown>,
          });
          if (args.command === "open_markdown_file") {
            return makeSampleSnap(String((args.payload as { rel_path: string }).rel_path));
          }
          if (args.command === "move_source_entry" && moveFailure) {
            if (moveFailure instanceof Error) throw moveFailure;
            return { snapshot_omitted: true, result: null, error: moveFailure };
          }
          return { snapshot_omitted: true, result: null, error: null };
        }
        return wb.SNAP;
      },
    },
  };
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  wb.SNAP = prevSnap;
  wb.activeSidebarFolderFilter = prevFilter;
  wb.activeSidebarDocsViewMode = prevDocsViewMode;
  wb.collapsedSidebarFolders = prevCollapsed;
  wb.expandedSourceSubdirs = prevExpanded;
  wb.treeInlineEdit = prevInlineEdit;
  wb.canvasScope = prevCanvasScope;
  hooks.extractSourceViaAgent = prevExtractHook;
  hooks.extractBatchSourcesViaAgent = prevBatchExtractHook;
  closeSourceExtractConfirmPopover("close");
  resetDrawerStoreForTest();
  resetSidebarStoreForTest();
});

test("principle badges count only their own set, including an empty set and a namesake case", () => {
  const snap = makeSampleSnap("cases/01-kickoff.md");
  snap.vault_files.push(
    { id: "reading", rel_path: "principles/core.md", title: "Reading", kind: "principle" },
    { id: "01-kickoff", rel_path: "principles/first.md", title: "First", kind: "principle" },
    { id: "open", rel_path: "principles/open.md", title: "Pending", kind: "principle" },
  );
  const principle = { ...snap.scene.nodes[0]!, tier: "principle", case_id: "reading" };
  snap.scene.nodes.push(
    { ...principle, node_id: "p-1" },
    { ...principle, node_id: "p-2" },
    { ...principle, node_id: "p-3", case_id: "01-kickoff" },
    { ...principle, node_id: "p-4", branch_id: "what-if/alternate" },
  );
  applySnap(snap);
  render(<SidebarDocsIsland />);
  const count = (path: string) =>
    document.querySelector(`.tree-item[data-rel-path="${path}"] .tree-node-count`)?.textContent;
  expect(count("cases/01-kickoff.md")).toBe("1");
  expect(count("principles/core.md")).toBe("2");
  expect(count("principles/first.md")).toBe("1");
  expect(count("principles/open.md")).toBe("0");
});

test("SidebarDocsIsland preserves keyed row DOM nodes across optimistic active click, snapshot update, and folder toggle", async () => {
  applySnap(makeSampleSnap("sources/alpha.md"));
  render(<SidebarDocsIsland />);

  const listEl = document.getElementById("vault-file-list")!;
  expect(document.getElementById("sidebar-doc-count-pill")?.textContent).toBe("4 个文件");
  expect([...document.querySelectorAll(".tree-scope-pill")].map(el => el.textContent))
    .toEqual(["全部", "笔记", "案例", "原则"]);

  const alphaBefore = listEl.querySelector<HTMLElement>(
    '.tree-item[data-rel-path="sources/alpha.md"]',
  );
  const betaBefore = listEl.querySelector<HTMLElement>(
    '.tree-item[data-rel-path="sources/beta.md"]',
  );
  const researchFolderBefore = listEl.querySelector<HTMLElement>(
    '.tree-subfolder-row[data-source-subdir="research"]',
  );
  const researchChevronBefore = researchFolderBefore?.querySelector(".tree-folder-chevron");

  expect(alphaBefore?.classList.contains("active")).toBe(true);
  expect(betaBefore?.classList.contains("active")).toBe(false);
  expect(researchFolderBefore?.getAttribute("data-folder-collapsed")).toBe("true");

  // Optimistic click on beta.md toggles `.active` in-place immediately and dispatches open_markdown_file
  fireEvent.click(betaBefore!);
  expect(alphaBefore?.classList.contains("active")).toBe(false);
  expect(betaBefore?.classList.contains("active")).toBe(true);
  await waitFor(() =>
    expect(calls.some((c) => c.command === "open_markdown_file" && c.payload.rel_path === "sources/beta.md")).toBe(true),
  );

  // When IPC returns the new snapshot, React keyed reconciliation keeps the exact same DOM elements
  act(() => {
    applySnap(makeSampleSnap("sources/beta.md"));
  });

  const alphaAfter = listEl.querySelector<HTMLElement>(
    '.tree-item[data-rel-path="sources/alpha.md"]',
  );
  const betaAfter = listEl.querySelector<HTMLElement>(
    '.tree-item[data-rel-path="sources/beta.md"]',
  );
  expect(alphaAfter).toBe(alphaBefore);
  expect(betaAfter).toBe(betaBefore);
  expect(betaAfter?.classList.contains("active")).toBe(true);

  // Clicking `research/` subfolder inserts child row while preserving folder element & chevron node
  fireEvent.click(researchFolderBefore!);

  const researchFolderAfter = listEl.querySelector<HTMLElement>(
    '.tree-subfolder-row[data-source-subdir="research"]',
  );
  const researchChevronAfter = researchFolderAfter?.querySelector(".tree-folder-chevron");
  expect(researchFolderAfter).toBe(researchFolderBefore);
  expect(researchChevronAfter).toBe(researchChevronBefore);
  expect(researchFolderAfter?.getAttribute("data-folder-collapsed")).toBe("false");
  expect(
    listEl.querySelector('.tree-item[data-rel-path="sources/research/deep.md"]'),
  ).not.toBeNull();
});

test("SidebarDocsIsland handles folder filter pills, Chronicle view toggle, inline create, and portaled context menu", async () => {
  applySnap(makeSampleSnap("sources/alpha.md"));
  render(<SidebarDocsIsland />);

  const listEl = document.getElementById("vault-file-list")!;

  // 1. Folder filter pill narrows rows to cases/
  const casesPill = document.querySelector<HTMLButtonElement>(
    '.tree-scope-pill[data-folder-filter="cases"]',
  )!;
  fireEvent.click(casesPill);
  expect(casesPill.classList.contains("active")).toBe(true);
  expect(listEl.querySelector('.tree-item[data-rel-path="cases/01-kickoff.md"]')).not.toBeNull();
  expect(listEl.querySelector('.tree-item[data-rel-path="sources/alpha.md"]')).toBeNull();

  // Clicking active cases/ pill again resets filter back to all
  fireEvent.click(casesPill);
  expect(listEl.querySelector('.tree-item[data-rel-path="sources/alpha.md"]')).not.toBeNull();

  // 2. Right-clicking a source document portals `#ks-tree-context-menu` into `#ks-react-portal` with converged entries
  const alphaRow = listEl.querySelector<HTMLElement>(
    '.tree-item[data-rel-path="sources/alpha.md"]',
  )!;
  fireEvent.contextMenu(alphaRow, { clientX: 120, clientY: 160 });
  expect(isTreeContextMenuOpen()).toBe(true);
  const menuEl = document.querySelector("#ks-react-portal #ks-tree-context-menu");
  expect(menuEl).not.toBeNull();
  expect(menuEl?.getAttribute("data-open")).toBe("true");
  const sourceMenuLabels = Array.from(
    menuEl?.querySelectorAll<HTMLElement>(".ks-tree-ctx-item .ks-tree-ctx-label") ?? [],
  ).map((el) => el.textContent);
  const revealLabel = resolveI18nText("zh", "tree.ctxRevealInFinder");
  expect(sourceMenuLabels).toEqual([
    "AI 提炼",
    "发送到 AI 助理上下文",
    "重命名",
    revealLabel,
    "移到废纸篓…",
  ]);

  // Case documents support focus, pin and reveal, but cannot be trashed.
  const caseRow = listEl.querySelector<HTMLElement>(
    '.tree-item[data-rel-path="cases/01-kickoff.md"]',
  )!;
  fireEvent.contextMenu(caseRow, { clientX: 120, clientY: 160 });
  const caseMenuEl = document.querySelector("#ks-react-portal #ks-tree-context-menu")!;
  const caseMenuLabels = Array.from(
    caseMenuEl.querySelectorAll<HTMLElement>(".ks-tree-ctx-item .ks-tree-ctx-label"),
  ).map((el) => el.textContent);
  expect(caseMenuLabels).toEqual(["仅聚焦此卷宗", "发送到 AI 助理上下文", revealLabel]);

  // The cases/ tier header offers only reveal, with no disabled items or leading divider.
  const casesFolderRow = listEl.querySelector<HTMLElement>(
    '.tree-folder-row[data-folder-tier="cases"]',
  )!;
  fireEvent.contextMenu(casesFolderRow, { clientX: 120, clientY: 160 });
  const tierMenuEl = document.querySelector("#ks-react-portal #ks-tree-context-menu")!;
  expect(tierMenuEl.querySelectorAll(".ks-tree-ctx-divider").length).toBe(0);
  expect(tierMenuEl.querySelectorAll(".ks-tree-ctx-item.is-disabled").length).toBe(0);
  const tierMenuLabels = Array.from(
    tierMenuEl.querySelectorAll<HTMLElement>(".ks-tree-ctx-item .ks-tree-ctx-label"),
  ).map((el) => el.textContent);
  expect(tierMenuLabels).toEqual([revealLabel]);

  act(() => {
    closeTreeContextMenu();
  });
  expect(document.getElementById("ks-tree-context-menu")).toBeNull();

  // 3. Inline folder creation renders `.tree-inline-edit-row` and commits `create_source_directory` on Enter
  act(() => {
    startInlineTreeCreate("new_folder", "");
  });
  const inlineInput = listEl.querySelector<HTMLInputElement>(
    '.tree-inline-edit-row[data-inline-mode="new_folder"] .tree-inline-input',
  )!;
  expect(inlineInput).not.toBeNull();
  fireEvent.change(inlineInput, { target: { value: "interviews" } });
  fireEvent.keyDown(inlineInput, { key: "Enter" });
  await waitFor(() =>
    expect(
      calls.some((c) => c.command === "create_source_directory" && c.payload.rel_dir === "interviews"),
    ).toBe(true),
  );

  // 4. Chronicle toggle switches `#vault-file-list` to grouped node timeline
  const chronicleBtn = document.getElementById("sidebar-chronicle-toggle-btn")!;
  fireEvent.click(chronicleBtn);
  expect(chronicleBtn.getAttribute("aria-pressed")).toBe("true");
  expect(listEl.querySelector('.chronicle-date-group-header[data-chronicle-date="2026-04-01"]')).not.toBeNull();
  expect(listEl.querySelector('.chronicle-node-item[data-chronicle-node-id="#n-1"]')).not.toBeNull();
});

test("SidebarDocsIsland unifies single-file, right-click, and batch extraction through secondary confirmation popover", () => {
  const snap = makeSampleSnap("cases/01-kickoff.md");
  (snap.scene.nodes[0] as unknown as { sources?: string[] }).sources = ["sources/alpha.md#L1-L3"];
  applySnap(snap);
  render(<SidebarDocsIsland />);

  const listEl = document.getElementById("vault-file-list")!;

  // 1. Batch button on `sources/` header reflects the 2 unextracted sources (beta.md, research/deep.md)
  const batchBtn = document.getElementById("sidebar-batch-extract-btn")!;
  expect(batchBtn).not.toBeNull();
  expect(batchBtn.getAttribute("data-pending-count")).toBe("2");

  fireEvent.click(batchBtn);
  const batchPop = document.querySelector("#ks-react-portal #source-extract-confirm-popover")!;
  expect(batchPop).not.toBeNull();
  expect(batchPop.getAttribute("data-extract-mode")).toBe("batch");
  expect(batchPop.textContent).toContain("beta.md");
  expect(batchPop.textContent).toContain("research/deep.md");

  fireEvent.click(batchPop.querySelector('[data-extract-popover-action="confirm"]')!);
  expect(batchExtractCalls.length).toBe(1);
  expect(batchExtractCalls[0]?.sourcePaths).toEqual(["sources/beta.md", "sources/research/deep.md"]);
  expect(document.getElementById("source-extract-confirm-popover")).toBeNull();

  // 2. Single-file hover action opens confirmation popover without opening/switching the document
  const betaExtractBtn = listEl.querySelector<HTMLButtonElement>(
    '.tree-extract-action-btn[data-extract-source-path="sources/beta.md"]',
  )!;
  expect(betaExtractBtn).not.toBeNull();
  fireEvent.click(betaExtractBtn);
  expect(calls.some((c) => c.command === "open_markdown_file")).toBe(false);

  const singlePop = document.querySelector("#ks-react-portal #source-extract-confirm-popover")!;
  expect(singlePop).not.toBeNull();
  expect(singlePop.getAttribute("data-extract-mode")).toBe("single");
  expect(singlePop.textContent).toContain("sources/beta.md");

  fireEvent.click(singlePop.querySelector('[data-extract-popover-action="confirm"]')!);
  expect(singleExtractCalls.length).toBe(1);
  expect(singleExtractCalls[0]?.sourcePath).toBe("sources/beta.md");
  expect(document.getElementById("source-extract-confirm-popover")).toBeNull();

  // 3. Right-click context menu `AI 提炼` also routes through the confirmation popover
  const alphaRow = listEl.querySelector<HTMLElement>('.tree-item[data-rel-path="sources/alpha.md"]')!;
  fireEvent.contextMenu(alphaRow, { clientX: 120, clientY: 160 });
  const ctxExtractBtn = Array.from(
    document.querySelectorAll<HTMLButtonElement>("#ks-tree-context-menu .ks-tree-ctx-item"),
  ).find((btn) => btn.textContent?.includes("AI 提炼"));
  expect(ctxExtractBtn).toBeDefined();
  fireEvent.click(ctxExtractBtn!);

  const ctxPop = document.querySelector("#ks-react-portal #source-extract-confirm-popover")!;
  expect(ctxPop).not.toBeNull();
  expect(ctxPop.textContent).toContain("sources/alpha.md");
  expect(singleExtractCalls.length).toBe(1);

  fireEvent.click(ctxPop.querySelector('[data-extract-popover-action="cancel"]')!);
  expect(document.getElementById("source-extract-confirm-popover")).toBeNull();
  expect(singleExtractCalls.length).toBe(1);
});

test.each(["single", "batch"])("sidebar %s prompt copy offers the attempted text and retries without an Agent turn", async mode => {
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const attempts: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        attempts.push(text);
        if (attempts.length === 1) throw new Error("denied");
      },
    },
  });
  try {
    applySnap(makeSampleSnap("sources/alpha.md"));
    render(<SidebarDocsIsland />);
    const trigger = mode === "single"
      ? '.tree-extract-action-btn[data-extract-source-path="sources/beta.md"]'
      : "#sidebar-batch-extract-btn";
    fireEvent.click(document.querySelector(trigger)!);
    const popover = document.getElementById("source-extract-confirm-popover")!;
    const copy = popover.querySelector('[data-extract-popover-action="copy-mcp-prompt"]')!;
    await act(async () => { fireEvent.click(copy); });
    expect(copy.textContent).not.toContain("已复制");
    expect(popover.querySelector("textarea")?.value).toBe(attempts[0]);
    expect(attempts[0]).toContain("sources/beta.md");
    expect(attempts[0]?.includes("research/deep.md")).toBe(mode === "batch");
    await act(async () => { fireEvent.click(copy); });
    expect(attempts).toEqual([attempts[0], attempts[0]]);
    expect(popover.isConnected).toBe(true);
    expect(popover.querySelector("textarea")).toBeNull();
    expect(copy.textContent).toBe("已复制");
    expect(singleExtractCalls).toHaveLength(0);
    expect(batchExtractCalls).toHaveLength(0);
    expect(calls).toHaveLength(0);
  } finally {
    if (previous) Object.defineProperty(navigator, "clipboard", previous);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

test("SidebarDocsIsland emphasizes MCP copy prompt inside confirmation popover when BYOK is off", () => {
  const snap = makeSampleSnap("sources/beta.md");
  (snap as unknown as { byok: Record<string, unknown> }).byok = {
    byok_configured: false,
    effective_config: {
      enabled: false,
      provider_type: "openai-compatible",
      base_url: "",
      model: "",
      api_key_set: false,
      api_key_available: false,
    },
  };
  applySnap(snap);
  render(<SidebarDocsIsland />);

  const betaExtractBtn = document.querySelector<HTMLButtonElement>(
    '.tree-extract-action-btn[data-extract-source-path="sources/beta.md"]',
  )!;
  fireEvent.click(betaExtractBtn);

  const pop = document.querySelector("#ks-react-portal #source-extract-confirm-popover")!;
  expect(pop.querySelector(".source-extract-confirm-byok-hint")).not.toBeNull();
  expect(
    pop.querySelector('[data-extract-popover-action="copy-mcp-prompt"]')?.classList.contains("is-primary"),
  ).toBe(true);
  expect(
    pop.querySelector('[data-extract-popover-action="confirm"]')?.classList.contains("is-primary"),
  ).toBe(false);
});

test("clicking anywhere inside the docs tab or stopPropagation handles dismisses open context menu and extract popover", () => {
  applySnap(makeSampleSnap("sources/alpha.md"));
  const resizeHandle = document.createElement("div");
  resizeHandle.id = "sidebar-resize-handle";
  resizeHandle.addEventListener("mousedown", (ev) => {
    ev.stopPropagation();
  });
  document.body.prepend(resizeHandle);

  wireOutsideClickDismissal();
  render(<SidebarDocsIsland />);

  const listEl = document.getElementById("vault-file-list")!;
  const alphaRow = listEl.querySelector<HTMLElement>('.tree-item[data-rel-path="sources/alpha.md"]')!;

  // 1. Clicking inside `#ks-tree-context-menu` keeps it open so the click handler can execute
  fireEvent.contextMenu(alphaRow, { clientX: 120, clientY: 160 });
  expect(isTreeContextMenuOpen()).toBe(true);
  const firstMenuItem = document.querySelector<HTMLElement>(
    "#ks-react-portal #ks-tree-context-menu .ks-tree-ctx-item",
  )!;
  expect(firstMenuItem).not.toBeNull();
  fireEvent.mouseDown(firstMenuItem);
  expect(isTreeContextMenuOpen()).toBe(true);

  // 2. Clicking blank space inside `#vault-file-list` (inside `[data-react-island="sidebar-docs"]`) closes it
  fireEvent.mouseDown(listEl);
  expect(isTreeContextMenuOpen()).toBe(false);
  expect(document.getElementById("ks-tree-context-menu")).toBeNull();

  // 3. Clicking any other control inside the docs tab or stopPropagation handles also closes it
  const dismissTargets: Array<[string, HTMLElement | null]> = [
    ["tree-vault-root", document.querySelector<HTMLElement>(".tree-vault-root")],
    ["tree-folder-row", listEl.querySelector<HTMLElement>(".tree-folder-row")],
    ["other tree-item", listEl.querySelector<HTMLElement>('.tree-item[data-rel-path="sources/beta.md"]')],
    ["tree-scope-pill", document.querySelector<HTMLElement>('.tree-scope-pill[data-folder-filter="cases"]')],
    ["sidebar-resize-handle", resizeHandle],
  ];
  for (const [label, targetEl] of dismissTargets) {
    expect(targetEl, label).not.toBeNull();
    fireEvent.contextMenu(alphaRow, { clientX: 120, clientY: 160 });
    expect(isTreeContextMenuOpen(), `${label}: open before mousedown`).toBe(true);
    fireEvent.mouseDown(targetEl!);
    expect(isTreeContextMenuOpen(), `${label}: closed after mousedown`).toBe(false);
    expect(document.getElementById("ks-tree-context-menu"), `${label}: removed from portal`).toBeNull();
  }

  // 4. Same behavior for `#source-extract-confirm-popover` when clicking inside vs inside docs tab
  const betaExtractBtn = listEl.querySelector<HTMLButtonElement>(
    '.tree-extract-action-btn[data-extract-source-path="sources/beta.md"]',
  )!;
  fireEvent.click(betaExtractBtn);
  expect(isSourceExtractConfirmPopoverOpen()).toBe(true);
  const extractPop = document.querySelector<HTMLElement>(
    "#ks-react-portal #source-extract-confirm-popover",
  )!;
  expect(extractPop).not.toBeNull();

  fireEvent.mouseDown(extractPop);
  expect(isSourceExtractConfirmPopoverOpen()).toBe(true);

  fireEvent.mouseDown(listEl);
  expect(isSourceExtractConfirmPopoverOpen()).toBe(false);
  expect(document.getElementById("source-extract-confirm-popover")).toBeNull();
});

test("context menu highlights right-clicked target row and outside clicks only close the menu without triggering underlying actions", async () => {
  applySnap(makeSampleSnap("sources/alpha.md"));
  wireOutsideClickDismissal();
  render(<SidebarDocsIsland />);

  const listEl = document.getElementById("vault-file-list")!;
  const alphaRow = listEl.querySelector<HTMLElement>('.tree-item[data-rel-path="sources/alpha.md"]')!;
  const betaRow = listEl.querySelector<HTMLElement>('.tree-item[data-rel-path="sources/beta.md"]')!;
  const casesFolderRow = listEl.querySelector<HTMLElement>('.tree-folder-row[data-folder-tier="cases"]')!;
  const researchSubdirRow = listEl.querySelector<HTMLElement>('.tree-subfolder-row[data-source-subdir="research"]')!;
  const casesPill = document.querySelector<HTMLButtonElement>('.tree-scope-pill[data-folder-filter="cases"]')!;

  const dispatchFullClick = (el: Element) => {
    fireEvent.pointerDown(el, { button: 0, bubbles: true, cancelable: true });
    fireEvent.mouseDown(el, { button: 0, bubbles: true, cancelable: true });
    fireEvent.pointerUp(el, { button: 0, bubbles: true, cancelable: true });
    fireEvent.mouseUp(el, { button: 0, bubbles: true, cancelable: true });
    fireEvent.click(el, { button: 0, bubbles: true, cancelable: true });
  };

  const dispatchFullRightClick = (el: Element, clientX = 120, clientY = 160) => {
    fireEvent.pointerDown(el, { button: 2, clientX, clientY, bubbles: true, cancelable: true });
    fireEvent.mouseDown(el, { button: 2, clientX, clientY, bubbles: true, cancelable: true });
    fireEvent.contextMenu(el, { button: 2, clientX, clientY, bubbles: true, cancelable: true });
    fireEvent.pointerUp(el, { button: 2, clientX, clientY, bubbles: true, cancelable: true });
    fireEvent.mouseUp(el, { button: 2, clientX, clientY, bubbles: true, cancelable: true });
    fireEvent(el, new MouseEvent("auxclick", { button: 2, clientX, clientY, bubbles: true, cancelable: true }));
  };

  const dispatchCtrlClickContextMenu = (el: Element, clientX = 120, clientY = 160) => {
    fireEvent.pointerDown(el, { button: 0, ctrlKey: true, clientX, clientY, bubbles: true, cancelable: true });
    fireEvent.mouseDown(el, { button: 0, ctrlKey: true, clientX, clientY, bubbles: true, cancelable: true });
    fireEvent.contextMenu(el, { button: 0, ctrlKey: true, clientX, clientY, bubbles: true, cancelable: true });
    fireEvent.pointerUp(el, { button: 0, ctrlKey: true, clientX, clientY, bubbles: true, cancelable: true });
    fireEvent.mouseUp(el, { button: 0, ctrlKey: true, clientX, clientY, bubbles: true, cancelable: true });
    fireEvent.click(el, { button: 0, ctrlKey: true, clientX, clientY, bubbles: true, cancelable: true });
  };

  // 1. Full macOS right-click (including trailing pointerup/mouseup/auxclick) keeps menu open & highlights target
  dispatchFullRightClick(alphaRow, 120, 160);
  expect(isTreeContextMenuOpen()).toBe(true);
  expect(alphaRow.classList.contains("is-context-target")).toBe(true);
  expect(alphaRow.getAttribute("data-context-target")).toBe("true");
  expect(betaRow.classList.contains("is-context-target")).toBe(false);

  // Switching directly to another row via full right-click (and Ctrl+Click) keeps menu open & moves highlight
  dispatchFullRightClick(betaRow, 120, 180);
  expect(isTreeContextMenuOpen()).toBe(true);
  expect(alphaRow.classList.contains("is-context-target")).toBe(false);
  expect(betaRow.classList.contains("is-context-target")).toBe(true);

  dispatchCtrlClickContextMenu(alphaRow, 120, 160);
  expect(isTreeContextMenuOpen()).toBe(true);
  expect(alphaRow.classList.contains("is-context-target")).toBe(true);
  expect(betaRow.classList.contains("is-context-target")).toBe(false);

  dispatchFullRightClick(betaRow, 120, 180);
  expect(isTreeContextMenuOpen()).toBe(true);
  expect(alphaRow.classList.contains("is-context-target")).toBe(false);
  expect(betaRow.classList.contains("is-context-target")).toBe(true);

  fireEvent.contextMenu(casesFolderRow, { clientX: 120, clientY: 200 });
  expect(betaRow.classList.contains("is-context-target")).toBe(false);
  expect(casesFolderRow.classList.contains("is-context-target")).toBe(true);

  fireEvent.contextMenu(researchSubdirRow, { clientX: 120, clientY: 220 });
  expect(casesFolderRow.classList.contains("is-context-target")).toBe(false);
  expect(researchSubdirRow.classList.contains("is-context-target")).toBe(true);

  fireEvent.contextMenu(listEl, { clientX: 120, clientY: 260 });
  expect(listEl.querySelectorAll(".is-context-target").length).toBe(0);
  expect(isTreeContextMenuOpen()).toBe(true);

  act(() => {
    closeTreeContextMenu();
  });
  expect(listEl.querySelectorAll(".is-context-target").length).toBe(0);

  // 2. First outside click on another document row closes the menu WITHOUT opening `beta.md`
  fireEvent.contextMenu(alphaRow, { clientX: 120, clientY: 160 });
  expect(alphaRow.classList.contains("is-context-target")).toBe(true);

  dispatchFullClick(betaRow);
  expect(isTreeContextMenuOpen()).toBe(false);
  expect(alphaRow.classList.contains("is-context-target")).toBe(false);
  expect(betaRow.classList.contains("active")).toBe(false);
  expect(calls.some((c) => c.command === "open_markdown_file" && c.payload.rel_path === "sources/beta.md")).toBe(false);

  // Second click now that the menu is closed opens `beta.md` normally
  dispatchFullClick(betaRow);
  expect(betaRow.classList.contains("active")).toBe(true);
  await waitFor(() =>
    expect(calls.some((c) => c.command === "open_markdown_file" && c.payload.rel_path === "sources/beta.md")).toBe(true),
  );

  // 3. First outside click on a tier folder or filter pill closes the menu WITHOUT toggling them
  const initialCollapsed = casesFolderRow.getAttribute("data-folder-collapsed");
  fireEvent.contextMenu(alphaRow, { clientX: 120, clientY: 160 });
  dispatchFullClick(casesFolderRow);
  expect(isTreeContextMenuOpen()).toBe(false);
  expect(casesFolderRow.getAttribute("data-folder-collapsed")).toBe(initialCollapsed);

  fireEvent.contextMenu(alphaRow, { clientX: 120, clientY: 160 });
  dispatchFullClick(casesPill);
  expect(isTreeContextMenuOpen()).toBe(false);
  expect(casesPill.classList.contains("active")).toBe(false);

  // 4. Clicking an item INSIDE `#ks-tree-context-menu` still executes its action and clears highlight
  fireEvent.contextMenu(alphaRow, { clientX: 120, clientY: 160 });
  const ctxExtractBtn = Array.from(
    document.querySelectorAll<HTMLButtonElement>("#ks-tree-context-menu .ks-tree-ctx-item"),
  ).find((btn) => btn.textContent?.includes("AI 提炼"))!;
  expect(ctxExtractBtn).toBeDefined();
  dispatchFullClick(ctxExtractBtn);
  expect(isTreeContextMenuOpen()).toBe(false);
  expect(alphaRow.classList.contains("is-context-target")).toBe(false);
  expect(isSourceExtractConfirmPopoverOpen()).toBe(true);
});

test("context menu mounts a modal backdrop that absorbs left clicks, blocks hover bleed, and retargets right clicks", () => {
  applySnap(makeSampleSnap("sources/alpha.md"));
  wireOutsideClickDismissal();
  render(<SidebarDocsIsland />);

  const listEl = document.getElementById("vault-file-list")!;
  const alphaRow = listEl.querySelector<HTMLElement>('.tree-item[data-rel-path="sources/alpha.md"]')!;
  const betaRow = listEl.querySelector<HTMLElement>('.tree-item[data-rel-path="sources/beta.md"]')!;

  const dispatchFullClick = (el: Element) => {
    fireEvent.pointerDown(el, { button: 0, bubbles: true, cancelable: true });
    fireEvent.mouseDown(el, { button: 0, bubbles: true, cancelable: true });
    fireEvent.pointerUp(el, { button: 0, bubbles: true, cancelable: true });
    fireEvent.mouseUp(el, { button: 0, bubbles: true, cancelable: true });
    fireEvent.click(el, { button: 0, bubbles: true, cancelable: true });
  };

  // 1. Opening context menu mounts `#ks-tree-context-backdrop` inside `#ks-react-portal`
  fireEvent.contextMenu(alphaRow, { clientX: 120, clientY: 160 });
  const backdrop = document.querySelector<HTMLElement>("#ks-react-portal #ks-tree-context-backdrop");
  expect(backdrop).not.toBeNull();
  expect(document.querySelector("#ks-react-portal #ks-tree-context-menu")).not.toBeNull();

  // 2. Left-clicking the backdrop closes both menu and backdrop and clears `.is-context-target`
  dispatchFullClick(backdrop!);
  expect(isTreeContextMenuOpen()).toBe(false);
  expect(document.getElementById("ks-tree-context-backdrop")).toBeNull();
  expect(document.getElementById("ks-tree-context-menu")).toBeNull();
  expect(alphaRow.classList.contains("is-context-target")).toBe(false);

  // 3. Right-clicking the backdrop probes elementFromPoint and switches target if inside `#vault-file-list`
  fireEvent.contextMenu(alphaRow, { clientX: 120, clientY: 160 });
  const openBackdrop = document.getElementById("ks-tree-context-backdrop")!;
  expect(openBackdrop).not.toBeNull();

  const prevElementFromPoint = document.elementFromPoint;
  let currentProbe: Element | null = betaRow;
  document.elementFromPoint = () => currentProbe;
  try {
    fireEvent.pointerDown(openBackdrop, { button: 2, clientX: 120, clientY: 185, bubbles: true, cancelable: true });
    fireEvent.mouseDown(openBackdrop, { button: 2, clientX: 120, clientY: 185, bubbles: true, cancelable: true });
    fireEvent.contextMenu(openBackdrop, { button: 2, clientX: 120, clientY: 185, bubbles: true, cancelable: true });
    fireEvent.pointerUp(openBackdrop, { button: 2, clientX: 120, clientY: 185, bubbles: true, cancelable: true });
    fireEvent.mouseUp(openBackdrop, { button: 2, clientX: 120, clientY: 185, bubbles: true, cancelable: true });
    fireEvent(openBackdrop, new MouseEvent("auxclick", { button: 2, clientX: 120, clientY: 185, bubbles: true, cancelable: true }));

    expect(isTreeContextMenuOpen()).toBe(true);
    expect(alphaRow.classList.contains("is-context-target")).toBe(false);
    expect(betaRow.classList.contains("is-context-target")).toBe(true);
    expect(document.getElementById("ks-tree-context-backdrop")).not.toBeNull();
    expect(document.getElementById("ks-tree-context-backdrop")!.style.pointerEvents).toBe("");

    // 4. Right-clicking backdrop when elementFromPoint is outside `#vault-file-list` closes cleanly
    currentProbe = document.body;
    const retargetedBackdrop = document.getElementById("ks-tree-context-backdrop")!;
    fireEvent.pointerDown(retargetedBackdrop, { button: 2, clientX: 500, clientY: 300, bubbles: true, cancelable: true });
    fireEvent.mouseDown(retargetedBackdrop, { button: 2, clientX: 500, clientY: 300, bubbles: true, cancelable: true });
    fireEvent.contextMenu(retargetedBackdrop, { button: 2, clientX: 500, clientY: 300, bubbles: true, cancelable: true });
    expect(isTreeContextMenuOpen()).toBe(false);
    expect(document.getElementById("ks-tree-context-backdrop")).toBeNull();
    expect(betaRow.classList.contains("is-context-target")).toBe(false);
  } finally {
    document.elementFromPoint = prevElementFromPoint;
  }
});

test("bindSidebarExternalFileDrop ignores empty-path drag events and only highlights real OS file drops", async () => {
  applySnap(makeSampleSnap("sources/alpha.md"));
  document.body.innerHTML = `
    <aside id="ks-sidebar">
      <section class="sidebar-tab-panel sidebar-primary-docs" id="sidebar-panel-docs" data-tab-panel="docs" data-react-island="sidebar-docs"></section>
    </aside>
    <div id="ks-react-portal"></div>
  `;
  render(<SidebarDocsIsland />);

  let dropListener: ((ev: { payload: Record<string, unknown> }) => void) | null = null;
  const existingTauri = (window as unknown as { __TAURI__?: Record<string, unknown> }).__TAURI__ ?? {};
  (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
    ...existingTauri,
    event: {
      listen: async (
        eventName: string,
        cb: (ev: { payload: Record<string, unknown> }) => void,
      ) => {
        if (eventName === "ks://external-file-drop") {
          dropListener = cb;
        }
        return () => {};
      },
    },
  };

  await bindSidebarExternalFileDrop();
  expect(dropListener).not.toBeNull();

  const sidebarEl = document.getElementById("ks-sidebar")!;
  const sourcesRow = document.querySelector<HTMLElement>('.tree-folder-row[data-folder-tier="sources"]')!;
  expect(sourcesRow).not.toBeNull();

  // Empty-path internal drag (e.g. text/HTML5 drag inside WKWebView) must NOT highlight sidebar
  dropListener!({ payload: { phase: "enter", paths: [], x: 40, y: 40 } });
  dropListener!({ payload: { phase: "over", paths: [], x: 45, y: 45 } });
  expect(sidebarEl.getAttribute("data-external-drop")).toBeNull();
  expect(sourcesRow.classList.contains("is-drop-target")).toBe(false);

  // Real Finder file drag (non-empty paths) highlights sidebar and clears on leave
  dropListener!({ payload: { phase: "enter", paths: ["/tmp/external.md"], x: 40, y: 40 } });
  expect(sidebarEl.getAttribute("data-external-drop")).toBe("true");
  dropListener!({ payload: { phase: "over", paths: [], x: 45, y: 45 } });
  expect(sidebarEl.getAttribute("data-external-drop")).toBe("true");
  dropListener!({ payload: { phase: "leave", paths: [], x: 0, y: 0 } });
  expect(sidebarEl.getAttribute("data-external-drop")).toBeNull();

  dropListener!({ payload: { phase: "enter", paths: ["/tmp/external.md"], x: 40, y: 40 } });
  act(() => applySnap({ ...makeSampleSnap("sources/alpha.md"), active_project_root: "/other" }));
  dropListener!({ payload: { phase: "drop", paths: ["/tmp/external.md"], x: 40, y: 40 } });
  expect(calls).toEqual([]);
  expect(sidebarEl.getAttribute("data-external-drop")).toBeNull();
  expect(sourcesRow.classList.contains("is-drop-target")).toBe(false);
});

test("case document context menu includes Focus Only This Doc action", async () => {
  applySnap(makeSampleSnap("sources/alpha.md"));
  document.body.innerHTML = `
    <aside id="ks-sidebar">
      <section class="sidebar-tab-panel sidebar-primary-docs" id="sidebar-panel-docs" data-tab-panel="docs" data-react-island="sidebar-docs"></section>
    </aside>
    <div id="ks-react-portal"></div>
  `;
  render(<SidebarDocsIsland />);

  act(() => {
    openExplorerDocumentContextMenu("cases/01-kickoff.md", "case", 100, 120);
  });
  expect(isTreeContextMenuOpen()).toBe(true);
  const menu = document.getElementById("ks-tree-context-menu")!;
  const labels = Array.from(menu.querySelectorAll(".ks-tree-ctx-label")).map((el) => el.textContent);
  expect(labels).toContain("仅聚焦此卷宗");

  const focusItem = Array.from(menu.querySelectorAll<HTMLButtonElement>(".ks-tree-ctx-item")).find(
    (btn) => btn.textContent?.includes("仅聚焦此卷宗"),
  );
  expect(focusItem).toBeDefined();
  fireEvent.click(focusItem!);
  expect(wb.canvasScope).toBe("project");
  await waitFor(() => {
    expect(wb.SNAP?.active_file_path).toBe("cases/01-kickoff.md");
    expect(wb.canvasScope).toBe("file");
    expect(
      calls.some(
        (c) => c.command === "open_markdown_file" && c.payload.rel_path === "cases/01-kickoff.md",
      ),
    ).toBe(true);
  });
});

test("trash confirms the displayed path in the original project only", async () => {
  const original = { ...makeSampleSnap("sources/alpha.md"), active_project_root: "/demo" };
  applySnap(original);
  render(<SidebarDocsIsland />);
  const ask = (beforeClick?: () => void) => {
    fireEvent.contextMenu(document.querySelector('.tree-item[data-rel-path="sources/alpha.md"]')!);
    const trash = Array.from(document.querySelectorAll("#ks-tree-context-menu .ks-tree-ctx-item"))
      .find((button) => button.textContent?.includes("移到废纸篓"));
    beforeClick?.();
    fireEvent.click(trash!);
  };
  const switchProject = () => applySnap({ ...original, active_project_id: "other", active_project_root: "/other" });
  ask(switchProject);
  expect(wb.actionConfirmModalState.isOpen).toBe(false);
  applySnap(original);
  ask();
  expect(wb.actionConfirmModalState.isOpen).toBe(true);
  switchProject();
  await act(async () => { await confirmActionConfirmModal(); });
  expect(calls.filter((c) => c.command === "trash_vault_entry")).toHaveLength(0);
  applySnap(original);
  ask();
  await act(async () => { await confirmActionConfirmModal(); });
  expect(calls.filter((c) => c.command === "trash_vault_entry")).toEqual([{
    command: "trash_vault_entry",
    payload: {
      _origin: { project_id: "demo", project_root: "/demo", branch_id: "main" },
      project_id: "demo", project_root: "/demo", branch_id: "main", rel_path: "sources/alpha.md",
    },
  }]);
});

test.each(["new_note", "new_folder", "rename"] as const)("inline %s stays bound to its original branch", async (mode) => {
  const snap = makeSampleSnap("sources/alpha.md");
  applySnap(snap);
  if (mode === "rename") startInlineTreeRename("sources/alpha.md", false);
  else startInlineTreeCreate(mode, "research");
  applySnap({ ...snap, active_branch_id: "what-if/test" });
  await commitInlineTreeEdit("newname");
  expect(calls).toEqual([]);
});

test("a stale explorer menu cannot open a rename editor on an identically named file", () => {
  const snap = makeSampleSnap("sources/alpha.md");
  applySnap(snap);
  render(<SidebarDocsIsland />);
  fireEvent.contextMenu(document.querySelector('.tree-item[data-rel-path="sources/alpha.md"]')!);
  const rename = Array.from(document.querySelectorAll("#ks-tree-context-menu .ks-tree-ctx-item"))
    .find((button) => button.textContent?.includes("重命名"));
  act(() => applySnap({ ...snap, active_project_id: "other" }));
  fireEvent.click(rename!);
  expect(wb.treeInlineEdit).toBeNull();
});

test.each(["single", "batch"])("a %s extraction confirmation cannot follow a moved root", (mode) => {
  const snap = makeSampleSnap("sources/alpha.md");
  applySnap(snap);
  render(<SidebarDocsIsland />);
  fireEvent.click(document.querySelector(mode === "single"
    ? '.tree-extract-action-btn[data-extract-source-path="sources/beta.md"]'
    : "#sidebar-batch-extract-btn")!);
  act(() => applySnap({ ...snap, active_project_root: "/other" }));
  fireEvent.click(document.querySelector('[data-extract-popover-action="confirm"]')!);
  expect(singleExtractCalls).toEqual([]);
  expect(batchExtractCalls).toEqual([]);
});

test("IME Enter and WebKit 229 Escape leave inline rename to the input method", async () => {
  applySnap(makeSampleSnap("sources/alpha.md"));
  render(<SidebarDocsIsland />);
  act(() => startInlineTreeRename("sources/alpha.md", false));
  const input = document.querySelector<HTMLInputElement>(".tree-inline-input")!;
  fireEvent.change(input, { target: { value: "夜读会" } });
  expect(fireEvent.keyDown(input, { key: "Enter", isComposing: true })).toBe(true);
  expect(fireEvent.keyDown(input, { key: "Escape", keyCode: 229 })).toBe(true);
  expect(input.isConnected).toBe(true);
  expect(calls).toEqual([]);
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(calls.map(c => c.command)).toContain("move_source_entry"));
});

test.each(["reply", "rejection"])("a rename conflict via %s keeps the stem selected for retry", async failure => {
  applySnap(makeSampleSnap("sources/alpha.md"));
  render(<SidebarDocsIsland />);
  const row = document.querySelector<HTMLElement>('.tree-item[data-rel-path="sources/alpha.md"]')!;
  row.focus();
  fireEvent.keyDown(row, { key: "F2" });
  const input = document.querySelector<HTMLInputElement>(".tree-inline-input")!;
  const message = "Destination `sources/beta.md` already exists";
  moveFailure = failure === "reply" ? message : new Error(message);
  fireEvent.change(input, { target: { value: "beta.md" } });
  expect(document.querySelector(".tree-inline-error")?.textContent).toContain("同名");
  expect(calls).toEqual([]);
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(input.readOnly).toBe(false));
  expect(document.querySelector(".tree-inline-error")?.textContent).toContain("同名");
  expect(calls).toHaveLength(1);
  expect(input.value).toBe("beta.md");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4]);

  moveFailure = undefined;
  fireEvent.change(input, { target: { value: "beta2.md" } });
  expect(document.querySelector(".tree-inline-error")).toBeNull();
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(input.isConnected).toBe(false));
  expect(calls.map(c => c.payload.to_rel)).toEqual(["sources/beta.md", "sources/beta2.md"]);
  expect(wb.treeInlineEdit).toBeNull();
});

test("folder renames select the whole name, reject invalid names locally and allow Escape", async () => {
  applySnap(makeSampleSnap("sources/alpha.md"));
  render(<SidebarDocsIsland />);
  const folder = document.querySelector<HTMLElement>('[data-source-subdir="research"]')!;
  fireEvent.keyDown(folder, { key: "F2" });
  const input = document.querySelector<HTMLInputElement>(".tree-inline-input")!;
  fireEvent.change(input, { target: { value: "bad/folder.name" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(input.readOnly).toBe(false));
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(input.selectionEnd).toBe(input.value.length);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(wb.treeInlineEdit).toBeNull();
  await waitFor(() => expect(document.activeElement?.getAttribute("data-source-subdir")).toBe("research"));
  expect(calls).toEqual([]);
});

test("a delayed rename response cannot close a newer editor", async () => {
  applySnap(makeSampleSnap("sources/alpha.md"));
  startInlineTreeRename("sources/alpha.md", false);
  const first = commitInlineTreeEdit("alpha2.md");
  startInlineTreeRename("sources/beta.md", false);
  await first;
  expect(wb.treeInlineEdit?.targetRelPath).toBe("sources/beta.md");
});

test("filter arrows move selection, wrap, and leave one keyboard entry in each list", () => {
  const snap = makeSampleSnap("sources/alpha.md");
  snap.scene.nodes.push({ ...snap.scene.nodes[0], node_id: "#n-2", status: "stale", line_number: 7, event_time: "2026-04-06" });
  applySnap(snap);
  render(<SidebarDocsIsland />);
  const tab = (tier: string) => document.querySelector<HTMLButtonElement>(`[data-folder-filter="${tier}"]`)!;
  const list = document.getElementById("vault-file-list")!;
  const entry = () => list.querySelectorAll<HTMLElement>('[data-nav-row][tabindex="0"]');
  tab("all").focus();
  fireEvent.keyDown(tab("all"), { key: "ArrowRight", isComposing: true });
  expect(document.activeElement).toBe(tab("all"));
  fireEvent.keyDown(tab("all"), { key: "ArrowRight" });
  expect(tab("sources").getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(tab("sources"));
  expect(tab("all").tabIndex).toBe(-1);
  fireEvent.keyDown(tab("sources"), { key: "End" });
  expect(document.activeElement).toBe(tab("principles"));
  fireEvent.keyDown(tab("principles"), { key: "ArrowRight" });
  expect(document.activeElement).toBe(tab("all"));
  expect(entry()).toHaveLength(1);
  const first = entry()[0];
  expect(first.dataset.relPath).toBe("sources/alpha.md");
  first.focus();
  const quick = first.querySelector<HTMLButtonElement>("[data-tree-quick]")!;
  expect(quick.tabIndex).toBe(0);
  fireEvent.keyDown(first, { key: "ArrowDown" });
  expect(quick.tabIndex).toBe(-1);
  expect(entry()).toHaveLength(1);
  expect(entry()[0].dataset.relPath).toBe("sources/beta.md");
  expect(document.activeElement).toBe(entry()[0]);
  fireEvent.keyDown(entry()[0], { key: "ArrowUp" });
  expect(document.activeElement).toBe(first);
  expect(calls).toEqual([]);
  fireEvent.keyDown(first, { key: "Enter" });
  expect(calls[0]).toMatchObject({ command: "open_markdown_file", payload: { rel_path: "sources/alpha.md" } });

  fireEvent.click(document.getElementById("sidebar-chronicle-toggle-btn")!);
  const nodes = list.querySelectorAll<HTMLElement>(".chronicle-node-item");
  expect(nodes).toHaveLength(2);
  expect(list.querySelector(".status-stale .chronicle-status")?.textContent).toBe("待复核");
  expect(list.querySelector(".status-active .ks-sr-only")?.textContent).toBe("有效");
  expect(entry()).toHaveLength(1);
  nodes[0].focus();
  fireEvent.keyDown(nodes[0], { key: "ArrowDown" });
  expect(document.activeElement).toBe(nodes[1]);
  expect(entry()[0]).toBe(nodes[1]);
  expect(calls).toHaveLength(1);
});

test("Left and Right expand folders and visit children and parents without opening a note", () => {
  applySnap(makeSampleSnap("sources/alpha.md"));
  render(<SidebarDocsIsland />);
  const folder = document.querySelector<HTMLElement>('[data-source-subdir="research"]')!;
  const arrow = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
  folder.focus();
  arrow("ArrowRight");
  expect(folder.getAttribute("aria-expanded")).toBe("true");
  arrow("ArrowRight");
  expect(document.activeElement?.getAttribute("data-rel-path")).toBe("sources/research/deep.md");
  arrow("ArrowLeft");
  expect(document.activeElement).toBe(folder);
  arrow("ArrowLeft");
  expect(folder.getAttribute("aria-expanded")).toBe("false");
  arrow("ArrowLeft");
  expect(document.activeElement?.getAttribute("data-folder-tier")).toBe("sources");
  expect(calls).toEqual([]);
});
