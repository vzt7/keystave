// Node detail card layout (pure): measures and places every text run of the peek and inspect
// tiers inside a fixed-width card so nothing overlaps or leaves the card, in 2D and 3D alike.
import { t, tf } from "../../core/i18n.ts";
import type { LinkedSourceChipSpec } from "../../editor/citationModel.ts";
import {
  type CardPluginAction,
  type CardWhatIfAction,
  formatCardRelationPhrase,
  type NodeCardRelation,
  type NodeDetailCardModel,
} from "./detailCardModel.ts";
import { DETAIL_CARD_COLORS, DETAIL_CARD_FONTS, detailCardToneColor } from "./detailCardTokens.ts";

/** `(text, font) => width` in logical px. */
export type DetailCardMeasure = (text: string, font: string) => number;

export const DETAIL_CARD_WIDTH = 288;
const PAD_X = 12;
const HEADER_CENTER_Y = 17;
const BODY_TOP = 32;
const BODY_LINE_H = 20;
const PEEK_BODY_LINES = 4;
const INSPECT_BODY_LINES = 8;
const ROW_H = 22;
const ICON_COL_W = 18;
/** Causal rows: gap between a relation's words and the peer, widest run of relation words. */
const PHRASE_GAP = 4;
const MAX_PHRASE_W = 96;
/** Space between the upstream and the downstream rows of the causal section. */
const CAUSAL_GROUP_GAP = 6;
const BADGE_PAD_X = 5;
const BUTTON_H = 26;
const BUTTON_PAD_X = 10;
const BUTTON_DOT_W = 10;
const GAP = 6;
const ELLIPSIS = "…";

export interface DetailCardTextRun {
  text: string;
  /** Left edge. */
  x: number;
  /** Vertical centre (draw with `textBaseline = "middle"`). */
  y: number;
  width: number;
  font: string;
  color: string;
  /** Draw a 1px outlined tag around the run in this colour. */
  boxHex?: string;
  /** Full untruncated text when the run was truncated with `…` or omitted. */
  tooltip?: string;
}

export type DetailCardIcon = "in" | "out" | "source" | "time" | "falsified" | "people";

export type DetailCardRowHit =
  | { kind: "source"; spec: LinkedSourceChipSpec }
  | { kind: "relation"; relation: NodeCardRelation };

export interface DetailCardPeekEntityAvatar {
  entityName: string;
  x: number;
  y: number;
  size: number;
}

export interface DetailCardEntityChip {
  key: string;
  entityName: string;
  x: number;
  y: number;
  w: number;
  h: number;
  avatarX: number;
  avatarY: number;
  avatarSize: number;
  label: DetailCardTextRun;
  tooltip?: string;
}

export interface DetailCardRow {
  key: string;
  top: number;
  height: number;
  /** Glyph in the leading icon column; causal rows have none (the sentence carries the direction). */
  icon?: DetailCardIcon;
  iconColor: string;
  runs: DetailCardTextRun[];
  hit: DetailCardRowHit | null;
  /** Interactive `@entity` avatar chips rendered in the inspect context section. */
  entityChips?: DetailCardEntityChip[];
  /** Overflow count pill (`+N`) when entity chips exceed the 2-row budget. */
  entityOverflow?: {
    x: number;
    y: number;
    w: number;
    h: number;
    run: DetailCardTextRun;
    tooltip: string;
  };
  /** Full untruncated or omitted content for this row when truncated (`…`) or overflowed (`+N`). */
  tooltip?: string;
}

export interface DetailCardSection {
  id: "causal" | "context";
  dividerY: number;
  title: DetailCardTextRun;
  rows: DetailCardRow[];
}

export type DetailCardButtonHit =
  | { kind: "what-if"; whatIf: CardWhatIfAction }
  | { kind: "plugin"; action: CardPluginAction };

export interface DetailCardButton {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label: DetailCardTextRun;
  /** Status dot colour; `null` means the renderer resolves it (what-if branch accent). */
  dotHex: string | null;
  hit: DetailCardButtonHit;
  /** Full untruncated button label when truncated with `…`. */
  tooltip?: string;
}

export interface DetailCardCounter {
  icon: DetailCardIcon | "branch";
  iconX: number;
  run: DetailCardTextRun;
}

export interface DetailCardLayout {
  width: number;
  padX: number;
  peekHeight: number;
  inspectHeight: number;
  header: {
    centerY: number;
    dot: { x: number; y: number; r: number };
    left: DetailCardTextRun[];
    peekRight: DetailCardTextRun[];
    inspectRight: DetailCardTextRun[];
  };
  body: { peekLines: DetailCardTextRun[]; inspectLines: DetailCardTextRun[] };
  peekMeta: {
    dividerY: number;
    entityAvatars: DetailCardPeekEntityAvatar[];
    left: DetailCardTextRun | null;
    counters: DetailCardCounter[];
  } | null;
  sections: DetailCardSection[];
  actionsDividerY: number;
  buttons: DetailCardButton[];
  location: DetailCardTextRun | null;
}

// ── Text helpers ──

export function fitTextToWidth(
  text: string,
  maxW: number,
  font: string,
  measure: DetailCardMeasure,
): string {
  if (measure(text, font) <= maxW) return text;
  if (measure(ELLIPSIS, font) > maxW) return "";
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(`${chars.slice(0, mid).join("").trimEnd()}${ELLIPSIS}`, font) <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return `${chars.slice(0, lo).join("").trimEnd()}${ELLIPSIS}`;
}

const isCjk = (ch: string) => (ch.codePointAt(0) ?? 0) > 0x2e80;

function wrapTextToLinesInternal(
  text: string,
  maxW: number,
  font: string,
  maxLines: number,
  measure: DetailCardMeasure,
): { lines: string[]; truncated: boolean } {
  const lines: string[] = [];
  const paragraphs = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  let truncated = false;
  outer: for (let p = 0; p < paragraphs.length; p++) {
    let current = "";
    for (const ch of paragraphs[p]) {
      const candidate = current + ch;
      if (current.length > 0 && measure(candidate, font) > maxW) {
        let carry = ch;
        const lastSpace = current.lastIndexOf(" ");
        if (!isCjk(ch) && ch !== " " && lastSpace > 0 && current.length - lastSpace < 16) {
          carry = current.slice(lastSpace + 1) + ch;
          current = current.slice(0, lastSpace);
        }
        lines.push(current.trimEnd());
        if (lines.length >= maxLines) {
          truncated = true;
          break outer;
        }
        current = carry.trimStart();
      } else {
        current = candidate;
      }
    }
    if (current) {
      if (lines.length >= maxLines) {
        truncated = true;
        break;
      }
      lines.push(current.trimEnd());
    }
    if (lines.length >= maxLines && p < paragraphs.length - 1) {
      truncated = true;
      break;
    }
  }
  if (truncated && lines.length > 0) {
    const last = lines[lines.length - 1];
    lines[lines.length - 1] = fitTextToWidth(`${last}${ELLIPSIS}`, maxW, font, measure);
    if (!lines[lines.length - 1].endsWith(ELLIPSIS)) lines[lines.length - 1] += ELLIPSIS;
  }
  return { lines, truncated };
}

/** Wraps on CJK glyph boundaries and latin spaces; the last kept line ends with `…` when cut. */
export function wrapTextToLines(
  text: string,
  maxW: number,
  font: string,
  maxLines: number,
  measure: DetailCardMeasure,
): string[] {
  return wrapTextToLinesInternal(text, maxW, font, maxLines, measure).lines;
}

function run(
  text: string,
  x: number,
  y: number,
  font: string,
  color: string,
  measure: DetailCardMeasure,
  boxHex?: string,
  tooltip?: string,
): DetailCardTextRun {
  return {
    text,
    x,
    y,
    width: measure(text, font),
    font,
    color,
    ...(boxHex ? { boxHex } : {}),
    ...(tooltip ? { tooltip } : {}),
  };
}

// ── Header ──

function layoutHeaderRight(
  model: NodeDetailCardModel,
  tailText: string | null,
  measure: DetailCardMeasure,
): DetailCardTextRun[] {
  const runs: DetailCardTextRun[] = [];
  let right = DETAIL_CARD_WIDTH - PAD_X;
  if (tailText) {
    const text = fitTextToWidth(tailText, 104, DETAIL_CARD_FONTS.headerMono, measure);
    const w = measure(text, DETAIL_CARD_FONTS.headerMono);
    const tip = text !== tailText ? tailText : undefined;
    runs.unshift(run(text, right - w, HEADER_CENTER_Y, DETAIL_CARD_FONTS.headerMono, DETAIL_CARD_COLORS.muted, measure, undefined, tip));
    right -= w + GAP;
  }
  if (model.branchBadge) {
    const text = fitTextToWidth(model.branchBadge.text, 76, DETAIL_CARD_FONTS.badge, measure);
    const w = measure(text, DETAIL_CARD_FONTS.badge);
    const tip = text !== model.branchBadge.text ? model.branchBadge.text : undefined;
    runs.unshift(
      run(text, right - w - BADGE_PAD_X, HEADER_CENTER_Y, DETAIL_CARD_FONTS.badge, model.branchBadge.textHex, measure, model.branchBadge.accentHex, tip),
    );
  }
  return runs;
}

function layoutHeaderLeft(
  model: NodeDetailCardModel,
  rightEdge: number,
  measure: DetailCardMeasure,
): DetailCardTextRun[] {
  const startX = PAD_X + 11;
  const avail = rightEdge - GAP - startX;
  const statusText = `· ${model.statusLabel}`;
  const statusFont = DETAIL_CARD_FONTS.headerMeta;
  const statusColor = detailCardToneColor(model.statusTone);
  const statusW = Math.min(measure(statusText, statusFont), avail * 0.6);
  const badges = model.badges.map((b) => ({
    badge: b,
    w: measure(b.text, DETAIL_CARD_FONTS.badge) + BADGE_PAD_X * 2,
  }));
  let typeAvail = avail - statusW - 5;
  while (badges.length > 0 && typeAvail - badges.reduce((s, b) => s + b.w + GAP, 0) < 40) {
    badges.pop();
  }
  typeAvail -= badges.reduce((s, b) => s + b.w + GAP, 0);

  const runs: DetailCardTextRun[] = [];
  const typeText = fitTextToWidth(model.typeLabel, Math.max(0, typeAvail), DETAIL_CARD_FONTS.headerType, measure);
  let x = startX;
  if (typeText) {
    const typeTip = typeText !== model.typeLabel ? model.typeLabel : undefined;
    runs.push(run(typeText, x, HEADER_CENTER_Y, DETAIL_CARD_FONTS.headerType, DETAIL_CARD_COLORS.ink, measure, undefined, typeTip));
    x += runs[0].width + 5;
  }
  const fittedStatus = fitTextToWidth(statusText, Math.max(0, rightEdge - GAP - x), statusFont, measure);
  if (fittedStatus) {
    const statusTip = fittedStatus !== statusText ? model.statusLabel : undefined;
    runs.push(run(fittedStatus, x, HEADER_CENTER_Y, statusFont, statusColor, measure, undefined, statusTip));
    x += runs[runs.length - 1].width + GAP;
  }
  for (const { badge, w } of badges) {
    if (x + w > rightEdge - GAP) break;
    runs.push(run(badge.text, x + BADGE_PAD_X, HEADER_CENTER_Y, DETAIL_CARD_FONTS.badge, badge.accentHex, measure, badge.accentHex));
    x += w + GAP;
  }
  return runs;
}

const leftEdgeOf = (runs: DetailCardTextRun[]) =>
  runs.length === 0
    ? DETAIL_CARD_WIDTH - PAD_X
    : Math.min(...runs.map((r) => r.x - (r.boxHex ? BADGE_PAD_X : 0)));

// ── Body ──

function layoutBodyLines(
  model: NodeDetailCardModel,
  maxLines: number,
  measure: DetailCardMeasure,
): DetailCardTextRun[] {
  const innerW = DETAIL_CARD_WIDTH - PAD_X * 2;
  const color = model.isContentMuted ? DETAIL_CARD_COLORS.muted : DETAIL_CARD_COLORS.ink;
  const { lines, truncated } = wrapTextToLinesInternal(model.content, innerW, DETAIL_CARD_FONTS.body, maxLines, measure);
  const tip = truncated ? model.content : undefined;
  return lines.map((text, i) =>
    run(text, PAD_X, BODY_TOP + BODY_LINE_H * (i + 0.5), DETAIL_CARD_FONTS.body, color, measure, undefined, tip),
  );
}

const bodyBottom = (lineCount: number) => BODY_TOP + BODY_LINE_H * lineCount + 6;

// ── Peek meta row ──

function layoutPeekMeta(
  model: NodeDetailCardModel,
  dividerY: number,
  measure: DetailCardMeasure,
): DetailCardLayout["peekMeta"] {
  const centerY = dividerY + 14;
  const font = DETAIL_CARD_FONTS.metaMono;
  const r = model.relations;
  const specs = (
    [
      ["in", r.upstreamTotal, "card.counterIn"],
      ["out", r.downstreamTotal, "card.counterOut"],
      ["source", model.sources.length, "card.counterSource"],
      ["branch", model.pivotCount, "card.counterBranch"],
    ] as const
  )
    .filter(([, n]) => n > 0)
    .map(([icon, n, key]) => ({ icon, text: String(n), tooltip: tf(key, { n }) }));
  if (specs.length === 0 && model.entities.length === 0) return null;

  const counters: DetailCardCounter[] = [];
  let right = DETAIL_CARD_WIDTH - PAD_X;
  for (let i = specs.length - 1; i >= 0; i--) {
    const w = measure(specs[i].text, font);
    const textX = right - w;
    counters.unshift({
      icon: specs[i].icon,
      iconX: textX - 3 - 11,
      run: run(specs[i].text, textX, centerY, font, DETAIL_CARD_COLORS.muted, measure, undefined, specs[i].tooltip),
    });
    right = textX - 3 - 11 - 10;
  }
  const entityAvatars: DetailCardPeekEntityAvatar[] = [];
  let left: DetailCardTextRun | null = null;
  if (model.entities.length > 0) {
    const fullEntities = model.entities.join(" · ");
    const availW = right - PAD_X;
    const avatarSz = 14;
    const avatarStep = 16;
    let textStartX = PAD_X;
    if (availW >= avatarSz + 6) {
      const showCount =
        model.entities.length >= 2 && availW >= avatarSz + avatarStep + 26 ? 2 : 1;
      for (let i = 0; i < showCount; i++) {
        entityAvatars.push({
          entityName: model.entities[i]!,
          x: PAD_X + i * avatarStep,
          y: centerY - avatarSz * 0.5,
          size: avatarSz,
        });
      }
      textStartX = PAD_X + (showCount - 1) * avatarStep + avatarSz + 5;
    }
    const textAvail = right - textStartX;
    if (textAvail > 10) {
      const text = fitTextToWidth(fullEntities, textAvail, DETAIL_CARD_FONTS.meta, measure);
      if (text) {
        const tip = text !== fullEntities ? fullEntities : undefined;
        left = run(text, textStartX, centerY, DETAIL_CARD_FONTS.meta, DETAIL_CARD_COLORS.muted, measure, undefined, tip);
      }
    }
  }
  return { dividerY, entityAvatars, left, counters };
}

// ── Inspect sections ──

function sectionTitle(text: string, dividerY: number, measure: DetailCardMeasure): DetailCardTextRun {
  return run(text, PAD_X, dividerY + 15, DETAIL_CARD_FONTS.sectionTitle, DETAIL_CARD_COLORS.muted, measure);
}

function moreRow(
  key: string,
  top: number,
  icon: DetailCardIcon,
  hidden: number,
  measure: DetailCardMeasure,
  tooltip?: string,
): DetailCardRow {
  return {
    key,
    top,
    height: ROW_H,
    icon,
    iconColor: DETAIL_CARD_COLORS.faint,
    runs: [run(`+${hidden}`, PAD_X + ICON_COL_W, top + ROW_H / 2, DETAIL_CARD_FONTS.metaMono, DETAIL_CARD_COLORS.muted, measure, undefined, tooltip)],
    hit: null,
    ...(tooltip ? { tooltip } : {}),
  };
}

function textRow(
  key: string,
  top: number,
  icon: DetailCardIcon,
  text: string,
  color: string,
  measure: DetailCardMeasure,
  hit: DetailCardRowHit | null = null,
): DetailCardRow {
  const x = PAD_X + ICON_COL_W;
  const fitted = fitTextToWidth(text, DETAIL_CARD_WIDTH - PAD_X - x, DETAIL_CARD_FONTS.row, measure);
  const tooltip = fitted !== text ? text : undefined;
  return {
    key,
    top,
    height: ROW_H,
    icon,
    iconColor: color === DETAIL_CARD_COLORS.danger ? color : DETAIL_CARD_COLORS.muted,
    runs: [run(fitted, x, top + ROW_H / 2, DETAIL_CARD_FONTS.row, color, measure, undefined, tooltip)],
    hit,
    ...(tooltip ? { tooltip } : {}),
  };
}

/** The row's sentence with `#id` before the peer's text, for tooltips. */
function formatFullRelationText(rel: NodeCardRelation): string {
  const { before, after } = formatCardRelationPhrase(rel.relation, rel.direction);
  const peer =
    rel.peerMissing || rel.peerSnippet.includes(`#${rel.peerId}`)
      ? rel.peerSnippet
      : `#${rel.peerId} ${rel.peerSnippet}`;
  return [before, peer, after].filter(Boolean).join(" ");
}

/**
 * One causal row: a sentence about this node with the peer in its natural slot (`由 A 导致`, `被 X 证伪`,
 * `导致 C`), the relation's words in the relation tone around the peer in the body tone. The closing words
 * are measured first, so a long peer is truncated and the verb still shows.
 */
function layoutRelationRow(
  model: NodeDetailCardModel,
  rel: NodeCardRelation,
  top: number,
  measure: DetailCardMeasure,
): DetailCardRow {
  const phrase = formatCardRelationPhrase(rel.relation, rel.direction);
  const color = rel.isNegative ? DETAIL_CARD_COLORS.danger : DETAIL_CARD_COLORS.muted;
  const font = DETAIL_CARD_FONTS.rowRelation;
  const y = top + ROW_H / 2;
  const fitPhrase = (words: string) => (words ? fitTextToWidth(words, MAX_PHRASE_W, font, measure) : "");
  const before = fitPhrase(phrase.before);
  const after = fitPhrase(phrase.after);
  const runs: DetailCardTextRun[] = [];
  let x = PAD_X;
  if (before) {
    runs.push(run(before, x, y, font, color, measure, undefined, before !== phrase.before ? phrase.before : undefined));
    x += runs[0].width + PHRASE_GAP;
  }
  const afterW = after ? measure(after, font) + PHRASE_GAP : 0;
  const peer = fitTextToWidth(rel.peerSnippet, DETAIL_CARD_WIDTH - PAD_X - x - afterW, DETAIL_CARD_FONTS.row, measure);
  if (peer) {
    const peerTip = peer !== rel.peerSnippet ? rel.peerSnippet : undefined;
    const peerRun = run(peer, x, y, DETAIL_CARD_FONTS.row, DETAIL_CARD_COLORS.body, measure, undefined, peerTip);
    runs.push(peerRun);
    x += peerRun.width + PHRASE_GAP;
  }
  if (after) {
    runs.push(run(after, x, y, font, color, measure, undefined, after !== phrase.after ? phrase.after : undefined));
  }
  const truncated = peer !== rel.peerSnippet || before !== phrase.before || after !== phrase.after;
  return {
    key: `relation::${model.cleanId}::${rel.direction}::${rel.peerId}::${rel.relation}`,
    top,
    height: ROW_H,
    iconColor: color,
    runs,
    hit: { kind: "relation", relation: rel },
    ...(truncated ? { tooltip: formatFullRelationText(rel) } : {}),
  };
}

/**
 * Causal rows read as sentences whose omitted subject is this node: upstream first (`由 A 导致`,
 * `被 X 证伪`), then after a small gap downstream (`导致 C`), each group ending in `另有 N 个…节点`
 * when more relations exist. No arrows: the sentence alone says which way the edge points.
 */
function layoutCausalSection(
  model: NodeDetailCardModel,
  dividerY: number,
  measure: DetailCardMeasure,
): DetailCardSection | null {
  const r = model.relations;
  if (r.upstreamTotal === 0 && r.downstreamTotal === 0) return null;
  const rows: DetailCardRow[] = [];
  let top = dividerY + 25;

  const pushRelations = (
    list: NodeCardRelation[],
    total: number,
    direction: "in" | "out",
    hiddenList?: NodeCardRelation[],
  ) => {
    for (const rel of list) {
      rows.push(layoutRelationRow(model, rel, top, measure));
      top += ROW_H;
    }
    if (total > list.length) {
      const hiddenCount = total - list.length;
      const hiddenTip =
        hiddenList && hiddenList.length > 0
          ? hiddenList.map(formatFullRelationText).join("\n")
          : `${t("card.sectionCausal")} (+${hiddenCount})`;
      const label = tf(direction === "in" ? "card.moreUpstream" : "card.moreDownstream", { n: hiddenCount });
      const text = fitTextToWidth(label, DETAIL_CARD_WIDTH - PAD_X * 2, DETAIL_CARD_FONTS.row, measure);
      rows.push({
        key: `more::${model.cleanId}::${direction}`,
        top,
        height: ROW_H,
        iconColor: DETAIL_CARD_COLORS.faint,
        runs: [run(text, PAD_X, top + ROW_H / 2, DETAIL_CARD_FONTS.row, DETAIL_CARD_COLORS.muted, measure, undefined, hiddenTip)],
        hit: null,
        tooltip: hiddenTip,
      });
      top += ROW_H;
    }
  };
  pushRelations(r.upstream, r.upstreamTotal, "in", r.hiddenUpstream);
  if (r.upstreamTotal > 0 && r.downstreamTotal > 0) top += CAUSAL_GROUP_GAP;
  pushRelations(r.downstream, r.downstreamTotal, "out", r.hiddenDownstream);
  return { id: "causal", dividerY, title: sectionTitle(t("card.sectionCausal"), dividerY, measure), rows };
}

const MAX_SOURCE_ROWS = 3;
const ENTITY_CHIP_H = 20;
const ENTITY_CHIP_AVATAR_SZ = 14;
const ENTITY_CHIP_PAD_L = 3;
const ENTITY_CHIP_PAD_R = 6;
const ENTITY_CHIP_AVATAR_GAP = 4;
const ENTITY_CHIP_GAP_X = 5;
const ENTITY_CHIP_GAP_Y = 4;
const ENTITY_CHIP_MAX_ROWS = 2;
const ENTITY_CHIP_MAX_ITEMS = 6;

function layoutEntityChipsRow(
  cleanId: string,
  entities: readonly string[],
  top: number,
  measure: DetailCardMeasure,
): DetailCardRow {
  const maxRight = DETAIL_CARD_WIDTH - PAD_X;
  const maxChipW = maxRight - PAD_X;
  const chromeW = ENTITY_CHIP_PAD_L + ENTITY_CHIP_AVATAR_SZ + ENTITY_CHIP_AVATAR_GAP + ENTITY_CHIP_PAD_R;
  const font = DETAIL_CARD_FONTS.meta;
  const chips: DetailCardEntityChip[] = [];

  let cursorX = PAD_X;
  let cursorY = top + 1;
  let rowIdx = 0;
  let overflowStartIdx = entities.length;

  for (let i = 0; i < entities.length; i++) {
    if (chips.length >= ENTITY_CHIP_MAX_ITEMS) {
      overflowStartIdx = i;
      break;
    }
    const entityName = entities[i]!;
    const rawLabel = `@${entityName}`;
    const hasMoreAfter = i + 1 < entities.length;
    const reserveOverflowW = hasMoreAfter ? 30 : 0;
    const availTextW = Math.max(24, maxChipW - chromeW - (rowIdx === ENTITY_CHIP_MAX_ROWS - 1 ? reserveOverflowW : 0));
    const fitted = fitTextToWidth(rawLabel, availTextW, font, measure) || rawLabel;
    const labelW = measure(fitted, font);
    const chipW = Math.min(maxChipW, chromeW + labelW);

    if (cursorX > PAD_X && cursorX + chipW > maxRight) {
      if (rowIdx + 1 >= ENTITY_CHIP_MAX_ROWS) {
        overflowStartIdx = i;
        break;
      }
      rowIdx += 1;
      cursorX = PAD_X;
      cursorY += ENTITY_CHIP_H + ENTITY_CHIP_GAP_Y;
    }

    // On the last allowed row, make sure a trailing `+N` overflow pill can still fit if entities remain
    if (
      rowIdx === ENTITY_CHIP_MAX_ROWS - 1 &&
      hasMoreAfter &&
      cursorX + chipW + ENTITY_CHIP_GAP_X + 26 > maxRight &&
      chips.length > 0
    ) {
      overflowStartIdx = i;
      break;
    }

    const tip = fitted !== rawLabel ? rawLabel : undefined;
    const labelX = cursorX + ENTITY_CHIP_PAD_L + ENTITY_CHIP_AVATAR_SZ + ENTITY_CHIP_AVATAR_GAP;
    const labelRun = run(
      fitted,
      labelX,
      cursorY + ENTITY_CHIP_H * 0.5,
      font,
      DETAIL_CARD_COLORS.body,
      measure,
      undefined,
      tip,
    );
    chips.push({
      key: `entity-chip::${cleanId}::${entityName}`,
      entityName,
      x: cursorX,
      y: cursorY,
      w: chipW,
      h: ENTITY_CHIP_H,
      avatarX: cursorX + ENTITY_CHIP_PAD_L,
      avatarY: cursorY + (ENTITY_CHIP_H - ENTITY_CHIP_AVATAR_SZ) * 0.5,
      avatarSize: ENTITY_CHIP_AVATAR_SZ,
      label: labelRun,
      ...(tip ? { tooltip: tip } : {}),
    });
    cursorX += chipW + ENTITY_CHIP_GAP_X;
  }

  let entityOverflow: DetailCardRow["entityOverflow"];
  if (overflowStartIdx < entities.length) {
    const remaining = entities.slice(overflowStartIdx);
    const overflowText = `+${remaining.length}`;
    const overflowFont = DETAIL_CARD_FONTS.metaMono;
    const overflowTextW = measure(overflowText, overflowFont);
    const overflowW = overflowTextW + 10;
    if (cursorX + overflowW > maxRight && rowIdx + 1 < ENTITY_CHIP_MAX_ROWS) {
      rowIdx += 1;
      cursorX = PAD_X;
      cursorY += ENTITY_CHIP_H + ENTITY_CHIP_GAP_Y;
    }
    const clampedX = Math.min(cursorX, maxRight - overflowW);
    const overflowTip = remaining.map((e) => `@${e}`).join(" · ");
    entityOverflow = {
      x: clampedX,
      y: cursorY,
      w: overflowW,
      h: ENTITY_CHIP_H,
      run: run(
        overflowText,
        clampedX + 5,
        cursorY + ENTITY_CHIP_H * 0.5,
        overflowFont,
        DETAIL_CARD_COLORS.muted,
        measure,
        undefined,
        overflowTip,
      ),
      tooltip: overflowTip,
    };
  }

  const blockBottom = (entityOverflow ? entityOverflow.y + entityOverflow.h : cursorY + ENTITY_CHIP_H) + 1;
  return {
    key: `people::${cleanId}`,
    top,
    height: Math.max(ROW_H, blockBottom - top),
    iconColor: DETAIL_CARD_COLORS.muted,
    runs: [],
    hit: null,
    entityChips: chips,
    ...(entityOverflow ? { entityOverflow } : {}),
  };
}

function layoutContextSection(
  model: NodeDetailCardModel,
  dividerY: number,
  measure: DetailCardMeasure,
): DetailCardSection {
  const rows: DetailCardRow[] = [];
  let top = dividerY + 25;
  for (const spec of model.sources.slice(0, MAX_SOURCE_ROWS)) {
    rows.push(textRow(`${model.cleanId}::${spec.raw}`, top, "source", spec.label, DETAIL_CARD_COLORS.body, measure, { kind: "source", spec }));
    top += ROW_H;
  }
  if (model.sources.length > MAX_SOURCE_ROWS) {
    const hiddenSourcesTip = model.sources
      .slice(MAX_SOURCE_ROWS)
      .map((s) => s.label)
      .join("\n");
    rows.push(moreRow(`more::${model.cleanId}::source`, top, "source", model.sources.length - MAX_SOURCE_ROWS, measure, hiddenSourcesTip));
    top += ROW_H;
  }
  const timeParts: string[] = [];
  if (model.dateLabel) timeParts.push(`${t("card.timeEvent")} ${model.dateLabel}`);
  if (model.recordedLabel && model.recordedLabel !== model.dateLabel) {
    timeParts.push(`${t("card.timeRecorded")} ${model.recordedLabel}`);
  }
  if (timeParts.length > 0) {
    rows.push(textRow(`time::${model.cleanId}`, top, "time", timeParts.join(" · "), DETAIL_CARD_COLORS.body, measure));
    top += ROW_H;
  }
  if (model.invalidatedLabel) {
    const by = model.relations.falsifiedBy;
    const text = `${t("card.timeFalsified")} ${model.invalidatedLabel}${by ? ` · ${by.peerSnippet}` : ""}`;
    rows.push(textRow(`falsified::${model.cleanId}`, top, "falsified", text, DETAIL_CARD_COLORS.danger, measure));
    top += ROW_H;
  }
  if (model.entities.length > 0) {
    rows.push(layoutEntityChipsRow(model.cleanId, model.entities, top, measure));
  }
  return { id: "context", dividerY, title: sectionTitle(t("card.sectionContext"), dividerY, measure), rows };
}

const sectionBottom = (s: DetailCardSection) => {
  if (s.rows.length === 0) return s.dividerY + 28;
  const last = s.rows[s.rows.length - 1]!;
  return last.top + last.height + 6;
};

// ── Actions ──

function layoutButtons(
  model: NodeDetailCardModel,
  top: number,
  measure: DetailCardMeasure,
): DetailCardButton[] {
  const specs: Array<{
    key: string;
    label: string;
    dotHex: string | null;
    tooltip?: string;
    hit: DetailCardButtonHit;
  }> = [
    { key: model.whatIf.key, label: model.whatIf.label, dotHex: null, hit: { kind: "what-if", whatIf: model.whatIf } },
    ...model.pluginActions.map((a) => ({
      key: `plugin-chip::${model.cleanId}::${a.key}`,
      label: a.label,
      dotHex: a.accentHex,
      tooltip: a.tooltip,
      hit: { kind: "plugin" as const, action: a },
    })),
  ];
  const maxRowW = DETAIL_CARD_WIDTH - PAD_X * 2;
  const buttons: DetailCardButton[] = [];
  let x = PAD_X;
  let y = top;
  for (const spec of specs) {
    const chromeW = BUTTON_PAD_X * 2 + BUTTON_DOT_W;
    const label = fitTextToWidth(spec.label, maxRowW - chromeW, DETAIL_CARD_FONTS.button, measure);
    const tooltip = spec.tooltip ?? (label !== spec.label ? spec.label : undefined);
    const w = chromeW + measure(label, DETAIL_CARD_FONTS.button);
    if (x > PAD_X && x + w > DETAIL_CARD_WIDTH - PAD_X) {
      x = PAD_X;
      y += BUTTON_H + GAP;
    }
    buttons.push({
      key: spec.key,
      x,
      y,
      w,
      h: BUTTON_H,
      label: run(label, x + BUTTON_PAD_X + BUTTON_DOT_W, y + BUTTON_H / 2, DETAIL_CARD_FONTS.button, DETAIL_CARD_COLORS.ink, measure, undefined, tooltip),
      dotHex: spec.dotHex,
      hit: spec.hit,
      ...(tooltip ? { tooltip } : {}),
    });
    x += w + GAP;
  }
  return buttons;
}

// ── Card ──

export function layoutNodeDetailCard(model: NodeDetailCardModel, measure: DetailCardMeasure): DetailCardLayout {
  const peekRight = layoutHeaderRight(model, model.dateLabel, measure);
  const inspectRight = layoutHeaderRight(model, model.idLabel, measure);
  const left = layoutHeaderLeft(model, Math.min(leftEdgeOf(peekRight), leftEdgeOf(inspectRight)), measure);

  const peekLines = layoutBodyLines(model, PEEK_BODY_LINES, measure);
  const inspectLines = layoutBodyLines(model, INSPECT_BODY_LINES, measure);

  const peekDividerY = bodyBottom(peekLines.length) + 2;
  const peekMeta = layoutPeekMeta(model, peekDividerY, measure);
  const peekHeight = peekMeta ? peekDividerY + 28 : bodyBottom(peekLines.length) + 6;

  const sections: DetailCardSection[] = [];
  let y = bodyBottom(inspectLines.length) + 2;
  const causal = layoutCausalSection(model, y, measure);
  if (causal) {
    sections.push(causal);
    y = sectionBottom(causal);
  }
  const context = layoutContextSection(model, y, measure);
  sections.push(context);
  y = sectionBottom(context);

  const actionsDividerY = y;
  const buttons = layoutButtons(model, actionsDividerY + 9, measure);
  let bottom = buttons.length > 0 ? Math.max(...buttons.map((b) => b.y + b.h)) : actionsDividerY;
  let location: DetailCardTextRun | null = null;
  if (model.locationLabel) {
    const font = DETAIL_CARD_FONTS.metaMono;
    const lastRow = buttons.filter((b) => b.y === buttons[buttons.length - 1]?.y);
    const lastRowEnd = lastRow.length > 0 ? Math.max(...lastRow.map((b) => b.x + b.w)) : PAD_X;
    const inlineAvail = DETAIL_CARD_WIDTH - PAD_X - lastRowEnd - 10;
    const fullW = measure(model.locationLabel, font);
    if (lastRow.length > 0 && fullW <= inlineAvail) {
      location = run(model.locationLabel, DETAIL_CARD_WIDTH - PAD_X - fullW, lastRow[0].y + BUTTON_H / 2, font, DETAIL_CARD_COLORS.muted, measure);
    } else {
      const text = fitTextToWidth(model.locationLabel, DETAIL_CARD_WIDTH - PAD_X * 2, font, measure);
      const locTip = text !== model.locationLabel ? model.locationLabel : undefined;
      location = run(text, PAD_X, bottom + 14, font, DETAIL_CARD_COLORS.muted, measure, undefined, locTip);
      bottom += 22;
    }
  }

  return {
    width: DETAIL_CARD_WIDTH,
    padX: PAD_X,
    peekHeight,
    inspectHeight: bottom + 10,
    header: { centerY: HEADER_CENTER_Y, dot: { x: PAD_X + 2.5, y: HEADER_CENTER_Y, r: 2.5 }, left, peekRight, inspectRight },
    body: { peekLines, inspectLines },
    peekMeta,
    sections,
    actionsDividerY,
    buttons,
    location,
  };
}

export function interpolateDetailCardHeight(layout: DetailCardLayout, smoothInspect: number): number {
  const m = Math.max(0, Math.min(1, smoothInspect));
  return layout.peekHeight + (layout.inspectHeight - layout.peekHeight) * m;
}
