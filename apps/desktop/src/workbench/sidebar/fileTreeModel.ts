// Pure model for the left sidebar Local Directory Filter Pills, Flat File List (`cases/`, `principles/`, `sources/`),
// Section-Heading Date Inheritance, and the Chronicle Stream (`目录 ⇄ 时间流`).
import type { NodeSpatialLayout, VaultFileEntry } from "../core/types.ts";

export type SidebarFolderTier = "cases" | "principles" | "sources";
export type SidebarFolderFilter = "all" | SidebarFolderTier;
export type SidebarDocsViewMode = "files" | "chronicle";

export const SIDEBAR_FOLDER_TIERS: readonly SidebarFolderTier[] = [
  "cases",
  "principles",
  "sources",
];

export function isSidebarDocsViewMode(value: unknown): value is SidebarDocsViewMode {
  return value === "files" || value === "chronicle";
}

export function toggleSidebarChronicleViewMode(
  current: SidebarDocsViewMode,
): SidebarDocsViewMode {
  return current === "chronicle" ? "files" : "chronicle";
}

/**
 * Extracts a normalized ISO date (`YYYY-MM-DD` or `YYYY-MM`) from a Markdown `##` section heading
 * when a node under that heading omits an explicit inline `@date` token.
 * Mirrors `keystave_core::extract_date_from_section_heading`.
 */
export function extractDateFromSectionHeading(
  sectionHeading?: string | null,
): string | null {
  const trimmed = String(sectionHeading ?? "")
    .trim()
    .replace(/^#+/, "")
    .trim();
  if (trimmed.length < 6) return null;

  const cjkMatch =
    /(?:^|[^\d])((?:19|20|21)\d{2})年(\d{1,2})月(?:(\d{1,2})[日号])?/.exec(trimmed);
  if (cjkMatch) {
    const year = Number(cjkMatch[1]);
    const month = Number(cjkMatch[2]);
    if (month >= 1 && month <= 12) {
      if (cjkMatch[3] !== undefined) {
        const day = Number(cjkMatch[3]);
        if (day >= 1 && day <= 31) {
          return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        }
      }
      return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
    }
  }

  const isoMatch =
    /(?:^|[^\d])((?:19|20|21)\d{2})([-/.])(\d{1,2})(?:\2(\d{1,2})(?!\d)|(?![0-9A-Za-z]))/.exec(
      trimmed,
    );
  if (!isoMatch) return null;
  const year = Number(isoMatch[1]);
  const month = Number(isoMatch[3]);
  if (month < 1 || month > 12) return null;
  if (isoMatch[4] !== undefined) {
    const day = Number(isoMatch[4]);
    if (day >= 1 && day <= 31) {
      return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

/**
 * Resolves a node's effective event date:
 * 1) Explicit inline `@date` (`eventTime`)
 * 2) Inherited date from enclosing `## YYYY-MM[-DD]` `sectionHeading`
 * 3) `null` (`Undated` — never fabricates a fake epoch date).
 */
export function resolveEffectiveNodeEventTime(
  eventTime?: string | null,
  sectionHeading?: string | null,
): string | null {
  const cleanExplicit = String(eventTime ?? "")
    .trim()
    .replace(/^@/, "")
    .trim();
  if (cleanExplicit && cleanExplicit !== "1970-01-01" && !cleanExplicit.startsWith("1970-01-01T")) {
    return cleanExplicit;
  }
  return extractDateFromSectionHeading(sectionHeading);
}

/**
 * Scans raw Markdown text for `## <heading>` sections and `- [<type>] #<id>` node declarations,
 * returning a map from normalized `cleanNodeId` to its enclosing section heading.
 */
export function extractSectionHeadingByNodeIdFromMarkdown(
  rawMarkdown?: string | null,
): Map<string, string> {
  const map = new Map<string, string>();
  if (!rawMarkdown) return map;
  let currentHeading = "";
  for (const rawLine of rawMarkdown.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (line.startsWith("## ")) {
      currentHeading = line.slice(3).trim();
      continue;
    }
    if (currentHeading && line.startsWith("- [")) {
      const m = /^-\s*\[[^\]]+\]\s*#([^\s]+)/.exec(line);
      if (m?.[1]) {
        map.set(m[1].trim().replace(/^#/, ""), currentHeading);
      }
    }
  }
  return map;
}

export interface SidebarChronicleItemView {
  nodeId: string;
  cleanId: string;
  nodeType: string;
  status: string;
  branchId: string;
  eventTime: string | null;
  content: string;
  caseId: string;
  docTitle: string;
  docRelPath: string;
  docBasename: string;
  lineNumber: number;
}

export interface SidebarChronicleDateGroup {
  dateKey: string;
  isUndated: boolean;
  items: SidebarChronicleItemView[];
}

export function buildSidebarChronicleGroups(
  sceneNodes: readonly NodeSpatialLayout[],
  vaultFiles: readonly VaultFileEntry[],
  activeBranchId = "main",
  sectionHeadingByNodeId?: ReadonlyMap<string, string>,
): SidebarChronicleDateGroup[] {
  const fileByCaseId = new Map<string, VaultFileEntry>();
  for (const f of vaultFiles) {
    fileByCaseId.set(f.id, f);
  }

  const seenCleanIds = new Set<string>();
  const targetBranch = activeBranchId || "main";
  const candidateNodes: NodeSpatialLayout[] = [];

  // Prefer active what-if overrides first if inspecting a counterfactual branch, then mainline nodes
  if (targetBranch !== "main") {
    for (const n of sceneNodes) {
      if (n.branch_id === targetBranch) {
        const cid = n.node_id.replace(/^#/, "");
        seenCleanIds.add(cid);
        candidateNodes.push(n);
      }
    }
  }
  for (const n of sceneNodes) {
    if (!n.branch_id || n.branch_id === "main") {
      const cid = n.node_id.replace(/^#/, "");
      if (!seenCleanIds.has(cid)) {
        seenCleanIds.add(cid);
        candidateNodes.push(n);
      }
    }
  }

  const datedBuckets = new Map<string, SidebarChronicleItemView[]>();
  const undatedItems: SidebarChronicleItemView[] = [];

  for (const n of candidateNodes) {
    if (n.layer === 5 && n.node_type === "principle") {
      continue;
    }
    const cleanId = n.node_id.replace(/^#/, "");
    const vf = fileByCaseId.get(n.case_id);
    const docRelPath = vf?.rel_path ?? `cases/${n.case_id}.md`;
    const docTitle = vf?.title ?? n.case_id;
    const docBasename = extractVaultFileBasename(docRelPath);
    const secHeading = sectionHeadingByNodeId?.get(cleanId) ?? null;
    const effectiveDate = resolveEffectiveNodeEventTime(n.event_time, secHeading);

    const itemView: SidebarChronicleItemView = {
      nodeId: n.node_id.startsWith("#") ? n.node_id : `#${cleanId}`,
      cleanId,
      nodeType: n.node_type,
      status: n.status,
      branchId: n.branch_id || "main",
      eventTime: effectiveDate,
      content: n.content,
      caseId: n.case_id,
      docTitle,
      docRelPath,
      docBasename,
      lineNumber: n.line_number || 1,
    };

    if (effectiveDate) {
      const list = datedBuckets.get(effectiveDate) ?? [];
      list.push(itemView);
      datedBuckets.set(effectiveDate, list);
    } else {
      undatedItems.push(itemView);
    }
  }

  const sortItems = (list: SidebarChronicleItemView[]) => {
    list.sort((a, b) => {
      if (a.docRelPath !== b.docRelPath) return a.docRelPath.localeCompare(b.docRelPath);
      if (a.lineNumber !== b.lineNumber) return a.lineNumber - b.lineNumber;
      return a.cleanId.localeCompare(b.cleanId);
    });
  };

  // Reverse chronological order: most recent date groups appear first, undated group last
  const sortedDateKeys = Array.from(datedBuckets.keys()).sort((a, b) => b.localeCompare(a));
  const groups: SidebarChronicleDateGroup[] = [];
  for (const dateKey of sortedDateKeys) {
    const items = datedBuckets.get(dateKey)!;
    sortItems(items);
    groups.push({
      dateKey,
      isUndated: false,
      items,
    });
  }

  if (undatedItems.length > 0) {
    sortItems(undatedItems);
    groups.push({
      dateKey: "undated",
      isUndated: true,
      items: undatedItems,
    });
  }

  return groups;
}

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

export type SourceExtractionState = "unextracted" | "extracted" | "updated_pending";

export interface SourceExtractionStatusInfo {
  state: SourceExtractionState;
  citedCount: number;
  citedCaseIds: string[];
  badgeClass: "is-source-unextracted" | "is-source-ref" | "is-source-updated";
  badgeText: { zh: string; en: string };
  tooltipText: { zh: string; en: string };
  bannerText: { zh: string; en: string };
}

export function evaluateSourceExtractionStatus(
  sourceRelPath: string,
  sourceId: string,
  sceneNodes: readonly {
    branch_id?: string;
    case_id: string;
    sources?: readonly string[] | null;
  }[],
  recentMutations?: readonly {
    id?: number;
    mutation_id?: string;
    action?: string;
    file_path: string;
    created_at?: string;
    undone?: boolean;
  }[] | null,
): SourceExtractionStatusInfo {
  const citingNodes = sceneNodes.filter(
    (n) =>
      (!n.branch_id || n.branch_id === "main") &&
      (n.sources ?? []).some((s) => s.includes(sourceRelPath) || (sourceId && s.includes(sourceId))),
  );
  const citedCount = citingNodes.length;
  const citedCaseIds = Array.from(new Set(citingNodes.map((n) => n.case_id)));

  if (citedCount === 0) {
    return {
      state: "unextracted",
      citedCount: 0,
      citedCaseIds: [],
      badgeClass: "is-source-unextracted",
      badgeText: { zh: "待提炼", en: "Unextracted" },
      tooltipText: {
        zh: "自由随写与参考资料 · 尚未提炼为画布节点（打开后可选中段落提炼）",
        en: "Free-form Source Note · Not yet extracted into canvas nodes",
      },
      bannerText: {
        zh: "尚未提炼为节点 · 可选中段落或点击右侧按钮提炼至目标文档",
        en: "Not extracted yet · Select text or click Extract to create a node",
      },
    };
  }

  const citedCasePaths = new Set(citedCaseIds.map((cid) => `cases/${cid}.md`));
  const mutList = recentMutations ?? [];
  let latestSourceMutScore = 0;
  let latestCitingCaseMutScore = 0;
  for (let i = 0; i < mutList.length; i++) {
    const mut = mutList[i]!;
    if (mut.undone) continue;
    const score = typeof mut.id === "number" ? mut.id : mutList.length - i;
    if (mut.file_path === sourceRelPath && score > latestSourceMutScore) {
      latestSourceMutScore = score;
    }
    if (citedCasePaths.has(mut.file_path) && score > latestCitingCaseMutScore) {
      latestCitingCaseMutScore = score;
    }
  }

  if (latestSourceMutScore > 0 && latestSourceMutScore > latestCitingCaseMutScore) {
    return {
      state: "updated_pending",
      citedCount,
      citedCaseIds,
      badgeClass: "is-source-updated",
      badgeText: { zh: `有更新 · @${citedCount}`, en: `Updated · @${citedCount}` },
      tooltipText: {
        zh: `随写已更新（待同步提炼）· 已被关联文档引用 ${citedCount} 处`,
        en: `Source note updated since last extraction · Cited by ${citedCount} nodes`,
      },
      bannerText: {
        zh: `随写内容已更新 · 建议继续提炼或同步至关联文档（已引用 ${citedCount} 处）`,
        en: `Updated since last extraction · Re-extract to sync (${citedCount} citations)`,
      },
    };
  }

  return {
    state: "extracted",
    citedCount,
    citedCaseIds,
    badgeClass: "is-source-ref",
    badgeText: { zh: `已提炼 · ${citedCount}`, en: `@${citedCount}` },
    tooltipText: {
      zh: `已提炼为画布节点 · 被文档引用 ${citedCount} 处（不在画布直接展开）`,
      en: `Free-form Source Note · Cited by ${citedCount} nodes`,
    },
    bannerText: {
      zh: `已提炼 ${citedCount} 处节点 · 自由随写（不在画布中直接展开）`,
      en: `Extracted into ${citedCount} nodes · Free-form writing (excluded from canvas)`,
    },
  };
}
