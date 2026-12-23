// Instant Cool Editorial Obsidian floating tooltip (`#ks-hud-tooltip`) with structured cards and compact pills.
import { Icons } from "../../icons.ts";
import {
  cleanNodeIdOf,
  fileBaseName,
  formatDocHumanTitle,
  formatNodeStatusHumanLabel,
  resolveNodeDisplayMeta,
} from "./dom.ts";
import { wb } from "./state.ts";

export const HUD_TOOLTIP_ID = "ks-hud-tooltip";
export const HUD_TOOLTIP_HIDE_DELAY_MS = 160;

export type HudTooltipMode = "always" | "overflow";

export type HudTooltipAction =
  | {
      kind: "open_doc";
      relPath: string;
      lineNumber?: number;
      nodeId?: string;
    }
  | {
      kind: "open_source";
      rawRef: string;
      originNodeId?: string;
    }
  | {
      kind: "trigger_anchor";
    };

export interface WireHudTooltipsOptions {
  root?: Document | HTMLElement;
  hideDelayMs?: number;
  onAction?: (action: HudTooltipAction) => void | Promise<void>;
}

export type HudTooltipTone =
  | "active"
  | "stale"
  | "falsified"
  | "missing"
  | "case"
  | "principle"
  | "source"
  | "branch"
  | "date"
  | "entity"
  | "default";

export type HudTooltipIconKey = "fileText" | "sourceNote" | "paperclip" | "gitBranch" | "clock";

export interface HudTooltipMetaRow {
  icon?: HudTooltipIconKey;
  text: string;
  secondary?: string;
  mono?: boolean;
  action?: HudTooltipAction;
}

export type HudTooltipModel =
  | {
      layout: "card";
      mono?: boolean;
      badge?: { label: string; tone: HudTooltipTone };
      status?: { label: string; tone: "stale" | "falsified" | "branch" };
      right?: { text: string; mono?: boolean };
      title?: string;
      body?: string;
      meta?: HudTooltipMetaRow[];
    }
  | {
      layout: "compact";
      mono?: boolean;
      text: string;
      icon?: HudTooltipIconKey;
      dotTone?: HudTooltipTone;
    };

export interface HudTooltipPositionInput {
  anchorRect: {
    left: number;
    right: number;
    top: number;
    bottom: number;
    width: number;
    height: number;
  };
  tipWidth: number;
  tipHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  gap?: number;
  margin?: number;
}

export function computeHudTooltipPosition(opts: HudTooltipPositionInput): {
  left: number;
  top: number;
  placement: "above" | "below";
} {
  const gap = opts.gap ?? 7;
  const margin = opts.margin ?? 10;
  const { anchorRect, tipWidth, tipHeight, viewportWidth, viewportHeight } = opts;

  let placement: "above" | "below" = "above";
  let top = anchorRect.top - gap - tipHeight;
  if (top < margin) {
    placement = "below";
    top = Math.min(viewportHeight - margin - tipHeight, anchorRect.bottom + gap);
    top = Math.max(margin, top);
  }

  const rawLeft = anchorRect.left + anchorRect.width / 2 - tipWidth / 2;
  const maxLeft = Math.max(margin, viewportWidth - margin - tipWidth);
  const left = Math.max(margin, Math.min(maxLeft, rawLeft));

  return {
    left: Math.round(left),
    top: Math.round(top),
    placement,
  };
}

export function shouldShowHudTooltip(opts: {
  text: string;
  mode: HudTooltipMode;
  overflowing: boolean;
}): boolean {
  if (!opts.text.trim()) return false;
  return opts.mode === "always" ? true : opts.overflowing;
}

export function isTooltipElementOverflowing(el: HTMLElement): boolean {
  if (el.scrollWidth > el.clientWidth + 0.5) return true;
  for (const child of el.children) {
    if (
      child instanceof HTMLElement &&
      child.tagName === "SPAN" &&
      !child.matches('[data-slot="icon"], .ks-icon, .ks-entity-avatar, .smb-ext-dot') &&
      child.scrollWidth > child.clientWidth + 0.5
    ) {
      return true;
    }
  }
  return false;
}

function resolveDocTierMeta(
  relPath: string,
  lang: "zh" | "en",
): { label: string; tone: "case" | "principle" | "source"; icon: HudTooltipIconKey } {
  const trimmed = relPath.trim();
  if (trimmed.startsWith("sources/")) {
    return { label: lang === "zh" ? "来源" : "Source", tone: "source", icon: "sourceNote" };
  }
  if (trimmed.startsWith("principles/")) {
    return { label: lang === "zh" ? "原则" : "Principle", tone: "principle", icon: "fileText" };
  }
  return { label: lang === "zh" ? "案例" : "Case", tone: "case", icon: "fileText" };
}

export function resolveHudTooltipModel(anchor: HTMLElement): HudTooltipModel | null {
  const rawText = (anchor.getAttribute("data-ks-tooltip") ?? "").trim();
  const mode: HudTooltipMode =
    anchor.getAttribute("data-ks-tooltip-mode") === "overflow" ? "overflow" : "always";
  const mono = anchor.getAttribute("data-ks-tooltip-mono") === "true";

  if (!shouldShowHudTooltip({ text: rawText, mode, overflowing: isTooltipElementOverflowing(anchor) })) {
    return null;
  }

  const lang: "zh" | "en" = wb.currentLang === "en" ? "en" : "zh";
  const ctxKey = anchor.getAttribute("data-ctx-key") ?? "";

  // 1. Node references & context/source chips
  const rawNodeId =
    anchor.getAttribute("data-ref-node") ??
    anchor.getAttribute("data-source-id") ??
    (ctxKey.startsWith("node:") ? ctxKey.slice(5) : "");
  if (rawNodeId) {
    const meta = resolveNodeDisplayMeta(rawNodeId, { lang });
    if (!meta.exists) {
      return {
        layout: "card",
        badge: { label: lang === "zh" ? "未找到节点" : "Missing Node", tone: "missing" },
        right: meta.idLabel ? { text: meta.idLabel, mono: true } : undefined,
        body: rawText || meta.idLabel,
      };
    }

    const statusNorm =
      meta.status === "falsified" ? "falsified" : meta.status === "stale" ? "stale" : "active";
    const kindLabel = meta.typeLabel || meta.classLabel || (lang === "zh" ? "节点" : "Node");
    const statusTag =
      statusNorm === "stale" || statusNorm === "falsified"
        ? { label: formatNodeStatusHumanLabel(statusNorm, lang), tone: statusNorm as "stale" | "falsified" }
        : meta.branchId && meta.branchId !== "main"
          ? { label: meta.branchId, tone: "branch" as const }
          : undefined;

    const cleanNodeId = cleanNodeIdOf(rawNodeId);
    const metaRows: HudTooltipMetaRow[] = [];
    if (meta.docRelPath || meta.docTitle) {
      const isSourceDoc = meta.docRelPath?.startsWith("sources/") ?? false;
      const baseFile = meta.docRelPath ? fileBaseName(meta.docRelPath) : "";
      const lineSuffix = meta.lineNumber ? `L${meta.lineNumber}` : "";
      const sec =
        baseFile && lineSuffix ? `${baseFile}:${lineSuffix}` : baseFile || lineSuffix || undefined;
      const primary = meta.docTitle || baseFile || meta.docRelPath || "";
      metaRows.push({
        icon: isSourceDoc ? "sourceNote" : "fileText",
        text: primary,
        secondary: sec && sec !== primary ? sec : undefined,
        action: meta.docRelPath
          ? {
              kind: "open_doc",
              relPath: meta.docRelPath,
              lineNumber: meta.lineNumber && meta.lineNumber > 0 ? meta.lineNumber : undefined,
              nodeId: cleanNodeId || undefined,
            }
          : undefined,
      });
    }
    if (meta.sources.length > 0) {
      const firstSrc = meta.sources[0].replace(/^(?:-\s*)?@(?:source|引用|来源):\s*/i, "").trim();
      const extraCount = meta.sources.length > 1 ? `+${meta.sources.length - 1}` : undefined;
      metaRows.push({
        icon: "paperclip",
        text: firstSrc,
        secondary: extraCount,
        mono: true,
        action: firstSrc
          ? {
              kind: "open_source",
              rawRef: firstSrc,
              originNodeId: cleanNodeId || undefined,
            }
          : undefined,
      });
    }

    return {
      layout: "card",
      badge: { label: kindLabel, tone: statusNorm },
      status: statusTag,
      right: meta.idLabel ? { text: meta.idLabel, mono: true } : undefined,
      body: meta.fullContent || meta.idLabel,
      meta: metaRows.length > 0 ? metaRows : undefined,
    };
  }

  // 2. Provenance source citation chip (`.smb-source-chip`)
  const sourceRaw = anchor.getAttribute("data-source-raw");
  if (sourceRaw) {
    const match = sourceRaw.trim().match(/^([^\s"]+)(?:\s+"([^"]+)")?$/);
    const specPath = match?.[1] ?? sourceRaw.trim();
    const quotedTitle = match?.[2]?.trim() ?? "";
    const sourceNode = cleanNodeIdOf(anchor.getAttribute("data-source-node") ?? "");
    const relOnly = specPath.split("#")[0] ?? specPath;
    const baseStem = fileBaseName(relOnly).replace(/\.(md|markdown|txt)$/i, "");
    const docTitle = quotedTitle || formatDocHumanTitle(relOnly);
    const title =
      docTitle && docTitle !== fileBaseName(relOnly) && docTitle !== baseStem ? docTitle : undefined;
    return {
      layout: "card",
      badge: { label: lang === "zh" ? "来源引用" : "Source Citation", tone: "source" },
      right: sourceNode ? { text: `#${sourceNode}`, mono: true } : undefined,
      title,
      meta: [
        {
          icon: "paperclip",
          text: specPath,
          mono: true,
          action: {
            kind: "open_source",
            rawRef: sourceRaw,
            originNodeId: sourceNode || undefined,
          },
        },
      ],
    };
  }

  // 3. Node detail open-in-doc location button (`.ks-nd-location-btn`)
  if (anchor.hasAttribute("data-nd-open-doc")) {
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const loc = lines[0] ?? rawText;
    const hint = lines.slice(1).join(" ");
    const tier = resolveDocTierMeta(loc, lang);
    return {
      layout: "card",
      badge: { label: tier.label, tone: tier.tone },
      right: hint ? { text: hint, mono: false } : undefined,
      meta: [
        {
          icon: tier.icon,
          text: loc,
          mono: true,
          action: { kind: "trigger_anchor" },
        },
      ],
    };
  }

  // 4. Document refs & return-to-case links
  const rawDocPath =
    anchor.getAttribute("data-ref-doc") ||
    (ctxKey.startsWith("doc:") ? ctxKey.slice(4) : "") ||
    (anchor.classList.contains("source-return-btn") || anchor.classList.contains("smb-return-btn")
      ? rawText
      : "");
  if (rawDocPath) {
    const tier = resolveDocTierMeta(rawDocPath, lang);
    const lineMatch = rawDocPath.match(/^([^#]+)#L(\d+)(?:-L?\d+)?$/);
    const docRelPath = lineMatch ? lineMatch[1] : rawDocPath;
    const docLine = lineMatch ? Number(lineMatch[2]) : undefined;
    const slashIdx = docRelPath.lastIndexOf("/");
    const dirPrefix = slashIdx >= 0 ? docRelPath.slice(0, slashIdx + 1) : "";
    const base = fileBaseName(docRelPath);
    const stem = base.replace(/\.(md|markdown|txt)$/i, "");
    const humanTitle = formatDocHumanTitle(docRelPath);
    const title =
      humanTitle && humanTitle !== stem && humanTitle !== docRelPath ? humanTitle : undefined;
    return {
      layout: "card",
      badge: { label: tier.label, tone: tier.tone },
      right: dirPrefix ? { text: dirPrefix, mono: true } : undefined,
      title,
      meta: [
        {
          icon: tier.icon,
          text: rawDocPath,
          mono: true,
          action: {
            kind: "open_doc",
            relPath: docRelPath,
            lineNumber: docLine && docLine > 0 ? docLine : undefined,
          },
        },
      ],
    };
  }

  // 5. Branch, date, and entity compact pills
  if (anchor.hasAttribute("data-ref-branch") || ctxKey.startsWith("branch:")) {
    return { layout: "compact", icon: "gitBranch", dotTone: "branch", text: rawText, mono: true };
  }
  if (anchor.hasAttribute("data-ref-date") || ctxKey.startsWith("slice:")) {
    return { layout: "compact", icon: "clock", dotTone: "date", text: rawText, mono: true };
  }
  if (anchor.hasAttribute("data-ref-entity") || ctxKey.startsWith("entity:")) {
    return { layout: "compact", dotTone: "entity", text: rawText, mono: false };
  }

  // 6. Generic fallback (upgrade multi-line text to structured card)
  if (rawText.includes("\n")) {
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const [firstLine, ...rest] = lines;
    return {
      layout: "card",
      mono,
      title: firstLine,
      body: rest.length > 0 ? rest.join("\n") : undefined,
    };
  }
  return { layout: "compact", text: rawText, mono };
}

export function renderHudTooltipContent(tipEl: HTMLElement, model: HudTooltipModel): HudTooltipAction[] {
  const doc = tipEl.ownerDocument ?? document;
  tipEl.setAttribute("data-layout", model.layout);
  tipEl.setAttribute("data-mono", model.mono ? "true" : "false");

  if (model.layout === "compact") {
    tipEl.setAttribute("data-interactive", "false");
    const wrap = doc.createElement("div");
    wrap.className = "ks-ht-compact";

    if (model.icon) {
      const iconSpan = doc.createElement("span");
      iconSpan.className = "ks-ht-compact-icon";
      iconSpan.setAttribute("aria-hidden", "true");
      if (model.dotTone) iconSpan.setAttribute("data-tone", model.dotTone);
      iconSpan.innerHTML = Icons[model.icon];
      wrap.appendChild(iconSpan);
    } else if (model.dotTone) {
      const dot = doc.createElement("span");
      dot.className = "ks-ht-dot";
      dot.setAttribute("aria-hidden", "true");
      dot.setAttribute("data-tone", model.dotTone);
      wrap.appendChild(dot);
    }

    const textSpan = doc.createElement("span");
    textSpan.className = "ks-ht-compact-text";
    if (model.mono) textSpan.setAttribute("data-mono", "true");
    textSpan.textContent = model.text;
    wrap.appendChild(textSpan);

    tipEl.replaceChildren(wrap);
    return [];
  }

  const nodes: HTMLElement[] = [];
  const actions: HudTooltipAction[] = [];

  if (model.badge || model.status || model.right) {
    const head = doc.createElement("div");
    head.className = "ks-ht-head";

    const headLeft = doc.createElement("div");
    headLeft.className = "ks-ht-head-left";
    if (model.badge) {
      const badge = doc.createElement("span");
      badge.className = "ks-ht-badge";
      if (["active", "stale", "falsified"].includes(model.badge.tone)) {
        badge.classList.add("ks-status-chip");
        badge.dataset.size = "compact";
      }
      badge.setAttribute("data-tone", model.badge.tone);
      badge.textContent = model.badge.label;
      headLeft.appendChild(badge);
    }
    if (model.status) {
      const status = doc.createElement("span");
      status.className = "ks-ht-status";
      status.setAttribute("data-tone", model.status.tone);
      status.textContent = model.status.label;
      headLeft.appendChild(status);
    }
    head.appendChild(headLeft);

    if (model.right) {
      const right = doc.createElement("span");
      right.className = "ks-ht-right";
      if (model.right.mono) right.setAttribute("data-mono", "true");
      right.textContent = model.right.text;
      head.appendChild(right);
    }

    nodes.push(head);
  }

  if (model.title) {
    const titleEl = doc.createElement("div");
    titleEl.className = "ks-ht-title";
    titleEl.textContent = model.title;
    nodes.push(titleEl);
  }

  if (model.body) {
    const bodyEl = doc.createElement("div");
    bodyEl.className = "ks-ht-body";
    bodyEl.textContent = model.body;
    nodes.push(bodyEl);
  }

  if (model.meta && model.meta.length > 0) {
    const foot = doc.createElement("div");
    foot.className = "ks-ht-foot";
    for (const row of model.meta) {
      const action = row.action;
      let rowEl: HTMLElement;
      if (action) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "ks-ht-meta-row is-link";
        btn.setAttribute("data-ht-action-idx", String(actions.length));
        actions.push(action);
        rowEl = btn;
      } else {
        rowEl = doc.createElement("div");
        rowEl.className = "ks-ht-meta-row";
      }
      if (row.icon) {
        const iconSpan = doc.createElement("span");
        iconSpan.className = "ks-ht-meta-icon";
        iconSpan.setAttribute("aria-hidden", "true");
        iconSpan.innerHTML = Icons[row.icon];
        rowEl.appendChild(iconSpan);
      }
      const textSpan = doc.createElement("span");
      textSpan.className = "ks-ht-meta-text";
      if (row.mono) textSpan.setAttribute("data-mono", "true");
      textSpan.textContent = row.text;
      rowEl.appendChild(textSpan);
      if (row.secondary) {
        const secSpan = doc.createElement("span");
        secSpan.className = "ks-ht-meta-secondary";
        secSpan.textContent = row.secondary;
        rowEl.appendChild(secSpan);
      }
      if (action) {
        const arrowSpan = doc.createElement("span");
        arrowSpan.className = "ks-ht-meta-arrow";
        arrowSpan.setAttribute("aria-hidden", "true");
        arrowSpan.innerHTML = Icons.chevronDown;
        rowEl.appendChild(arrowSpan);
      }
      foot.appendChild(rowEl);
    }
    nodes.push(foot);
  }

  tipEl.setAttribute("data-interactive", actions.length > 0 ? "true" : "false");
  tipEl.replaceChildren(...nodes);
  return actions;
}

let activeAnchor: HTMLElement | null = null;
const wiredRoots = new WeakSet<Document | HTMLElement>();
const pendingHideTimers = new WeakMap<Document, ReturnType<typeof setTimeout>>();

function cancelHudTooltipHideTimer(doc: Document): void {
  const timer = pendingHideTimers.get(doc);
  if (timer !== undefined) {
    clearTimeout(timer);
    pendingHideTimers.delete(doc);
  }
}

function restoreNativeTitle(el: HTMLElement): void {
  if (el.dataset.ksStashedTitle !== undefined) {
    el.setAttribute("title", el.dataset.ksStashedTitle);
    delete el.dataset.ksStashedTitle;
  }
}

function stashNativeTitle(el: HTMLElement): void {
  if (el.hasAttribute("title")) {
    el.dataset.ksStashedTitle = el.getAttribute("title") ?? "";
    el.removeAttribute("title");
  }
}

export function hideHudTooltip(doc: Document = document): void {
  if (typeof doc !== "undefined") {
    cancelHudTooltipHideTimer(doc);
  }
  if (activeAnchor) {
    restoreNativeTitle(activeAnchor);
    activeAnchor = null;
  }
  if (typeof doc === "undefined") return;
  const tipEl = doc.getElementById(HUD_TOOLTIP_ID);
  if (tipEl) {
    tipEl.classList.remove("visible");
    tipEl.setAttribute("data-interactive", "false");
    tipEl.setAttribute("aria-hidden", "true");
  }
}

export function wireHudTooltips(
  rootOrOptions: Document | HTMLElement | WireHudTooltipsOptions = document,
): () => void {
  const options: WireHudTooltipsOptions =
    rootOrOptions instanceof Node ? { root: rootOrOptions } : rootOrOptions;
  const root = options.root ?? document;
  const hideDelayMs = Math.max(0, options.hideDelayMs ?? HUD_TOOLTIP_HIDE_DELAY_MS);
  const onAction = options.onAction;

  if (typeof document === "undefined" || wiredRoots.has(root)) {
    return () => {};
  }
  wiredRoots.add(root);
  const doc = root instanceof Document ? root : root.ownerDocument ?? document;
  const win = doc.defaultView;
  let currentActions: HudTooltipAction[] = [];

  const isInteractiveTipVisible = (tipEl: HTMLElement | null): boolean =>
    Boolean(tipEl?.classList.contains("visible") && tipEl.getAttribute("data-interactive") === "true");

  const hideNow = (): void => {
    currentActions = [];
    hideHudTooltip(doc);
  };

  const scheduleHide = (): void => {
    cancelHudTooltipHideTimer(doc);
    if (hideDelayMs === 0) {
      hideNow();
      return;
    }
    const timer = setTimeout(() => {
      pendingHideTimers.delete(doc);
      hideNow();
    }, hideDelayMs);
    pendingHideTimers.set(doc, timer);
  };

  const showForAnchor = (anchor: HTMLElement): void => {
    cancelHudTooltipHideTimer(doc);
    const model = resolveHudTooltipModel(anchor);
    if (!model) {
      hideNow();
      return;
    }

    const tipEl = doc.getElementById(HUD_TOOLTIP_ID);
    if (!tipEl) return;

    if (activeAnchor && activeAnchor !== anchor) {
      restoreNativeTitle(activeAnchor);
    }
    activeAnchor = anchor;
    stashNativeTitle(anchor);

    currentActions = renderHudTooltipContent(tipEl, model);
    tipEl.setAttribute("aria-hidden", "false");

    const rect = anchor.getBoundingClientRect();
    const fallbackWidth = model.layout === "card" ? 280 : 180;
    const fallbackHeight = model.layout === "card" ? 84 : 28;
    const tipWidth = tipEl.offsetWidth || fallbackWidth;
    const tipHeight = tipEl.offsetHeight || fallbackHeight;
    const winW = win?.innerWidth || 1280;
    const winH = win?.innerHeight || 800;

    const pos = computeHudTooltipPosition({
      anchorRect: rect,
      tipWidth,
      tipHeight,
      viewportWidth: winW,
      viewportHeight: winH,
    });

    tipEl.style.left = `${pos.left}px`;
    tipEl.style.top = `${pos.top}px`;
    tipEl.setAttribute("data-placement", pos.placement);
    tipEl.classList.add("visible");
  };

  const onMouseOver = (ev: Event): void => {
    const mouseEv = ev as MouseEvent;
    const targetEl = mouseEv.target instanceof Element ? mouseEv.target : null;
    const tipEl = doc.getElementById(HUD_TOOLTIP_ID);
    if (targetEl && tipEl && tipEl.contains(targetEl) && isInteractiveTipVisible(tipEl)) {
      cancelHudTooltipHideTimer(doc);
      return;
    }
    const anchor = targetEl?.closest<HTMLElement>("[data-ks-tooltip]") ?? null;
    if (!anchor) {
      if (activeAnchor) {
        if (isInteractiveTipVisible(tipEl) && hideDelayMs > 0) {
          if (!pendingHideTimers.has(doc)) {
            scheduleHide();
          }
        } else {
          hideNow();
        }
      }
      return;
    }
    cancelHudTooltipHideTimer(doc);
    if (anchor !== activeAnchor || !tipEl?.classList.contains("visible")) {
      showForAnchor(anchor);
    }
  };

  const onMouseOut = (ev: Event): void => {
    if (!activeAnchor) return;
    const mouseEv = ev as MouseEvent;
    const related = mouseEv.relatedTarget;
    if (related instanceof Node && activeAnchor.contains(related)) {
      cancelHudTooltipHideTimer(doc);
      return;
    }
    const tipEl = doc.getElementById(HUD_TOOLTIP_ID);
    if (related instanceof Node && tipEl?.contains(related)) {
      cancelHudTooltipHideTimer(doc);
      return;
    }
    const nextAnchor =
      related instanceof Element ? related.closest<HTMLElement>("[data-ks-tooltip]") : null;
    if (!nextAnchor) {
      if (isInteractiveTipVisible(tipEl)) {
        scheduleHide();
      } else {
        hideNow();
      }
    }
  };

  const onFocusIn = (ev: Event): void => {
    const targetEl = ev.target instanceof Element ? ev.target : null;
    const tipEl = doc.getElementById(HUD_TOOLTIP_ID);
    if (targetEl && tipEl && tipEl.contains(targetEl) && activeAnchor) {
      cancelHudTooltipHideTimer(doc);
      return;
    }
    const anchor = targetEl?.closest<HTMLElement>("[data-ks-tooltip]") ?? null;
    if (anchor) {
      showForAnchor(anchor);
    }
  };

  const onFocusOut = (ev: Event): void => {
    if (!activeAnchor) return;
    const focusEv = ev as FocusEvent;
    const related = focusEv.relatedTarget;
    if (related instanceof Node && activeAnchor.contains(related)) {
      cancelHudTooltipHideTimer(doc);
      return;
    }
    const tipEl = doc.getElementById(HUD_TOOLTIP_ID);
    if (related instanceof Node && tipEl?.contains(related)) {
      cancelHudTooltipHideTimer(doc);
      return;
    }
    if (isInteractiveTipVisible(tipEl)) {
      scheduleHide();
    } else {
      hideNow();
    }
  };

  const onScroll = (): void => {
    hideNow();
  };

  const onMouseDown = (ev: Event): void => {
    const tipEl = doc.getElementById(HUD_TOOLTIP_ID);
    if (tipEl && ev.target instanceof Node && tipEl.contains(ev.target)) {
      return;
    }
    hideNow();
  };

  const onClick = (ev: Event): void => {
    const targetEl = ev.target instanceof Element ? ev.target : null;
    const tipEl = doc.getElementById(HUD_TOOLTIP_ID);
    if (!targetEl || !tipEl || !tipEl.contains(targetEl)) return;
    const linkEl = targetEl.closest<HTMLElement>("[data-ht-action-idx]");
    if (!linkEl) return;
    const rawIdx = linkEl.getAttribute("data-ht-action-idx");
    const idx = rawIdx === null ? Number.NaN : Number(rawIdx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= currentActions.length) return;
    ev.preventDefault();
    ev.stopPropagation();
    const action = currentActions[idx];
    const originAnchor = activeAnchor;
    hideNow();
    if (action.kind === "trigger_anchor") {
      originAnchor?.click();
      return;
    }
    if (onAction) {
      void Promise.resolve(onAction(action)).catch((err) => {
        console.error("HUD tooltip action failed:", err);
      });
    }
  };

  const onKeyDown = (ev: Event): void => {
    if ((ev as KeyboardEvent).key === "Escape") {
      hideNow();
    }
  };

  const onWindowBlur = (): void => {
    hideNow();
  };

  root.addEventListener("mouseover", onMouseOver);
  root.addEventListener("mouseout", onMouseOut);
  root.addEventListener("focusin", onFocusIn);
  root.addEventListener("focusout", onFocusOut);
  root.addEventListener("scroll", onScroll, { capture: true, passive: true });
  root.addEventListener("mousedown", onMouseDown);
  root.addEventListener("click", onClick);
  root.addEventListener("keydown", onKeyDown);
  win?.addEventListener("blur", onWindowBlur);

  return () => {
    root.removeEventListener("mouseover", onMouseOver);
    root.removeEventListener("mouseout", onMouseOut);
    root.removeEventListener("focusin", onFocusIn);
    root.removeEventListener("focusout", onFocusOut);
    root.removeEventListener("scroll", onScroll, true);
    root.removeEventListener("mousedown", onMouseDown);
    root.removeEventListener("click", onClick);
    root.removeEventListener("keydown", onKeyDown);
    win?.removeEventListener("blur", onWindowBlur);
    wiredRoots.delete(root);
    hideNow();
  };
}
