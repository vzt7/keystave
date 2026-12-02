// Bundled Read-Only Document Board plugin (`ext.board-view`, `docs/modules/plugin-kernel.md` §5):
// displays each populated case / principle document as a column of cards in Markdown line order,
// keeps all DOM updates safe via `textContent` (without HTML string injection), and windows both axes to stay
// responsive at 60fps on `stress-10k` (120 columns / 10,000 nodes).
import { isNodeClass, isPrincipleTierNode, resolveNodeKindLabel } from "../modeCatalog.ts";
import type {
  ModeSchemaManifest,
  NodeClass,
  NodeSpatialLayout,
  VaultFileEntry,
  WorkbenchSnapshot,
} from "../types.ts";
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

export const BOARD_PAD_X = 16;
export const BOARD_COL_WIDTH = 284;
export const BOARD_COL_GAP = 12;
export const BOARD_COL_STRIDE = BOARD_COL_WIDTH + BOARD_COL_GAP;
export const BOARD_COL_OVERSCAN = 2;

export const BOARD_COL_HEADER_HEIGHT = 44;
export const BOARD_COL_LIST_PAD_Y = 8;
export const BOARD_CARD_HEIGHT = 104;
export const BOARD_CARD_GAP = 8;
export const BOARD_CARD_STRIDE = BOARD_CARD_HEIGHT + BOARD_CARD_GAP;
export const BOARD_CARD_OVERSCAN = 3;

const MAX_CARD_ENTITIES = 3;
const DEFAULT_VIEWPORT_W = 1080;
const DEFAULT_VIEWPORT_H = 680;
const PULSE_DURATION_MS = 900;

export interface BoardIndexedCard {
  readonly node: NodeSpatialLayout;
  readonly cleanId: string;
  readonly branchId: string;
  readonly key: string;
  readonly nodeClass: NodeClass;
  readonly kindKey: string;
  readonly displayText: string;
  readonly eventDate: string | null;
  readonly entities: readonly string[];
  readonly allEntities: ReadonlySet<string>;
  readonly sourceCount: number;
}

export interface BoardIndexedDoc {
  readonly id: string;
  readonly relPath: string;
  readonly title: string;
  readonly kind: "case" | "principle";
  readonly cards: readonly BoardIndexedCard[];
}

export interface BoardProjectIndex {
  readonly docs: readonly BoardIndexedDoc[];
}

export interface BoardVisibleCard extends BoardIndexedCard {
  readonly effectiveStatus: string;
}

export interface BoardVisibleColumn {
  readonly id: string;
  readonly relPath: string;
  readonly title: string;
  readonly kind: "case" | "principle";
  readonly cards: readonly BoardVisibleCard[];
  readonly staleCount: number;
  readonly falsifiedCount: number;
}

export interface BoardSliceProjection {
  readonly key: string;
  readonly columns: readonly BoardVisibleColumn[];
  readonly columnIndexById: ReadonlyMap<string, number>;
  readonly cardLocationById: ReadonlyMap<string, { colIdx: number; rowIdx: number }>;
  readonly cardLocationByKey: ReadonlyMap<string, { colIdx: number; rowIdx: number }>;
}

/** Visible column range `[startCol, endCol)` with overscan for horizontal windowing. */
export function computeBoardVisibleColumnRange(
  scrollLeft: number,
  viewportWidth: number,
  columnCount: number,
): { startCol: number; endCol: number } {
  if (columnCount <= 0) return { startCol: 0, endCol: 0 };
  const safeScroll = Math.max(0, Number.isFinite(scrollLeft) ? scrollLeft : 0);
  const safeWidth = Math.max(BOARD_COL_WIDTH, Number.isFinite(viewportWidth) ? viewportWidth : DEFAULT_VIEWPORT_W);
  const firstVisible = Math.floor(Math.max(0, safeScroll - BOARD_PAD_X) / BOARD_COL_STRIDE);
  const lastVisible = Math.floor(Math.max(0, safeScroll + safeWidth - BOARD_PAD_X) / BOARD_COL_STRIDE);
  const startCol = Math.max(0, firstVisible - BOARD_COL_OVERSCAN);
  const endCol = Math.min(columnCount, Math.max(startCol + 1, lastVisible + 1 + BOARD_COL_OVERSCAN));
  return { startCol, endCol };
}

/** Visible card range `[startRow, endRow)` with overscan for a column's vertical viewport. */
export function computeBoardVisibleCardRange(
  scrollTop: number,
  listHeight: number,
  cardCount: number,
): { startRow: number; endRow: number } {
  if (cardCount <= 0) return { startRow: 0, endRow: 0 };
  const safeScroll = Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0);
  const safeHeight = Math.max(BOARD_CARD_HEIGHT, Number.isFinite(listHeight) ? listHeight : DEFAULT_VIEWPORT_H);
  const firstVisible = Math.floor(Math.max(0, safeScroll - BOARD_COL_LIST_PAD_Y) / BOARD_CARD_STRIDE);
  const lastVisible = Math.floor(
    Math.max(0, safeScroll + safeHeight - BOARD_COL_LIST_PAD_Y) / BOARD_CARD_STRIDE,
  );
  const startRow = Math.max(0, firstVisible - BOARD_CARD_OVERSCAN);
  const endRow = Math.min(cardCount, Math.max(startRow + 1, lastVisible + 1 + BOARD_CARD_OVERSCAN));
  return { startRow, endRow };
}

function normalizeBoardNodeClass(rawClass: string | undefined): NodeClass {
  return isNodeClass(rawClass) ? rawClass : "evidence";
}

function formatBoardNodeKindLabel(
  kindKey: string,
  lang: "zh" | "en",
  modeOrSchema?: ModeSchemaManifest | string | null,
): string {
  const resolved = resolveNodeKindLabel(kindKey, modeOrSchema, lang);
  return lang === "en" ? resolved.toUpperCase() : resolved;
}

const DATE_TOKEN_RE = /^\d{4}(?:-\d{1,2}(?:-\d{1,2})?)?$/;
const INLINE_AT_RE = /@([^\s@#,;，。；：()（）[\]"']+)/g;
const SOURCE_CITATION_RE = /@source:\s*[^\n]+/gi;
const ENTITY_BOUNDARY_RE = /[\s@#,;，。；：、()（）[\]"'.!?！？]/;

function hasExplicitAtMention(content: string, known: string): boolean {
  const needle = `@${known}`;
  let fromIndex = 0;
  while (fromIndex < content.length) {
    const idx = content.indexOf(needle, fromIndex);
    if (idx < 0) return false;
    const prevCh = idx > 0 ? content[idx - 1] : undefined;
    const nextCh = content[idx + needle.length];
    if (
      (prevCh === undefined || ENTITY_BOUNDARY_RE.test(prevCh)) &&
      (nextCh === undefined || ENTITY_BOUNDARY_RE.test(nextCh))
    ) {
      return true;
    }
    fromIndex = idx + 1;
  }
  return false;
}

function extractBoardCardEntities(
  content: string,
  knownEntityNames: readonly string[],
): { entities: string[]; allEntities: Set<string> } {
  const ordered: string[] = [];
  const all = new Set<string>();
  const add = (rawName: string) => {
    const clean = rawName.replace(/^@/, "").trim();
    if (!clean) return;
    if (!all.has(clean)) {
      all.add(clean);
      if (ordered.length < MAX_CARD_ENTITIES) {
        ordered.push(clean);
      }
    }
  };

  if (content.includes("@")) {
    for (const match of content.matchAll(INLINE_AT_RE)) {
      const atIdx = match.index ?? 0;
      if (atIdx > 0 && !ENTITY_BOUNDARY_RE.test(content[atIdx - 1]!)) continue;
      const token = match[1]?.replace(/[.!?！？、]+$/, "");
      if (!token) continue;
      if (DATE_TOKEN_RE.test(token)) continue;
      const lower = token.toLowerCase();
      if (
        lower === "source" ||
        lower.startsWith("source:") ||
        lower === "risk" ||
        lower.startsWith("risk(") ||
        lower === "recorded" ||
        lower === "falsified"
      ) {
        continue;
      }
      add(token);
    }

    for (const known of knownEntityNames) {
      if (!known || all.has(known)) continue;
      if (hasExplicitAtMention(content, known)) {
        add(known);
      }
    }
  }

  return { entities: ordered, allEntities: all };
}

function formatBoardCardBodyText(rawContent: string): string {
  const withoutSources = rawContent.replace(SOURCE_CITATION_RE, "").trim();
  const source = withoutSources || rawContent.trim();
  if (!source) return "";
  const lines = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return "";
  return lines.slice(0, 2).join("\n");
}

function normalizeEventDate(rawEventTime: string | null | undefined): string | null {
  const clean = String(rawEventTime ?? "").replace(/^@/, "").trim();
  if (!clean || clean === "1970-01-01" || clean.startsWith("1970-01-01T")) {
    return null;
  }
  return clean;
}

function countBoardSources(node: NodeSpatialLayout): number {
  if (Array.isArray(node.sources) && node.sources.length > 0) {
    return node.sources.length;
  }
  if (!node.content || !node.content.includes("@source")) return 0;
  const matches = node.content.match(/@source:/gi);
  return matches ? matches.length : 0;
}

/** Builds the structural document/card index in Markdown document order (`cases` then `principles`). */
export function buildBoardProjectIndex(snapshot: WorkbenchSnapshot | null | undefined): BoardProjectIndex {
  const vaultFiles = snapshot?.vault_files ?? [];
  const sceneNodes = snapshot?.scene?.nodes ?? [];
  const entityNames = snapshot?.entity_names ?? [];

  const orderedDocFiles: VaultFileEntry[] = [
    ...vaultFiles.filter((vf) => vf.kind === "case"),
    ...vaultFiles.filter((vf) => vf.kind === "principle"),
  ];
  const firstPrinciple = orderedDocFiles.find((vf) => vf.kind === "principle");

  const docMetaMap = new Map<
    string,
    { id: string; relPath: string; title: string; kind: "case" | "principle"; rawCards: BoardIndexedCard[] }
  >();
  const orderedDocIds: string[] = [];

  for (const vf of orderedDocFiles) {
    if (docMetaMap.has(vf.id)) continue;
    docMetaMap.set(vf.id, {
      id: vf.id,
      relPath: vf.rel_path,
      title: vf.title?.trim() || vf.id,
      kind: vf.kind === "principle" ? "principle" : "case",
      rawCards: [],
    });
    orderedDocIds.push(vf.id);
  }

  for (let i = 0; i < sceneNodes.length; i++) {
    const node = sceneNodes[i];
    let targetDocId = node.case_id;
    if (!docMetaMap.has(targetDocId)) {
      if (firstPrinciple && isPrincipleTierNode(node)) {
        targetDocId = firstPrinciple.id;
      } else {
        const isPrinciple = isPrincipleTierNode(node);
        const kind: "case" | "principle" = isPrinciple ? "principle" : "case";
        const fallbackId = targetDocId || "default";
        targetDocId = fallbackId;
        if (!docMetaMap.has(fallbackId)) {
          docMetaMap.set(fallbackId, {
            id: fallbackId,
            relPath: `${kind === "principle" ? "principles" : "cases"}/${fallbackId}.md`,
            title: fallbackId,
            kind,
            rawCards: [],
          });
          orderedDocIds.push(fallbackId);
        }
      }
    }

    const bucket = docMetaMap.get(targetDocId)!;
    const cleanId = node.node_id.replace(/^#/, "");
    const branchId = node.branch_id && node.branch_id.trim() ? node.branch_id : "main";
    const kindKey = String(node.kind || "evidence").trim();
    const { entities, allEntities } = extractBoardCardEntities(node.content ?? "", entityNames);

    bucket.rawCards.push({
      node,
      cleanId,
      branchId,
      key: `${cleanId}::${branchId}`,
      nodeClass: normalizeBoardNodeClass(node.class),
      kindKey,
      displayText: formatBoardCardBodyText(node.content ?? ""),
      eventDate: normalizeEventDate(node.event_time),
      entities,
      allEntities,
      sourceCount: countBoardSources(node),
    });
  }

  const docs: BoardIndexedDoc[] = [];
  for (const docId of orderedDocIds) {
    const doc = docMetaMap.get(docId)!;
    if (doc.rawCards.length === 0) continue;
    doc.rawCards.sort((a, b) => {
      const lineDiff = (a.node.line_number ?? 0) - (b.node.line_number ?? 0);
      if (lineDiff !== 0) return lineDiff;
      if (a.branchId !== b.branchId) {
        if (a.branchId === "main") return -1;
        if (b.branchId === "main") return 1;
      }
      return a.cleanId.localeCompare(b.cleanId);
    });
    docs.push({
      id: doc.id,
      relPath: doc.relPath,
      title: doc.title,
      kind: doc.kind,
      cards: doc.rawCards,
    });
  }

  return { docs };
}

function projectBoardSlice(
  index: BoardProjectIndex,
  api: CanvasViewApi,
  structuralVersion: number,
  state: CanvasViewState,
): BoardSliceProjection {
  const sliceKey = `${structuralVersion}|${state.branchId}|${state.showAllWhatIfBranches ? 1 : 0}|${state.scrubberTimestamp ?? ""}`;
  const columns: BoardVisibleColumn[] = [];
  const columnIndexById = new Map<string, number>();
  const cardLocationById = new Map<string, { colIdx: number; rowIdx: number }>();
  const cardLocationByKey = new Map<string, { colIdx: number; rowIdx: number }>();
  const locPriorityById = new Map<string, number>();

  for (const doc of index.docs) {
    const visibleCards: BoardVisibleCard[] = [];
    let staleCount = 0;
    let falsifiedCount = 0;

    for (const card of doc.cards) {
      if (!api.isNodeVisibleInActiveBranch(card.node) || !api.isNodeKnownAtCurrentTime(card.node)) {
        continue;
      }
      const effectiveStatus = api.getNodeStatusAtCurrentTime(card.node);
      if (effectiveStatus === "stale") staleCount++;
      else if (effectiveStatus === "falsified") falsifiedCount++;
      visibleCards.push({ ...card, effectiveStatus });
    }

    if (visibleCards.length === 0) continue;
    const colIdx = columns.length;
    columns.push({
      id: doc.id,
      relPath: doc.relPath,
      title: doc.title,
      kind: doc.kind,
      cards: visibleCards,
      staleCount,
      falsifiedCount,
    });
    columnIndexById.set(doc.id, colIdx);

    visibleCards.forEach((card, rowIdx) => {
      cardLocationByKey.set(card.key, { colIdx, rowIdx });
      const priority = card.branchId === state.branchId ? 2 : card.branchId === "main" ? 1 : 0;
      const prevPriority = locPriorityById.get(card.cleanId) ?? -1;
      if (priority > prevPriority) {
        locPriorityById.set(card.cleanId, priority);
        cardLocationById.set(card.cleanId, { colIdx, rowIdx });
      }
    });
  }

  return {
    key: sliceKey,
    columns,
    columnIndexById,
    cardLocationById,
    cardLocationByKey,
  };
}

// ── DOM Element Factory & Windowed Board View Controller ──

function createHeadlessElement(tag: string): HTMLElement {
  const children: HTMLElement[] = [];
  const attrs = new Map<string, string>();
  const dataset: Record<string, string> = {};
  let text = "";
  const el: Record<string, unknown> = {
    tagName: tag.toUpperCase(),
    className: "",
    tabIndex: -1,
    scrollLeft: 0,
    scrollTop: 0,
    clientWidth: DEFAULT_VIEWPORT_W,
    clientHeight: DEFAULT_VIEWPORT_H,
    dataset,
    children,
    childNodes: children,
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
    closest() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
  };
  return el as unknown as HTMLElement;
}

interface BoardChipDom {
  el: HTMLElement;
  avatarWrapEl: HTMLElement;
  avatarImgEl: HTMLElement;
  labelEl: HTMLElement;
  lastText: string;
  lastAvatarUri: string;
  lastActive: boolean;
}

interface MountedCardDom {
  key: string;
  el: HTMLElement;
  dotEl: HTMLElement;
  typeEl: HTMLElement;
  metaRightEl: HTMLElement;
  statusBadgeEl: HTMLElement;
  statusDotEl: HTMLElement;
  statusTextEl: HTMLElement;
  branchBadgeEl: HTMLElement;
  branchDotEl: HTMLElement;
  branchTextEl: HTMLElement;
  decBadgeEl: HTMLElement;
  decDotEl: HTMLElement;
  decTextEl: HTMLElement;
  dateEl: HTMLElement;
  bodyEl: HTMLElement;
  footEl: HTMLElement;
  chipsEl: HTMLElement;
  chipEls: BoardChipDom[];
  srcEl: HTMLElement;
  lastTranslateY: number;
  lastNodeId: string;
  lastBranchId: string;
  lastLang: "zh" | "en" | "";
  lastTypeKey: string;
  lastStatus: string;
  lastStatusBadgeKey: string;
  lastSelectedStr: string;
  lastFocusedStr: string;
  lastHoveredStr: string;
  lastPulsedStr: string;
  lastSpotlightKey: string;
  lastEntityMatchKey: string;
  lastDotColor: string;
  lastBranchBadgeKey: string;
  lastDecKey: string;
  lastRingColor: string;
  lastEventDate: string;
  lastBodyText: string;
  lastChipsKey: string;
  lastSrcText: string;
}

interface MountedColumnDom {
  id: string;
  mounted: boolean;
  el: HTMLElement;
  headEl: HTMLElement;
  tierDotEl: HTMLElement;
  titleEl: HTMLElement;
  totalPillEl: HTMLElement;
  stalePillEl: HTMLElement;
  staleDotEl: HTMLElement;
  staleCountEl: HTMLElement;
  falsifiedPillEl: HTMLElement;
  falsifiedDotEl: HTMLElement;
  falsifiedCountEl: HTMLElement;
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
  lastSpacerH: number;
}

function resolveBranchAccentHex(branchId: string, tokens: CanvasViewTokens, branchOrder: readonly string[]): string {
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
  let structuralBuildCount = 0;
  let projectIndex = buildBoardProjectIndex(api.getSnapshot());
  structuralBuildCount = 1;
  let sliceProjection: BoardSliceProjection | null = null;

  let viewportW = host.clientWidth > 0 ? host.clientWidth : DEFAULT_VIEWPORT_W;
  let viewportH = host.clientHeight > 0 ? host.clientHeight : DEFAULT_VIEWPORT_H;
  let pulsedNodeId: string | null = null;
  let pulsedCardKey: string | null = null;
  let pulseTimer: ReturnType<typeof setTimeout> | null = null;

  const scrollTopByDocId = new Map<string, number>();
  const mountedColumns = new Map<string, MountedColumnDom>();
  const columnPool: MountedColumnDom[] = [];
  const cardPool: MountedCardDom[] = [];
  const chipPool: BoardChipDom[] = [];
  let suppressColScroll = false;

  const createChipDom = (): BoardChipDom => {
    const el = createEl("span", "ks-board-chip");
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
      lastAvatarUri: "",
      lastActive: false,
    };
  };

  const viewportEl = createEl("div", "ks-board-viewport");
  viewportEl.tabIndex = 0;
  viewportEl.setAttribute("data-board-plugin", "ext.board-view");
  viewportEl.setAttribute("data-structural-builds", String(structuralBuildCount));

  const trackEl = createEl("div", "ks-board-track");
  const emptyEl = createEl("div", "ks-board-empty");
  emptyEl.hidden = true;
  trackEl.appendChild(emptyEl);
  viewportEl.appendChild(trackEl);

  if (typeof (host as { replaceChildren?: (...n: HTMLElement[]) => void }).replaceChildren === "function") {
    host.replaceChildren(viewportEl);
  } else {
    host.appendChild(viewportEl);
  }

  let activeTokens = api.getTokens();
  const applyThemeTokens = (tokens: CanvasViewTokens) => {
    activeTokens = tokens;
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

  const ensureSliceProjection = (state: CanvasViewState): BoardSliceProjection => {
    const key = `${structuralBuildCount}|${state.branchId}|${state.showAllWhatIfBranches ? 1 : 0}|${state.scrubberTimestamp ?? ""}`;
    if (!sliceProjection || sliceProjection.key !== key) {
      sliceProjection = projectBoardSlice(projectIndex, api, structuralBuildCount, state);
    }
    return sliceProjection;
  };

  const createCardDom = (key: string): MountedCardDom => {
    const el = createEl("article", "ks-board-card");
    const headEl = createEl("div", "ks-board-card-head");
    const metaLeftEl = createEl("div", "ks-board-card-meta-left");
    const dotEl = createEl("span", "ks-board-dot");
    const typeEl = createEl("span", "ks-board-type");
    metaLeftEl.append(dotEl, typeEl);

    const metaRightEl = createEl("div", "ks-board-card-meta-right");
    const statusBadgeEl = createEl("span", "ks-board-badge");
    statusBadgeEl.hidden = true;
    const statusDotEl = createEl("span", "ks-board-badge-dot");
    const statusTextEl = createEl("span");
    statusBadgeEl.append(statusDotEl, statusTextEl);

    const branchBadgeEl = createEl("span", "ks-board-badge");
    branchBadgeEl.hidden = true;
    const branchDotEl = createEl("span", "ks-board-badge-dot");
    const branchTextEl = createEl("span");
    branchBadgeEl.append(branchDotEl, branchTextEl);

    const decBadgeEl = createEl("span", "ks-board-badge");
    decBadgeEl.hidden = true;
    const decDotEl = createEl("span", "ks-board-badge-dot");
    const decTextEl = createEl("span");
    decBadgeEl.append(decDotEl, decTextEl);

    const dateEl = createEl("span", "ks-board-date");
    dateEl.hidden = true;
    metaRightEl.append(decBadgeEl, branchBadgeEl, statusBadgeEl, dateEl);
    headEl.append(metaLeftEl, metaRightEl);

    const bodyEl = createEl("div", "ks-board-card-body");

    const footEl = createEl("div", "ks-board-card-foot");
    footEl.hidden = true;
    const chipsEl = createEl("div", "ks-board-chips");
    const srcEl = createEl("span", "ks-board-src");
    srcEl.hidden = true;
    footEl.append(chipsEl, srcEl);

    el.append(headEl, bodyEl, footEl);

    return {
      key,
      el,
      dotEl,
      typeEl,
      metaRightEl,
      statusBadgeEl,
      statusDotEl,
      statusTextEl,
      branchBadgeEl,
      branchDotEl,
      branchTextEl,
      decBadgeEl,
      decDotEl,
      decTextEl,
      dateEl,
      bodyEl,
      footEl,
      chipsEl,
      chipEls: [],
      srcEl,
      lastTranslateY: -1,
      lastNodeId: "",
      lastBranchId: "",
      lastLang: "",
      lastTypeKey: "",
      lastStatus: "",
      lastStatusBadgeKey: "",
      lastSelectedStr: "",
      lastFocusedStr: "",
      lastHoveredStr: "",
      lastPulsedStr: "",
      lastSpotlightKey: "",
      lastEntityMatchKey: "",
      lastDotColor: "",
      lastBranchBadgeKey: "",
      lastDecKey: "",
      lastRingColor: "",
      lastEventDate: "",
      lastBodyText: "",
      lastChipsKey: "",
      lastSrcText: "",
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
    restoreScrollTop?: number,
  ) => {
    const cards = colData.cards;
    const spacerH =
      cards.length > 0
        ? BOARD_COL_LIST_PAD_Y * 2 + cards.length * BOARD_CARD_STRIDE - BOARD_CARD_GAP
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
        : Math.max(240, viewportH - BOARD_COL_HEADER_HEIGHT - 24);
    const { startRow, endRow } = computeBoardVisibleCardRange(
      colDom.scrollEl.scrollTop,
      listH,
      cards.length,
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

    for (let r = startRow; r < endRow; r++) {
      const card = cards[r];
      let cardDom = colDom.cards.get(card.key);
      if (!cardDom) {
        if (reuseCardIdx < reusableCards.length) {
          // Reuse an already-attached card element in-place (avoids remove/appendChild subtree churn)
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

      const y = BOARD_COL_LIST_PAD_Y + r * BOARD_CARD_STRIDE;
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
      if (cardDom.lastStatus !== card.effectiveStatus) {
        cardDom.lastStatus = card.effectiveStatus;
        cardDom.el.setAttribute("data-status", card.effectiveStatus);
      }

      const isSelected = selectedSet.has(card.cleanId);
      const isFocused = state.focusedNodeId === card.cleanId;
      const isHovered = state.hoveredNodeId === card.cleanId;
      const isPulsed =
        pulsedCardKey !== null ? card.key === pulsedCardKey : pulsedNodeId === card.cleanId;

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
        ? (card.allEntities.has(cleanHighlightedEntity) ? "true" : "false")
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

      const snap = api.getSnapshot();
      const activeMode =
        snap?.active_mode_schema ??
        snap?.projects?.find((p) => p.project_id === snap?.active_project_id)?.mode ??
        "decision_os";
      const typeSig = `${typeof activeMode === "string" ? activeMode : activeMode.id}:${card.kindKey}`;
      if (cardDom.lastLang !== state.lang || cardDom.lastTypeKey !== typeSig) {
        cardDom.lastLang = state.lang;
        cardDom.lastTypeKey = typeSig;
        cardDom.typeEl.textContent = formatBoardNodeKindLabel(card.kindKey, state.lang, activeMode);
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
          cardDom.statusDotEl.style.background = stHex;
          cardDom.statusBadgeEl.style.borderColor = stHex;
          cardDom.statusBadgeEl.style.color = stHex;
          cardDom.statusTextEl.textContent =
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
          cardDom.branchDotEl.style.background = branchHex;
          cardDom.branchBadgeEl.style.borderColor = branchHex;
          cardDom.branchBadgeEl.style.color = branchHex;
          cardDom.branchTextEl.textContent = card.branchId.replace(/^what-if\//i, "");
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
          cardDom.decDotEl.style.background = decBadgeColor;
          cardDom.decBadgeEl.style.borderColor = decBadgeColor;
          cardDom.decBadgeEl.style.color = decBadgeColor;
        } else {
          cardDom.decBadgeEl.hidden = true;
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

      const avatarVersion = state.entityAvatarVersion ?? 0;
      const chipsKey =
        card.entities.length > 0
          ? `${card.entities.join("\0")}\u0001${cleanHighlightedEntity}\u0001${avatarVersion}`
          : "";
      const srcText = card.sourceCount > 0 ? `@SRC · ${card.sourceCount}` : "";
      const prevShowFoot = cardDom.lastChipsKey !== "" || cardDom.lastSrcText !== "";
      const showFoot = chipsKey !== "" || srcText !== "";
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

      if (cardDom.lastSrcText !== srcText) {
        cardDom.lastSrcText = srcText;
        if (srcText) {
          cardDom.srcEl.hidden = false;
          cardDom.srcEl.textContent = srcText;
        } else {
          cardDom.srcEl.hidden = true;
        }
      }
    }

    for (let i = reuseCardIdx; i < reusableCards.length; i++) {
      const unusedCard = reusableCards[i];
      unusedCard.el.remove();
      cardPool.push(unusedCard);
    }
  };

  const acquireColumnDom = (col: BoardVisibleColumn): MountedColumnDom => {
    const pooled = columnPool.pop();
    if (pooled) {
      pooled.id = col.id;
      pooled.mounted = true;
      return pooled;
    }

    const el = createEl("section", "ks-board-col");
    el.style.width = `${BOARD_COL_WIDTH}px`;

    const headEl = createEl("button", "ks-board-col-head");
    (headEl as HTMLButtonElement).type = "button";

    const titleWrapEl = createEl("span", "ks-board-col-title-wrap");
    const tierDotEl = createEl("span", "ks-board-tier-dot");
    const titleEl = createEl("span", "ks-board-col-title");
    titleWrapEl.append(tierDotEl, titleEl);

    const countsEl = createEl("span", "ks-board-col-counts");
    const totalPillEl = createEl("span", "ks-board-count-pill");
    const stalePillEl = createEl("span", "ks-board-count-pill");
    stalePillEl.hidden = true;
    const staleDotEl = createEl("span", "ks-board-count-dot");
    const staleCountEl = createEl("span");
    stalePillEl.append(staleDotEl, staleCountEl);

    const falsifiedPillEl = createEl("span", "ks-board-count-pill");
    falsifiedPillEl.hidden = true;
    const falsifiedDotEl = createEl("span", "ks-board-count-dot");
    const falsifiedCountEl = createEl("span");
    falsifiedPillEl.append(falsifiedDotEl, falsifiedCountEl);

    countsEl.append(totalPillEl, stalePillEl, falsifiedPillEl);
    headEl.append(titleWrapEl, countsEl);

    const scrollEl = createEl("div", "ks-board-col-scroll");
    const spacerEl = createEl("div", "ks-board-col-spacer");
    scrollEl.appendChild(spacerEl);

    el.append(headEl, scrollEl);

    const domRecord: MountedColumnDom = {
      id: col.id,
      mounted: true,
      el,
      headEl,
      tierDotEl,
      titleEl,
      totalPillEl,
      stalePillEl,
      staleDotEl,
      staleCountEl,
      falsifiedPillEl,
      falsifiedDotEl,
      falsifiedCountEl,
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
      lastSpacerH: -1,
    };

    scrollEl.addEventListener("scroll", () => {
      if (disposed || suppressColScroll || !domRecord.mounted) return;
      const curId = domRecord.id;
      scrollTopByDocId.set(curId, scrollEl.scrollTop);
      const curState = api.getState();
      const curProj = ensureSliceProjection(curState);
      const curCol = curProj.columns.find((c) => c.id === curId);
      if (!curCol) return;
      const resolveDec = api.createNodeDecoratorResolver();
      const selectedSet = new Set(curState.selectedNodeIds);
      const spotlightSet =
        curState.spotlight && curState.spotlight.length > 0 ? new Set(curState.spotlight) : null;
      const cleanEntity = curState.highlightedEntity
        ? curState.highlightedEntity.replace(/^@/, "").trim()
        : "";
      const branchOrder = api.getWhatIfBranches().map((d) => d.branch_id);
      renderColumnCards(
        domRecord,
        curCol,
        curState,
        resolveDec,
        selectedSet,
        spotlightSet,
        cleanEntity,
        branchOrder,
      );
    });

    return domRecord;
  };

  const renderWindow = () => {
    if (disposed) return;
    const state = api.getState();
    const proj = ensureSliceProjection(state);
    const cols = proj.columns;

    const effW = viewportEl.clientWidth > 0 ? viewportEl.clientWidth : viewportW;
    const effH = viewportEl.clientHeight > 0 ? viewportEl.clientHeight : viewportH;
    viewportW = effW;
    viewportH = effH;

    const totalTrackW =
      cols.length > 0
        ? Math.max(effW, BOARD_PAD_X * 2 + cols.length * BOARD_COL_STRIDE - BOARD_COL_GAP)
        : effW;
    trackEl.style.width = `${totalTrackW}px`;

    if (cols.length === 0) {
      emptyEl.hidden = false;
      emptyEl.textContent =
        state.lang === "zh" ? "当前视角下暂无可展示的文档节点" : "No visible document nodes in this slice";
    } else {
      emptyEl.hidden = true;
    }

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
        scrollTopByDocId.set(colId, colDom.scrollEl.scrollTop);
        colDom.mounted = false;
        mountedColumns.delete(colId);
        reusableColumns.push(colDom);
      }
    }
    let reuseColIdx = 0;

    const resolveDecorators = api.createNodeDecoratorResolver();
    const selectedSet = new Set(state.selectedNodeIds);
    const spotlightSet =
      state.spotlight && state.spotlight.length > 0 ? new Set(state.spotlight) : null;
    const cleanHighlightedEntity = state.highlightedEntity
      ? state.highlightedEntity.replace(/^@/, "").trim()
      : "";
    const branchOrder = api.getWhatIfBranches().map((b) => b.branch_id);

    for (let c = startCol; c < endCol; c++) {
      const col = cols[c];
      let colDom = mountedColumns.get(col.id);
      const isNewMount = !colDom;
      if (!colDom) {
        if (reuseColIdx < reusableColumns.length) {
          // Reuse an already-attached column and its attached cards in-place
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

      const colKey = `${col.id}|${col.relPath}|${col.kind}`;
      if (colDom.lastColKey !== colKey) {
        colDom.lastColKey = colKey;
        colDom.el.setAttribute("data-case-id", col.id);
        colDom.el.setAttribute("data-doc-rel-path", col.relPath);
        colDom.headEl.setAttribute("data-case-id", col.id);
        colDom.headEl.setAttribute("data-doc-rel-path", col.relPath);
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
      }

      const tierColor =
        col.kind === "principle" ? activeTokens.theme["tier.principle"] : "#38bdf8";
      if (colDom.lastTierColor !== tierColor) {
        colDom.lastTierColor = tierColor;
        colDom.tierDotEl.style.background = tierColor;
      }

      const scopeResult = api.evaluateDocScope(col.id, col.relPath);
      const dimmedStr = scopeResult.isDimmedOtherDoc ? "true" : "false";
      if (colDom.lastDimmedStr !== dimmedStr) {
        colDom.lastDimmedStr = dimmedStr;
        colDom.el.setAttribute("data-dimmed", dimmedStr);
      }
      const selectableStr = scopeResult.isSelectable ? "true" : "false";
      if (colDom.lastSelectableStr !== selectableStr) {
        colDom.lastSelectableStr = selectableStr;
        colDom.el.setAttribute("data-selectable", selectableStr);
      }

      const totalStr = String(col.cards.length);
      if (colDom.lastTotalStr !== totalStr) {
        colDom.lastTotalStr = totalStr;
        colDom.totalPillEl.textContent = totalStr;
      }

      const staleKey = col.staleCount > 0 ? `${col.staleCount}|${activeTokens.status.stale}` : "";
      if (colDom.lastStaleKey !== staleKey) {
        colDom.lastStaleKey = staleKey;
        if (col.staleCount > 0) {
          colDom.stalePillEl.hidden = false;
          colDom.staleDotEl.style.background = activeTokens.status.stale;
          colDom.staleCountEl.textContent = String(col.staleCount);
        } else {
          colDom.stalePillEl.hidden = true;
        }
      }

      const falsifiedKey =
        col.falsifiedCount > 0 ? `${col.falsifiedCount}|${activeTokens.status.falsified}` : "";
      if (colDom.lastFalsifiedKey !== falsifiedKey) {
        colDom.lastFalsifiedKey = falsifiedKey;
        if (col.falsifiedCount > 0) {
          colDom.falsifiedPillEl.hidden = false;
          colDom.falsifiedDotEl.style.background = activeTokens.status.falsified;
          colDom.falsifiedCountEl.textContent = String(col.falsifiedCount);
        } else {
          colDom.falsifiedPillEl.hidden = true;
        }
      }

      renderColumnCards(
        colDom,
        col,
        state,
        resolveDecorators,
        selectedSet,
        spotlightSet,
        cleanHighlightedEntity,
        branchOrder,
        isNewMount ? (scrollTopByDocId.get(col.id) ?? 0) : undefined,
      );
    }

    for (let i = reuseColIdx; i < reusableColumns.length; i++) {
      const unusedCol = reusableColumns[i];
      for (const cardDom of unusedCol.cards.values()) {
        cardDom.el.remove();
        cardPool.push(cardDom);
      }
      unusedCol.cards.clear();
      unusedCol.el.remove();
      columnPool.push(unusedCol);
    }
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
      const listH = Math.max(BOARD_CARD_HEIGHT, viewportH - BOARD_COL_HEADER_HEIGHT - 24);
      const curScrollTop = scrollTopByDocId.get(col.id) ?? 0;
      const cardTop = BOARD_COL_LIST_PAD_Y + rowIdx * BOARD_CARD_STRIDE;
      const cardBottom = cardTop + BOARD_CARD_HEIGHT;
      let nextScrollTop = curScrollTop;
      if (cardTop < curScrollTop) {
        nextScrollTop = Math.max(0, cardTop - BOARD_COL_LIST_PAD_Y);
      } else if (cardBottom > curScrollTop + listH) {
        nextScrollTop = Math.max(0, cardBottom - listH + BOARD_COL_LIST_PAD_Y);
      }
      scrollTopByDocId.set(col.id, nextScrollTop);
      const mountedCol = mountedColumns.get(col.id);
      if (mountedCol) {
        mountedCol.scrollEl.scrollTop = nextScrollTop;
      }
    }

    renderWindow();
  };

  const triggerPulse = (nodeId: string, cardKey?: string) => {
    pulsedNodeId = nodeId;
    pulsedCardKey = cardKey ?? null;
    if (pulseTimer !== null) {
      clearTimeout(pulseTimer);
      pulseTimer = null;
    }
    renderWindow();
    pulseTimer = setTimeout(() => {
      pulseTimer = null;
      if (disposed) return;
      pulsedNodeId = null;
      pulsedCardKey = null;
      renderWindow();
    }, PULSE_DURATION_MS);
  };

  // Delegated interactions
  viewportEl.addEventListener("scroll", () => {
    renderWindow();
  });

  viewportEl.addEventListener("click", (ev) => {
    const targetEl = ev.target as HTMLElement | null;
    const colHead = targetEl?.closest?.(".ks-board-col-head") as HTMLElement | null;
    if (colHead) {
      const relPath = colHead.dataset.docRelPath;
      if (relPath) void api.openDocument(relPath);
      return;
    }

    const cardEl = targetEl?.closest?.(".ks-board-card") as HTMLElement | null;
    if (cardEl) {
      const parentCol = cardEl.closest?.(".ks-board-col") as HTMLElement | null;
      if (parentCol?.getAttribute("data-selectable") === "false") {
        return;
      }
      viewportEl.focus?.({ preventScroll: true });
      const nodeId = cardEl.dataset.nodeId ?? "";
      if (!nodeId) return;
      const mouseEv = ev as MouseEvent;
      if (mouseEv.shiftKey) {
        const curSelected = api.getState().selectedNodeIds;
        const nextSet = new Set(curSelected);
        if (nextSet.has(nodeId)) nextSet.delete(nodeId);
        else nextSet.add(nodeId);
        const nextList = Array.from(nextSet);
        api.select(nextList, { pinDetail: nextList.length > 0 });
      } else {
        api.select([nodeId], { pinDetail: false });
      }
      return;
    }

    if (api.getState().selectedNodeIds.length > 0) {
      api.select([]);
    }
  });

  viewportEl.addEventListener("dblclick", (ev) => {
    const targetEl = ev.target as HTMLElement | null;
    const cardEl = targetEl?.closest?.(".ks-board-card") as HTMLElement | null;
    const parentCol = cardEl?.closest?.(".ks-board-col") as HTMLElement | null;
    if (parentCol?.getAttribute("data-selectable") === "false") {
      return;
    }
    const nodeId = cardEl?.dataset.nodeId;
    if (nodeId) {
      void api.openNode(nodeId);
    }
  });

  viewportEl.addEventListener("mouseover", (ev) => {
    const targetEl = ev.target as HTMLElement | null;
    const cardEl = targetEl?.closest?.(".ks-board-card") as HTMLElement | null;
    const parentCol = cardEl?.closest?.(".ks-board-col") as HTMLElement | null;
    if (cardEl?.dataset.nodeId && parentCol?.getAttribute("data-selectable") !== "false") {
      api.hover(cardEl.dataset.nodeId);
    } else if (api.getState().hoveredNodeId !== null) {
      api.hover(null);
    }
  });

  viewportEl.addEventListener("mouseleave", () => {
    if (api.getState().hoveredNodeId !== null) {
      api.hover(null);
    }
  });

  viewportEl.addEventListener("keydown", (ev) => {
    const keyEv = ev as KeyboardEvent;
    if (keyEv.metaKey || keyEv.ctrlKey || keyEv.altKey) return;
    const state = api.getState();
    const proj = ensureSliceProjection(state);
    if (proj.columns.length === 0) return;

    const isColSelectable = (col: BoardVisibleColumn): boolean =>
      api.evaluateDocScope(col.id, col.relPath).isSelectable;
    const currentId = state.focusedNodeId ?? state.selectedNodeIds[0] ?? null;

    if (keyEv.key === "Enter") {
      if (currentId) {
        const curLoc = proj.cardLocationById.get(currentId);
        if (curLoc && !isColSelectable(proj.columns[curLoc.colIdx])) {
          return;
        }
        keyEv.preventDefault();
        void api.openNode(currentId);
      }
      return;
    }

    if (
      keyEv.key !== "ArrowDown" &&
      keyEv.key !== "ArrowUp" &&
      keyEv.key !== "ArrowRight" &&
      keyEv.key !== "ArrowLeft"
    ) {
      return;
    }

    keyEv.preventDefault();
    const loc = currentId ? proj.cardLocationById.get(currentId) : undefined;
    if (!loc || !isColSelectable(proj.columns[loc.colIdx])) {
      const firstSelectableColIdx = proj.columns.findIndex(isColSelectable);
      if (firstSelectableColIdx < 0) return;
      const firstCard = proj.columns[firstSelectableColIdx].cards[0];
      if (!firstCard) return;
      scrollLocationIntoView(firstSelectableColIdx, 0);
      api.select([firstCard.cleanId], { pinDetail: false });
      return;
    }

    let nextColIdx = loc.colIdx;
    let nextRowIdx = loc.rowIdx;

    if (keyEv.key === "ArrowDown") {
      nextRowIdx = Math.min(proj.columns[nextColIdx].cards.length - 1, nextRowIdx + 1);
    } else if (keyEv.key === "ArrowUp") {
      nextRowIdx = Math.max(0, nextRowIdx - 1);
    } else if (keyEv.key === "ArrowRight") {
      let foundColIdx = -1;
      for (let c = nextColIdx + 1; c < proj.columns.length; c++) {
        if (isColSelectable(proj.columns[c])) {
          foundColIdx = c;
          break;
        }
      }
      if (foundColIdx < 0) return;
      nextColIdx = foundColIdx;
      nextRowIdx = Math.min(proj.columns[nextColIdx].cards.length - 1, nextRowIdx);
    } else if (keyEv.key === "ArrowLeft") {
      let foundColIdx = -1;
      for (let c = nextColIdx - 1; c >= 0; c--) {
        if (isColSelectable(proj.columns[c])) {
          foundColIdx = c;
          break;
        }
      }
      if (foundColIdx < 0) return;
      nextColIdx = foundColIdx;
      nextRowIdx = Math.min(proj.columns[nextColIdx].cards.length - 1, nextRowIdx);
    }

    const targetCard = proj.columns[nextColIdx]?.cards[nextRowIdx];
    if (!targetCard) return;
    scrollLocationIntoView(nextColIdx, nextRowIdx);
    api.select([targetCard.cleanId], { pinDetail: false });
  });

  const sub = api.onChange((event) => {
    if (disposed) return;
    if (event.graphChanged) {
      projectIndex = buildBoardProjectIndex(api.getSnapshot());
      structuralBuildCount++;
      viewportEl.setAttribute("data-structural-builds", String(structuralBuildCount));
      sliceProjection = null;
    }
    if (event.themeChanged) {
      applyThemeTokens(api.getTokens());
    }
    renderWindow();
  });

  renderWindow();

  return {
    reveal(target) {
      if (disposed) return;
      const state = api.getState();
      const proj = ensureSliceProjection(state);

      if (target.kind === "node") {
        const cleanId = target.nodeId.replace(/^#/, "");
        const targetKey = target.branchId ? `${cleanId}::${target.branchId}` : null;
        const loc = targetKey
          ? (proj.cardLocationByKey.get(targetKey) ?? proj.cardLocationById.get(cleanId))
          : proj.cardLocationById.get(cleanId);
        if (loc) {
          const card = proj.columns[loc.colIdx]?.cards[loc.rowIdx];
          scrollLocationIntoView(loc.colIdx, loc.rowIdx);
          triggerPulse(cleanId, targetKey && card?.key === targetKey ? targetKey : card?.key);
        }
        return;
      }

      if (target.kind === "territory") {
        const byId = proj.columnIndexById.get(target.caseId);
        const idx =
          byId ??
          proj.columns.findIndex(
            (c) =>
              c.id === target.caseId ||
              c.relPath === target.caseId ||
              c.relPath.endsWith(`/${target.caseId}.md`),
          );
        if (idx >= 0) {
          scrollLocationIntoView(idx);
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
              triggerPulse(cards[r].cleanId);
              return;
            }
          }
        }
        return;
      }

      if (target.kind === "whatIf") {
        let targetId = "";
        if (target.focus.kind === "branch") {
          const branchId = target.focus.branchId;
          const detail = api
            .getWhatIfBranches()
            .find((b) => b.branch_id === branchId);
          targetId = (target.focus.pivotNodeId ?? detail?.pivot_node_id ?? "").replace(/^#/, "");
          if (!targetId) {
            for (const col of proj.columns) {
              const found = col.cards.find((card) => card.branchId === branchId);
              if (found) {
                targetId = found.cleanId;
                break;
              }
            }
          }
        } else if (target.focus.kind === "compare-all") {
          for (const col of proj.columns) {
            const found = col.cards.find((card) => card.branchId !== "main");
            if (found) {
              targetId = found.cleanId;
              break;
            }
          }
        } else if (target.focus.kind === "main") {
          targetId = (target.focus.pivotNodeId ?? "").replace(/^#/, "");
        }

        if (targetId) {
          const loc = proj.cardLocationById.get(targetId);
          if (loc) {
            scrollLocationIntoView(loc.colIdx, loc.rowIdx);
            triggerPulse(targetId);
          }
        } else if (target.focus.kind === "main") {
          viewportEl.scrollLeft = 0;
          renderWindow();
        }
        return;
      }

      if (target.kind === "fit") {
        viewportEl.scrollLeft = 0;
        scrollTopByDocId.clear();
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
      pulsedNodeId = null;
      pulsedCardKey = null;
      if (pulseTimer !== null) {
        clearTimeout(pulseTimer);
        pulseTimer = null;
      }
      sub.dispose();
      mountedColumns.clear();
      columnPool.length = 0;
      cardPool.length = 0;
      chipPool.length = 0;
      scrollTopByDocId.clear();
      viewportEl.remove();
    },
  };
}

export function createBoardViewExtensionPlugin(): KeystavePluginDefinition {
  return defineKeystavePlugin({
    manifest: {
      id: "ext.board-view",
      name: { zh: "文档看板 (Board View)", en: "Document Board" },
      version: "1.0.0",
      description: {
        zh: "只读文档看板视图：按文档分列、按文档书写顺序排列节点卡片，支持双向选中、时间轴、what-if 分支、文档范围与风险雷达联动。",
        en: "Read-only document board view: groups cards per document column in Markdown writing order with full workbench, timeline, what-if, and Risk Radar linkage.",
      },
      author: "Keystave Official",
      trustTier: "official",
      slots: ["canvas.view"],
    },
    activate(ctx) {
      ctx.registerCanvasView({
        id: "ext.board-view",
        label: { zh: "文档看板", en: "Document Board" },
        shortLabel: { zh: "文档看板", en: "Board" },
        badge: "BOARD",
        icon: "splitPane",
        order: 10,
        description: {
          zh: "按文档分列、按书写顺序排列节点卡片的只读看板",
          en: "Read-only board grouping cards by document column in Markdown order",
        },
        mount: mountBoardView,
      });
    },
  });
}
