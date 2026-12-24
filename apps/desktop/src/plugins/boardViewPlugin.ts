// Bundled Causal Board plugin (`ext.board-view`, `docs/modules/plugin-kernel.md` §3):
// multi-axis causal slices (`flow` | `triage` | `document` | `maturity`), quick filters, live search,
// cross-column causal spotlight, Hover Peek + Floating Inspector integration, safe maturity/role
// drag-and-drop, and dual-axis DOM windowing (`<16ms` on `stress-10k`).
// Constructs all DOM safely via `createElement` + `textContent` and SVG via `createElementNS`.
import { I18N_EN } from "../workbench/core/i18nEn.ts";
import { I18N_ZH } from "../workbench/core/i18nZh.ts";
import { nodeSelectionKey, selectionNodeId, selectionNodeRef } from "../workbench/canvas/nodeIdentity.ts";
import { matchesScope, projectScope, type ProjectScope } from "../workbench/core/projectScope.ts";
import { isNodeClass, resolveNodeKindLabel } from "../modeCatalog.ts";
import type {
  ModeSchemaManifest,
  NodeClass,
  NodeSpatialLayout,
  WorkbenchSnapshot,
} from "../types.ts";
import {
  type BoardDensity,
  type BoardGroupBy,
  type BoardProjectIndex,
  type BoardQuickFilter,
  type BoardSliceProjection,
  type BoardSortBy,
  type BoardVisibleCard,
  type BoardVisibleColumn,
  boardSliceKey,
  buildBoardProjectIndex,
  consumePendingBoardViewIntent,
  loadBoardViewPrefs,
  projectBoardColumns,
  saveBoardViewPrefs,
} from "./boardViewModel.ts";
import {
  type CanvasNodeDecoratorResult,
  type CanvasViewApi,
  type CanvasViewHandle,
  type CanvasViewSize,
  type CanvasViewState,
  type CanvasViewTokens,
  type KeystavePluginDefinition,
  defineKeystavePlugin,
} from "./pluginContracts.ts";

export {
  buildBoardProjectIndex,
  consumePendingBoardViewIntent,
  loadBoardViewPrefs,
  projectBoardColumns,
  saveBoardViewPrefs,
  setPendingBoardViewIntent,
  type BoardDensity,
  type BoardGroupBy,
  type BoardIndexedCard,
  type BoardIndexedDoc,
  type BoardProjectIndex,
  type BoardQuickFilter,
  type BoardSliceCounts,
  type BoardSliceProjection,
  type BoardSortBy,
  type BoardViewIntent,
  type BoardViewPrefs,
  type BoardVisibleCard,
  type BoardVisibleColumn,
} from "./boardViewModel.ts";

export const BOARD_PAD_X = 16;
export const BOARD_COL_WIDTH = 284;
export const BOARD_COL_GAP = 12;
export const BOARD_COL_STRIDE = BOARD_COL_WIDTH + BOARD_COL_GAP;
export const BOARD_COL_OVERSCAN = 2;

export const BOARD_COL_HEADER_HEIGHT = 44;
export const BOARD_COL_LIST_PAD_Y = 8;
export const BOARD_CARD_HEIGHT = 118;
export const BOARD_CARD_GAP = 8;
export const BOARD_CARD_STRIDE = BOARD_CARD_HEIGHT + BOARD_CARD_GAP;
export const BOARD_COMPACT_CARD_HEIGHT = 78;
export const BOARD_COMPACT_CARD_GAP = 6;
export const BOARD_COMPACT_CARD_STRIDE = BOARD_COMPACT_CARD_HEIGHT + BOARD_COMPACT_CARD_GAP;
export const BOARD_CARD_OVERSCAN = 3;

const DEFAULT_VIEWPORT_W = 1080;
const DEFAULT_VIEWPORT_H = 680;
const PULSE_DURATION_MS = 900;
const SVG_NS = "http://www.w3.org/2000/svg";

const GROUP_OPTIONS: readonly { id: BoardGroupBy; zh: string; en: string; keyHint: string }[] = [
  { id: "flow", zh: "思考流", en: "Flow", keyHint: "1" },
  { id: "triage", zh: "真值治理", en: "Triage", keyHint: "2" },
  { id: "document", zh: "文档卷宗", en: "Docs", keyHint: "3" },
  { id: "maturity", zh: "成熟度", en: "Stage", keyHint: "4" },
];

const SORT_ORDER: readonly BoardSortBy[] = ["order", "time", "impact", "risk"];

function cardMetricsForDensity(density: BoardDensity): {
  height: number;
  gap: number;
  stride: number;
} {
  return density === "compact"
    ? {
        height: BOARD_COMPACT_CARD_HEIGHT,
        gap: BOARD_COMPACT_CARD_GAP,
        stride: BOARD_COMPACT_CARD_STRIDE,
      }
    : {
        height: BOARD_CARD_HEIGHT,
        gap: BOARD_CARD_GAP,
        stride: BOARD_CARD_STRIDE,
      };
}

/** Visible column range `[startCol, endCol)` with overscan for horizontal windowing. */
export function computeBoardVisibleColumnRange(
  scrollLeft: number,
  viewportWidth: number,
  columnCount: number,
): { startCol: number; endCol: number } {
  if (columnCount <= 0) return { startCol: 0, endCol: 0 };
  const safeScroll = Math.max(0, Number.isFinite(scrollLeft) ? scrollLeft : 0);
  const safeWidth = Math.max(
    BOARD_COL_WIDTH,
    Number.isFinite(viewportWidth) ? viewportWidth : DEFAULT_VIEWPORT_W,
  );
  const firstVisible = Math.floor(Math.max(0, safeScroll - BOARD_PAD_X) / BOARD_COL_STRIDE);
  const lastVisible = Math.floor(
    Math.max(0, safeScroll + safeWidth - BOARD_PAD_X) / BOARD_COL_STRIDE,
  );
  const startCol = Math.max(0, firstVisible - BOARD_COL_OVERSCAN);
  const endCol = Math.min(columnCount, Math.max(startCol + 1, lastVisible + 1 + BOARD_COL_OVERSCAN));
  return { startCol, endCol };
}

/** Visible card range `[startRow, endRow)` with overscan for a column's vertical viewport. */
export function computeBoardVisibleCardRange(
  scrollTop: number,
  listHeight: number,
  cardCount: number,
  cardStride = BOARD_CARD_STRIDE,
  cardHeight = BOARD_CARD_HEIGHT,
): { startRow: number; endRow: number } {
  if (cardCount <= 0) return { startRow: 0, endRow: 0 };
  const safeScroll = Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0);
  const safeHeight = Math.max(
    cardHeight,
    Number.isFinite(listHeight) ? listHeight : DEFAULT_VIEWPORT_H,
  );
  const firstVisible = Math.floor(Math.max(0, safeScroll - BOARD_COL_LIST_PAD_Y) / cardStride);
  const lastVisible = Math.floor(
    Math.max(0, safeScroll + safeHeight - BOARD_COL_LIST_PAD_Y) / cardStride,
  );
  const startRow = Math.max(0, firstVisible - BOARD_CARD_OVERSCAN);
  const endRow = Math.min(cardCount, Math.max(startRow + 1, lastVisible + 1 + BOARD_CARD_OVERSCAN));
  return { startRow, endRow };
}

function formatBoardNodeKindLabel(
  kindKey: string,
  lang: "zh" | "en",
  modeOrSchema?: ModeSchemaManifest | string | null,
): string {
  const resolved = resolveNodeKindLabel(kindKey, modeOrSchema, lang);
  return lang === "en" ? resolved.toUpperCase() : resolved;
}

// ── DOM Element Factory & Windowed Board View Controller ──

function createHeadlessElement(tag: string): HTMLElement {
  const children: HTMLElement[] = [];
  const attrs = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const classes = new Set<string>();
  let text = "";
  const el: Record<string, unknown> = {
    tagName: tag.toUpperCase(),
    className: "",
    tabIndex: -1,
    scrollLeft: 0,
    scrollTop: 0,
    clientWidth: DEFAULT_VIEWPORT_W,
    clientHeight: DEFAULT_VIEWPORT_H,
    value: "",
    hidden: false,
    draggable: false,
    dataset,
    children,
    childNodes: children,
    classList: {
      add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
      toggle: (c: string, force?: boolean) => {
        const on = force === undefined ? !classes.has(c) : force;
        if (on) classes.add(c);
        else classes.delete(c);
        return on;
      },
      contains: (c: string) => classes.has(c),
    },
    style: {
      setProperty() {},
      removeProperty() {},
    },
    get textContent() {
      return text;
    },
    set textContent(v: string) {
      text = String(v ?? "");
    },
    setAttribute(k: string, v: string) {
      attrs.set(k, String(v));
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        dataset[camel] = String(v);
      }
    },
    getAttribute(k: string) {
      return attrs.get(k) ?? null;
    },
    removeAttribute(k: string) {
      attrs.delete(k);
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        delete dataset[camel];
      }
    },
    append(...nodes: HTMLElement[]) {
      for (const n of nodes) children.push(n);
    },
    appendChild(child: HTMLElement) {
      children.push(child);
      return child;
    },
    remove() {},
    replaceChildren(...nodes: HTMLElement[]) {
      children.length = 0;
      children.push(...nodes);
    },
    addEventListener() {},
    removeEventListener() {},
    focus() {},
    blur() {},
    closest() {
      return null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
  };
  return el as unknown as HTMLElement;
}

type BoardIconKind =
  | "plus"
  | "search"
  | "check"
  | "locate"
  | "doc"
  | "agent"
  | "density"
  | "close"
  | "sort"
  | "back"
  | "grip";

function createBoardSvgIcon(realDoc: Document | null, kind: BoardIconKind, size = 12): HTMLElement {
  if (!realDoc || typeof realDoc.createElementNS !== "function") {
    return createHeadlessElement("svg");
  }
  const svg = realDoc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "ks-svg-icon ks-board-icon");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  const addPath = (d: string) => {
    const p = realDoc.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  };
  const addCircle = (cx: string, cy: string, r: string, filled = false) => {
    const c = realDoc.createElementNS(SVG_NS, "circle");
    c.setAttribute("cx", cx);
    c.setAttribute("cy", cy);
    c.setAttribute("r", r);
    if (filled) {
      c.setAttribute("fill", "currentColor");
      c.setAttribute("stroke", "none");
    }
    svg.appendChild(c);
  };
  const addRect = (x: string, y: string, w: string, h: string, rx: string) => {
    const r = realDoc.createElementNS(SVG_NS, "rect");
    r.setAttribute("x", x);
    r.setAttribute("y", y);
    r.setAttribute("width", w);
    r.setAttribute("height", h);
    r.setAttribute("rx", rx);
    svg.appendChild(r);
  };

  if (kind === "plus") {
    addPath("M5 12h14");
    addPath("M12 5v14");
  } else if (kind === "search") {
    addCircle("11", "11", "7");
    addPath("m20 20-3.5-3.5");
  } else if (kind === "check") {
    addPath("M20 6 9 17l-5-5");
  } else if (kind === "locate") {
    addCircle("12", "12", "8");
    addCircle("12", "12", "3");
    addPath("M12 2v2");
    addPath("M12 20v2");
    addPath("M2 12h2");
    addPath("M20 12h2");
  } else if (kind === "doc") {
    addPath("M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z");
    addPath("M14 3v5a1 1 0 0 0 1 1h5");
    addPath("M8 13h8");
    addPath("M8 17h5");
  } else if (kind === "agent") {
    addPath("M4 12a8 8 0 0 1 16 0c0 4.418-3.582 8-8 8a8.96 8.96 0 0 1-4.12-.996L4 20l.996-3.88A7.96 7.96 0 0 1 4 12Z");
    addPath("M8 11h8");
    addPath("M8 14.5h5");
  } else if (kind === "density") {
    addRect("4", "5", "16", "4", "1.5");
    addRect("4", "12", "16", "7", "1.5");
  } else if (kind === "sort") {
    addPath("M4 7h11");
    addPath("M4 12h8");
    addPath("M4 17h5");
    addPath("m17 17 3-3m-3 3-3-3m3 3V7");
  } else if (kind === "back") {
    addPath("M19 12H5");
    addPath("m12 19-7-7 7-7");
  } else if (kind === "grip") {
    addCircle("9", "6", "1.2", true);
    addCircle("15", "6", "1.2", true);
    addCircle("9", "12", "1.2", true);
    addCircle("15", "12", "1.2", true);
    addCircle("9", "18", "1.2", true);
    addCircle("15", "18", "1.2", true);
  } else {
    addPath("M18 6 6 18");
    addPath("m6 6 12 12");
  }

  return svg as unknown as HTMLElement;
}

function formatMaturityShortLabel(maturity: string | undefined, lang: "zh" | "en"): string {
  if (maturity === "draft") return lang === "zh" ? "草案" : "Draft";
  if (maturity === "settled") return lang === "zh" ? "已定稿" : "Settled";
  return lang === "zh" ? "推演中" : "Working";
}

function formatDropColumnAction(
  col: BoardVisibleColumn,
  groupBy: BoardGroupBy,
  lang: "zh" | "en",
  hovered: boolean,
): string {
  if (groupBy === "maturity" && col.dropMaturity) {
    const lbl = formatMaturityShortLabel(col.dropMaturity, lang);
    return hovered
      ? lang === "zh"
        ? `松开以设为「${lbl}」`
        : `Release → Mark ${lbl}`
      : lang === "zh"
        ? `拖入此处 → 设为「${lbl}」`
        : `Drop → Mark ${lbl}`;
  }
  return hovered
    ? lang === "zh"
      ? `松开以改为「${col.title}」`
      : `Release → Change to ${col.title}`
    : lang === "zh"
      ? `拖入此处 → 改为「${col.title}」`
      : `Drop → Change to ${col.title}`;
}

interface BoardChipDom {
  el: HTMLElement;
  avatarWrapEl: HTMLElement;
  avatarImgEl: HTMLElement;
  labelEl: HTMLElement;
  lastText: string;
  lastEntityName: string;
  lastAvatarUri: string;
  lastActive: boolean;
}

interface MountedCardDom {
  key: string;
  el: HTMLElement;
  dragGripEl: HTMLElement;
  dotEl: HTMLElement;
  typeEl: HTMLElement;
  maturityEl: HTMLElement;
  docTagBtn: HTMLElement;
  causalBadgeEl: HTMLElement;
  causalTextEl: HTMLElement;
  statusBadgeEl: HTMLElement;
  branchBadgeEl: HTMLElement;
  branchTextEl: HTMLElement;
  decBadgeEl: HTMLElement;
  decTextEl: HTMLElement;
  sliceBadgeEl: HTMLElement;
  dateEl: HTMLElement;
  actionsEl: HTMLElement;
  revalidateBtn: HTMLElement;
  locateBtn: HTMLElement;
  openDocBtn: HTMLElement;
  bodyEl: HTMLElement;
  footEl: HTMLElement;
  chipsEl: HTMLElement;
  chipEls: BoardChipDom[];
  footRightEl: HTMLElement;
  degEl: HTMLElement;
  srcBtn: HTMLElement;
  lastTranslateY: number;
  lastNodeId: string;
  lastBranchId: string;
  lastCaseId: string;
  lastDocRelPath: string;
  lastDocTagKey: string;
  lastLang: "zh" | "en" | "";
  lastTypeKey: string;
  lastMaturityKey: string;
  lastStatus: string;
  lastStatusBadgeKey: string;
  lastSelectedStr: string;
  lastFocusedStr: string;
  lastHoveredStr: string;
  lastPulsedStr: string;
  lastSpotlightKey: string;
  lastEntityMatchKey: string;
  lastCausalKey: string;
  lastSelectableStr: string;
  lastDimmedStr: string;
  lastDraggableKey: string;
  lastDragGripKey: string;
  lastDotColor: string;
  lastBranchBadgeKey: string;
  lastDecKey: string;
  lastSliceKey: string;
  lastRingColor: string;
  lastEventDate: string;
  lastBodyText: string;
  lastChipsKey: string;
  lastDegText: string;
  lastSrcKey: string;
  lastActionsKey: string;
}

interface MountedColumnDom {
  id: string;
  mounted: boolean;
  el: HTMLElement;
  headEl: HTMLElement;
  titleBtnEl: HTMLElement;
  tierDotEl: HTMLElement;
  titleEl: HTMLElement;
  countsEl: HTMLElement;
  totalPillEl: HTMLElement;
  stalePillBtn: HTMLElement;
  staleDotEl: HTMLElement;
  staleCountEl: HTMLElement;
  falsifiedPillBtn: HTMLElement;
  falsifiedDotEl: HTMLElement;
  falsifiedCountEl: HTMLElement;
  addBtnEl: HTMLElement;
  dropBannerEl: HTMLElement;
  dropDotEl: HTMLElement;
  dropTextEl: HTMLElement;
  scrollEl: HTMLElement;
  spacerEl: HTMLElement;
  cards: Map<string, MountedCardDom>;
  lastTranslateX: number;
  lastColKey: string;
  lastTitle: string;
  lastTierColor: string;
  lastDimmedStr: string;
  lastSelectableStr: string;
  lastTotalStr: string;
  lastStaleKey: string;
  lastFalsifiedKey: string;
  lastAddKey: string;
  lastSpacerH: number;
}

function resolveBranchAccentHex(
  branchId: string,
  tokens: CanvasViewTokens,
  branchOrder: readonly string[],
): string {
  if (!branchId || branchId === "main") return tokens.theme["accent.primary"];
  const palette = tokens.branches;
  if (palette.length === 0) return "#818CF8";
  const idx = branchOrder.indexOf(branchId);
  if (idx >= 0) {
    return palette[idx % palette.length].accent;
  }
  let h = 2166136261;
  for (let i = 0; i < branchId.length; i++) {
    h ^= branchId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return palette[(h >>> 0) % palette.length].accent;
}

function selectedKeys(state: CanvasViewState) {
  return state.selectedNodes?.map(n => nodeSelectionKey(n.nodeId, n.branchId)) ?? state.selectedNodeIds;
}

function focusKey(state: CanvasViewState) {
  const ref = state.focusedNode;
  return ref ? nodeSelectionKey(ref.nodeId, ref.branchId) : state.focusedNodeId;
}

function hoverKey(state: CanvasViewState) {
  const ref = state.hoveredNode;
  return ref ? nodeSelectionKey(ref.nodeId, ref.branchId) : state.hoveredNodeId;
}

function mountBoardView(host: HTMLElement, api: CanvasViewApi): CanvasViewHandle {
  const realDoc =
    (host as { ownerDocument?: Document | null }).ownerDocument ??
    (typeof document !== "undefined" ? document : null);
  const createEl = (tag: string, className?: string): HTMLElement => {
    const el = realDoc ? realDoc.createElement(tag) : createHeadlessElement(tag);
    if (className) el.className = className;
    return el;
  };

  let disposed = false;
  const initState = api.getState();
  let structuralBuildCount = 1;
  let indexedBranch = initState.branchId;
  let indexedCompare = initState.showAllWhatIfBranches;
  let projectIndex: BoardProjectIndex = buildBoardProjectIndex(api.getSnapshot(), initState);
  let sliceProjection: BoardSliceProjection | null = null;
  const selectKeys = (keys: readonly string[], pinDetail = false) => {
    if (api.selectNodes) api.selectNodes(keys.map(selectionNodeRef), { pinDetail });
    else api.select(keys.map(selectionNodeId), { pinDetail });
  };
  const locateKeys = (keys: readonly string[]) => {
    if (api.locateNodesOnSpatialCanvas) api.locateNodesOnSpatialCanvas(keys.map(selectionNodeRef));
    else api.locateOnSpatialCanvas?.(keys.map(selectionNodeId));
  };

  let lastProjectId = initState.projectId ?? "";
  let prefs = loadBoardViewPrefs(initState.projectId);
  let groupBy: BoardGroupBy = prefs.groupBy;
  let sortBy: BoardSortBy = prefs.sortBy;
  let density: BoardDensity = prefs.density;
  let quickFilter: BoardQuickFilter = "all";
  let searchQuery = "";
  let pendingFocusColumnId: string | null = null;

  const initialIntent = consumePendingBoardViewIntent();
  if (initialIntent) {
    if (initialIntent.groupBy) groupBy = initialIntent.groupBy;
    if (initialIntent.quickFilter) quickFilter = initialIntent.quickFilter;
    if (initialIntent.searchQuery !== undefined) searchQuery = initialIntent.searchQuery;
    if (initialIntent.focusColumnId) pendingFocusColumnId = initialIntent.focusColumnId;
  }

  let viewportW = host.clientWidth > 0 ? host.clientWidth : DEFAULT_VIEWPORT_W;
  let viewportH = host.clientHeight > 0 ? host.clientHeight : DEFAULT_VIEWPORT_H;
  let pulsedCardKey: string | null = null;
  let pulseTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingDroppedKey: string | null = null;
  let tabTransitionTimer: ReturnType<typeof setTimeout> | null = null;
  let mountRafId: number | null = null;
  let suppressClickTimer: ReturnType<typeof setTimeout> | null = null;

  const scrollTopByColId = new Map<string, number>();
  const statusCycleCursorByCol = new Map<string, number>();
  const mountedColumns = new Map<string, MountedColumnDom>();
  const columnPool: MountedColumnDom[] = [];
  const cardPool: MountedCardDom[] = [];
  const chipPool: BoardChipDom[] = [];
  let suppressColScroll = false;

  // Pointer-based Drag-and-Drop (avoids Tauri WebView native HTML5 DragDrop interception) & middle/space pan state
  let pointerDragCandidate: {
    origin: ProjectScope;
    pointerId: number;
    cleanId: string;
    caseId: string;
    branchId: string;
    sourceColId: string;
    sourceLabel: string;
    dotColor: string;
    snippet: string;
    cardEl: HTMLElement;
    startX: number;
    startY: number;
  } | null = null;
  let activeDragCard: {
    origin: ProjectScope;
    pointerId: number;
    cleanId: string;
    caseId: string;
    branchId: string;
    sourceColId: string;
    sourceLabel: string;
    cardEl: HTMLElement;
  } | null = null;
  let dragGhostEl: HTMLElement | null = null;
  let suppressNextClick = false;
  let lastHoveredDropColId: string | null = null;
  let isSpaceHeld = false;
  let panDragSession: { startX: number; startScrollLeft: number } | null = null;

  // ── Root & Toolbar DOM ──
  const rootEl = createEl("div", "ks-board-root");
  rootEl.setAttribute("data-board-group", groupBy);
  rootEl.setAttribute("data-board-density", density);

  const toolbarEl = createEl("div", "ks-board-toolbar");

  const groupSegEl = createEl("div", "ks-board-group-seg");
  groupSegEl.setAttribute("role", "tablist");
  const segSliderEl = createEl("span", "ks-board-seg-slider");
  segSliderEl.setAttribute("data-slot", "tab-slider");
  segSliderEl.setAttribute("aria-hidden", "true");
  groupSegEl.appendChild(segSliderEl);
  const groupBtns = new Map<BoardGroupBy, HTMLElement>();
  for (const opt of GROUP_OPTIONS) {
    const btn = createEl("button", "ks-board-seg-btn");
    (btn as HTMLButtonElement).type = "button";
    btn.setAttribute("role", "tab");
    btn.setAttribute("data-board-group", opt.id);
    groupBtns.set(opt.id, btn);
    groupSegEl.appendChild(btn);
  }

  const filterBarEl = createEl("div", "ks-board-filter-chips");
  const filterSliderEl = createEl("span", "ks-board-filter-slider");
  filterSliderEl.setAttribute("data-slot", "tab-slider");
  filterSliderEl.setAttribute("aria-hidden", "true");
  filterBarEl.appendChild(filterSliderEl);
  const filterSpecs: Array<{ id: BoardQuickFilter }> = [
    { id: "all" },
    { id: "stale" },
    { id: "ungrounded" },
    { id: "falsified" },
    { id: "whatif_changed" },
  ];
  const filterBtns = new Map<BoardQuickFilter, { btn: HTMLElement; labelEl: HTMLElement; countEl: HTMLElement }>();
  for (const spec of filterSpecs) {
    const btn = createEl("button", "ks-board-filter-chip");
    (btn as HTMLButtonElement).type = "button";
    btn.setAttribute("data-board-filter", spec.id);
    const dot = createEl("span", "ks-board-filter-dot");
    const labelEl = createEl("span", "ks-board-filter-label");
    const countEl = createEl("span", "ks-board-filter-count");
    if (spec.id !== "all") {
      btn.append(dot, labelEl, countEl);
    } else {
      btn.append(labelEl, countEl);
    }
    filterBtns.set(spec.id, { btn, labelEl, countEl });
    filterBarEl.appendChild(btn);
  }

  const toolbarRightEl = createEl("div", "ks-board-toolbar-right");
  const searchWrapEl = createEl("div", "ks-board-search-wrap");
  const searchIconEl = createBoardSvgIcon(realDoc, "search", 12);
  const searchInputEl = createEl("input", "ks-board-search-input") as HTMLInputElement;
  searchInputEl.type = "text";
  searchInputEl.value = searchQuery;
  const searchClearBtn = createEl("button", "ks-board-search-clear");
  (searchClearBtn as HTMLButtonElement).type = "button";
  searchClearBtn.hidden = !searchQuery;
  searchClearBtn.appendChild(createBoardSvgIcon(realDoc, "close", 10));
  searchWrapEl.append(searchIconEl, searchInputEl, searchClearBtn);

  const sortBtn = createEl("button", "ks-board-tool-btn");
  (sortBtn as HTMLButtonElement).type = "button";
  sortBtn.setAttribute("data-board-action", "cycle-sort");
  const sortLabelEl = createEl("span");
  sortBtn.append(createBoardSvgIcon(realDoc, "sort", 12), sortLabelEl);

  const densityBtn = createEl("button", "ks-board-tool-btn");
  (densityBtn as HTMLButtonElement).type = "button";
  densityBtn.setAttribute("data-board-action", "toggle-density");
  const densityLabelEl = createEl("span");
  densityBtn.append(createBoardSvgIcon(realDoc, "density", 12), densityLabelEl);

  const backCanvasBtn = createEl("button", "ks-board-tool-btn");
  (backCanvasBtn as HTMLButtonElement).type = "button";
  backCanvasBtn.setAttribute("data-board-action", "back-canvas");
  const backCanvasLabelEl = createEl("span");
  backCanvasBtn.append(createBoardSvgIcon(realDoc, "back", 12), backCanvasLabelEl);

  toolbarRightEl.append(searchWrapEl, sortBtn, densityBtn, backCanvasBtn);
  toolbarEl.append(groupSegEl, filterBarEl, toolbarRightEl);

  const jumpRailEl = createEl("div", "ks-board-jump-rail");
  jumpRailEl.hidden = true;

  const viewportEl = createEl("div", "ks-board-viewport");
  viewportEl.tabIndex = 0;
  viewportEl.setAttribute("data-board-plugin", "ext.board-view");
  viewportEl.setAttribute("data-structural-builds", String(structuralBuildCount));

  const trackEl = createEl("div", "ks-board-track");
  const emptyEl = createEl("div", "ks-board-empty");
  emptyEl.hidden = true;
  const emptyTitleEl = createEl("div", "ks-board-empty-title");
  const emptyDescEl = createEl("div", "ks-board-empty-desc");
  const emptyActionsEl = createEl("div", "ks-board-empty-actions");
  emptyEl.append(emptyTitleEl, emptyDescEl, emptyActionsEl);

  trackEl.appendChild(emptyEl);
  viewportEl.appendChild(trackEl);

  // Floating selection bar
  const selectionBarEl = createEl("div", "ks-board-selection-bar");
  selectionBarEl.hidden = true;
  const selectionInfo = createEl("div", "ks-board-sel-info");
  const selectionCountEl = createEl("span", "ks-board-sel-count");
  selectionCountEl.setAttribute("role", "status");
  const selectionHintEl = createEl("span", "ks-board-sel-hint");
  const selectionShortHint = createEl("span", "ks-board-sel-short");
  selectionInfo.append(selectionCountEl, selectionHintEl, selectionShortHint);
  const selectionDiscussBtn = createEl("button", "ks-board-sel-btn primary");
  (selectionDiscussBtn as HTMLButtonElement).type = "button";
  selectionDiscussBtn.setAttribute("data-board-sel-action", "discuss");
  const selectionDiscussLabelEl = createEl("span");
  const selectionShortLabel = createEl("span", "ks-board-sel-short");
  selectionDiscussBtn.append(createBoardSvgIcon(realDoc, "agent", 12), selectionDiscussLabelEl, selectionShortLabel);
  const selectionMcpBtn = createEl("button", "ks-board-sel-btn");
  (selectionMcpBtn as HTMLButtonElement).type = "button";
  selectionMcpBtn.setAttribute("data-board-sel-action", "mcp");
  selectionMcpBtn.setAttribute("aria-haspopup", "dialog");
  selectionMcpBtn.hidden = !api.previewMcpSelection;

  const selectionLocateBtn = createEl("button", "ks-board-sel-btn");
  (selectionLocateBtn as HTMLButtonElement).type = "button";
  selectionLocateBtn.setAttribute("data-board-sel-action", "locate");
  const selectionLocateLabelEl = createEl("span");
  selectionLocateBtn.append(createBoardSvgIcon(realDoc, "locate", 12), selectionLocateLabelEl);

  const selectionClearBtn = createEl("button", "ks-board-sel-btn ghost");
  (selectionClearBtn as HTMLButtonElement).type = "button";
  selectionClearBtn.setAttribute("data-board-sel-action", "clear");

  const selectionClearLabel = createEl("span");
  const escKey = createEl("kbd");
  escKey.textContent = "Esc";
  selectionClearBtn.append(selectionClearLabel, escKey);
  selectionBarEl.append(selectionInfo, selectionDiscussBtn, selectionMcpBtn, selectionClearBtn, selectionLocateBtn);

  // Floating drag guide pill (visible only while dragging a card)
  const dragGuideEl = createEl("div", "ks-board-drag-guide");
  dragGuideEl.hidden = true;
  dragGuideEl.setAttribute("aria-live", "polite");
  const dragGuideDotEl = createEl("span", "ks-board-drag-guide-dot");
  const dragGuideTextEl = createEl("span", "ks-board-drag-guide-text");
  dragGuideEl.append(dragGuideDotEl, dragGuideTextEl);

  rootEl.append(toolbarEl, jumpRailEl, viewportEl, selectionBarEl, dragGuideEl);

  if (typeof (host as { replaceChildren?: (...n: HTMLElement[]) => void }).replaceChildren === "function") {
    host.replaceChildren(rootEl);
  } else {
    host.appendChild(rootEl);
  }

  let activeTokens = api.getTokens();
  const applyThemeTokens = (tokens: CanvasViewTokens) => {
    activeTokens = tokens;
    rootEl.style.setProperty("--ks-board-ground", tokens.theme["canvas.ground"]);
    rootEl.style.setProperty("--ks-board-card", tokens.theme["surface.card"]);
    rootEl.style.setProperty("--ks-board-card-raised", tokens.theme["surface.cardRaised"]);
    rootEl.style.setProperty("--ks-board-ink-primary", tokens.theme["ink.primary"]);
    rootEl.style.setProperty("--ks-board-ink-body", tokens.theme["ink.body"]);
    rootEl.style.setProperty("--ks-board-ink-muted", tokens.theme["ink.muted"]);
    rootEl.style.setProperty("--ks-board-ink-faint", tokens.theme["ink.faint"]);
    rootEl.style.setProperty("--ks-board-principle", tokens.theme["tier.principle"]);
    rootEl.style.setProperty("--ks-board-stale", tokens.status.stale);
    rootEl.style.setProperty("--ks-board-falsified", tokens.status.falsified);
    viewportEl.style.setProperty("--ks-board-ground", tokens.theme["canvas.ground"]);
    viewportEl.style.setProperty("--ks-board-card", tokens.theme["surface.card"]);
    viewportEl.style.setProperty("--ks-board-card-raised", tokens.theme["surface.cardRaised"]);
    viewportEl.style.setProperty("--ks-board-ink-primary", tokens.theme["ink.primary"]);
    viewportEl.style.setProperty("--ks-board-ink-body", tokens.theme["ink.body"]);
    viewportEl.style.setProperty("--ks-board-ink-muted", tokens.theme["ink.muted"]);
    viewportEl.style.setProperty("--ks-board-ink-faint", tokens.theme["ink.faint"]);
    viewportEl.style.setProperty("--ks-board-principle", tokens.theme["tier.principle"]);
    viewportEl.style.setProperty("--ks-board-stale", tokens.status.stale);
    viewportEl.style.setProperty("--ks-board-falsified", tokens.status.falsified);
  };
  applyThemeTokens(activeTokens);

  const persistBoardPrefs = (projectId: string | null) => {
    prefs = { groupBy, sortBy, density };
    saveBoardViewPrefs(projectId, prefs);
  };

  let activeHoveredKey: string | null = null;
  const clearBoardHover = () => {
    if (activeHoveredKey !== null || api.getState().hoveredNodeId !== null) {
      activeHoveredKey = null;
      api.hover(null);
    }
    api.hoverPeek?.(null);
  };

  const ensureSliceProjection = (state: CanvasViewState): BoardSliceProjection => {
    const snap = api.getSnapshot();
    const activeMode =
      snap?.active_mode_schema ??
      snap?.projects?.find((p) => p.project_id === snap?.active_project_id)?.mode ??
      "decision_os";
    const params = {
      index: projectIndex, api, structuralVersion: structuralBuildCount,
      state, groupBy, quickFilter, searchQuery, sortBy, modeSchema: activeMode,
    };
    if (!sliceProjection || sliceProjection.key !== boardSliceKey(params)) {
      sliceProjection = projectBoardColumns(params);
    }
    return sliceProjection;
  };

  const createChipDom = (): BoardChipDom => {
    const el = createEl("button", "ks-board-chip");
    (el as HTMLButtonElement).type = "button";
    const avatarWrapEl = createEl("span", "ks-board-chip-avatar");
    avatarWrapEl.hidden = true;
    const avatarImgEl = createEl("img", "ks-board-chip-avatar-img");
    avatarImgEl.setAttribute("width", "13");
    avatarImgEl.setAttribute("height", "13");
    avatarImgEl.setAttribute("alt", "");
    avatarImgEl.setAttribute("aria-hidden", "true");
    avatarImgEl.setAttribute("draggable", "false");
    avatarWrapEl.appendChild(avatarImgEl);
    const labelEl = createEl("span", "ks-board-chip-label");
    el.append(avatarWrapEl, labelEl);
    return {
      el,
      avatarWrapEl,
      avatarImgEl,
      labelEl,
      lastText: "",
      lastEntityName: "",
      lastAvatarUri: "",
      lastActive: false,
    };
  };

  const createBadge = (className = "ks-board-badge") => {
    const badge = createEl("span", `${className} ks-status-chip`);
    badge.dataset.size = "compact";
    badge.hidden = true;
    return badge;
  };

  const createCardDom = (key: string): MountedCardDom => {
    const el = createEl("article", "ks-board-card");
    const headEl = createEl("div", "ks-board-card-head");
    const metaLeftEl = createEl("div", "ks-board-card-meta-left");
    const dragGripEl = createEl("span", "ks-board-drag-grip");
    dragGripEl.hidden = true;
    dragGripEl.setAttribute("aria-hidden", "true");
    dragGripEl.appendChild(createBoardSvgIcon(realDoc, "grip", 11));
    const dotEl = createEl("span", "ks-board-dot");
    const typeEl = createEl("span", "ks-board-type");
    const maturityEl = createBadge("ks-board-maturity");
    const docTagBtn = createEl("button", "ks-board-doc-tag");
    (docTagBtn as HTMLButtonElement).type = "button";
    docTagBtn.hidden = true;
    metaLeftEl.append(dragGripEl, dotEl, typeEl, maturityEl, docTagBtn);

    const badgesEl = createEl("div", "ks-board-badges");
    const causalBadgeEl = createBadge();
    const causalTextEl = createEl("span");
    causalBadgeEl.append(causalTextEl);

    const statusBadgeEl = createBadge();
    const branchBadgeEl = createBadge("ks-board-badge ks-board-branch");
    const branchTextEl = createEl("span");
    branchBadgeEl.append(branchTextEl);

    const decBadgeEl = createBadge("ks-board-badge ks-board-decorator");
    const decTextEl = createEl("span");
    decBadgeEl.append(decTextEl);

    const sliceBadgeEl = createBadge();
    sliceBadgeEl.dataset.tone = "info";

    const dateEl = createEl("span", "ks-board-date");
    dateEl.hidden = true;

    badgesEl.append(statusBadgeEl, causalBadgeEl, decBadgeEl, branchBadgeEl, sliceBadgeEl);
    headEl.append(metaLeftEl, dateEl);

    const actionsEl = createEl("div", "ks-board-card-actions");
    const revalidateBtn = createEl("button", "ks-board-card-act-btn valid");
    (revalidateBtn as HTMLButtonElement).type = "button";
    revalidateBtn.setAttribute("data-card-action", "revalidate");
    revalidateBtn.hidden = true;
    revalidateBtn.appendChild(createBoardSvgIcon(realDoc, "check", 11));

    const locateBtn = createEl("button", "ks-board-card-act-btn");
    (locateBtn as HTMLButtonElement).type = "button";
    locateBtn.setAttribute("data-card-action", "locate");
    locateBtn.appendChild(createBoardSvgIcon(realDoc, "locate", 11));

    const openDocBtn = createEl("button", "ks-board-card-act-btn");
    (openDocBtn as HTMLButtonElement).type = "button";
    openDocBtn.setAttribute("data-card-action", "open-doc");
    openDocBtn.appendChild(createBoardSvgIcon(realDoc, "doc", 11));

    actionsEl.append(revalidateBtn, locateBtn, openDocBtn);

    const bodyEl = createEl("div", "ks-board-card-body");

    const footEl = createEl("div", "ks-board-card-foot");
    footEl.hidden = true;
    const chipsEl = createEl("div", "ks-board-chips");
    const footRightEl = createEl("div", "ks-board-foot-right");
    const degEl = createEl("span", "ks-board-deg");
    degEl.hidden = true;
    const srcBtn = createEl("button", "ks-board-src");
    (srcBtn as HTMLButtonElement).type = "button";
    srcBtn.hidden = true;
    footRightEl.append(degEl, srcBtn);
    footEl.append(chipsEl, footRightEl);

    const tailEl = createEl("div", "ks-board-card-tail");
    tailEl.append(badgesEl, footEl);
    el.append(headEl, actionsEl, bodyEl, tailEl);

    return {
      key,
      el,
      dragGripEl,
      dotEl,
      typeEl,
      maturityEl,
      docTagBtn,
      causalBadgeEl,
      causalTextEl,
      statusBadgeEl,
      branchBadgeEl,
      branchTextEl,
      decBadgeEl,
      decTextEl,
      sliceBadgeEl,
      dateEl,
      actionsEl,
      revalidateBtn,
      locateBtn,
      openDocBtn,
      bodyEl,
      footEl,
      chipsEl,
      chipEls: [],
      footRightEl,
      degEl,
      srcBtn,
      lastTranslateY: -1,
      lastNodeId: "",
      lastBranchId: "",
      lastCaseId: "",
      lastDocRelPath: "",
      lastDocTagKey: "",
      lastLang: "",
      lastTypeKey: "",
      lastMaturityKey: "",
      lastStatus: "",
      lastStatusBadgeKey: "",
      lastSelectedStr: "",
      lastFocusedStr: "",
      lastHoveredStr: "",
      lastPulsedStr: "",
      lastSpotlightKey: "",
      lastEntityMatchKey: "",
      lastCausalKey: "",
      lastSelectableStr: "",
      lastDimmedStr: "",
      lastDraggableKey: "",
      lastDragGripKey: "",
      lastDotColor: "",
      lastBranchBadgeKey: "",
      lastDecKey: "",
      lastSliceKey: "",
      lastRingColor: "",
      lastEventDate: "",
      lastBodyText: "",
      lastChipsKey: "",
      lastDegText: "",
      lastSrcKey: "",
      lastActionsKey: "",
    };
  };

  const renderColumnCards = (
    colDom: MountedColumnDom,
    colData: BoardVisibleColumn,
    state: CanvasViewState,
    resolveDecorators: (node: NodeSpatialLayout) => CanvasNodeDecoratorResult[],
    selectedSet: ReadonlySet<string>,
    spotlightSet: ReadonlySet<string> | null,
    cleanHighlightedEntity: string,
    branchOrder: readonly string[],
    causalAnchorId: string | null,
    causalNeighbors: ReadonlyMap<string, "upstream" | "downstream" | "falsifies"> | null,
    readOnlyVault: boolean,
    canDragInCurrentSlice: boolean,
    restoreScrollTop?: number,
  ): boolean => {
    const cards = colData.cards;
    const metrics = cardMetricsForDensity(density);
    const spacerH =
      cards.length > 0
        ? BOARD_COL_LIST_PAD_Y * 2 + cards.length * metrics.stride - metrics.gap
        : 0;
    if (colDom.lastSpacerH !== spacerH) {
      colDom.lastSpacerH = spacerH;
      colDom.spacerEl.style.height = `${spacerH}px`;
    }
    if (restoreScrollTop !== undefined) {
      suppressColScroll = true;
      colDom.scrollEl.scrollTop = restoreScrollTop;
      suppressColScroll = false;
    }

    const listH =
      colDom.scrollEl.clientHeight > 0
        ? colDom.scrollEl.clientHeight
        : Math.max(240, viewportH - BOARD_COL_HEADER_HEIGHT - 64);
    const { startRow, endRow } = computeBoardVisibleCardRange(
      colDom.scrollEl.scrollTop,
      listH,
      cards.length,
      metrics.stride,
      metrics.height,
    );

    const keepKeys = new Set<string>();
    for (let r = startRow; r < endRow; r++) {
      keepKeys.add(cards[r].key);
    }
    const reusableCards: MountedCardDom[] = [];
    for (const [key, mountedCard] of colDom.cards.entries()) {
      if (!keepKeys.has(key)) {
        colDom.cards.delete(key);
        reusableCards.push(mountedCard);
      }
    }
    let reuseCardIdx = 0;

    const snap = api.getSnapshot();
    const activeMode =
      snap?.active_mode_schema ??
      snap?.projects?.find((p) => p.project_id === snap?.active_project_id)?.mode ??
      "decision_os";
    const modeId = typeof activeMode === "string" ? activeMode : activeMode.id;
    const isHistoricalScrub = Boolean(state.scrubberTimestamp);
    const isDndGroup = groupBy === "maturity" || groupBy === "flow";
    let hasAnySelectable = false;

    for (let r = startRow; r < endRow; r++) {
      const card = cards[r];
      let cardDom = colDom.cards.get(card.key);
      if (!cardDom) {
        if (reuseCardIdx < reusableCards.length) {
          cardDom = reusableCards[reuseCardIdx++];
          cardDom.key = card.key;
          colDom.cards.set(card.key, cardDom);
        } else {
          cardDom = cardPool.pop() ?? createCardDom(card.key);
          cardDom.key = card.key;
          colDom.cards.set(card.key, cardDom);
          colDom.spacerEl.appendChild(cardDom.el);
        }
      }

      const y = BOARD_COL_LIST_PAD_Y + r * metrics.stride;
      if (cardDom.lastTranslateY !== y) {
        cardDom.lastTranslateY = y;
        cardDom.el.style.transform = `translate3d(0, ${y}px, 0)`;
      }

      if (cardDom.lastNodeId !== card.cleanId) {
        cardDom.lastNodeId = card.cleanId;
        cardDom.el.setAttribute("data-node-id", card.cleanId);
      }
      if (cardDom.lastBranchId !== card.branchId) {
        cardDom.lastBranchId = card.branchId;
        cardDom.el.setAttribute("data-branch-id", card.branchId);
      }
      if (cardDom.lastCaseId !== card.node.case_id) {
        cardDom.lastCaseId = card.node.case_id;
        cardDom.el.setAttribute("data-case-id", card.node.case_id);
      }
      if (cardDom.lastDocRelPath !== card.docRelPath) {
        cardDom.lastDocRelPath = card.docRelPath;
        cardDom.el.setAttribute("data-doc-rel-path", card.docRelPath);
      }
      if (cardDom.lastStatus !== card.effectiveStatus) {
        cardDom.lastStatus = card.effectiveStatus;
        cardDom.el.setAttribute("data-status", card.effectiveStatus);
      }

      // Per-card file scope (especially critical in cross-doc modes: flow, triage, maturity)
      const cardScope = api.evaluateDocScope(card.node.case_id, card.docRelPath, card.node.tier);
      if (cardScope.isSelectable) hasAnySelectable = true;
      const selectableStr = cardScope.isSelectable ? "true" : "false";
      if (cardDom.lastSelectableStr !== selectableStr) {
        cardDom.lastSelectableStr = selectableStr;
        cardDom.el.setAttribute("data-selectable", selectableStr);
      }
      const cardDimStr = groupBy !== "document" && cardScope.isDimmedOtherDoc ? "true" : "false";
      if (cardDom.lastDimmedStr !== cardDimStr) {
        cardDom.lastDimmedStr = cardDimStr;
        cardDom.el.setAttribute("data-dimmed", cardDimStr);
      }

      const isDraggable =
        isDndGroup &&
        canDragInCurrentSlice &&
        !isHistoricalScrub &&
        !readOnlyVault &&
        cardScope.isSelectable &&
        card.branchId === "main" &&
        card.docKind !== "principle" &&
        card.effectiveStatus === "active";
      const dragKey = isDraggable ? "true" : "false";
      if (cardDom.lastDraggableKey !== dragKey) {
        cardDom.lastDraggableKey = dragKey;
        // Keep native HTML5 `draggable` false so WKWebView/Tauri never hijacks pointer drags as external OS drops.
        cardDom.el.draggable = false;
        cardDom.el.setAttribute("data-draggable", dragKey);
      }
      const dragGripKey = isDraggable ? `${groupBy}|${state.lang}` : "";
      if (cardDom.lastDragGripKey !== dragGripKey) {
        cardDom.lastDragGripKey = dragGripKey;
        if (isDraggable) {
          cardDom.dragGripEl.hidden = false;
          cardDom.dragGripEl.title =
            groupBy === "maturity"
              ? state.lang === "zh"
                ? "拖拽到其他列以调整成熟度"
                : "Drag to another column to change maturity"
              : state.lang === "zh"
                ? "拖拽到其他列以修改节点类型"
                : "Drag to another column to change node type";
        } else {
          cardDom.dragGripEl.hidden = true;
        }
      }

      const isSelected = selectedSet.has(state.selectedNodes ? card.key : card.cleanId);
      const isFocused = focusKey(state) === (state.focusedNode ? card.key : card.cleanId);
      const isHovered = hoverKey(state) === (state.hoveredNode ? card.key : card.cleanId);
      const isPulsed = card.key === pulsedCardKey;

      const selectedStr = isSelected ? "true" : "false";
      if (cardDom.lastSelectedStr !== selectedStr) {
        cardDom.lastSelectedStr = selectedStr;
        cardDom.el.setAttribute("data-selected", selectedStr);
      }
      const focusedStr = isFocused ? "true" : "false";
      if (cardDom.lastFocusedStr !== focusedStr) {
        cardDom.lastFocusedStr = focusedStr;
        cardDom.el.setAttribute("data-focused", focusedStr);
      }
      const hoveredStr = isHovered ? "true" : "false";
      if (cardDom.lastHoveredStr !== hoveredStr) {
        cardDom.lastHoveredStr = hoveredStr;
        cardDom.el.setAttribute("data-hovered", hoveredStr);
      }
      const pulsedStr = isPulsed ? "true" : "false";
      if (cardDom.lastPulsedStr !== pulsedStr) {
        cardDom.lastPulsedStr = pulsedStr;
        cardDom.el.setAttribute("data-pulsed", pulsedStr);
      }

      const spotlightKey = spotlightSet ? (spotlightSet.has(card.cleanId) ? "true" : "false") : "";
      if (cardDom.lastSpotlightKey !== spotlightKey) {
        cardDom.lastSpotlightKey = spotlightKey;
        if (spotlightKey) {
          cardDom.el.setAttribute("data-spotlight-hit", spotlightKey);
          cardDom.el.setAttribute("data-spotlight-dim", spotlightKey === "true" ? "false" : "true");
        } else {
          cardDom.el.removeAttribute("data-spotlight-hit");
          cardDom.el.removeAttribute("data-spotlight-dim");
        }
      }

      const entityKey = cleanHighlightedEntity
        ? card.allEntities.has(cleanHighlightedEntity)
          ? "true"
          : "false"
        : "";
      if (cardDom.lastEntityMatchKey !== entityKey) {
        cardDom.lastEntityMatchKey = entityKey;
        if (entityKey) {
          cardDom.el.setAttribute("data-entity-match", entityKey);
          cardDom.el.setAttribute("data-entity-dim", entityKey === "true" ? "false" : "true");
        } else {
          cardDom.el.removeAttribute("data-entity-match");
          cardDom.el.removeAttribute("data-entity-dim");
        }
      }

      // Causal spotlight (when not overridden by plugin spotlight or entity filter)
      let causalKey = "";
      let causalRel: "self" | "upstream" | "downstream" | "falsifies" | "dim" | "" = "";
      if (!spotlightSet && !cleanHighlightedEntity && causalAnchorId && causalNeighbors && causalNeighbors.size > 0) {
        if (card.key === causalAnchorId) {
          causalRel = "self";
        } else {
          causalRel = causalNeighbors.get(card.key) ?? "dim";
        }
        causalKey = `${causalRel}|${state.lang}|${activeTokens.status.falsified}`;
      }
      if (cardDom.lastCausalKey !== causalKey) {
        cardDom.lastCausalKey = causalKey;
        if (causalRel) {
          cardDom.el.setAttribute("data-causal-rel", causalRel);
        } else {
          cardDom.el.removeAttribute("data-causal-rel");
        }
        if (causalRel === "upstream" || causalRel === "downstream" || causalRel === "falsifies") {
          cardDom.causalBadgeEl.hidden = false;
          const badgeColor =
            causalRel === "falsifies"
              ? activeTokens.status.falsified
              : causalRel === "upstream"
                ? "#4F9FB6"
                : "#758ED4";
          cardDom.causalBadgeEl.style.setProperty("--status-chip-accent", badgeColor);
          cardDom.causalTextEl.textContent =
            causalRel === "falsifies"
              ? state.lang === "zh"
                ? "! 证伪"
                : "! CONTRA"
              : causalRel === "upstream"
                ? state.lang === "zh"
                  ? "← 上游"
                  : "← UP"
                : state.lang === "zh"
                  ? "→ 下游"
                  : "→ DOWN";
          cardDom.causalTextEl.title = cardDom.causalTextEl.textContent;
        } else {
          cardDom.causalBadgeEl.hidden = true;
        }
      }

      const classHex = activeTokens.classes[card.nodeClass] ?? activeTokens.classes.evidence;
      const dotColor =
        card.effectiveStatus === "falsified"
          ? activeTokens.status.falsified
          : card.effectiveStatus === "stale"
            ? activeTokens.status.stale
            : classHex;
      if (cardDom.lastDotColor !== dotColor) {
        cardDom.lastDotColor = dotColor;
        cardDom.dotEl.style.background = dotColor;
      }

      const typeSig = `${modeId}:${card.kindKey}`;
      if (cardDom.lastLang !== state.lang || cardDom.lastTypeKey !== typeSig) {
        cardDom.lastLang = state.lang;
        cardDom.lastTypeKey = typeSig;
        cardDom.typeEl.textContent = formatBoardNodeKindLabel(card.kindKey, state.lang, activeMode);
        cardDom.typeEl.title = cardDom.typeEl.textContent;
      }

      const maturityKey =
        groupBy !== "maturity" && (card.maturity === "draft" || card.maturity === "settled")
          ? `${card.maturity}|${state.lang}`
          : "";
      if (cardDom.lastMaturityKey !== maturityKey) {
        cardDom.lastMaturityKey = maturityKey;
        if (maturityKey) {
          cardDom.maturityEl.hidden = false;
          cardDom.maturityEl.setAttribute("data-maturity", card.maturity);
          cardDom.maturityEl.textContent =
            card.maturity === "draft"
              ? state.lang === "zh"
                ? "草案"
                : "DRAFT"
              : state.lang === "zh"
                ? "定稿"
                : "SETTLED";
        } else {
          cardDom.maturityEl.hidden = true;
        }
      }

      const docTagKey =
        groupBy !== "document" ? `${card.docTitle}|${card.docRelPath}|${card.node.line_number}` : "";
      if (cardDom.lastDocTagKey !== docTagKey) {
        cardDom.lastDocTagKey = docTagKey;
        if (docTagKey) {
          cardDom.docTagBtn.hidden = false;
          cardDom.docTagBtn.textContent = card.docTitle;
          cardDom.docTagBtn.setAttribute("data-doc-rel-path", card.docRelPath);
          cardDom.docTagBtn.setAttribute("data-doc-line", String(card.node.line_number || 1));
          cardDom.docTagBtn.title = card.docRelPath;
        } else {
          cardDom.docTagBtn.hidden = true;
        }
      }

      const stHex =
        card.effectiveStatus === "falsified"
          ? activeTokens.status.falsified
          : card.effectiveStatus === "stale"
            ? activeTokens.status.stale
            : "";
      const statusBadgeKey = stHex ? `${state.lang}|${card.effectiveStatus}|${stHex}` : "";
      if (cardDom.lastStatusBadgeKey !== statusBadgeKey) {
        cardDom.lastStatusBadgeKey = statusBadgeKey;
        if (stHex) {
          cardDom.statusBadgeEl.hidden = false;
          cardDom.statusBadgeEl.style.setProperty("--status-chip-accent", stHex);
          cardDom.statusBadgeEl.textContent =
            card.effectiveStatus === "falsified"
              ? state.lang === "zh"
                ? "已证伪"
                : "FALSIFIED"
              : state.lang === "zh"
                ? "待复核"
                : "STALE";
        } else {
          cardDom.statusBadgeEl.hidden = true;
        }
      }

      const branchBadgeKey =
        card.branchId !== "main"
          ? `${card.branchId}|${resolveBranchAccentHex(card.branchId, activeTokens, branchOrder)}`
          : "";
      if (cardDom.lastBranchBadgeKey !== branchBadgeKey) {
        cardDom.lastBranchBadgeKey = branchBadgeKey;
        if (card.branchId !== "main") {
          const branchHex = resolveBranchAccentHex(card.branchId, activeTokens, branchOrder);
          cardDom.branchBadgeEl.hidden = false;
          cardDom.branchBadgeEl.style.setProperty("--status-chip-accent", branchHex);
          cardDom.branchTextEl.textContent = card.branchId.replace(/^what-if\//i, "");
          cardDom.branchTextEl.title = cardDom.branchTextEl.textContent;
        } else {
          cardDom.branchBadgeEl.hidden = true;
        }
      }

      const decorators = resolveDecorators(card.node);
      const badgeDec = decorators.find((d) => (d.badge?.text ?? d.badgeText)?.trim());
      const ringDec = decorators.find((d) => d.ring || d.ringPulse);
      const decText = badgeDec ? (badgeDec.badge?.text ?? badgeDec.badgeText ?? "") : "";
      const decBadgeColor = badgeDec
        ? (badgeDec.badge?.color ?? badgeDec.badge?.accentHex ?? badgeDec.colorHex)
        : "";
      const ringColor = ringDec ? (ringDec.ring?.colorHex ?? ringDec.colorHex) : "";
      const decKey = `${decText}|${decBadgeColor}|${ringColor}`;

      if (cardDom.lastDecKey !== decKey) {
        cardDom.lastDecKey = decKey;
        if (decText) {
          cardDom.decBadgeEl.hidden = false;
          cardDom.decTextEl.textContent = decText;
          cardDom.decTextEl.title = decText;
          cardDom.decBadgeEl.style.setProperty("--status-chip-accent", decBadgeColor);
        } else {
          cardDom.decBadgeEl.hidden = true;
        }
      }

      const sliceKey = card.isNewAtScrubber ? `new|${state.lang}` : "";
      if (cardDom.lastSliceKey !== sliceKey) {
        cardDom.lastSliceKey = sliceKey;
        if (card.isNewAtScrubber) {
          cardDom.sliceBadgeEl.hidden = false;
          cardDom.sliceBadgeEl.textContent = state.lang === "zh" ? "当期" : "NEW";
        } else {
          cardDom.sliceBadgeEl.hidden = true;
        }
      }

      const nextRingColor = !isSelected && !isFocused && !isPulsed && ringColor ? ringColor : "";
      if (cardDom.lastRingColor !== nextRingColor) {
        cardDom.lastRingColor = nextRingColor;
        cardDom.el.style.borderColor = nextRingColor;
      }

      const nextDate = card.eventDate ?? "";
      if (cardDom.lastEventDate !== nextDate) {
        cardDom.lastEventDate = nextDate;
        if (nextDate) {
          cardDom.dateEl.hidden = false;
          cardDom.dateEl.textContent = nextDate;
        } else {
          cardDom.dateEl.hidden = true;
        }
      }

      if (cardDom.lastBodyText !== card.displayText) {
        cardDom.lastBodyText = card.displayText;
        cardDom.bodyEl.textContent = card.displayText;
      }

      const canRevalidate = card.effectiveStatus === "stale" && !card.projectedStatus &&
        !isHistoricalScrub && !readOnlyVault && card.docKind !== "principle";
      const actionsKey = `${canRevalidate}|${state.lang}`;
      if (cardDom.lastActionsKey !== actionsKey) {
        cardDom.lastActionsKey = actionsKey;
        cardDom.revalidateBtn.hidden = !canRevalidate;
        cardDom.revalidateBtn.title = state.lang === "zh" ? "确认仍然有效" : "Mark still valid";
        cardDom.locateBtn.title = state.lang === "zh" ? "在空间画布定位" : "Locate on spatial canvas";
        cardDom.openDocBtn.title = state.lang === "zh" ? "打开对应文档行" : "Open source line";
      }

      const avatarVersion = state.entityAvatarVersion ?? 0;
      const chipsKey =
        card.entities.length > 0
          ? `${card.entities.join("\0")}\u0001${cleanHighlightedEntity}\u0001${avatarVersion}`
          : "";
      const degText =
        card.inDegree > 0 || card.outDegree > 0
          ? `${card.inDegree > 0 ? `←${card.inDegree}` : ""}${card.inDegree > 0 && card.outDegree > 0 ? " · " : ""}${card.outDegree > 0 ? `→${card.outDegree}` : ""}`
          : "";
      const srcText = card.sourceCount > 0 ? `@SRC ${card.sourceCount}` : "";
      const srcKey = `${srcText}|${card.firstSource ?? ""}`;
      const showFoot = chipsKey !== "" || degText !== "" || srcText !== "";
      const prevShowFoot =
        cardDom.lastChipsKey !== "" || cardDom.lastDegText !== "" || cardDom.lastSrcKey !== "";
      if (prevShowFoot !== showFoot) {
        cardDom.footEl.hidden = !showFoot;
      }

      if (cardDom.lastChipsKey !== chipsKey) {
        cardDom.lastChipsKey = chipsKey;
        const needed = card.entities.length;
        while (cardDom.chipEls.length > needed) {
          const extra = cardDom.chipEls.pop()!;
          extra.el.remove();
          chipPool.push(extra);
        }
        for (let i = 0; i < needed; i++) {
          const ent = card.entities[i];
          let chip = cardDom.chipEls[i];
          if (!chip) {
            chip = chipPool.pop() ?? createChipDom();
            cardDom.chipEls.push(chip);
            cardDom.chipsEl.appendChild(chip.el);
          }
          const nextText = `@${ent}`;
          if (chip.lastText !== nextText) {
            chip.lastText = nextText;
            chip.labelEl.textContent = nextText;
          }
          if (chip.lastEntityName !== ent) {
            chip.lastEntityName = ent;
            chip.el.setAttribute("data-entity-name", ent);
          }
          const nextAvatarUri = api.getEntityAvatarDataUri?.(ent, 14) ?? "";
          if (chip.lastAvatarUri !== nextAvatarUri) {
            chip.lastAvatarUri = nextAvatarUri;
            if (nextAvatarUri) {
              chip.avatarImgEl.setAttribute("src", nextAvatarUri);
              chip.avatarWrapEl.hidden = false;
            } else {
              chip.avatarImgEl.removeAttribute("src");
              chip.avatarWrapEl.hidden = true;
            }
          }
          const isActive = Boolean(cleanHighlightedEntity && ent === cleanHighlightedEntity);
          if (isActive !== chip.lastActive) {
            chip.lastActive = isActive;
            if (isActive) chip.el.setAttribute("data-entity-active", "true");
            else chip.el.removeAttribute("data-entity-active");
          }
        }
      }

      if (cardDom.lastDegText !== degText) {
        cardDom.lastDegText = degText;
        if (degText) {
          cardDom.degEl.hidden = false;
          cardDom.degEl.textContent = degText;
        } else {
          cardDom.degEl.hidden = true;
        }
      }

      if (cardDom.lastSrcKey !== srcKey) {
        cardDom.lastSrcKey = srcKey;
        if (srcText) {
          cardDom.srcBtn.hidden = false;
          cardDom.srcBtn.textContent = srcText;
          if (card.firstSource) {
            cardDom.srcBtn.setAttribute("data-source-ref", card.firstSource);
            cardDom.srcBtn.title = card.firstSource;
          } else {
            cardDom.srcBtn.removeAttribute("data-source-ref");
          }
        } else {
          cardDom.srcBtn.hidden = true;
        }
      }
    }

    for (let i = reuseCardIdx; i < reusableCards.length; i++) {
      const unusedCard = reusableCards[i];
      unusedCard.el.remove();
      cardPool.push(unusedCard);
    }

    if (groupBy !== "document") {
      // Check whole column selectability lazily if visible slice didn't contain a selectable card
      if (!hasAnySelectable && cards.length > 0) {
        for (let i = 0; i < cards.length; i++) {
          if (api.evaluateDocScope(cards[i].node.case_id, cards[i].docRelPath, cards[i].node.tier).isSelectable) {
            hasAnySelectable = true;
            break;
          }
        }
      }
      return hasAnySelectable;
    }
    return true;
  };

  const acquireColumnDom = (col: BoardVisibleColumn): MountedColumnDom => {
    const pooled = columnPool.pop();
    if (pooled) {
      pooled.id = col.id;
      pooled.mounted = true;
      pooled.el.removeAttribute("data-drop-state");
      pooled.el.removeAttribute("data-drop-target");
      pooled.dropBannerEl.hidden = true;
      return pooled;
    }

    const el = createEl("section", "ks-board-col");
    el.style.width = `${BOARD_COL_WIDTH}px`;

    const headEl = createEl("div", "ks-board-col-head");
    const titleBtnEl = createEl("button", "ks-board-col-title-btn");
    (titleBtnEl as HTMLButtonElement).type = "button";

    const tierDotEl = createEl("span", "ks-board-tier-dot");
    const titleEl = createEl("span", "ks-board-col-title");
    titleBtnEl.append(tierDotEl, titleEl);

    const countsEl = createEl("span", "ks-board-col-counts");
    const totalPillEl = createEl("span", "ks-board-count-pill");

    const stalePillBtn = createEl("button", "ks-board-count-pill clickable");
    (stalePillBtn as HTMLButtonElement).type = "button";
    stalePillBtn.setAttribute("data-jump-status", "stale");
    stalePillBtn.hidden = true;
    const staleDotEl = createEl("span", "ks-board-count-dot");
    const staleCountEl = createEl("span");
    stalePillBtn.append(staleDotEl, staleCountEl);

    const falsifiedPillBtn = createEl("button", "ks-board-count-pill clickable");
    (falsifiedPillBtn as HTMLButtonElement).type = "button";
    falsifiedPillBtn.setAttribute("data-jump-status", "falsified");
    falsifiedPillBtn.hidden = true;
    const falsifiedDotEl = createEl("span", "ks-board-count-dot");
    const falsifiedCountEl = createEl("span");
    falsifiedPillBtn.append(falsifiedDotEl, falsifiedCountEl);

    const addBtnEl = createEl("button", "ks-board-col-add-btn");
    (addBtnEl as HTMLButtonElement).type = "button";
    addBtnEl.setAttribute("data-col-add", "true");
    addBtnEl.appendChild(createBoardSvgIcon(realDoc, "plus", 12));

    countsEl.append(totalPillEl, stalePillBtn, falsifiedPillBtn, addBtnEl);
    headEl.append(titleBtnEl, countsEl);

    const dropBannerEl = createEl("div", "ks-board-col-drop-banner");
    dropBannerEl.hidden = true;
    dropBannerEl.setAttribute("aria-hidden", "true");
    const dropDotEl = createEl("span", "ks-board-col-drop-dot");
    const dropTextEl = createEl("span", "ks-board-col-drop-text");
    dropBannerEl.append(dropDotEl, dropTextEl);

    const scrollEl = createEl("div", "ks-board-col-scroll");
    const spacerEl = createEl("div", "ks-board-col-spacer");
    scrollEl.appendChild(spacerEl);

    el.append(headEl, dropBannerEl, scrollEl);

    const domRecord: MountedColumnDom = {
      id: col.id,
      mounted: true,
      el,
      headEl,
      titleBtnEl,
      tierDotEl,
      titleEl,
      countsEl,
      totalPillEl,
      stalePillBtn,
      staleDotEl,
      staleCountEl,
      falsifiedPillBtn,
      falsifiedDotEl,
      falsifiedCountEl,
      addBtnEl,
      dropBannerEl,
      dropDotEl,
      dropTextEl,
      scrollEl,
      spacerEl,
      cards: new Map(),
      lastTranslateX: -1,
      lastColKey: "",
      lastTitle: "",
      lastTierColor: "",
      lastDimmedStr: "",
      lastSelectableStr: "",
      lastTotalStr: "",
      lastStaleKey: "",
      lastFalsifiedKey: "",
      lastAddKey: "",
      lastSpacerH: -1,
    };

    scrollEl.addEventListener("scroll", () => {
      if (disposed || suppressColScroll || !domRecord.mounted) return;
      clearBoardHover();
      api.suppressHoverPeek?.(180);
      const curId = domRecord.id;
      scrollTopByColId.set(curId, scrollEl.scrollTop);
      const curState = api.getState();
      const curProj = ensureSliceProjection(curState);
      const curCol = curProj.columns.find((c) => c.id === curId);
      if (!curCol) return;
      const snap = api.getSnapshot();
      const readOnlyVault = Boolean((snap as { read_only_newer_format?: boolean }).read_only_newer_format);
      const resolveDec = api.createNodeDecoratorResolver();
      const selectedSet = new Set(selectedKeys(curState));
      const spotlightSet =
        curState.spotlight && curState.spotlight.length > 0 ? new Set(curState.spotlight) : null;
      const cleanEntity = curState.highlightedEntity
        ? curState.highlightedEntity.replace(/^@/, "").trim()
        : "";
      const branchOrder = api.getWhatIfBranches().map((d) => d.branch_id);
      const anchorId =
        hoverKey(curState) ?? focusKey(curState) ?? selectedSet.values().next().value ?? null;
      const causalNeighbors = anchorId ? (projectIndex.causalNeighborsById.get(anchorId) ?? null) : null;
      const canDragInColSlice =
        (groupBy === "maturity" || groupBy === "flow") &&
        curProj.columns.reduce((acc, c) => acc + (c.dropKind || c.dropMaturity ? 1 : 0), 0) >= 2;
      renderColumnCards(
        domRecord,
        curCol,
        curState,
        resolveDec,
        selectedSet,
        spotlightSet,
        cleanEntity,
        branchOrder,
        anchorId,
        causalNeighbors,
        readOnlyVault,
        canDragInColSlice,
      );
    });

    return domRecord;
  };

  const syncToolbarSliders = () => {
    const activeGroupBtn = groupBtns.get(groupBy);
    if (activeGroupBtn && activeGroupBtn.offsetWidth > 0) {
      groupSegEl.style.setProperty("--board-seg-x", `${activeGroupBtn.offsetLeft}px`);
      groupSegEl.style.setProperty("--board-seg-w", `${activeGroupBtn.offsetWidth}px`);
      groupSegEl.setAttribute("data-slider-ready", "true");
    }
    const activeFilterRefs = filterBtns.get(quickFilter);
    if (
      activeFilterRefs &&
      !activeFilterRefs.btn.hidden &&
      activeFilterRefs.btn.offsetWidth > 0
    ) {
      filterBarEl.style.setProperty("--board-filter-x", `${activeFilterRefs.btn.offsetLeft}px`);
      filterBarEl.style.setProperty("--board-filter-w", `${activeFilterRefs.btn.offsetWidth}px`);
      filterBarEl.setAttribute("data-slider-ready", "true");
    }
  };

  let lastJumpRailSig = "";
  let lastSelectionLabel = "";
  const syncToolbarAndChrome = (state: CanvasViewState, proj: BoardSliceProjection) => {
    const lang = state.lang;
    rootEl.setAttribute("data-board-group", groupBy);
    rootEl.setAttribute("data-board-density", density);

    for (const opt of GROUP_OPTIONS) {
      const btn = groupBtns.get(opt.id);
      if (!btn) continue;
      const isActive = groupBy === opt.id;
      btn.textContent = lang === "zh" ? opt.zh : opt.en;
      btn.setAttribute("aria-selected", isActive ? "true" : "false");
      btn.classList.toggle("active", isActive);
      btn.title = `${lang === "zh" ? opt.zh : opt.en} (${opt.keyHint})`;
    }

    const showWhatIfChip =
      state.branchId !== "main" || state.showAllWhatIfBranches || proj.counts.whatIfChanged > 0;
    const filterMeta: Record<BoardQuickFilter, { zh: string; en: string; count: number; show: boolean }> = {
      all: { zh: "全部", en: "All", count: proj.counts.total, show: true },
      stale: { zh: "待复核", en: "Stale", count: proj.counts.stale, show: true },
      ungrounded: { zh: "缺依据", en: "Ungrounded", count: proj.counts.ungrounded, show: true },
      falsified: { zh: "已证伪", en: "Falsified", count: proj.counts.falsified, show: true },
      whatif_changed: {
        zh: "推演变更",
        en: "Branch",
        count: proj.counts.whatIfChanged,
        show: showWhatIfChip,
      },
    };
    for (const [id, refs] of filterBtns.entries()) {
      const meta = filterMeta[id];
      refs.btn.hidden = !meta.show;
      refs.btn.classList.toggle("active", quickFilter === id);
      refs.btn.classList.toggle("is-zero", id !== "all" && meta.count === 0);
      refs.labelEl.textContent = lang === "zh" ? meta.zh : meta.en;
      refs.countEl.textContent = String(meta.count);
    }

    searchInputEl.placeholder =
      lang === "zh" ? "筛选节点、#id 或 @对象 (/)" : "Filter nodes, #id, @entity (/)";
    searchClearBtn.hidden = searchQuery.length === 0;

    const sortLabels: Record<BoardSortBy, { zh: string; en: string }> = {
      order: { zh: "默认顺序", en: "Order" },
      time: { zh: "时间倒序", en: "Newest" },
      impact: { zh: "影响度", en: "Impact" },
      risk: { zh: "风险优先", en: "Risk" },
    };
    sortLabelEl.textContent = sortLabels[sortBy][lang];
    sortBtn.title = lang === "zh" ? "切换卡片排序" : "Cycle card sort";

    densityLabelEl.textContent =
      density === "compact"
        ? lang === "zh"
          ? "紧凑"
          : "Compact"
        : lang === "zh"
          ? "标准"
          : "Standard";
    densityBtn.title = lang === "zh" ? "切换卡片密度" : "Toggle card density";

    backCanvasLabelEl.textContent = lang === "zh" ? "空间画布" : "Canvas";
    backCanvasBtn.title = lang === "zh" ? "返回空间画布" : "Return to spatial canvas";

    // Column jump rail (shown when >= 5 columns so large workspaces never get lost horizontally)
    const showRail = proj.columns.length > 4;
    jumpRailEl.hidden = !showRail;
    if (showRail) {
      const railSig = `${lang}|${proj.columns.map((c) => `${c.id}:${c.title}:${c.cards.length}:${c.staleCount}:${c.falsifiedCount}`).join("|")}`;
      if (railSig !== lastJumpRailSig) {
        lastJumpRailSig = railSig;
        const pills: HTMLElement[] = [];
        for (let i = 0; i < proj.columns.length; i++) {
          const col = proj.columns[i];
          const pill = createEl("button", "ks-board-jump-pill");
          (pill as HTMLButtonElement).type = "button";
          pill.setAttribute("data-jump-col-id", col.id);
          const lbl = createEl("span", "ks-board-jump-label");
          lbl.textContent = col.title;
          const cnt = createEl("span", "ks-board-jump-count");
          cnt.textContent = String(col.cards.length);
          pill.append(lbl, cnt);
          if (col.staleCount > 0 || col.falsifiedCount > 0) {
            const alertDot = createEl("span", "ks-board-jump-alert");
            alertDot.style.background =
              col.falsifiedCount > 0 ? activeTokens.status.falsified : activeTokens.status.stale;
            pill.appendChild(alertDot);
          }
          pills.push(pill);
        }
        jumpRailEl.replaceChildren(...pills);
      }
    } else if (lastJumpRailSig !== "") {
      lastJumpRailSig = "";
      jumpRailEl.replaceChildren();
    }

    const selCount = state.selectedNodes?.length ?? state.selectedNodeIds.length;
    const selectionLabel = `${lang}:${selCount}`;
    if (lastSelectionLabel !== selectionLabel) {
      lastSelectionLabel = selectionLabel;
      selectionBarEl.hidden = selCount === 0;
      const labels = lang === "zh" ? I18N_ZH : I18N_EN;
      selectionCountEl.textContent = labels["canvas.selectionCount"].replace("{n}", String(selCount));
      selectionHintEl.textContent = labels[selCount > 1 ? "canvas.toggleSelectionHint" : "canvas.multiSelectHint"];
      selectionDiscussLabelEl.textContent = labels["canvas.discussSelection"];
      selectionShortHint.textContent = labels["canvas.selectionHintShort"];
      selectionShortLabel.textContent = labels["canvas.discussShort"];
      selectionDiscussBtn.setAttribute("aria-label", labels["canvas.discussSelection"]);
      selectionDiscussBtn.title = labels["canvas.discussSelectionTip"];
      selectionMcpBtn.textContent = labels["canvas.copyMcp"];
      selectionMcpBtn.title = labels["canvas.copyMcpTip"];
      selectionClearLabel.textContent = labels["canvas.clearSelection"];
      selectionClearBtn.title = labels["canvas.clearSelectionTip"];
      const locate = lang === "zh" ? "在空间画布定位" : "Locate in Canvas";
      selectionLocateLabelEl.textContent = locate;
      selectionLocateBtn.title = locate;
      selectionLocateBtn.setAttribute("aria-label", locate);
    }

    syncToolbarSliders();
  };

  const renderEmptyState = (state: CanvasViewState, colsLength: number) => {
    if (colsLength > 0) {
      emptyEl.hidden = true;
      return;
    }
    emptyEl.hidden = false;
    const lang = state.lang;
    const hasSearchOrFilter = quickFilter !== "all" || searchQuery.trim().length > 0;
    const btns: HTMLElement[] = [];

    if (hasSearchOrFilter) {
      emptyTitleEl.textContent =
        lang === "zh" ? "当前筛选下没有匹配的节点" : "No matching cards in this filter";
      emptyDescEl.textContent =
        lang === "zh"
          ? "可以清除筛选条件或搜索关键词，查看当前切片的全部内容。"
          : "Reset the active filter or search query to view all cards in this slice.";
      const resetBtn = createEl("button", "ks-board-empty-btn primary");
      (resetBtn as HTMLButtonElement).type = "button";
      resetBtn.setAttribute("data-board-empty-action", "reset-filters");
      resetBtn.textContent = lang === "zh" ? "重置筛选" : "Reset Filters";
      btns.push(resetBtn);
    } else if (state.scope === "file" && projectIndex.allCards.length > 0) {
      emptyTitleEl.textContent =
        lang === "zh" ? "当前聚焦文档下暂无可展示节点" : "No nodes in the focused document";
      emptyDescEl.textContent =
        lang === "zh"
          ? "可以在此文档新建节点，或切换回「全部文档」查看项目其他内容。"
          : "Create a node in this document, or switch back to All Docs to view the full project.";
      if (api.setScope) {
        const showAllBtn = createEl("button", "ks-board-empty-btn primary");
        (showAllBtn as HTMLButtonElement).type = "button";
        showAllBtn.setAttribute("data-board-empty-action", "show-all-docs");
        showAllBtn.textContent = lang === "zh" ? "查看全部文档" : "Show All Docs";
        btns.push(showAllBtn);
      }
      if (projectIndex.hasCases && api.openNodeInspector) {
        const createBtn = createEl("button", "ks-board-empty-btn");
        (createBtn as HTMLButtonElement).type = "button";
        createBtn.setAttribute("data-board-empty-action", "create-node");
        createBtn.textContent = lang === "zh" ? "新建节点" : "New Node";
        btns.push(createBtn);
      }
    } else if (projectIndex.sourceFileCount > 0 && projectIndex.allCards.length === 0) {
      emptyTitleEl.textContent =
        lang === "zh"
          ? `项目中有 ${projectIndex.sourceFileCount} 篇原始文档待整理`
          : `${projectIndex.sourceFileCount} source note(s) ready to structure`;
      emptyDescEl.textContent =
        lang === "zh"
          ? "可在左侧「文档」栏查看或提取节点，或切到对话工作台让助理协助梳理因果脉络。"
          : "Open Docs in the left sidebar to inspect and extract notes, or switch to Chat to structure them.";
      const docsBtn = createEl("button", "ks-board-empty-btn primary");
      (docsBtn as HTMLButtonElement).type = "button";
      docsBtn.setAttribute("data-board-empty-action", "open-docs");
      docsBtn.textContent = lang === "zh" ? "打开左侧文档栏" : "Open Docs Sidebar";
      const chatBtn = createEl("button", "ks-board-empty-btn");
      (chatBtn as HTMLButtonElement).type = "button";
      chatBtn.setAttribute("data-board-empty-action", "open-chat");
      chatBtn.textContent = lang === "zh" ? "前往对话整理" : "Open Chat";
      btns.push(docsBtn, chatBtn);
    } else {
      emptyTitleEl.textContent =
        lang === "zh" ? "当前视角下暂无可展示的节点" : "No visible nodes in this slice";
      emptyDescEl.textContent =
        lang === "zh"
          ? "可以调整时间轴 / 平行推演分支，或在空间画布中新建结构化节点。"
          : "Adjust the timeline or branch, or create your first structured node.";
      if (projectIndex.hasCases && api.openNodeInspector) {
        const createBtn = createEl("button", "ks-board-empty-btn primary");
        (createBtn as HTMLButtonElement).type = "button";
        createBtn.setAttribute("data-board-empty-action", "create-node");
        createBtn.textContent = lang === "zh" ? "新建节点" : "New Node";
        btns.push(createBtn);
      }
    }

    emptyActionsEl.replaceChildren(...btns);
  };

  const renderWindow = () => {
    if (disposed) return;
    const state = api.getState();
    const proj = ensureSliceProjection(state);
    const cols = proj.columns;

    syncToolbarAndChrome(state, proj);
    renderEmptyState(state, cols.length);

    const effW = viewportEl.clientWidth > 0 ? viewportEl.clientWidth : viewportW;
    const effH = viewportEl.clientHeight > 0 ? viewportEl.clientHeight : viewportH;
    viewportW = effW;
    viewportH = effH;
    if (!selectionBarEl.hidden) {
      selectionBarEl.setAttribute("data-compact", String(effW < (state.lang === "zh" ? 560 : 680)));
      selectionBarEl.setAttribute("data-tight", String(effW < (state.lang === "zh" ? 420 : 520)));
    }

    const totalTrackW =
      cols.length > 0
        ? Math.max(effW, BOARD_PAD_X * 2 + cols.length * BOARD_COL_STRIDE - BOARD_COL_GAP)
        : effW;
    trackEl.style.width = `${totalTrackW}px`;

    const { startCol, endCol } = computeBoardVisibleColumnRange(
      viewportEl.scrollLeft,
      effW,
      cols.length,
    );

    const visibleIds = new Set<string>();
    for (let c = startCol; c < endCol; c++) {
      visibleIds.add(cols[c].id);
    }
    const reusableColumns: MountedColumnDom[] = [];
    for (const [colId, colDom] of mountedColumns.entries()) {
      if (!visibleIds.has(colId)) {
        scrollTopByColId.set(colId, colDom.scrollEl.scrollTop);
        colDom.mounted = false;
        mountedColumns.delete(colId);
        reusableColumns.push(colDom);
      }
    }
    let reuseColIdx = 0;

    const snap = api.getSnapshot();
    const readOnlyVault = Boolean((snap as { read_only_newer_format?: boolean }).read_only_newer_format);
    const isHistoricalScrub = Boolean(state.scrubberTimestamp);
    const firstCaseId = snap?.vault_files?.find((f) => f.kind === "case")?.id ?? "";
    const resolveDecorators = api.createNodeDecoratorResolver();
    const selectedSet = new Set(selectedKeys(state));
    const spotlightSet =
      state.spotlight && state.spotlight.length > 0 ? new Set(state.spotlight) : null;
    const cleanHighlightedEntity = state.highlightedEntity
      ? state.highlightedEntity.replace(/^@/, "").trim()
      : "";
    const branchOrder = api.getWhatIfBranches().map((b) => b.branch_id);
    const causalAnchorId =
      hoverKey(state) ?? focusKey(state) ?? selectedSet.values().next().value ?? null;
    const causalNeighbors = causalAnchorId
      ? (projectIndex.causalNeighborsById.get(causalAnchorId) ?? null)
      : null;

    const canDragInCurrentSlice =
      (groupBy === "maturity" || groupBy === "flow") &&
      cols.reduce((acc, c) => acc + (c.dropKind || c.dropMaturity ? 1 : 0), 0) >= 2;

    for (let c = startCol; c < endCol; c++) {
      const col = cols[c];
      let colDom = mountedColumns.get(col.id);
      const isNewMount = !colDom;
      if (!colDom) {
        if (reuseColIdx < reusableColumns.length) {
          colDom = reusableColumns[reuseColIdx++];
          colDom.id = col.id;
          colDom.mounted = true;
          mountedColumns.set(col.id, colDom);
        } else {
          colDom = acquireColumnDom(col);
          mountedColumns.set(col.id, colDom);
          trackEl.appendChild(colDom.el);
        }
      }

      const colKey = `${col.id}|${col.relPath}|${col.kind}|${groupBy}`;
      if (colDom.lastColKey !== colKey) {
        colDom.lastColKey = colKey;
        colDom.el.setAttribute("data-col-id", col.id);
        colDom.headEl.setAttribute("data-col-id", col.id);
        if (groupBy === "document" && (col.kind === "case" || col.kind === "principle")) {
          colDom.el.setAttribute("data-case-id", col.id);
          colDom.el.setAttribute("data-doc-rel-path", col.relPath);
          colDom.headEl.setAttribute("data-case-id", col.id);
          colDom.headEl.setAttribute("data-doc-rel-path", col.relPath);
        } else {
          colDom.el.removeAttribute("data-case-id");
          colDom.el.removeAttribute("data-doc-rel-path");
          colDom.headEl.removeAttribute("data-case-id");
          colDom.headEl.removeAttribute("data-doc-rel-path");
        }
        colDom.tierDotEl.setAttribute("data-tier", col.kind);
      }

      const x = BOARD_PAD_X + c * BOARD_COL_STRIDE;
      if (colDom.lastTranslateX !== x) {
        colDom.lastTranslateX = x;
        colDom.el.style.transform = `translate3d(${x}px, 0, 0)`;
      }

      if (colDom.lastTitle !== col.title) {
        colDom.lastTitle = col.title;
        colDom.titleEl.textContent = col.title;
        colDom.titleBtnEl.title =
          col.relPath
            ? `${col.title} (${col.relPath})`
            : col.title;
      }

      let tierColor = "#38bdf8";
      if (col.kind === "principle") {
        tierColor = activeTokens.theme["tier.principle"];
      } else if (col.tierColorHint) {
        tierColor = col.tierColorHint;
      } else if (groupBy === "flow" && isNodeClass(col.id)) {
        tierColor = activeTokens.classes[col.id as NodeClass] ?? "#38bdf8";
      }
      if (colDom.lastTierColor !== tierColor) {
        colDom.lastTierColor = tierColor;
        colDom.tierDotEl.style.background = tierColor;
      }

      const totalStr = String(col.cards.length);
      if (colDom.lastTotalStr !== totalStr) {
        colDom.lastTotalStr = totalStr;
        colDom.totalPillEl.textContent = totalStr;
      }

      const staleKey = col.staleCount > 0 ? `${col.staleCount}|${activeTokens.status.stale}|${state.lang}` : "";
      if (colDom.lastStaleKey !== staleKey) {
        colDom.lastStaleKey = staleKey;
        if (col.staleCount > 0) {
          colDom.stalePillBtn.hidden = false;
          colDom.staleDotEl.style.background = activeTokens.status.stale;
          colDom.staleCountEl.textContent = String(col.staleCount);
          colDom.stalePillBtn.title =
            state.lang === "zh" ? "定位到下一张待复核卡片" : "Jump to next stale card";
        } else {
          colDom.stalePillBtn.hidden = true;
        }
      }

      const falsifiedKey =
        col.falsifiedCount > 0
          ? `${col.falsifiedCount}|${activeTokens.status.falsified}|${state.lang}`
          : "";
      if (colDom.lastFalsifiedKey !== falsifiedKey) {
        colDom.lastFalsifiedKey = falsifiedKey;
        if (col.falsifiedCount > 0) {
          colDom.falsifiedPillBtn.hidden = false;
          colDom.falsifiedDotEl.style.background = activeTokens.status.falsified;
          colDom.falsifiedCountEl.textContent = String(col.falsifiedCount);
          colDom.falsifiedPillBtn.title =
            state.lang === "zh" ? "定位到下一张已证伪卡片" : "Jump to next falsified card";
        } else {
          colDom.falsifiedPillBtn.hidden = true;
        }
      }

      const canCreateInCol =
        Boolean(api.openNodeInspector) &&
        !isHistoricalScrub &&
        !readOnlyVault &&
        col.kind !== "principle" &&
        col.id !== "triage:stale" &&
        col.id !== "triage:risk" &&
        col.id !== "triage:healthy" &&
        col.id !== "triage:falsified" &&
        col.id !== "maturity:falsified" &&
        Boolean(col.createDefaultCaseId || firstCaseId);
      const addKey = canCreateInCol ? `${col.id}|${state.lang}` : "";
      if (colDom.lastAddKey !== addKey) {
        colDom.lastAddKey = addKey;
        colDom.addBtnEl.hidden = !canCreateInCol;
        if (canCreateInCol) {
          colDom.addBtnEl.title =
            state.lang === "zh" ? `在「${col.title}」新建节点` : `New node in ${col.title}`;
        }
      }

      const hasSelectableInCol = renderColumnCards(
        colDom,
        col,
        state,
        resolveDecorators,
        selectedSet,
        spotlightSet,
        cleanHighlightedEntity,
        branchOrder,
        causalAnchorId,
        causalNeighbors,
        readOnlyVault,
        canDragInCurrentSlice,
        isNewMount ? (scrollTopByColId.get(col.id) ?? 0) : undefined,
      );

      let dimmedStr = "false";
      let selectableStr = "true";
      if (groupBy === "document") {
        const scopeResult = api.evaluateDocScope(col.id, col.relPath);
        dimmedStr = scopeResult.isDimmedOtherDoc ? "true" : "false";
        selectableStr = scopeResult.isSelectable ? "true" : "false";
      } else if (state.scope === "file" && col.cards.length > 0 && !hasSelectableInCol) {
        dimmedStr = "true";
        selectableStr = "false";
      }
      if (colDom.lastDimmedStr !== dimmedStr) {
        colDom.lastDimmedStr = dimmedStr;
        colDom.el.setAttribute("data-dimmed", dimmedStr);
      }
      if (colDom.lastSelectableStr !== selectableStr) {
        colDom.lastSelectableStr = selectableStr;
        colDom.el.setAttribute("data-selectable", selectableStr);
      }
    }

    for (let i = reuseColIdx; i < reusableColumns.length; i++) {
      const unusedCol = reusableColumns[i];
      for (const cardDom of unusedCol.cards.values()) {
        cardDom.el.remove();
        cardPool.push(cardDom);
      }
      unusedCol.cards.clear();
      unusedCol.el.removeAttribute("data-drop-state");
      unusedCol.el.removeAttribute("data-drop-target");
      unusedCol.dropBannerEl.hidden = true;
      unusedCol.el.remove();
      columnPool.push(unusedCol);
    }

    if (activeDragCard) {
      syncDragVisualState(lastHoveredDropColId);
    }
  };

  const syncDragVisualState = (hoveredColId: string | null) => {
    lastHoveredDropColId = hoveredColId;
    if (!activeDragCard) {
      rootEl.removeAttribute("data-board-dragging");
      dragGuideEl.hidden = true;
      for (const colDom of mountedColumns.values()) {
        colDom.el.removeAttribute("data-drop-state");
        colDom.el.removeAttribute("data-drop-target");
        colDom.dropBannerEl.hidden = true;
      }
      return;
    }

    const state = api.getState();
    const lang = state.lang;
    const proj = ensureSliceProjection(state);
    rootEl.setAttribute("data-board-dragging", "true");
    dragGuideEl.hidden = false;

    const colById = new Map<string, BoardVisibleColumn>();
    for (const col of proj.columns) {
      colById.set(col.id, col);
    }

    for (const [colId, colDom] of mountedColumns.entries()) {
      const col = colById.get(colId);
      if (!col || colId === activeDragCard.sourceColId) {
        colDom.el.setAttribute("data-drop-state", "source");
        colDom.el.removeAttribute("data-drop-target");
        colDom.dropBannerEl.hidden = true;
        continue;
      }
      if (col.dropKind || col.dropMaturity) {
        const isHovered = colId === hoveredColId;
        colDom.el.setAttribute("data-drop-state", "eligible");
        if (isHovered) {
          colDom.el.setAttribute("data-drop-target", "true");
        } else {
          colDom.el.removeAttribute("data-drop-target");
        }
        colDom.dropBannerEl.hidden = false;
        colDom.dropDotEl.style.background = colDom.lastTierColor || "#38bdf8";
        colDom.dropTextEl.textContent = formatDropColumnAction(col, groupBy, lang, isHovered);
      } else {
        colDom.el.setAttribute("data-drop-state", "disabled");
        colDom.el.removeAttribute("data-drop-target");
        colDom.dropBannerEl.hidden = true;
      }
    }

    const hoveredCol = hoveredColId ? colById.get(hoveredColId) : undefined;
    if (hoveredCol && hoveredCol.id !== activeDragCard.sourceColId && (hoveredCol.dropKind || hoveredCol.dropMaturity)) {
      const targetColor =
        groupBy === "flow" && isNodeClass(hoveredCol.id)
          ? (activeTokens.classes[hoveredCol.id as NodeClass] ?? "#38bdf8")
          : hoveredCol.tierColorHint || "#38bdf8";
      dragGuideDotEl.style.background = targetColor;
      dragGuideEl.setAttribute("data-guide-tone", "ready");
      if (groupBy === "maturity" && hoveredCol.dropMaturity) {
        const shortTarget = formatMaturityShortLabel(hoveredCol.dropMaturity, lang);
        dragGuideTextEl.textContent =
          lang === "zh"
            ? `松开将 #${activeDragCard.cleanId} 成熟度从「${activeDragCard.sourceLabel}」更新为「${shortTarget}」`
            : `Release to update #${activeDragCard.cleanId} from ${activeDragCard.sourceLabel} to ${shortTarget}`;
      } else {
        dragGuideTextEl.textContent =
          lang === "zh"
            ? `松开将 #${activeDragCard.cleanId} 类型从「${activeDragCard.sourceLabel}」改为「${hoveredCol.title}」`
            : `Release to change #${activeDragCard.cleanId} from ${activeDragCard.sourceLabel} to ${hoveredCol.title}`;
      }
      return;
    }

    if (hoveredCol && hoveredCol.id !== activeDragCard.sourceColId) {
      dragGuideDotEl.style.background = "#f59e0b";
      dragGuideEl.setAttribute("data-guide-tone", "blocked");
      if (hoveredCol.kind === "principle" || hoveredCol.id === "principle") {
        dragGuideTextEl.textContent =
          lang === "zh"
            ? "原则列不可直接拖入，请在节点详情中使用「提升为原则」"
            : "Cannot drop into Principles · Use Promote to Principle in Node Inspector";
      } else if (hoveredCol.id === "maturity:falsified") {
        dragGuideTextEl.textContent =
          lang === "zh"
            ? "已证伪列不可直接拖入，请在节点详情中使用「证伪」"
            : "Cannot drop into Falsified · Use Invalidate in Node Inspector";
      } else {
        dragGuideTextEl.textContent =
          lang === "zh" ? "此列不支持直接拖放更改" : "This column cannot accept dropped cards";
      }
      return;
    }

    dragGuideDotEl.style.background = "#a1a1aa";
    dragGuideEl.setAttribute("data-guide-tone", "idle");
    dragGuideTextEl.textContent =
      groupBy === "maturity"
        ? lang === "zh"
          ? `正在拖拽 #${activeDragCard.cleanId}（${activeDragCard.sourceLabel}），拖入高亮列以调整成熟度`
          : `Dragging #${activeDragCard.cleanId} (${activeDragCard.sourceLabel}) · Drop into a highlighted column to update maturity`
        : lang === "zh"
          ? `正在拖拽 #${activeDragCard.cleanId}（${activeDragCard.sourceLabel}），拖入高亮列以修改节点类型`
          : `Dragging #${activeDragCard.cleanId} (${activeDragCard.sourceLabel}) · Drop into a highlighted column to change node type`;
  };

  const scrollLocationIntoView = (colIdx: number, rowIdx?: number) => {
    const state = api.getState();
    const proj = ensureSliceProjection(state);
    const col = proj.columns[colIdx];
    if (!col) return;

    const effW = viewportEl.clientWidth > 0 ? viewportEl.clientWidth : viewportW;
    const colLeft = BOARD_PAD_X + colIdx * BOARD_COL_STRIDE;
    const colRight = colLeft + BOARD_COL_WIDTH;
    if (colLeft < viewportEl.scrollLeft) {
      viewportEl.scrollLeft = Math.max(0, colLeft - BOARD_PAD_X);
    } else if (colRight > viewportEl.scrollLeft + effW) {
      viewportEl.scrollLeft = Math.max(0, colRight - effW + BOARD_PAD_X);
    }

    if (typeof rowIdx === "number" && rowIdx >= 0) {
      const metrics = cardMetricsForDensity(density);
      const listH = Math.max(metrics.height, viewportH - BOARD_COL_HEADER_HEIGHT - 64);
      const curScrollTop = scrollTopByColId.get(col.id) ?? 0;
      const cardTop = BOARD_COL_LIST_PAD_Y + rowIdx * metrics.stride;
      const cardBottom = cardTop + metrics.height;
      let nextScrollTop = curScrollTop;
      if (cardTop < curScrollTop) {
        nextScrollTop = Math.max(0, cardTop - BOARD_COL_LIST_PAD_Y);
      } else if (cardBottom > curScrollTop + listH) {
        nextScrollTop = Math.max(0, cardBottom - listH + BOARD_COL_LIST_PAD_Y);
      }
      scrollTopByColId.set(col.id, nextScrollTop);
      const mountedCol = mountedColumns.get(col.id);
      if (mountedCol) {
        mountedCol.scrollEl.scrollTop = nextScrollTop;
      }
    }

    renderWindow();
  };

  const triggerPulse = (cardKey: string) => {
    pulsedCardKey = cardKey;
    if (pulseTimer !== null) {
      clearTimeout(pulseTimer);
      pulseTimer = null;
    }
    renderWindow();
    pulseTimer = setTimeout(() => {
      pulseTimer = null;
      if (disposed) return;
      pulsedCardKey = null;
      renderWindow();
    }, PULSE_DURATION_MS);
  };

  const applyPendingFocusColumn = () => {
    if (!pendingFocusColumnId) return;
    const targetColId = pendingFocusColumnId;
    pendingFocusColumnId = null;
    const proj = ensureSliceProjection(api.getState());
    const idx = proj.columnIndexById.get(targetColId);
    if (idx !== undefined) {
      scrollLocationIntoView(idx);
    }
  };

  const triggerTrackTransition = (dir: "from-right" | "from-left" | "fade") => {
    if (tabTransitionTimer !== null) {
      clearTimeout(tabTransitionTimer);
      tabTransitionTimer = null;
    }
    trackEl.removeAttribute("data-tab-transition");
    void trackEl.offsetWidth;
    trackEl.setAttribute("data-tab-transition", dir);
    tabTransitionTimer = setTimeout(() => {
      tabTransitionTimer = null;
      if (!disposed) {
        trackEl.removeAttribute("data-tab-transition");
      }
    }, 220);
  };

  const setGroupByMode = (nextGroup: BoardGroupBy) => {
    if (groupBy === nextGroup) return;
    const prevIdx = GROUP_OPTIONS.findIndex((o) => o.id === groupBy);
    const nextIdx = GROUP_OPTIONS.findIndex((o) => o.id === nextGroup);
    groupBy = nextGroup;
    sliceProjection = null;
    scrollTopByColId.clear();
    statusCycleCursorByCol.clear();
    viewportEl.scrollLeft = 0;
    persistBoardPrefs(api.getState().projectId);
    renderWindow();
    triggerTrackTransition(nextIdx >= prevIdx ? "from-right" : "from-left");
  };

  // ── Command Strip & Floating Bar Event Listeners ──
  toolbarEl.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement | null;
    const groupBtn = target?.closest?.(".ks-board-seg-btn[data-board-group]") as HTMLElement | null;
    if (groupBtn) {
      const next = groupBtn.getAttribute("data-board-group") as BoardGroupBy | null;
      if (next) setGroupByMode(next);
      return;
    }

    const filterBtn = target?.closest?.("[data-board-filter]") as HTMLElement | null;
    if (filterBtn) {
      const next = filterBtn.getAttribute("data-board-filter") as BoardQuickFilter | null;
      if (next) {
        const resolved = quickFilter === next && next !== "all" ? "all" : next;
        if (resolved !== quickFilter) {
          quickFilter = resolved;
          sliceProjection = null;
          viewportEl.scrollLeft = 0;
          renderWindow();
          triggerTrackTransition("fade");
        }
      }
      return;
    }

    if (target?.closest?.(".ks-board-search-clear")) {
      searchQuery = "";
      searchInputEl.value = "";
      sliceProjection = null;
      renderWindow();
      searchInputEl.focus?.();
      return;
    }

    const actionBtn = target?.closest?.("[data-board-action]") as HTMLElement | null;
    if (actionBtn) {
      const act = actionBtn.getAttribute("data-board-action");
      if (act === "cycle-sort") {
        const idx = SORT_ORDER.indexOf(sortBy);
        sortBy = SORT_ORDER[(idx + 1) % SORT_ORDER.length]!;
        sliceProjection = null;
        persistBoardPrefs(api.getState().projectId);
        renderWindow();
      } else if (act === "toggle-density") {
        density = density === "standard" ? "compact" : "standard";
        persistBoardPrefs(api.getState().projectId);
        renderWindow();
      } else if (act === "back-canvas") {
        api.locateOnSpatialCanvas?.([]);
      }
    }
  });

  searchInputEl.addEventListener("input", () => {
    searchQuery = searchInputEl.value;
    sliceProjection = null;
    renderWindow();
  });

  searchInputEl.addEventListener("keydown", (ev) => {
    const keyEv = ev as KeyboardEvent;
    if (keyEv.key === "Escape") {
      keyEv.preventDefault();
      keyEv.stopPropagation();
      if (searchQuery) {
        searchQuery = "";
        searchInputEl.value = "";
        sliceProjection = null;
        renderWindow();
      }
      viewportEl.focus?.({ preventScroll: true });
    }
  });

  jumpRailEl.addEventListener("click", (ev) => {
    const pill = (ev.target as HTMLElement | null)?.closest?.("[data-jump-col-id]") as HTMLElement | null;
    const colId = pill?.getAttribute("data-jump-col-id");
    if (!colId) return;
    const proj = ensureSliceProjection(api.getState());
    const idx = proj.columnIndexById.get(colId);
    if (idx !== undefined) {
      scrollLocationIntoView(idx);
    }
  });

  emptyEl.addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest?.("[data-board-empty-action]") as HTMLElement | null;
    const act = btn?.getAttribute("data-board-empty-action");
    if (!act) return;
    ev.stopPropagation();
    if (act === "reset-filters") {
      quickFilter = "all";
      searchQuery = "";
      searchInputEl.value = "";
      sliceProjection = null;
      renderWindow();
    } else if (act === "show-all-docs") {
      api.setScope?.("project");
    } else if (act === "open-docs") {
      api.openSidebarDocs?.();
    } else if (act === "open-chat") {
      api.openAgentStage?.();
    } else if (act === "create-node") {
      const snap = api.getSnapshot();
      const curState = api.getState();
      const activeRel = curState.activeCanvasDocRelPath ?? curState.activeFilePath ?? "";
      const activeCase = snap?.vault_files?.find(
        (f) => f.kind === "case" && f.rel_path === activeRel,
      )?.id;
      const firstCase = snap?.vault_files?.find((f) => f.kind === "case")?.id;
      const targetCase = activeCase || firstCase;
      if (targetCase) {
        api.openNodeInspector?.({
          mode: "create",
          caseId: targetCase,
          branchId: curState.branchId || "main",
        });
      }
    }
  });

  selectionBarEl.addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest?.("[data-board-sel-action]") as HTMLElement | null;
    const act = btn?.getAttribute("data-board-sel-action");
    if (!act) return;
    ev.stopPropagation();
    const state = api.getState();
    if (act === "discuss") {
      api.discussNodesWithAgent?.(selectedKeys(state));
    } else if (act === "mcp") {
      api.previewMcpSelection?.();
    } else if (act === "locate") {
      locateKeys(selectedKeys(state));
    } else if (act === "clear") {
      api.select([]);
    }
  });

  // ── Viewport Delegated Interactions ──
  toolbarEl.addEventListener("mouseenter", clearBoardHover);
  jumpRailEl.addEventListener("mouseenter", clearBoardHover);
  selectionBarEl.addEventListener("mouseenter", clearBoardHover);
  rootEl.addEventListener("mouseleave", clearBoardHover);
  rootEl.addEventListener("pointerleave", clearBoardHover);

  viewportEl.addEventListener("scroll", () => {
    clearBoardHover();
    api.suppressHoverPeek?.(180);
    renderWindow();
  });

  viewportEl.addEventListener("wheel", (ev) => {
    const wheelEv = ev as WheelEvent;
    api.suppressHoverPeek?.(180);
    if (wheelEv.ctrlKey || wheelEv.metaKey) return;
    const targetEl = wheelEv.target as HTMLElement | null;
    const colScroll = targetEl?.closest?.(".ks-board-col-scroll") as HTMLElement | null;
    const colCanScrollY =
      colScroll && (colScroll.scrollHeight ?? 0) > (colScroll.clientHeight ?? 0) + 2;
    if (wheelEv.shiftKey && Math.abs(wheelEv.deltaY) > Math.abs(wheelEv.deltaX)) {
      wheelEv.preventDefault();
      viewportEl.scrollLeft += wheelEv.deltaY;
    } else if (!colCanScrollY && Math.abs(wheelEv.deltaY) > Math.abs(wheelEv.deltaX)) {
      wheelEv.preventDefault();
      viewportEl.scrollLeft += wheelEv.deltaY;
    }
  });

  // Middle mouse or Space+Left pan
  const endPanSession = () => {
    if (!panDragSession) return;
    panDragSession = null;
    rootEl.removeAttribute("data-panning");
  };
  const createDragGhost = (dotColor: string, cleanId: string, snippet: string) => {
    dragGhostEl?.remove();
    const ghost = createEl("div", "ks-board-drag-ghost");
    ghost.setAttribute("aria-hidden", "true");
    const dot = createEl("span", "ks-board-drag-ghost-dot");
    dot.style.background = dotColor;
    const idSpan = createEl("span", "ks-board-drag-ghost-id");
    idSpan.textContent = `#${cleanId}`;
    const textSpan = createEl("span", "ks-board-drag-ghost-text");
    const compact = snippet.replace(/\s+/g, " ").trim();
    textSpan.textContent = compact.length > 32 ? `${compact.slice(0, 32)}…` : compact;
    ghost.append(dot, idSpan, textSpan);
    rootEl.appendChild(ghost);
    dragGhostEl = ghost;
  };
  const positionDragGhost = (clientX: number, clientY: number) => {
    if (!dragGhostEl) return;
    const rootRect =
      typeof rootEl.getBoundingClientRect === "function" ? rootEl.getBoundingClientRect() : null;
    const baseLeft = rootRect ? rootRect.left : 0;
    const baseTop = rootRect ? rootRect.top : 0;
    const x = Math.max(8, (Number.isFinite(clientX) ? clientX : 0) - baseLeft + 12);
    const y = Math.max(8, (Number.isFinite(clientY) ? clientY : 0) - baseTop + 12);
    dragGhostEl.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  };
  const resolveDropColumnIdAtPointer = (ev: PointerEvent | MouseEvent): string | null => {
    const cx = ev.clientX;
    const cy = ev.clientY;
    if (
      realDoc &&
      typeof realDoc.elementFromPoint === "function" &&
      Number.isFinite(cx) &&
      Number.isFinite(cy) &&
      (cx !== 0 || cy !== 0)
    ) {
      const hit = realDoc.elementFromPoint(cx, cy) as HTMLElement | null;
      const hitColId = hit?.closest?.(".ks-board-col")?.getAttribute("data-col-id");
      if (hitColId) return hitColId;
    }
    if (Number.isFinite(cx) && Number.isFinite(cy)) {
      for (const [colId, colDom] of mountedColumns.entries()) {
        if (typeof colDom.el.getBoundingClientRect !== "function") continue;
        const rect = colDom.el.getBoundingClientRect();
        if (
          rect.width > 0 &&
          rect.height > 0 &&
          cx >= rect.left &&
          cx <= rect.right &&
          cy >= rect.top &&
          cy <= rect.bottom
        ) {
          return colId;
        }
      }
    }
    return (
      ((ev.target as HTMLElement | null)?.closest?.(".ks-board-col")?.getAttribute("data-col-id") as
        | string
        | null) ?? null
    );
  };
  const clearAllDropTargets = () => {
    for (const colDom of mountedColumns.values()) {
      colDom.el.removeAttribute("data-drop-target");
    }
  };
  const cleanupPointerDrag = () => {
    const hadActive = activeDragCard !== null;
    if (activeDragCard) {
      activeDragCard.cardEl.removeAttribute("data-dragging");
      activeDragCard = null;
    }
    pointerDragCandidate = null;
    if (dragGhostEl) {
      dragGhostEl.remove();
      dragGhostEl = null;
    }
    if (realDoc?.body?.classList) {
      realDoc.body.classList.remove("ks-board-dragging");
    }
    clearAllDropTargets();
    syncDragVisualState(null);
    if (hadActive) {
      api.suppressHoverPeek?.(10);
    }
  };

  const realWin = realDoc?.defaultView ?? (typeof window !== "undefined" ? window : null);

  const onDocKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === "Escape" && (activeDragCard !== null || pointerDragCandidate !== null)) {
      ev.preventDefault();
      ev.stopPropagation();
      cleanupPointerDrag();
      return;
    }
    if (ev.code === "Space" && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      const target = ev.target as HTMLElement | null;
      if (!target?.closest?.("input, textarea")) {
        isSpaceHeld = true;
      }
    }
  };
  const onDocKeyUp = (ev: KeyboardEvent) => {
    if (ev.code === "Space") {
      isSpaceHeld = false;
      endPanSession();
    }
  };
  const onWindowMouseMove = (ev: MouseEvent) => {
    if (!panDragSession) return;
    const dx = ev.clientX - panDragSession.startX;
    viewportEl.scrollLeft = Math.max(0, panDragSession.startScrollLeft - dx);
  };
  const onWindowBlur = () => {
    isSpaceHeld = false;
    endPanSession();
    cleanupPointerDrag();
    clearBoardHover();
  };

  const handledPointerEvents = new WeakSet<Event>();
  const onPointerMove = (ev: PointerEvent) => {
    if (disposed || handledPointerEvents.has(ev)) return;
    handledPointerEvents.add(ev);
    const pointerId = typeof ev.pointerId === "number" ? ev.pointerId : 0;

    if (!activeDragCard) {
      const cand = pointerDragCandidate;
      if (!cand || cand.pointerId !== pointerId) return;
      const dx = (Number.isFinite(ev.clientX) ? ev.clientX : cand.startX) - cand.startX;
      const dy = (Number.isFinite(ev.clientY) ? ev.clientY : cand.startY) - cand.startY;
      if (dx * dx + dy * dy < 36) return;

      activeDragCard = {
        origin: cand.origin,
        pointerId: cand.pointerId,
        cleanId: cand.cleanId,
        caseId: cand.caseId,
        branchId: cand.branchId,
        sourceColId: cand.sourceColId,
        sourceLabel: cand.sourceLabel,
        cardEl: cand.cardEl,
      };
      pointerDragCandidate = null;
      cand.cardEl.setAttribute("data-dragging", "true");
      if (realDoc?.body?.classList) {
        realDoc.body.classList.add("ks-board-dragging");
      }
      realWin?.getSelection?.()?.removeAllRanges?.();
      clearBoardHover();
      api.suppressHoverPeek?.(0);
      createDragGhost(cand.dotColor, cand.cleanId, cand.snippet);
    }

    if (activeDragCard.pointerId !== pointerId) return;
    positionDragGhost(ev.clientX, ev.clientY);

    if (typeof viewportEl.getBoundingClientRect === "function" && Number.isFinite(ev.clientX)) {
      const vpRect = viewportEl.getBoundingClientRect();
      if (vpRect.width > 96) {
        if (ev.clientX < vpRect.left + 36) {
          viewportEl.scrollLeft = Math.max(0, viewportEl.scrollLeft - 18);
        } else if (ev.clientX > vpRect.right - 36) {
          viewportEl.scrollLeft += 18;
        }
      }
    }

    const hoveredColId = resolveDropColumnIdAtPointer(ev);
    syncDragVisualState(hoveredColId);
  };

  const onPointerUp = (ev: PointerEvent) => {
    if (disposed || handledPointerEvents.has(ev)) return;
    handledPointerEvents.add(ev);
    const pointerId = typeof ev.pointerId === "number" ? ev.pointerId : 0;

    if (!activeDragCard) {
      if (pointerDragCandidate && pointerDragCandidate.pointerId === pointerId) {
        pointerDragCandidate = null;
      }
      return;
    }
    if (activeDragCard.pointerId !== pointerId) return;

    suppressNextClick = true;
    if (suppressClickTimer !== null) {
      clearTimeout(suppressClickTimer);
    }
    suppressClickTimer = setTimeout(() => {
      suppressClickTimer = null;
      suppressNextClick = false;
    }, 80);

    const moved = activeDragCard;
    const targetColId = resolveDropColumnIdAtPointer(ev);
    cleanupPointerDrag();

    if (!targetColId || targetColId === moved.sourceColId || !matchesScope(moved.origin, api.getSnapshot())) return;
    const proj = ensureSliceProjection(api.getState());
    const col = proj.columns.find((c) => c.id === targetColId);
    if (!col || (!col.dropMaturity && !col.dropKind)) return;

    pendingDroppedKey = nodeSelectionKey(moved.cleanId, moved.branchId);
    const updatePromise = api.updateNodeField?.({
      caseId: moved.caseId,
      nodeId: moved.cleanId,
      branchId: moved.branchId,
      maturity: col.dropMaturity,
      kind: col.dropKind,
    });
    if (updatePromise && typeof updatePromise.then === "function") {
      void updatePromise.then((ok) => {
        if (!ok && pendingDroppedKey === nodeSelectionKey(moved.cleanId, moved.branchId)) {
          pendingDroppedKey = null;
        }
      });
    } else {
      pendingDroppedKey = null;
    }
  };

  const onPointerCancel = () => {
    if (!disposed) {
      cleanupPointerDrag();
    }
  };

  if (realDoc && typeof realDoc.addEventListener === "function") {
    realDoc.addEventListener("keydown", onDocKeyDown);
    realDoc.addEventListener("keyup", onDocKeyUp);
  }
  if (realWin && typeof realWin.addEventListener === "function") {
    realWin.addEventListener("mousemove", onWindowMouseMove);
    realWin.addEventListener("mouseup", endPanSession);
    realWin.addEventListener("pointermove", onPointerMove as EventListener);
    realWin.addEventListener("pointerup", onPointerUp as EventListener);
    realWin.addEventListener("pointercancel", onPointerCancel);
    realWin.addEventListener("blur", onWindowBlur);
  }
  viewportEl.addEventListener("pointermove", onPointerMove as EventListener);
  viewportEl.addEventListener("pointerup", onPointerUp as EventListener);
  viewportEl.addEventListener("pointercancel", onPointerCancel);

  viewportEl.addEventListener("mousedown", (ev) => {
    const mouseEv = ev as MouseEvent;
    if (mouseEv.button === 1 || (mouseEv.button === 0 && isSpaceHeld)) {
      mouseEv.preventDefault();
      panDragSession = {
        startX: mouseEv.clientX,
        startScrollLeft: viewportEl.scrollLeft,
      };
      rootEl.setAttribute("data-panning", "true");
      api.suppressHoverPeek?.(200);
    }
  });

  // Pointer-based card Drag-and-Drop (only enabled in `maturity` and `flow` modes on active mainline case nodes)
  viewportEl.addEventListener("pointerdown", (ev) => {
    const ptrEv = ev as PointerEvent;
    if (ptrEv.button !== 0 || isSpaceHeld || panDragSession) return;
    const targetEl = ptrEv.target as HTMLElement | null;
    if (
      targetEl?.closest?.(
        "button, a, input, textarea, .ks-board-chip, .ks-board-src, .ks-board-doc-tag, .ks-board-card-act-btn",
      )
    ) {
      return;
    }
    const cardEl = targetEl?.closest?.(".ks-board-card") as HTMLElement | null;
    if (!cardEl || cardEl.getAttribute("data-draggable") !== "true") return;

    const colEl = cardEl.closest?.(".ks-board-col") as HTMLElement | null;
    const cleanId = cardEl.dataset.nodeId ?? "";
    const caseId = cardEl.dataset.caseId ?? "";
    const branchId = cardEl.dataset.branchId ?? "main";
    const sourceColId = colEl?.getAttribute("data-col-id") ?? "";
    if (!cleanId || !sourceColId) return;

    const state = api.getState();
    const proj = ensureSliceProjection(state);
    const sourceCol = proj.columns.find((c) => c.id === sourceColId);
    const sourceCard = sourceCol?.cards.find(
      (c) => c.cleanId === cleanId && c.branchId === branchId,
    );
    const sourceLabel =
      groupBy === "maturity"
        ? formatMaturityShortLabel(sourceCard?.maturity ?? "working", state.lang)
        : sourceCol?.title || "";
    const dotColor =
      cardEl.querySelector<HTMLElement>(".ks-board-dot")?.style.background ||
      sourceCol?.tierColorHint ||
      "#38bdf8";
    const snippet =
      sourceCard?.displayText ||
      cardEl.querySelector<HTMLElement>(".ks-board-card-body")?.textContent ||
      cleanId;

    pointerDragCandidate = {
      origin: projectScope(api.getSnapshot()),
      pointerId: typeof ptrEv.pointerId === "number" ? ptrEv.pointerId : 0,
      cleanId,
      caseId,
      branchId,
      sourceColId,
      sourceLabel,
      dotColor,
      snippet,
      cardEl,
      startX: Number.isFinite(ptrEv.clientX) ? ptrEv.clientX : 0,
      startY: Number.isFinite(ptrEv.clientY) ? ptrEv.clientY : 0,
    };
  });

  viewportEl.addEventListener("click", (ev) => {
    if (suppressNextClick) {
      suppressNextClick = false;
      if (suppressClickTimer !== null) {
        clearTimeout(suppressClickTimer);
        suppressClickTimer = null;
      }
      ev.stopPropagation();
      return;
    }
    const targetEl = ev.target as HTMLElement | null;

    // 1. Column `+` quick create button
    const addBtn = targetEl?.closest?.("[data-col-add='true']") as HTMLElement | null;
    if (addBtn) {
      ev.stopPropagation();
      const colEl = addBtn.closest?.(".ks-board-col") as HTMLElement | null;
      if (colEl?.getAttribute("data-selectable") === "false") return;
      const colId = colEl?.getAttribute("data-col-id") ?? "";
      const curState = api.getState();
      const proj = ensureSliceProjection(curState);
      const col = proj.columns.find((c) => c.id === colId);
      const snap = api.getSnapshot();
      const activeRel = curState.activeCanvasDocRelPath ?? curState.activeFilePath ?? "";
      const activeDocCase =
        snap?.vault_files?.find((f) => f.kind === "case" && f.rel_path === activeRel)?.id ??
        (activeRel.startsWith("cases/")
          ? activeRel.replace(/^cases\//, "").replace(/\.md$/, "")
          : "");
      const firstCase = snap?.vault_files?.find((f) => f.kind === "case")?.id ?? "";
      const caseId = col?.createDefaultCaseId || activeDocCase || firstCase;
      if (caseId) {
        api.openNodeInspector?.({
          mode: "create",
          caseId,
          branchId: curState.branchId || "main",
          defaultKind: col?.createDefaultKind,
          defaultMaturity: col?.createDefaultMaturity,
        });
      }
      return;
    }

    // 2. Column header status jump pills (`stale` / `falsified`)
    const jumpPill = targetEl?.closest?.("[data-jump-status]") as HTMLElement | null;
    if (jumpPill) {
      ev.stopPropagation();
      const colEl = jumpPill.closest?.(".ks-board-col") as HTMLElement | null;
      if (colEl?.getAttribute("data-selectable") === "false") return;
      const colId = colEl?.getAttribute("data-col-id") ?? "";
      const targetStatus = jumpPill.getAttribute("data-jump-status");
      const proj = ensureSliceProjection(api.getState());
      const colIdx = proj.columnIndexById.get(colId);
      const col = colIdx !== undefined ? proj.columns[colIdx] : undefined;
      if (col && colIdx !== undefined && targetStatus) {
        const matches: { rowIdx: number; card: BoardVisibleCard }[] = [];
        for (let r = 0; r < col.cards.length; r++) {
          const card = col.cards[r]!;
          if (
            card.effectiveStatus === targetStatus &&
            api.evaluateDocScope(card.node.case_id, card.docRelPath, card.node.tier).isSelectable
          ) {
            matches.push({ rowIdx: r, card });
          }
        }
        if (matches.length > 0) {
          const cursorKey = `${colId}::${targetStatus}`;
          const nextCursor = (statusCycleCursorByCol.get(cursorKey) ?? -1) + 1;
          const hit = matches[nextCursor % matches.length]!;
          statusCycleCursorByCol.set(cursorKey, nextCursor);
          scrollLocationIntoView(colIdx, hit.rowIdx);
          triggerPulse(hit.card.key);
          selectKeys([hit.card.key]);
        }
      }
      return;
    }

    // 3. Column header (opens doc in `document` mode; backward-compatible with clicks on `.ks-board-col-head`)
    const colHead = targetEl?.closest?.(".ks-board-col-head") as HTMLElement | null;
    if (colHead) {
      const relPath = colHead.dataset.docRelPath;
      if (relPath) void api.openDocument(relPath);
      return;
    }

    // Guard interactive sub-elements inside a non-selectable card/column
    const ancestorCard = targetEl?.closest?.(".ks-board-card") as HTMLElement | null;
    const ancestorCol = ancestorCard?.closest?.(".ks-board-col") as HTMLElement | null;
    if (
      ancestorCard &&
      (ancestorCol?.getAttribute("data-selectable") === "false" ||
        ancestorCard.getAttribute("data-selectable") === "false")
    ) {
      return;
    }

    // 4. Interactive sub-elements inside a card
    const docTagBtn = targetEl?.closest?.(".ks-board-doc-tag") as HTMLElement | null;
    if (docTagBtn) {
      ev.stopPropagation();
      const card = docTagBtn.closest<HTMLElement>(".ks-board-card");
      if (card?.dataset.nodeId && card.dataset.branchId && card.dataset.branchId !== "main") {
        void api.openNode(card.dataset.nodeId, card.dataset.branchId);
        return;
      }
      const relPath = docTagBtn.getAttribute("data-doc-rel-path");
      const line = Number(docTagBtn.getAttribute("data-doc-line") || "1");
      if (relPath) void api.openDocument(relPath, Number.isFinite(line) ? line : undefined);
      return;
    }

    const chipBtn = targetEl?.closest?.(".ks-board-chip") as HTMLElement | null;
    if (chipBtn) {
      ev.stopPropagation();
      const entityName = chipBtn.getAttribute("data-entity-name");
      if (entityName) api.toggleEntityFilter?.(entityName);
      return;
    }

    const srcBtn = targetEl?.closest?.(".ks-board-src") as HTMLElement | null;
    if (srcBtn) {
      ev.stopPropagation();
      const rawSrc = srcBtn.getAttribute("data-source-ref");
      const parentCard = srcBtn.closest?.(".ks-board-card") as HTMLElement | null;
      const nodeId = parentCard?.dataset.nodeId;
      if (rawSrc) void api.openSourceCitation?.(rawSrc, nodeId, parentCard?.dataset.branchId);
      return;
    }

    const cardActBtn = targetEl?.closest?.(".ks-board-card-act-btn") as HTMLElement | null;
    if (cardActBtn) {
      ev.stopPropagation();
      const act = cardActBtn.getAttribute("data-card-action");
      const parentCard = cardActBtn.closest?.(".ks-board-card") as HTMLElement | null;
      const nodeId = parentCard?.dataset.nodeId ?? "";
      const caseId = parentCard?.dataset.caseId ?? "";
      const branchId = parentCard?.dataset.branchId ?? "main";
      if (!nodeId) return;
      if (act === "revalidate") {
        if (cardActBtn.hidden) return;
        const bodyText = parentCard?.querySelector(".ks-board-card-body")?.textContent ?? "";
        api.revalidateStaleNode?.({ caseId, nodeId, branchId, content: bodyText });
      } else if (act === "locate") {
        locateKeys([nodeSelectionKey(nodeId, branchId)]);
      } else if (act === "open-doc") {
        void api.openNode(nodeId, branchId);
      }
      return;
    }

    // 5. Card selection
    const cardEl = targetEl?.closest?.(".ks-board-card") as HTMLElement | null;
    if (cardEl) {
      const parentCol = cardEl.closest?.(".ks-board-col") as HTMLElement | null;
      if (
        parentCol?.getAttribute("data-selectable") === "false" ||
        cardEl.getAttribute("data-selectable") === "false"
      ) {
        return;
      }
      viewportEl.focus?.({ preventScroll: true });
      const nodeId = cardEl.dataset.nodeId ?? "";
      if (!nodeId) return;
      const key = nodeSelectionKey(nodeId, cardEl.dataset.branchId);
      if ((ev as MouseEvent).shiftKey) {
        const nextSet = new Set(selectedKeys(api.getState()));
        if (!nextSet.delete(key)) nextSet.add(key);
        selectKeys(Array.from(nextSet), nextSet.size > 0);
      } else {
        selectKeys([key]);
      }
      return;
    }

    if (api.getState().selectedNodeIds.length > 0) {
      api.select([]);
    }
  });

  viewportEl.addEventListener("dblclick", (ev) => {
    const targetEl = ev.target as HTMLElement | null;
    if (
      targetEl?.closest?.(".ks-board-chip, .ks-board-src, .ks-board-doc-tag, .ks-board-card-act-btn")
    ) {
      return;
    }
    const cardEl = targetEl?.closest?.(".ks-board-card") as HTMLElement | null;
    const parentCol = cardEl?.closest?.(".ks-board-col") as HTMLElement | null;
    if (
      parentCol?.getAttribute("data-selectable") === "false" ||
      cardEl?.getAttribute("data-selectable") === "false"
    ) {
      return;
    }
    const nodeId = cardEl?.dataset.nodeId;
    if (nodeId) {
      void api.openNode(nodeId, cardEl?.dataset.branchId);
    }
  });

  viewportEl.addEventListener("mouseover", (ev) => {
    if (activeDragCard !== null || panDragSession !== null) {
      clearBoardHover();
      return;
    }
    const targetEl = ev.target as HTMLElement | null;
    const cardEl = targetEl?.closest?.(".ks-board-card") as HTMLElement | null;
    const parentCol = cardEl?.closest?.(".ks-board-col") as HTMLElement | null;
    if (
      cardEl?.dataset.nodeId &&
      parentCol?.getAttribute("data-selectable") !== "false" &&
      cardEl.getAttribute("data-selectable") !== "false"
    ) {
      const nextNodeId = cardEl.dataset.nodeId;
      const nextKey = nodeSelectionKey(nextNodeId, cardEl.dataset.branchId);
      if (activeHoveredKey !== nextKey || hoverKey(api.getState()) !== nextKey) {
        activeHoveredKey = nextKey;
        api.hover(nextNodeId, cardEl.dataset.branchId);
      }
      if (targetEl?.closest?.(".ks-board-card-actions")) {
        api.hoverPeek?.(null);
      } else if (typeof cardEl.getBoundingClientRect === "function") {
        const cardRect = cardEl.getBoundingClientRect();
        const paneEl =
          (host.closest?.("#ks-graph-pane") as HTMLElement | null) ??
          realDoc?.getElementById("ks-graph-pane") ??
          null;
        const paneRect = paneEl?.getBoundingClientRect?.();
        if (cardRect.width > 0 && paneRect && paneRect.width > 0) {
          api.hoverPeek?.(nextNodeId, cardEl.dataset.branchId || "main", {
            left: cardRect.left - paneRect.left,
            top: cardRect.top - paneRect.top,
            right: cardRect.right - paneRect.left,
            bottom: cardRect.bottom - paneRect.top,
            cx: cardRect.left - paneRect.left + cardRect.width * 0.5,
            cy: cardRect.top - paneRect.top + cardRect.height * 0.5,
          });
        }
      }
    } else {
      clearBoardHover();
    }
  });

  viewportEl.addEventListener("mouseout", (ev) => {
    const related = (ev as MouseEvent).relatedTarget as
      | (Node & { closest?: (sel: string) => Element | null })
      | null;
    if (
      !related ||
      (typeof viewportEl.contains === "function" && !viewportEl.contains(related)) ||
      !related.closest?.(".ks-board-card")
    ) {
      clearBoardHover();
    }
  });

  viewportEl.addEventListener("mouseleave", clearBoardHover);
  viewportEl.addEventListener("pointerleave", clearBoardHover);

  viewportEl.addEventListener("keydown", (ev) => {
    const keyEv = ev as KeyboardEvent;
    if (keyEv.metaKey || keyEv.ctrlKey || keyEv.altKey) return;
    if ((keyEv.target as HTMLElement | null)?.closest?.("input, textarea")) return;

    if (keyEv.key === "/") {
      keyEv.preventDefault();
      searchInputEl.focus?.();
      return;
    }
    if (keyEv.key === "1") {
      keyEv.preventDefault();
      setGroupByMode("flow");
      return;
    }
    if (keyEv.key === "2") {
      keyEv.preventDefault();
      setGroupByMode("triage");
      return;
    }
    if (keyEv.key === "3") {
      keyEv.preventDefault();
      setGroupByMode("document");
      return;
    }
    if (keyEv.key === "4") {
      keyEv.preventDefault();
      setGroupByMode("maturity");
      return;
    }
    if (keyEv.key === "Escape") {
      if (searchQuery) {
        keyEv.preventDefault();
        searchQuery = "";
        searchInputEl.value = "";
        sliceProjection = null;
        renderWindow();
        return;
      }
      if (quickFilter !== "all") {
        keyEv.preventDefault();
        quickFilter = "all";
        sliceProjection = null;
        renderWindow();
        return;
      }
      return;
    }

    const state = api.getState();
    const proj = ensureSliceProjection(state);
    if (proj.columns.length === 0) return;

    const isCardSelectable = (card: BoardVisibleCard): boolean =>
      api.evaluateDocScope(card.node.case_id, card.docRelPath, card.node.tier).isSelectable;
    const isColSelectable = (col: BoardVisibleColumn): boolean =>
      groupBy === "document"
        ? api.evaluateDocScope(col.id, col.relPath).isSelectable
        : col.cards.some(isCardSelectable);

    const currentKey = focusKey(state) ?? selectedKeys(state)[0];
    const locations = state.selectedNodes ? proj.cardLocationByKey : proj.cardLocationById;
    const loc = currentKey ? locations.get(currentKey) : undefined;
    const curCard = loc ? proj.columns[loc.colIdx]?.cards[loc.rowIdx] : undefined;
    if (keyEv.key === "Enter") {
      if (curCard && isCardSelectable(curCard)) {
        keyEv.preventDefault();
        void api.openNode(curCard.cleanId, curCard.branchId);
      }
      return;
    }

    const dir =
      keyEv.key === "ArrowDown" || keyEv.key === "j"
        ? "down"
        : keyEv.key === "ArrowUp" || keyEv.key === "k"
          ? "up"
          : keyEv.key === "ArrowRight" || keyEv.key === "l"
            ? "right"
            : keyEv.key === "ArrowLeft" || keyEv.key === "h"
              ? "left"
              : null;
    if (!dir) return;

    keyEv.preventDefault();
    if (!loc || !curCard || !isCardSelectable(curCard)) {
      for (let c = 0; c < proj.columns.length; c++) {
        const row = proj.columns[c].cards.findIndex(isCardSelectable);
        if (row >= 0) {
          const firstCard = proj.columns[c].cards[row]!;
          scrollLocationIntoView(c, row);
          selectKeys([firstCard.key]);
          return;
        }
      }
      return;
    }

    let nextColIdx = loc.colIdx;
    let nextRowIdx = loc.rowIdx;

    if (dir === "down") {
      for (let r = loc.rowIdx + 1; r < proj.columns[nextColIdx].cards.length; r++) {
        if (isCardSelectable(proj.columns[nextColIdx].cards[r])) {
          nextRowIdx = r;
          break;
        }
      }
    } else if (dir === "up") {
      for (let r = loc.rowIdx - 1; r >= 0; r--) {
        if (isCardSelectable(proj.columns[nextColIdx].cards[r])) {
          nextRowIdx = r;
          break;
        }
      }
    } else if (dir === "right") {
      let foundColIdx = -1;
      for (let c = nextColIdx + 1; c < proj.columns.length; c++) {
        if (isColSelectable(proj.columns[c])) {
          foundColIdx = c;
          break;
        }
      }
      if (foundColIdx < 0) return;
      nextColIdx = foundColIdx;
      const colCards = proj.columns[nextColIdx].cards;
      const clampedRow = Math.min(colCards.length - 1, nextRowIdx);
      if (colCards[clampedRow] && isCardSelectable(colCards[clampedRow])) {
        nextRowIdx = clampedRow;
      } else {
        nextRowIdx = colCards.findIndex(isCardSelectable);
        if (nextRowIdx < 0) return;
      }
    } else if (dir === "left") {
      let foundColIdx = -1;
      for (let c = nextColIdx - 1; c >= 0; c--) {
        if (isColSelectable(proj.columns[c])) {
          foundColIdx = c;
          break;
        }
      }
      if (foundColIdx < 0) return;
      nextColIdx = foundColIdx;
      const colCards = proj.columns[nextColIdx].cards;
      const clampedRow = Math.min(colCards.length - 1, nextRowIdx);
      if (colCards[clampedRow] && isCardSelectable(colCards[clampedRow])) {
        nextRowIdx = clampedRow;
      } else {
        nextRowIdx = colCards.findIndex(isCardSelectable);
        if (nextRowIdx < 0) return;
      }
    }

    const targetCard = proj.columns[nextColIdx]?.cards[nextRowIdx];
    if (!targetCard) return;
    scrollLocationIntoView(nextColIdx, nextRowIdx);
    selectKeys([targetCard.key]);
  });

  const sub = api.onChange((event) => {
    if (disposed) return;
    activeHoveredKey = hoverKey(event.state);
    const nextProjectId = event.state.projectId ?? "";
    if (nextProjectId !== lastProjectId) {
      lastProjectId = nextProjectId;
      prefs = loadBoardViewPrefs(nextProjectId);
      groupBy = prefs.groupBy;
      sortBy = prefs.sortBy;
      density = prefs.density;
      quickFilter = "all";
      searchQuery = "";
      searchInputEl.value = "";
      scrollTopByColId.clear();
      statusCycleCursorByCol.clear();
      const pending = consumePendingBoardViewIntent();
      if (pending) {
        if (pending.groupBy) groupBy = pending.groupBy;
        if (pending.quickFilter) quickFilter = pending.quickFilter;
        if (pending.searchQuery !== undefined) {
          searchQuery = pending.searchQuery;
          searchInputEl.value = searchQuery;
        }
        if (pending.focusColumnId) pendingFocusColumnId = pending.focusColumnId;
      }
    }
    if (event.graphChanged || indexedBranch !== event.state.branchId ||
        indexedCompare !== event.state.showAllWhatIfBranches) {
      indexedBranch = event.state.branchId;
      indexedCompare = event.state.showAllWhatIfBranches;
      projectIndex = buildBoardProjectIndex(api.getSnapshot(), event.state);
      structuralBuildCount++;
      viewportEl.setAttribute("data-structural-builds", String(structuralBuildCount));
      sliceProjection = null;
    }
    if (event.themeChanged) {
      applyThemeTokens(api.getTokens());
    }
    renderWindow();
    applyPendingFocusColumn();
    if (event.graphChanged && pendingDroppedKey) {
      const droppedKey = pendingDroppedKey;
      pendingDroppedKey = null;
      const proj = ensureSliceProjection(api.getState());
      const loc = proj.cardLocationByKey.get(droppedKey);
      if (loc) {
        scrollLocationIntoView(loc.colIdx, loc.rowIdx);
        triggerPulse(droppedKey);
      }
    }
  });

  renderWindow();
  applyPendingFocusColumn();
  if (typeof requestAnimationFrame === "function") {
    mountRafId = requestAnimationFrame(() => {
      mountRafId = null;
      if (!disposed) {
        syncToolbarSliders();
      }
    });
  }

  return {
    canAutoReveal() {
      return !disposed && !pointerDragCandidate && !activeDragCard && !panDragSession &&
        quickFilter === "all" && !searchQuery.trim() && searchInputEl.ownerDocument.activeElement !== searchInputEl;
    },
    reveal(target) {
      if (disposed) return;
      const state = api.getState();
      let proj = ensureSliceProjection(state);

      if (target.kind === "node") {
        const cleanId = target.nodeId.replace(/^#/, "");
        const targetKey = target.branchId ? nodeSelectionKey(cleanId, target.branchId) : null;
        let loc = targetKey
          ? proj.cardLocationByKey.get(targetKey)
          : proj.cardLocationById.get(cleanId);
        if (!loc && (quickFilter !== "all" || searchQuery.trim() !== "")) {
          quickFilter = "all";
          searchQuery = "";
          searchInputEl.value = "";
          sliceProjection = null;
          proj = ensureSliceProjection(state);
          loc = targetKey
            ? proj.cardLocationByKey.get(targetKey)
            : proj.cardLocationById.get(cleanId);
        }
        if (loc) {
          const card = proj.columns[loc.colIdx]?.cards[loc.rowIdx];
          scrollLocationIntoView(loc.colIdx, loc.rowIdx);
          if (card) triggerPulse(card.key);
        }
        return;
      }

      if (target.kind === "territory") {
        const idx = target.relPath
          ? proj.columns.findIndex((c) => c.relPath === target.relPath)
          : proj.columnIndexById.get(target.caseId) ?? proj.columns.findIndex(
            (c) =>
              c.id === target.caseId ||
              c.relPath === target.caseId ||
              c.relPath.endsWith(`/${target.caseId}.md`),
          );
        if (idx >= 0) {
          scrollLocationIntoView(idx);
          return;
        }
        // In non-document grouping modes, locate first card belonging to that caseId
        for (let c = 0; c < proj.columns.length; c++) {
          const cards = proj.columns[c].cards;
          for (let r = 0; r < cards.length; r++) {
            if (target.relPath ? cards[r].docRelPath === target.relPath :
                cards[r].docId === target.caseId || cards[r].docRelPath === target.caseId) {
              scrollLocationIntoView(c, r);
              triggerPulse(cards[r].key);
              return;
            }
          }
        }
        return;
      }

      if (target.kind === "entity") {
        const cleanEntity = target.entity.replace(/^@/, "").trim();
        if (!cleanEntity) return;
        for (let c = 0; c < proj.columns.length; c++) {
          const cards = proj.columns[c].cards;
          for (let r = 0; r < cards.length; r++) {
            if (cards[r].allEntities.has(cleanEntity)) {
              scrollLocationIntoView(c, r);
              triggerPulse(cards[r].key);
              return;
            }
          }
        }
        return;
      }

      if (target.kind === "whatIf") {
        let targetKey = "";
        if (target.focus.kind === "branch") {
          const branchId = target.focus.branchId;
          const detail = api.getWhatIfBranches().find((b) => b.branch_id === branchId);
          targetKey = (target.focus.pivotNodeId ?? detail?.pivot_node_id ?? "").replace(/^#/, "");
          if (!targetKey) {
            for (const col of proj.columns) {
              const found = col.cards.find((card) => card.branchId === branchId);
              if (found) {
                targetKey = found.key;
                break;
              }
            }
          }
        } else if (target.focus.kind === "compare-all") {
          for (const col of proj.columns) {
            const found = col.cards.find((card) => card.branchId !== "main");
            if (found) {
              targetKey = found.key;
              break;
            }
          }
        } else if (target.focus.kind === "main") {
          targetKey = (target.focus.pivotNodeId ?? "").replace(/^#/, "");
        }

        if (targetKey) {
          const loc = proj.cardLocationByKey.get(targetKey);
          if (loc) {
            scrollLocationIntoView(loc.colIdx, loc.rowIdx);
            triggerPulse(targetKey);
          }
        } else if (target.focus.kind === "main") {
          viewportEl.scrollLeft = 0;
          renderWindow();
        }
        return;
      }

      if (target.kind === "fit") {
        viewportEl.scrollLeft = 0;
        scrollTopByColId.clear();
        for (const colDom of mountedColumns.values()) {
          colDom.scrollEl.scrollTop = 0;
        }
        renderWindow();
      }
    },

    resize(size: CanvasViewSize) {
      if (disposed) return;
      if (size.width > 0) viewportW = size.width;
      if (size.height > 0) viewportH = size.height;
      renderWindow();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      pulsedCardKey = null;
      pendingDroppedKey = null;
      suppressNextClick = false;
      if (suppressClickTimer !== null) {
        clearTimeout(suppressClickTimer);
        suppressClickTimer = null;
      }
      cleanupPointerDrag();
      lastHoveredDropColId = null;
      if (pulseTimer !== null) {
        clearTimeout(pulseTimer);
        pulseTimer = null;
      }
      if (tabTransitionTimer !== null) {
        clearTimeout(tabTransitionTimer);
        tabTransitionTimer = null;
      }
      if (mountRafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(mountRafId);
        mountRafId = null;
      }
      if (realDoc && typeof realDoc.removeEventListener === "function") {
        realDoc.removeEventListener("keydown", onDocKeyDown);
        realDoc.removeEventListener("keyup", onDocKeyUp);
      }
      if (realWin && typeof realWin.removeEventListener === "function") {
        realWin.removeEventListener("mousemove", onWindowMouseMove);
        realWin.removeEventListener("mouseup", endPanSession);
        realWin.removeEventListener("pointermove", onPointerMove as EventListener);
        realWin.removeEventListener("pointerup", onPointerUp as EventListener);
        realWin.removeEventListener("pointercancel", onPointerCancel);
        realWin.removeEventListener("blur", onWindowBlur);
      }
      clearBoardHover();
      sub.dispose();
      mountedColumns.clear();
      columnPool.length = 0;
      cardPool.length = 0;
      chipPool.length = 0;
      scrollTopByColId.clear();
      statusCycleCursorByCol.clear();
      rootEl.remove();
    },
  };
}

export function createBoardViewExtensionPlugin(): KeystavePluginDefinition {
  return defineKeystavePlugin({
    manifest: {
      id: "ext.board-view",
      name: { zh: "因果看板", en: "Causal Board" },
      version: "2.0.0",
      description: {
        zh: "多维因果切片与真值治理看板：支持思考流、待复核分诊、文档卷宗、成熟度流转，以及跨列因果高亮与详查。",
        en: "Multi-axis Causal Board & Triage Desk: Reasoning Flow, Triage, Documents, and Maturity lanes with causal spotlight and node inspection.",
      },
      author: "Keystave Official",
      trustTier: "official",
      slots: ["canvas.view"],
    },
    activate(ctx) {
      ctx.registerCanvasView({
        id: "ext.board-view",
        label: { zh: "因果看板", en: "Causal Board" },
        shortLabel: { zh: "因果看板", en: "Board" },
        badge: "BOARD",
        icon: "splitPane",
        order: 10,
        description: {
          zh: "按思考流、真值治理、文档或成熟度组织的因果节点看板",
          en: "Causal node board organized by Reasoning Flow, Triage, Document, or Maturity",
        },
        mount: mountBoardView,
      });
    },
  });
}
