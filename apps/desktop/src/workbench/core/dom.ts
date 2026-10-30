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
