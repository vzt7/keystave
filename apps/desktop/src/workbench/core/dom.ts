// Small DOM and text helpers shared by every panel: toasts, hover tooltips, escaping.
import { wb } from "./state.ts";
import type { NodeSpatialLayout } from "./types.ts";

// ── Item 1: Instant Floating Sidebar Hover Tooltip for Full Titles ──
let sidebarScrollingUntil = 0;

export function markSidebarScrolling(durationMs = 140) {
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  sidebarScrollingUntil = Math.max(sidebarScrollingUntil, now + durationMs);
  hideSidebarHoverTooltip();
}

export function showSidebarHoverTooltip(
  anchorEl: HTMLElement,
  payload: { badge: string; rightMeta: string; title: string; subMeta: string },
) {
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (now < sidebarScrollingUntil) return;
  const tipEl = document.getElementById("ks-sidebar-tooltip");
  if (!tipEl) return;

  // Read layout rect BEFORE writing innerHTML to avoid forced synchronous reflow (Layout Thrashing)
  const rect = anchorEl.getBoundingClientRect();
  const topY = Math.max(44, Math.min(window.innerHeight - 96, rect.top - 4));
  const leftX = Math.max(56, rect.right + 10);

  const nextTipHtml = `
    <div class="ks-tip-badge-row">
      <span class="ks-tip-kind">${escapeHtml(payload.badge)}</span>
      <span>${escapeHtml(payload.rightMeta)}</span>
    </div>
    <div class="ks-tip-title">${escapeHtml(payload.title)}</div>
    <div class="ks-tip-meta"><span>${escapeHtml(payload.subMeta)}</span></div>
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

export function showToast(message: string, badge = "KEYSTAVE") {
  if (typeof document === "undefined") return;
  const container = document.getElementById("ks-toast-container");
  if (!container) return;
  const toast = document.createElement("div");
  toast.className = "ks-toast-item";
  toast.innerHTML = `<span class="ks-toast-badge">${escapeHtml(badge)}</span><span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  requestAnimationFrame(() => {
    toast.classList.add("visible");
  });
  setTimeout(() => {
    toast.classList.remove("visible");
    setTimeout(() => toast.remove(), 240);
  }, 2400);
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

export function findSnapNode(id: string): NodeSpatialLayout | undefined {
  const clean = cleanNodeIdOf(id);
  return wb.SNAP?.scene.nodes.find((n) => cleanNodeIdOf(n.node_id) === clean);
}

/**
 * Returns a concise human-readable text snippet for `nodeId` from the active scene,
 * falling back to `#<id>` only when the node is not present in the current snapshot.
 */
export function formatNodeHumanSummary(nodeId: string, maxChars = 18): string {
  const clean = cleanNodeIdOf(nodeId);
  if (!clean) return "";
  const node = findSnapNode(clean);
  const raw = node?.content?.replace(/\s+/g, " ").trim() ?? "";
  if (!raw) return `#${clean}`;
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, Math.max(4, maxChars))}…`;
}

/**
 * Formats a node reference with its human-readable content snippet primary and `#id` secondary
 * (`「<节点摘要>」· #id`), so users never have to memorize opaque IDs.
 */
export function formatNodeHumanBadge(nodeId: string, maxChars = 16): string {
  const clean = cleanNodeIdOf(nodeId);
  if (!clean) return "";
  const node = findSnapNode(clean);
  const raw = node?.content?.replace(/\s+/g, " ").trim() ?? "";
  if (!raw) return `#${clean}`;
  const snippet = raw.length <= maxChars ? raw : `${raw.slice(0, Math.max(4, maxChars))}…`;
  return `「${snippet}」· #${clean}`;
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
    .replace(/\.(md|markdown)$/i, "");
  const matched = wb.SNAP?.vault_files.find(
    (f) =>
      f.rel_path === raw ||
      f.id === raw ||
      f.id === cleanStem ||
      f.rel_path === `cases/${cleanStem}.md` ||
      f.rel_path === `principles/${cleanStem}.md` ||
      f.rel_path === `sources/${cleanStem}.md`,
  );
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

/**
 * Enriches raw mutation log summaries (`Upsert node #f-101`, `Invalidate #d-01`, etc.) with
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
      .replace(/^Upsert node\s+/i, "写入节点 ")
      .replace(/^Invalidate node\s+/i, "证伪节点 ")
      .replace(/^Invalidate\s+/i, "证伪节点 ")
      .replace(/^Revalidate stale node\s+/i, "复核确认节点 ")
      .replace(/^Promote what-if branch\s+/i, "合入推演分支 ")
      .replace(/^Discard what-if branch\s+/i, "放弃推演分支 ")
      .replace(/^Save markdown\s+/i, "保存文档 ");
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
