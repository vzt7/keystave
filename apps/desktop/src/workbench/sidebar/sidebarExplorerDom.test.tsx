import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { SidebarDocsIsland } from "../ui/SidebarDocsIsland.tsx";
import {
  closeTreeContextMenu,
  isTreeContextMenuOpen,
  startInlineTreeCreate,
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

let calls: RecordedIpc[] = [];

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
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");
  resetSidebarStoreForTest();
  wb.activeSidebarFolderFilter = "all";
  wb.activeSidebarDocsViewMode = "files";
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
  resetSidebarStoreForTest();
});

test("SidebarDocsIsland preserves keyed row DOM nodes across optimistic active click, snapshot update, and folder toggle", async () => {
  applySnap(makeSampleSnap("sources/alpha.md"));
  render(<SidebarDocsIsland />);

  const listEl = document.getElementById("vault-file-list")!;
  expect(document.getElementById("sidebar-doc-count-pill")?.textContent).toBe("4");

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

  // 2. Right-clicking a source document portals `#ks-tree-context-menu` into `#ks-react-portal`
  const alphaRow = listEl.querySelector<HTMLElement>(
    '.tree-item[data-rel-path="sources/alpha.md"]',
  )!;
  fireEvent.contextMenu(alphaRow, { clientX: 120, clientY: 160 });
  expect(isTreeContextMenuOpen()).toBe(true);
  const menuEl = document.querySelector("#ks-react-portal #ks-tree-context-menu");
  expect(menuEl).not.toBeNull();
  expect(menuEl?.getAttribute("data-open")).toBe("true");
  expect(menuEl?.querySelectorAll(".ks-tree-ctx-item").length).toBeGreaterThanOrEqual(4);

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
