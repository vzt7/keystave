import { afterEach, beforeEach, expect, test } from "vitest";
import { wb } from "../core/state.ts";
import {
  bindRenderedSidebarExplorerRows,
  reconcileVaultFileListDom,
  renderSidebarExplorerHtml,
  syncActiveTreeItemInDom,
} from "./sidebarExplorer.ts";

const prevSnap = wb.SNAP;
const prevFilter = wb.activeSidebarFolderFilter;
const prevCollapsed = wb.collapsedSidebarFolders;
const prevExpanded = wb.expandedSourceSubdirs;

function installSampleSnap(activeFilePath: string) {
  wb.SNAP = {
    has_active_project: true,
    active_project_id: "demo",
    active_file_path: activeFilePath,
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
    scene: { nodes: [], edges: [] },
    overview: { recent_mutations: [] },
  } as unknown as typeof wb.SNAP;
}

beforeEach(() => {
  document.body.innerHTML = `<ul id="vault-file-list"></ul>`;
  wb.activeSidebarFolderFilter = "all";
  wb.collapsedSidebarFolders = new Set();
  wb.expandedSourceSubdirs = new Set();
});

afterEach(() => {
  wb.SNAP = prevSnap;
  wb.activeSidebarFolderFilter = prevFilter;
  wb.collapsedSidebarFolders = prevCollapsed;
  wb.expandedSourceSubdirs = prevExpanded;
});

test("reconcileVaultFileListDom preserves existing row DOM nodes across active item clicks and folder toggles", () => {
  const listEl = document.getElementById("vault-file-list")!;
  installSampleSnap("sources/alpha.md");

  reconcileVaultFileListDom(listEl, renderSidebarExplorerHtml());
  bindRenderedSidebarExplorerRows(listEl);

  const alphaBefore = listEl.querySelector<HTMLElement>('.tree-item[data-rel-path="sources/alpha.md"]');
  const betaBefore = listEl.querySelector<HTMLElement>('.tree-item[data-rel-path="sources/beta.md"]');
  const researchFolderBefore = listEl.querySelector<HTMLElement>(
    '.tree-subfolder-row[data-source-subdir="research"]',
  );
  const researchChevronBefore = researchFolderBefore?.querySelector(".tree-folder-chevron");

  expect(alphaBefore?.classList.contains("active")).toBe(true);
  expect(betaBefore?.classList.contains("active")).toBe(false);
  expect(researchFolderBefore?.getAttribute("data-folder-collapsed")).toBe("true");

  // Optimistic click on beta.md toggles `.active` in-place immediately
  syncActiveTreeItemInDom(listEl, "sources/beta.md");
  expect(alphaBefore?.classList.contains("active")).toBe(false);
  expect(betaBefore?.classList.contains("active")).toBe(true);

  // When IPC returns the new snapshot, reconciling keeps the exact same DOM elements (no hover/bg flash)
  installSampleSnap("sources/beta.md");
  reconcileVaultFileListDom(listEl, renderSidebarExplorerHtml());
  bindRenderedSidebarExplorerRows(listEl);

  const alphaAfter = listEl.querySelector<HTMLElement>('.tree-item[data-rel-path="sources/alpha.md"]');
  const betaAfter = listEl.querySelector<HTMLElement>('.tree-item[data-rel-path="sources/beta.md"]');
  expect(alphaAfter).toBe(alphaBefore);
  expect(betaAfter).toBe(betaBefore);
  expect(betaAfter?.classList.contains("active")).toBe(true);

  // Expanding `research/` inserts child row while preserving folder element & chevron node for CSS rotation
  wb.expandedSourceSubdirs = new Set(["research"]);
  reconcileVaultFileListDom(listEl, renderSidebarExplorerHtml());
  bindRenderedSidebarExplorerRows(listEl);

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
