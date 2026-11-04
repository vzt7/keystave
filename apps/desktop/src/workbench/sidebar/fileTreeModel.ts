// Pure model for the left sidebar Local Directory Filter Pills & Flat File List (`cases/`, `principles/`, `sources/`).
import type { VaultFileEntry } from "../core/types.ts";

export type SidebarFolderTier = "cases" | "principles" | "sources";
export type SidebarFolderFilter = "all" | SidebarFolderTier;

export const SIDEBAR_FOLDER_TIERS: readonly SidebarFolderTier[] = [
  "cases",
  "principles",
  "sources",
];

export interface SidebarFileTreeItemView {
  entry: VaultFileEntry;
  folderTier: SidebarFolderTier;
  basename: string;
  relPath: string;
  scopedPath: string;
}

export interface SidebarFileTreeGroupView {
  folderTier: SidebarFolderTier;
  folderDirName: "cases/" | "principles/" | "sources/";
  tierCssClass: "case-tier" | "principle-tier" | "source-tier";
  labelI18nKey: "sidebar.groupCases" | "sidebar.groupPrinciples" | "sidebar.groupSources";
  isCollapsed: boolean;
  items: SidebarFileTreeItemView[];
}

export function isSidebarFolderTier(value: unknown): value is SidebarFolderTier {
  return value === "cases" || value === "principles" || value === "sources";
}

export function isSidebarFolderFilter(value: unknown): value is SidebarFolderFilter {
  return value === "all" || isSidebarFolderTier(value);
}

export function stepSidebarFolderFilter(
  current: SidebarFolderFilter,
  clicked: SidebarFolderFilter,
): SidebarFolderFilter {
  if (clicked === "all") return "all";
  return current === clicked ? "all" : clicked;
}

export function extractVaultFileBasename(relPath: string): string {
  const normalized = String(relPath || "")
    .replace(/\\/g, "/")
    .trim();
  const slashIdx = normalized.lastIndexOf("/");
  return slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;
}

export function resolveVaultFileFolderTier(
  kind: string,
  relPath?: string,
): SidebarFolderTier {
  if (kind === "principle" || (relPath && relPath.startsWith("principles/"))) {
    return "principles";
  }
  if (kind === "source" || (relPath && relPath.startsWith("sources/"))) {
    return "sources";
  }
  return "cases";
}

export function toggleSidebarFolderCollapsed(
  collapsed: ReadonlySet<SidebarFolderTier>,
  tier: SidebarFolderTier,
): Set<SidebarFolderTier> {
  const next = new Set<SidebarFolderTier>(collapsed);
  if (next.has(tier)) {
    next.delete(tier);
  } else {
    next.add(tier);
  }
  return next;
}

export function buildSidebarFileTreeGroups(
  vaultFiles: readonly VaultFileEntry[],
  activeProjectId: string,
  collapsedFolders: ReadonlySet<SidebarFolderTier>,
): SidebarFileTreeGroupView[] {
  const projId = activeProjectId || "proj-2025-venture";
  const toItemView = (entry: VaultFileEntry): SidebarFileTreeItemView => ({
    entry,
    folderTier: resolveVaultFileFolderTier(entry.kind, entry.rel_path),
    basename: extractVaultFileBasename(entry.rel_path),
    relPath: entry.rel_path,
    scopedPath: `${projId}/${entry.rel_path}`,
  });

  const caseItems = vaultFiles.filter((f) => f.kind === "case").map(toItemView);
  const principleItems = vaultFiles.filter((f) => f.kind === "principle").map(toItemView);
  const sourceItems = vaultFiles.filter((f) => f.kind === "source").map(toItemView);

  const groups: SidebarFileTreeGroupView[] = [];
  if (caseItems.length > 0) {
    groups.push({
      folderTier: "cases",
      folderDirName: "cases/",
      tierCssClass: "case-tier",
      labelI18nKey: "sidebar.groupCases",
      isCollapsed: collapsedFolders.has("cases"),
      items: caseItems,
    });
  }
  if (principleItems.length > 0) {
    groups.push({
      folderTier: "principles",
      folderDirName: "principles/",
      tierCssClass: "principle-tier",
      labelI18nKey: "sidebar.groupPrinciples",
      isCollapsed: collapsedFolders.has("principles"),
      items: principleItems,
    });
  }
  if (sourceItems.length > 0) {
    groups.push({
      folderTier: "sources",
      folderDirName: "sources/",
      tierCssClass: "source-tier",
      labelI18nKey: "sidebar.groupSources",
      isCollapsed: collapsedFolders.has("sources"),
      items: sourceItems,
    });
  }
  return groups;
}

export function filterSidebarVaultFiles(
  vaultFiles: readonly VaultFileEntry[],
  activeProjectId: string,
  filter: SidebarFolderFilter,
): SidebarFileTreeItemView[] {
  const projId = activeProjectId || "proj-2025-venture";
  const toItemView = (entry: VaultFileEntry): SidebarFileTreeItemView => ({
    entry,
    folderTier: resolveVaultFileFolderTier(entry.kind, entry.rel_path),
    basename: extractVaultFileBasename(entry.rel_path),
    relPath: entry.rel_path,
    scopedPath: `${projId}/${entry.rel_path}`,
  });

  const ordered = [
    ...vaultFiles.filter((f) => f.kind === "case").map(toItemView),
    ...vaultFiles.filter((f) => f.kind === "principle").map(toItemView),
    ...vaultFiles.filter((f) => f.kind === "source").map(toItemView),
  ];

  if (filter === "all") {
    return ordered;
  }
  return ordered.filter((item) => item.folderTier === filter);
}
