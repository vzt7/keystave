// Small DOM and text helpers shared by every panel: toasts, hover tooltips, escaping.
import { Icons } from "../../icons.ts";
import {
  buildToastAddOptions,
  dispatchToast,
  type ShowToastOptions,
  type ToastTone,
} from "../../lib/toast.ts";
import {
  DEFAULT_CLASS_LABELS,
  isNodeClass,
  resolveKindFromModeSchema,
  resolveNodeKindLabel,
} from "../../modeCatalog.ts";
import { statusAsOf } from "../canvas/asOfTime.ts";
import { findNodeDocument, isLocalBranchStep } from "./canvasScope.ts";
import { resolveI18nText } from "./i18n.ts";
import { wb } from "./state.ts";
import type { LangCode, NodeClass, NodeSpatialLayout, OpenTargetId } from "./types.ts";
import { type DesktopOsPlatform, resolveDesktopOsPlatform } from "./windowChrome.ts";

export function resolveFileManagerIconName(platform?: DesktopOsPlatform): keyof typeof Icons {
  const os = platform ?? resolveDesktopOsPlatform();
  if (os === "macos") return "finder";
  if (os === "windows") return "explorer";
  return "folderOpen";
}

export function resolveFileManagerIconSvg(platform?: DesktopOsPlatform): string {
  return Icons[resolveFileManagerIconName(platform)];
}

export function resolveOpenTargetIconName(targetId: OpenTargetId): keyof typeof Icons {
  switch (targetId) {
    case "finder":
      return "finder";
    case "explorer":
      return "explorer";
    case "file_manager":
      return "linuxFileManager";
    case "obsidian":
      return "obsidian";
    case "typora":
      return "typora";
    case "ghostty":
      return "ghostty";
    case "warp":
      return "warp";
    case "iterm2":
      return "iterm2";
    case "windows_terminal":
      return "windowsTerminal";
    case "terminal":
    case "powershell":
    case "kitty":
    case "alacritty":
    case "gnome_terminal":
    case "konsole":
      return "terminal";
  }
}

export function resolveOpenTargetIconSvg(targetId: OpenTargetId): string {
  return Icons[resolveOpenTargetIconName(targetId)];
}

export type { ShowToastOptions, ToastTone };

// ── Item 1: Instant Floating Sidebar Hover Tooltip for Full Titles ──
let sidebarScrollingUntil = 0;

export function markSidebarScrolling(durationMs = 140) {
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  sidebarScrollingUntil = Math.max(sidebarScrollingUntil, now + durationMs);
  hideSidebarHoverTooltip();
}

export interface SidebarHoverTooltipPayload {
  badge: string;
  badgeTone?: "case" | "principle" | "source" | "default";
  rightMeta: string;
  title: string;
  chips?: readonly string[];
  subMeta: string;
}

export function showSidebarHoverTooltip(
  anchorEl: HTMLElement,
  payload: SidebarHoverTooltipPayload,
) {
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (now < sidebarScrollingUntil) return;
  const tipEl = document.getElementById("ks-sidebar-tooltip");
  if (!tipEl) return;

  // Read layout rect BEFORE writing innerHTML to avoid forced synchronous reflow (Layout Thrashing)
  const rect = anchorEl.getBoundingClientRect();
  const topY = Math.max(44, Math.min(window.innerHeight - 96, rect.top - 4));
  const leftX = Math.max(56, rect.right + 10);

  const toneCls =
    payload.badgeTone && payload.badgeTone !== "default"
      ? ` tone-${escapeHtml(payload.badgeTone)}`
      : "";
  const chipsHtml =
    payload.chips && payload.chips.length > 0
      ? `<div class="ks-tip-chips">${payload.chips
          .map((chip) => `<span class="ks-tip-chip">${escapeHtml(chip)}</span>`)
          .join("")}</div>`
      : "";
  const subMetaTrimmed = payload.subMeta.trim();
  const metaHtml = subMetaTrimmed
    ? `<div class="ks-tip-meta"><span class="ks-tip-subtext">${escapeHtml(subMetaTrimmed)}</span></div>`
    : "";

  const nextTipHtml = `
    <div class="ks-tip-badge-row">
      <span class="ks-tip-kind${toneCls}">${escapeHtml(payload.badge)}</span>
      <span class="ks-tip-path">${escapeHtml(payload.rightMeta)}</span>
    </div>
    <div class="ks-tip-title">${escapeHtml(payload.title)}</div>
    ${chipsHtml}
    ${metaHtml}
  `;
  if (tipEl.dataset.renderedHtml !== nextTipHtml) {
    tipEl.dataset.renderedHtml = nextTipHtml;
    tipEl.innerHTML = nextTipHtml;
  }

  tipEl.style.top = `${topY}px`;
  tipEl.style.left = `${leftX}px`;
  tipEl.classList.add("visible");
}

export function hideSidebarHoverTooltip() {
  if (typeof document === "undefined") return;
  const tipEl = document.getElementById("ks-sidebar-tooltip");
  if (tipEl) {
    tipEl.classList.remove("visible");
  }
}

export function showCanvasHoverTooltip(
  canvas: HTMLCanvasElement,
  text: string,
  clientX: number,
  clientY: number,
) {
  if (!text) {
    hideCanvasHoverTooltip(canvas);
    return;
  }
  if (canvas.title !== text) {
    canvas.title = text;
  }
  if (typeof document === "undefined") return;
  const tipEl = document.getElementById("ks-canvas-tooltip");
  if (!tipEl) return;
  if (tipEl.textContent !== text) {
    tipEl.textContent = text;
  }
  const winW = typeof window !== "undefined" ? window.innerWidth || 1280 : 1280;
  const winH = typeof window !== "undefined" ? window.innerHeight || 800 : 800;
  const maxLeft = Math.max(56, winW - 336);
  const leftX = Math.max(56, Math.min(maxLeft, Math.round(clientX + 12)));
  const topY = Math.max(46, Math.min(winH - 72, Math.round(clientY + 16)));
  tipEl.style.left = `${leftX}px`;
  tipEl.style.top = `${topY}px`;
  tipEl.classList.add("visible");
}

export function hideCanvasHoverTooltip(canvas?: HTMLCanvasElement | null) {
  if (canvas && canvas.hasAttribute("title")) {
    canvas.removeAttribute("title");
  }
  if (typeof document === "undefined") return;
  const tipEl = document.getElementById("ks-canvas-tooltip");
  if (tipEl) {
    tipEl.classList.remove("visible");
  }
}

export function showToast(
  message: string,
  badge = "KEYSTAVE",
  options?: ShowToastOptions,
): string {
  return dispatchToast(buildToastAddOptions(message, badge, options));
}

export function nowTimeHHMMSS(): string {
  return new Date().toTimeString().slice(0, 8);
}

export function fileBaseName(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

export function cleanNodeIdOf(id: string): string {
  return id.replace(/^#/, "");
}

function stripInlineSourceRefs(raw: string): string {
  return raw
    .replace(/@source:\s*sources\/[^\s,;)]+(?:\s+"[^"]*")?/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

type NodeIdentity = Pick<NodeSpatialLayout, "node_id" | "branch_id">;

// Snapshot file deltas reuse the immutable node array. Store only positions,
// so no previous snapshot or selected branch is kept alive by a lookup.
const nodePositions = new WeakMap<readonly NodeIdentity[], {
  length: number;
  byId: Map<string, number | number[]>;
}>();

export function findSceneNode<T extends NodeIdentity>(
  nodes: readonly T[],
  cleanId: string,
  preferredBranchId: string | null | undefined,
  activeBranchId: string | null | undefined,
  usage: "tooltip" | "inspector" | "relation",
): T | undefined {
  if (!nodes.length) return undefined;
  let index = nodePositions.get(nodes);
  if (!index || index.length !== nodes.length) {
    const byId = new Map<string, number | number[]>();
    for (let i = 0; i < nodes.length; i++) {
      const id = cleanNodeIdOf(nodes[i].node_id).trim();
      const prev = byId.get(id);
      if (prev === undefined) byId.set(id, i);
      else if (typeof prev === "number") byId.set(id, [prev, i]);
      else prev.push(i);
    }
    index = { length: nodes.length, byId };
    nodePositions.set(nodes, index);
  }

  const positions = index.byId.get(cleanId.trim());
  if (positions === undefined) return undefined;
  // Inspector ids tolerate whitespace. Authored edges and tooltips match
  // the original id exactly after removing its optional leading hash.
  const matches = (node: T) => {
    const raw = cleanNodeIdOf(node.node_id);
    return (usage === "inspector" ? raw.trim() : raw) === cleanId;
  };
  if (typeof positions === "number") return matches(nodes[positions]) ? nodes[positions] : undefined;

  let first: T | undefined, main: T | undefined, active: T | undefined, preferred: T | undefined;
  for (const i of positions) {
    const node = nodes[i];
    if (!matches(node)) continue;
    first ??= node;
    if (usage === "relation") {
      // Keep the relation model's last-write-wins branch map semantics.
      const branch = node.branch_id?.trim() || "main";
      if (branch === preferredBranchId) preferred = node;
      if (branch === "main") main = node;
    } else {
      const branch = node.branch_id || "main";
      if (branch === preferredBranchId) return node;
      if (branch === activeBranchId) active ??= node;
      if (branch === "main") main ??= node;
    }
  }
  return preferred ?? active ?? main ?? first;
}

export function findSnapNode(
  id: string,
  preferredBranchId?: string | null,
): NodeSpatialLayout | undefined {
  const clean = cleanNodeIdOf(id);
  const nodes = wb.SNAP?.scene?.nodes;
  if (!clean || !Array.isArray(nodes)) return undefined;
  return findSceneNode(nodes, clean, preferredBranchId, wb.SNAP?.active_branch_id, "tooltip");
}

/** Reference text follows the current document, while its warning follows the selected day. */
export function nodeReferenceStatus(node: NodeSpatialLayout): string {
  return statusAsOf(node, wb.SNAP?.scrubber_timestamp ?? null) || "active";
}

export interface NodeDisplayMeta {
  exists: boolean;
  cleanId: string;
  idLabel: string;
  summary: string;
  fullContent: string;
  typeLabel: string;
  classLabel: string;
  nodeClass: NodeClass;
  docTitle: string;
  docRelPath: string | null;
  lineNumber: number | null;
  branchId: string;
  status: string;
  sources: string[];
  node?: NodeSpatialLayout;
}

/**
 * Resolves unified human-readable display metadata for a node ID from `wb.SNAP`, preferring
 * `preferredBranchId`, then the active branch, then `main`, then any branch.
 */
export function resolveNodeDisplayMeta(
  nodeId: string,
  opts?: {
    maxChars?: number;
    lang?: LangCode;
    preferredBranchId?: string | null;
  },
): NodeDisplayMeta {
  const cleanId = cleanNodeIdOf((nodeId ?? "").trim());
  const idLabel = cleanId ? `#${cleanId}` : "";
  const lang = opts?.lang ?? wb.currentLang;
  const maxChars = opts?.maxChars ?? 16;
  const node = cleanId ? findSnapNode(cleanId, opts?.preferredBranchId) : undefined;
  if (!node) {
    return {
      exists: false,
      cleanId,
      idLabel,
      summary: idLabel,
      fullContent: "",
      typeLabel: "",
      classLabel: "",
      nodeClass: "unclassified",
      docTitle: "",
      docRelPath: null,
      lineNumber: null,
      branchId: "main",
      status: "",
      sources: [],
    };
  }

  const fullContent = stripInlineSourceRefs(node.content ?? "");
  const summary = !fullContent
    ? idLabel
    : fullContent.length <= maxChars
      ? fullContent
      : `${fullContent.slice(0, Math.max(4, maxChars))}…`;

  const activeProj = wb.SNAP?.projects?.find((p) => p.project_id === wb.SNAP?.active_project_id);
  const schemaOrMode = wb.SNAP?.active_mode_schema ?? activeProj?.mode ?? "decision_os";
  const resolvedKind = resolveKindFromModeSchema(node.kind || node.class || "", schemaOrMode);
  const nodeClass: NodeClass = isNodeClass(node.class) ? node.class : resolvedKind.class;
  const typeLabel =
    resolveNodeKindLabel(node.kind || nodeClass, schemaOrMode, lang) ||
    DEFAULT_CLASS_LABELS[nodeClass][lang];
  const classLabel = DEFAULT_CLASS_LABELS[nodeClass][lang];

  const matchedFile = findNodeDocument(node.case_id, node.tier);
  const local = isLocalBranchStep(node);
  const docRelPath = local ? null : matchedFile?.rel_path ?? null;
  const docTitle =
    matchedFile?.title?.trim() || (docRelPath ? formatDocHumanTitle(docRelPath) : node.case_id);
  const sources = Array.isArray(node.sources)
    ? node.sources.map((s) => s.trim()).filter(Boolean)
    : [];

  return {
    exists: true,
    cleanId,
    idLabel,
    summary,
    fullContent,
    typeLabel,
    classLabel,
    nodeClass,
    docTitle,
    docRelPath,
    lineNumber: local ? null : node.line_number || null,
    branchId: node.branch_id || "main",
    status: nodeReferenceStatus(node),
    sources,
    node,
  };
}

/**
 * Formats a concise, human-readable hover explanation for a `#id` anchor or node reference chip:
 * explains what the anchor represents (semantic type & class), where it lives (doc title & line),
 * its full content (when requested), `@source` provenance, and an optional click-to-copy hint.
 */
export function formatNodeIdHoverTooltip(
  nodeId: string,
  opts?: {
    lang?: LangCode;
    includeCopyHint?: boolean;
    includeContent?: boolean;
    includePurpose?: boolean;
    preferredBranchId?: string | null;
  },
): string {
  const lang = opts?.lang ?? wb.currentLang;
  const meta = resolveNodeDisplayMeta(nodeId, {
    lang,
    preferredBranchId: opts?.preferredBranchId,
  });
  if (!meta.cleanId) return "";
  if (!meta.exists) {
    const tmpl = resolveI18nText(lang, "node.missingInProject") ?? "Node {id} not found";
    return tmpl.replace("{id}", meta.idLabel);
  }

  const anchorLabel = resolveI18nText(lang, "node.anchorLabel") ?? "Node anchor";
  const typeSummary =
    meta.typeLabel && meta.classLabel && meta.typeLabel.toLowerCase() !== meta.classLabel.toLowerCase()
      ? lang === "zh"
        ? `${meta.typeLabel}，${meta.classLabel}类`
        : `${meta.typeLabel}, ${meta.classLabel}`
      : meta.typeLabel || meta.classLabel;

  const baseFile = meta.docRelPath ? fileBaseName(meta.docRelPath) : "";
  const filePart = baseFile
    ? meta.lineNumber
      ? lang === "zh"
        ? `${baseFile} 第 ${meta.lineNumber} 行`
        : `${baseFile}, line ${meta.lineNumber}`
      : baseFile
    : "";
  const locationPart =
    meta.docTitle && filePart && meta.docTitle !== baseFile
      ? lang === "zh"
        ? `${meta.docTitle}（${filePart}）`
        : `${meta.docTitle} (${filePart})`
      : meta.docTitle || filePart;

  const branchSuffix =
    meta.branchId && meta.branchId !== "main"
      ? lang === "zh"
        ? `（分支 ${meta.branchId}）`
        : ` (branch ${meta.branchId})`
      : "";

  const firstLine =
    lang === "zh"
      ? `${anchorLabel} ${meta.idLabel}${typeSummary ? `（${typeSummary}）` : ""}${branchSuffix}`
      : `${anchorLabel} ${meta.idLabel}${typeSummary ? ` (${typeSummary})` : ""}${branchSuffix}`;

  const lines: string[] = [firstLine];
  if (locationPart) {
    lines.push(lang === "zh" ? `位置：${locationPart}` : `Location: ${locationPart}`);
  }
  if (opts?.includeContent !== false && meta.fullContent) {
    lines.push(meta.fullContent);
  }
  if (meta.sources.length > 0) {
    const srcShort = meta.sources
      .slice(0, 2)
      .map((s) => s.replace(/^(?:-\s*)?@(?:source|引用|来源):\s*/i, "").trim())
      .join(lang === "zh" ? "、" : ", ");
    lines.push(lang === "zh" ? `来源：${srcShort}` : `Source: ${srcShort}`);
  }
  const footParts: string[] = [];
  if (opts?.includePurpose) {
    footParts.push(resolveI18nText(lang, "node.anchorPurpose") ?? "Used for references and causal links");
  }
  if (opts?.includeCopyHint) {
    footParts.push(resolveI18nText(lang, "node.clickToCopy") ?? "Click to copy");
  }
  if (footParts.length > 0) {
    lines.push(footParts.join(lang === "zh" ? "，" : ". "));
  }
  return lines.join("\n");
}

/**
 * Returns a concise human-readable text snippet for `nodeId` from the active scene,
 * falling back to `#<id>` only when the node is not present in the current snapshot.
 */
export function formatNodeHumanSummary(nodeId: string, maxChars = 18, preferredBranchId?: string): string {
  const clean = cleanNodeIdOf(nodeId);
  if (!clean) return "";
  const node = findSnapNode(clean, preferredBranchId);
  const raw = stripInlineSourceRefs(node?.content ?? "");
  if (!raw) return `#${clean}`;
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, Math.max(4, maxChars))}…`;
}

/**
 * Formats a node reference with its human-readable content snippet primary and `#id` secondary
 * (`「<节点摘要>」(#id)`), so users never have to memorize opaque IDs.
 */
export function formatNodeHumanBadge(nodeId: string, maxChars = 16, branchId?: string): string {
  const clean = cleanNodeIdOf(nodeId);
  if (!clean) return "";
  const node = findSnapNode(clean, branchId);
  if (branchId && branchId !== (node?.branch_id || "main")) return `#${clean}`;
  const raw = stripInlineSourceRefs(node?.content ?? "");
  if (!raw) return `#${clean}`;
  const snippet = raw.length <= maxChars ? raw : `${raw.slice(0, Math.max(4, maxChars))}…`;
  return `「${snippet}」(#${clean})`;
}

/**
 * Resolves the human-readable title of a vault document (`cases/*.md`, `principles/*.md`, `sources/*.md`)
 * from `wb.SNAP.vault_files`, falling back to a clean filename stem.
 */
export function formatDocHumanTitle(relPathOrCaseId: string): string {
  const raw = (relPathOrCaseId || "").trim();
  if (!raw) return "";
  const cleanStem = raw
    .replace(/^(cases|principles|sources)\//, "")
    .replace(/\.(md|markdown|txt)$/i, "");
  const files = wb.SNAP?.vault_files;
  const matched = files?.find((f) => f.rel_path === raw) ??
    (!/^(cases|principles|sources)\//.test(raw)
      ? files?.find((f) => f.id === raw || f.id === cleanStem)
      : undefined);
  if (matched?.title?.trim()) {
    return matched.title.trim();
  }
  return cleanStem || raw;
}

/**
 * Localized human-readable node status label (`有效` / `待复核` / `已证伪` in `zh`;
 * `ACTIVE` / `STALE` / `FALSIFIED` in `en`).
 */
export function formatNodeStatusHumanLabel(
  status: string,
  lang: "zh" | "en" = wb.currentLang,
): string {
  const norm = (status || "active").trim().toLowerCase();
  if (lang === "zh") {
    if (norm === "falsified") return "已证伪";
    if (norm === "stale") return "待复核";
    return "有效";
  }
  if (norm === "falsified") return "FALSIFIED";
  if (norm === "stale") return "STALE";
  return "ACTIVE";
}

export type MutationOperationKind =
  | "upsert"
  | "edit"
  | "invalidate"
  | "revalidate"
  | "distill"
  | "extract"
  | "promote"
  | "discard";

export interface MutationOperationMeta {
  kind: MutationOperationKind;
  icon: string;
  iconName: keyof typeof Icons;
  label: string;
}

const MUTATION_OPERATION_DEFS: Record<
  MutationOperationKind,
  { icon: string; iconName: keyof typeof Icons; zh: string; en: string }
> = {
  upsert: { icon: Icons.plus, iconName: "plus", zh: "写入节点", en: "Upsert Nodes" },
  edit: { icon: Icons.fileEdit, iconName: "fileEdit", zh: "编辑文档", en: "Edit Document" },
  invalidate: { icon: Icons.octagonAlert, iconName: "octagonAlert", zh: "证伪节点", en: "Invalidate Node" },
  revalidate: { icon: Icons.check, iconName: "check", zh: "复核确认", en: "Revalidate Node" },
  distill: { icon: Icons.scale, iconName: "scale", zh: "沉淀原则", en: "Distill Principle" },
  extract: { icon: Icons.extractNodes, iconName: "extractNodes", zh: "来源提炼", en: "Extract Source" },
  promote: { icon: Icons.gitBranch, iconName: "gitBranch", zh: "合入推演", en: "Promote Branch" },
  discard: { icon: Icons.close, iconName: "close", zh: "放弃推演", en: "Discard Branch" },
};

function resolveMutationOperationKind(m: {
  mutation_id?: string | null;
  source_channel?: string | null;
  summary?: string | null;
}): MutationOperationKind {
  const summary = (m.summary ?? "").trim();
  const channel = (m.source_channel ?? "").trim().toLowerCase();
  const mutId = (m.mutation_id ?? "").trim().toLowerCase();

  // Order matters: check explicit operation signals in `source_channel` / `mutation_id` /
  // `summary` before channel-wide fallbacks (`agent`, `mcp`, `gui-cmd-k`).
  if (
    channel === "what-if:promote" ||
    /^(?:promote(?:\s+what-if(?:\s+branch)?)?\b|合入推演)/i.test(summary)
  ) {
    return "promote";
  }
  if (
    channel === "what-if:discard" ||
    channel === "what-if-discard" ||
    /^(?:discard(?:\s+what-if(?:\s+branch)?)?\b|放弃推演)/i.test(summary)
  ) {
    return "discard";
  }
  if (/^(?:invalidated?\b|invalidate\s+node\b|证伪)/i.test(summary)) {
    return "invalidate";
  }
  if (/^(?:re-?validated?(?:\s+stale\s+node)?\b|复核确认)/i.test(summary)) {
    return "revalidate";
  }
  if (
    mutId.startsWith("mut-prin-") ||
    channel === "agent-assistant" ||
    channel === "gui-agent-distill" ||
    /^(?:distilled\s+principle\b|#prin-|沉淀原则)/i.test(summary)
  ) {
    return "distill";
  }
  if (
    channel === "source-distiller" ||
    channel === "gui-source-extract" ||
    mutId.startsWith("mut-src-") ||
    /^(?:extract\b|提炼来源|从来源)/i.test(summary)
  ) {
    return "extract";
  }
  if (
    channel === "editor-cm6" ||
    mutId.startsWith("mut-edit-") ||
    mutId.startsWith("mut-agent-") ||
    /^(?:assistant\s+edited\b|edited\b|save(?:\s+markdown)?\b|保存文档|编辑文档)/i.test(summary)
  ) {
    return "edit";
  }
  if (
    /^(?:upserted?\b|upsert\s+node\b|\+\d+\s+nodes?\b|write\b|写入)/i.test(summary) ||
    channel === "gui-cmd-k" ||
    channel === "mcp" ||
    channel.startsWith("mcp") ||
    channel === "agent"
  ) {
    return "upsert";
  }
  return "edit";
}

/**
 * Classifies a `mutation_log` record into an operation kind, MingCute SVG icon, and localized
 * label using existing `source_channel`, `mutation_id` prefix, and `summary` conventions.
 */
export function classifyMutationOperation(
  mutation: {
    mutation_id?: string | null;
    source_channel?: string | null;
    summary?: string | null;
  },
  lang: "zh" | "en" = wb.currentLang,
): MutationOperationMeta {
  const kind = resolveMutationOperationKind(mutation);
  const def = MUTATION_OPERATION_DEFS[kind];
  return {
    kind,
    icon: def.icon,
    iconName: def.iconName,
    label: lang === "en" ? def.en : def.zh,
  };
}

/**
 * Enriches raw mutation log summaries (`Upsert node #f-101`, `Invalidated #d-01`, etc.) with
 * localized action verbs and human-readable node snippets.
 */
export function formatMutationHumanSummary(
  summary: string,
  lang: "zh" | "en" = wb.currentLang,
): string {
  let text = (summary || "").trim();
  if (!text) return "";
  if (lang === "zh") {
    text = text
      .replace(/^Created (what-if\/)/i, "创建推演分支 $1")
      .replace(/^Upserted\s+(\d+)\s+step\(s\)\s+into\s+/i, "写入 $1 个步骤至 ")
      .replace(/^Upserted\s+(\d+)\s+principle\(s\)$/i, "写入 $1 条原则")
      .replace(/^Upsert node\s+/i, "写入节点 ")
      .replace(/^Upserted\s+(\d+)\s+node\(s\)\s+into\s+/i, "写入 $1 个节点至 ")
      .replace(/^Upserted\s+/i, "写入节点 ")
      .replace(/^Invalidate node\s+/i, "证伪节点 ")
      .replace(
        /^Invalidated\s+(#\S+)\s+\(@([^)]+)\)\s+with\s+(\d+)\s+stale downstream node\(s\)$/i,
        (_m, nodeRef: string, date: string, staleCount: string) =>
          Number(staleCount) > 0
            ? `证伪节点 ${nodeRef}（@${date}，波及 ${staleCount} 个下游）`
            : `证伪节点 ${nodeRef}（@${date}）`,
      )
      .replace(/^Invalidated\s+/i, "证伪节点 ")
      .replace(/^Invalidate\s+/i, "证伪节点 ")
      .replace(/^Revalidate stale node\s+/i, "复核确认节点 ")
      .replace(/^Re-?validated\s+(#\S+)\s+\(@([^)]+)\)\s+as still active$/i, "复核确认 $1（@$2 仍有效）")
      .replace(/^Re-?validated\s+/i, "复核确认节点 ")
      .replace(/^Promote what-if branch\s+/i, "合入推演分支 ")
      .replace(/^promote\s+/i, "合入推演分支 ")
      .replace(/^Discard what-if branch\s+/i, "放弃推演分支 ")
      .replace(/^discard\s+/i, "放弃推演分支 ")
      .replace(/^Distilled principle\s+/i, "沉淀原则 ")
      .replace(/^Assistant edited\s+/i, "AI 编辑文档 ")
      .replace(/^Edited\s+/i, "编辑文档 ")
      .replace(/^Save markdown\s+/i, "保存文档 ")
      .replace(/^save\s+/i, "保存文档 ")
      .replace(/^extract\s+(#\S+)\s*<-\s*/i, "提炼来源节点 $1 ← ");
  }
  // Annotate bare `#id` tokens with their human snippet when available in the current snapshot
  return text.replace(/#([a-zA-Z0-9_-]+)/g, (fullMatch, cleanId: string, offset: number) => {
    const before = text.slice(Math.max(0, offset - 4), offset);
    if (before.includes("」") || before.includes("·")) return fullMatch;
    const node = findSnapNode(cleanId);
    const rawContent = node?.content?.replace(/\s+/g, " ").trim() ?? "";
    if (!rawContent) return fullMatch;
    const snippet = rawContent.length <= 14 ? rawContent : `${rawContent.slice(0, 14)}…`;
    return `「${snippet}」(${fullMatch})`;
  });
}

// ── Composer: Intent Detection, Slash Commands & @ Mentions ──

export function getAgentComposerInput(): HTMLTextAreaElement | null {
  return document.getElementById("agent-composer-input") as HTMLTextAreaElement | null;
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Checks whether `ev` originated inside `el`, consulting `ev.composedPath()` first so an
 * intermediate listener that re-renders `innerHTML` and detaches `ev.target` cannot misclassify
 * an inside click as an outside click (PIT-47).
 */
export function eventTargetsElement(ev: Event, el: Element | null | undefined): boolean {
  if (!el) return false;
  if (typeof ev.composedPath === "function") {
    const path = ev.composedPath();
    if (path.length > 0 && path.includes(el)) {
      return true;
    }
  }
  const target = ev.target;
  return Boolean(
    target && typeof (target as Node).nodeType === "number" && el.contains(target as Node),
  );
}
