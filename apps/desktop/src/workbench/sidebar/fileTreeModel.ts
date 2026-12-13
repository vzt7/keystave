// Pure model for the left sidebar Local Directory Filter Pills, Flat File List (`cases/`, `principles/`, `sources/`),
// Section-Heading Date Inheritance, and the Chronicle Stream (`目录 ⇄ 时间流`).
import type { NodeSpatialLayout, VaultFileEntry } from "../core/types.ts";

export type SidebarFolderTier = "cases" | "principles" | "sources";
export type SidebarFolderFilter = "all" | SidebarFolderTier;
export type SidebarDocsViewMode = "files" | "chronicle";

export const EXPLORER_ROW_BASE_PAD_PX = 7;
export const EXPLORER_CHEVRON_WIDTH_PX = 12;
export const EXPLORER_FOLDER_CHEVRON_GAP_PX = 4;
export const EXPLORER_INDENT_STEP_PX =
  EXPLORER_CHEVRON_WIDTH_PX + EXPLORER_FOLDER_CHEVRON_GAP_PX;

/**
 * Computes `padding-left` (px) for an Explorer tree row at `depth` so every child row's icon
 * (or child subfolder's chevron) aligns vertically with its parent directory's folder icon.
 */
export function computeExplorerRowIndentPx(depth: number): number {
  const safeDepth = Number.isFinite(depth) ? Math.max(0, Math.floor(depth)) : 0;
  return EXPLORER_ROW_BASE_PAD_PX + safeDepth * EXPLORER_INDENT_STEP_PX;
}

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
  nodeKind: string;
  nodeClass: string;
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
    if (n.tier === "principle") {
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
      nodeKind: n.kind,
      nodeClass: n.class,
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

export const DEFAULT_COLLAPSED_SIDEBAR_FOLDERS: readonly SidebarFolderTier[] = [
  "cases",
  "principles",
];

export function createDefaultCollapsedSidebarFolders(): Set<SidebarFolderTier> {
  return new Set<SidebarFolderTier>(DEFAULT_COLLAPSED_SIDEBAR_FOLDERS);
}

export interface TierFolderContextMenuItemSpec {
  id: "new_note" | "new_folder" | "reveal_in_finder";
  i18nKey: "tree.ctxNewNote" | "tree.ctxNewFolder" | "tree.ctxRevealInFinder";
  disabled: boolean;
}

export function buildTierFolderContextMenuItems(
  tier: SidebarFolderTier,
): TierFolderContextMenuItemSpec[] {
  if (tier === "sources") {
    return [
      {
        id: "new_note",
        i18nKey: "tree.ctxNewNote",
        disabled: false,
      },
      {
        id: "new_folder",
        i18nKey: "tree.ctxNewFolder",
        disabled: false,
      },
      {
        id: "reveal_in_finder",
        i18nKey: "tree.ctxRevealInFinder",
        disabled: false,
      },
    ];
  }
  return [
    {
      id: "reveal_in_finder",
      i18nKey: "tree.ctxRevealInFinder",
      disabled: false,
    },
  ];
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
  const projId = activeProjectId || "";
  const toItemView = (entry: VaultFileEntry): SidebarFileTreeItemView => ({
    entry,
    folderTier: resolveVaultFileFolderTier(entry.kind, entry.rel_path),
    basename: extractVaultFileBasename(entry.rel_path),
    relPath: entry.rel_path,
    scopedPath: projId ? `${projId}/${entry.rel_path}` : entry.rel_path,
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
  const projId = activeProjectId || "";
  const toItemView = (entry: VaultFileEntry): SidebarFileTreeItemView => ({
    entry,
    folderTier: resolveVaultFileFolderTier(entry.kind, entry.rel_path),
    basename: extractVaultFileBasename(entry.rel_path),
    relPath: entry.rel_path,
    scopedPath: projId ? `${projId}/${entry.rel_path}` : entry.rel_path,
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

// ── Nested `sources/` Directory Tree Model (Explorer) ──

export interface SourceFolderNode {
  kind: "folder";
  name: string;
  /** Subdirectory path relative to `sources/`, e.g. `"research/interviews"` (never leading/trailing `/`). */
  subDir: string;
  /** Logical vault path, e.g. `"sources/research/interviews"`. */
  relDir: string;
  depth: number;
  expanded: boolean;
  children: SourceTreeNode[];
  /** Total descendant source file count across nested subfolders. */
  fileCount: number;
}

export interface SourceFileNode {
  kind: "file";
  name: string;
  entry: VaultFileEntry;
  relPath: string;
  parentSubDir: string;
  depth: number;
}

export type SourceTreeNode = SourceFolderNode | SourceFileNode;

const NATURAL_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

/**
 * Normalizes any `sources/...` or relative directory string into a clean `subDir` under `sources/`
 * (`""` represents the `sources` root itself).
 */
export function normalizeSourceSubdir(rawDir?: string | null): string {
  const cleaned = String(rawDir ?? "")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^\/+|\/+$/g, "");
  if (!cleaned || cleaned === "sources") return "";
  const stripped = cleaned.startsWith("sources/") ? cleaned.slice("sources/".length) : cleaned;
  return stripped
    .split("/")
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && seg !== "." && seg !== "..")
    .join("/");
}

export function toSourceRelDir(subDir?: string | null): string {
  const norm = normalizeSourceSubdir(subDir);
  return norm ? `sources/${norm}` : "sources";
}

/**
 * Builds the canonical `{ from_rel, to_rel }` payload for `move_source_entry`
 * from an existing logical source path, destination subdir (under `sources/`), and optional rename.
 */
export function buildMoveSourceEntryPayload(
  fromRelPath: string,
  toDir: string,
  newName?: string,
): { from_rel: string; to_rel: string } {
  const cleanFrom = String(fromRelPath || "")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^\/+|\/+$/g, "");
  const fromRel = cleanFrom.startsWith("sources/") ? cleanFrom : `sources/${cleanFrom}`;
  const trimmedNewName = newName?.replace(/\\/g, "/").trim().replace(/^\/+|\/+$/g, "");
  const leaf = trimmedNewName || extractVaultFileBasename(fromRel);
  const subDir = normalizeSourceSubdir(toDir);
  return {
    from_rel: fromRel,
    to_rel: subDir ? `sources/${subDir}/${leaf}` : `sources/${leaf}`,
  };
}

export function parentSourceSubdir(relPathOrDir: string): string {
  const norm = normalizeSourceSubdir(relPathOrDir);
  if (!norm) return "";
  const slashIdx = norm.lastIndexOf("/");
  return slashIdx >= 0 ? norm.slice(0, slashIdx) : "";
}

/**
 * Returns all ancestor `subDir` keys (outermost first) for a `sources/...` file path so opening or
 * creating a deeply nested note automatically expands every enclosing folder.
 */
export function collectAncestorSourceDirs(relPath: string): string[] {
  const norm = String(relPath ?? "")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^\/+|\/+$/g, "");
  if (!norm.startsWith("sources/")) return [];
  const afterSources = norm.slice("sources/".length);
  const segments = afterSources.split("/").filter(Boolean);
  if (segments.length <= 1) return [];
  const ancestors: string[] = [];
  for (let i = 0; i < segments.length - 1; i++) {
    ancestors.push(segments.slice(0, i + 1).join("/"));
  }
  return ancestors;
}

/**
 * Rewrites expanded `sources/` subdirectory keys when a folder is renamed or moved.
 */
export function remapExpandedSourceSubdirsOnMove(
  expanded: ReadonlySet<string>,
  oldSubDirRaw: string,
  newSubDirRaw: string,
): Set<string> {
  const oldSub = normalizeSourceSubdir(oldSubDirRaw);
  const newSub = normalizeSourceSubdir(newSubDirRaw);
  if (!oldSub || oldSub === newSub) {
    return new Set(expanded);
  }
  const next = new Set<string>();
  const prefix = `${oldSub}/`;
  for (const entry of expanded) {
    if (entry === oldSub) {
      if (newSub) next.add(newSub);
    } else if (entry.startsWith(prefix)) {
      const suffix = entry.slice(oldSub.length);
      next.add(newSub ? `${newSub}${suffix}` : suffix.replace(/^\/+/, ""));
    } else {
      next.add(entry);
    }
  }
  return next;
}

interface MutableFolderBuilder {
  name: string;
  subDir: string;
  folders: Map<string, MutableFolderBuilder>;
  files: VaultFileEntry[];
}

/**
 * Builds a deterministic nested `sources` folder/file tree from `sourceFiles` + `sourceDirs`.
 * Folders sort before files at every depth; empty folders from `sourceDirs` are preserved.
 * Nested subfolders default to collapsed (`expandedSubdirs` whitelist).
 */
export function buildNestedSourceTree(
  sourceFiles: readonly VaultFileEntry[],
  sourceDirs: readonly string[] = [],
  expandedSubdirs: ReadonlySet<string> = new Set(),
): SourceTreeNode[] {
  const root: MutableFolderBuilder = {
    name: "sources",
    subDir: "",
    folders: new Map(),
    files: [],
  };

  const ensureFolderChain = (subDir: string): MutableFolderBuilder => {
    const norm = normalizeSourceSubdir(subDir);
    if (!norm) return root;
    const parts = norm.split("/");
    let curr = root;
    let accum = "";
    for (const part of parts) {
      accum = accum ? `${accum}/${part}` : part;
      let child = curr.folders.get(part);
      if (!child) {
        child = {
          name: part,
          subDir: accum,
          folders: new Map(),
          files: [],
        };
        curr.folders.set(part, child);
      }
      curr = child;
    }
    return curr;
  };

  for (const rawDir of sourceDirs) {
    const norm = normalizeSourceSubdir(rawDir);
    if (norm) {
      ensureFolderChain(norm);
    }
  }

  for (const entry of sourceFiles) {
    if (entry.kind !== "source" && !entry.rel_path.startsWith("sources/")) {
      continue;
    }
    const cleanRel = entry.rel_path.replace(/\\/g, "/").replace(/^\/+/, "");
    const underSources = cleanRel.startsWith("sources/")
      ? cleanRel.slice("sources/".length)
      : cleanRel;
    const slashIdx = underSources.lastIndexOf("/");
    const parentSub = slashIdx >= 0 ? underSources.slice(0, slashIdx) : "";
    const parentFolder = ensureFolderChain(parentSub);
    parentFolder.files.push(entry);
  }

  const finalizeLevel = (builder: MutableFolderBuilder, depth: number): {
    nodes: SourceTreeNode[];
    totalFiles: number;
  } => {
    const folderBuilders = Array.from(builder.folders.values()).sort((a, b) =>
      NATURAL_COLLATOR.compare(a.name, b.name),
    );
    const folderNodes: SourceFolderNode[] = [];
    let totalFiles = 0;

    for (const fb of folderBuilders) {
      const childBuilt = finalizeLevel(fb, depth + 1);
      totalFiles += childBuilt.totalFiles;
      folderNodes.push({
        kind: "folder",
        name: fb.name,
        subDir: fb.subDir,
        relDir: `sources/${fb.subDir}`,
        depth,
        expanded: expandedSubdirs.has(fb.subDir),
        children: childBuilt.nodes,
        fileCount: childBuilt.totalFiles,
      });
    }

    const sortedFiles = [...builder.files].sort((a, b) =>
      NATURAL_COLLATOR.compare(
        extractVaultFileBasename(a.rel_path),
        extractVaultFileBasename(b.rel_path),
      ),
    );
    const fileNodes: SourceFileNode[] = sortedFiles.map((entry) => ({
      kind: "file",
      name: extractVaultFileBasename(entry.rel_path),
      entry,
      relPath: entry.rel_path,
      parentSubDir: builder.subDir,
      depth,
    }));
    totalFiles += fileNodes.length;

    return {
      nodes: [...folderNodes, ...fileNodes],
      totalFiles,
    };
  };

  return finalizeLevel(root, 1).nodes;
}

export function flattenVisibleSourceTree(nodes: readonly SourceTreeNode[]): SourceTreeNode[] {
  const out: SourceTreeNode[] = [];
  const walk = (list: readonly SourceTreeNode[]) => {
    for (const node of list) {
      out.push(node);
      if (node.kind === "folder" && node.expanded) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return out;
}

/**
 * Guards tree drag-and-drop moves: rejects moving `sources` root, no-op moves into the entry's
 * existing parent directory, and moving a folder into itself or any of its own descendants.
 */
export function canMoveSourceEntryToDir(
  fromRelPath: string,
  isFolder: boolean,
  targetSubDir: string,
): boolean {
  const cleanFrom = String(fromRelPath ?? "")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^\/+|\/+$/g, "");
  if (!cleanFrom.startsWith("sources/") || cleanFrom === "sources") {
    return false;
  }
  const normTarget = normalizeSourceSubdir(targetSubDir);
  const currentParent = parentSourceSubdir(cleanFrom);
  if (currentParent === normTarget) {
    return false;
  }
  if (isFolder) {
    const folderSub = normalizeSourceSubdir(cleanFrom);
    if (!folderSub) return false;
    if (normTarget === folderSub || normTarget.startsWith(`${folderSub}/`)) {
      return false;
    }
  }
  return true;
}

export function validateInlineTreeEntryName(
  rawName: string,
  mode: "new_note" | "new_folder" | "rename",
  options?: { isFolder?: boolean; currentFileName?: string },
):
  | { ok: true; normalizedName: string }
  | { ok: false; reason: "empty" | "invalid_chars" | "dot_reserved" } {
  const trimmed = String(rawName ?? "").trim();
  if (!trimmed) {
    return { ok: false, reason: "empty" };
  }
  if (trimmed === "." || trimmed === ".." || trimmed === ".keystave") {
    return { ok: false, reason: "dot_reserved" };
  }
  if (/[\\/\0<>:"|?*]/.test(trimmed)) {
    return { ok: false, reason: "invalid_chars" };
  }
  const isFolder = mode === "new_folder" || Boolean(options?.isFolder);
  if (isFolder) {
    return { ok: true, normalizedName: trimmed };
  }
  if (/\.(?:md|markdown|txt)$/i.test(trimmed)) {
    return { ok: true, normalizedName: trimmed };
  }
  const origExtMatch = /\.(md|markdown|txt)$/i.exec(options?.currentFileName ?? "");
  const fallbackExt = origExtMatch ? `.${origExtMatch[1].toLowerCase()}` : ".md";
  return { ok: true, normalizedName: `${trimmed}${fallbackExt}` };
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
        zh: "项目文档，尚未提炼为画布节点（悬停列表行或右键可提炼）",
        en: "Project document, not yet extracted into canvas nodes (hover or right-click to extract)",
      },
      bannerText: {
        zh: "尚未提炼为节点，可在左侧文档列表一键提炼至脉络卷宗",
        en: "Not extracted yet; extract from the left file list",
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
      badgeText: { zh: `有更新 @${citedCount}`, en: `Updated @${citedCount}` },
      tooltipText: {
        zh: `文档已更新（待同步提炼），已被脉络卷宗引用 ${citedCount} 处`,
        en: `Document updated since last extraction (cited by ${citedCount} nodes)`,
      },
      bannerText: {
        zh: `文档内容已更新，可在左侧文档列表同步提炼至脉络卷宗（已引用 ${citedCount} 处）`,
        en: `Updated since last extraction — re-extract from the file list (${citedCount} citations)`,
      },
    };
  }

  return {
    state: "extracted",
    citedCount,
    citedCaseIds,
    badgeClass: "is-source-ref",
    badgeText: { zh: `已提炼 ${citedCount}`, en: `@${citedCount}` },
    tooltipText: {
      zh: `已提炼为画布节点，被脉络卷宗引用 ${citedCount} 处`,
      en: `Project document, cited by ${citedCount} nodes`,
    },
    bannerText: {
      zh: `已提炼 ${citedCount} 处节点至画布脉络`,
      en: `Extracted into ${citedCount} canvas nodes`,
    },
  };
}
