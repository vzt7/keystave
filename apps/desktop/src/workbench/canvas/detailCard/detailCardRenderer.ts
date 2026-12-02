// Node detail card renderer shared by 2D workflow cards and 3D captions: builds the card model
// from the live snapshot, caches its layout, draws the peek / inspect content and publishes the
// card's click targets (source rows, causal rows, what-if and plugin buttons).
import type { WhatIfBranchDetail } from "../../../types.ts";
import { wb } from "../../core/state.ts";
import type { NodeSpatialLayout } from "../../core/types.ts";
import { getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
import type {
  WorldCardEntityHitBox,
  WorldCardRelationHitBox,
  WorldCardTooltipHitBox,
  WorldPluginChipHitBox,
  WorldSourceChipHitBox,
  WorldWhatIfChipHitBox,
} from "../canvasTypes.ts";
import { drawRoundedRect } from "../drawPrimitives.ts";
import { hexToRgba } from "../edgeStyling.ts";
import { drawEntityAvatar2D } from "../entityAvatarBitmapCache.ts";
import {
  buildNodeDetailCardModel,
  resolveStructuredInspectorActions,
  type NodeDetailCardModel,
} from "./detailCardModel.ts";
import {
  type DetailCardCounter,
  type DetailCardLayout,
  type DetailCardTextRun,
  layoutNodeDetailCard,
} from "./detailCardLayout.ts";
import { DETAIL_CARD_COLORS } from "./detailCardTokens.ts";

export interface ResolvedNodeDetailCard {
  model: NodeDetailCardModel;
  layout: DetailCardLayout;
}

const MAX_CACHED_LAYOUTS = 240;
const layoutCache = new Map<string, { signature: string; layout: DetailCardLayout }>();

/** Everything the layout depends on, as a string (functions and object identity excluded). */
function cardLayoutSignature(model: NodeDetailCardModel): string {
  const rel = model.relations;
  const relKey = (r: (typeof rel.upstream)[number]) => [
    r.peerId,
    r.peerBranchId,
    r.relation,
    r.isNegative,
    r.peerSnippet,
    r.peerCaseId,
    r.peerLineNumber,
  ];
  return JSON.stringify([
    wb.currentLang,
    model.idLabel,
    model.typeLabel,
    model.statusLabel,
    model.statusTone,
    model.dateLabel,
    model.recordedLabel,
    model.invalidatedLabel,
    model.content,
    model.isContentMuted,
    model.entities,
    rel.upstream.map(relKey),
    rel.downstream.map(relKey),
    rel.upstreamTotal,
    rel.downstreamTotal,
    rel.falsifiedBy?.peerSnippet ?? null,
    model.sources.map((s) => [s.raw, s.label]),
    model.branchBadge,
    model.pivotCount,
    model.badges,
    model.whatIf.key,
    model.whatIf.label,
    model.pluginActions.map((a) => [a.key, a.label, a.accentHex, a.tooltip ?? null]),
    model.locationLabel,
  ]);
}

function resolveCaseFileRelPath(caseId: string): string | null {
  const files = wb.SNAP?.vault_files ?? [];
  const file =
    files.find((f) => f.id === caseId) ?? files.find((f) => caseId.includes(f.id) || f.id.includes(caseId));
  return file?.rel_path ?? null;
}

/** Builds the detail-card model for a node from the live snapshot and returns its (cached) layout. */
export function resolveNodeDetailCard(
  ctx: CanvasRenderingContext2D,
  node: NodeSpatialLayout,
  effectiveStatus: string,
  pivotBranches: ReadonlyArray<WhatIfBranchDetail>,
): ResolvedNodeDetailCard | null {
  const snap = wb.SNAP;
  if (!snap) return null;
  const branchId = node.branch_id || "main";
  const branchToken = branchId !== "main" ? getWhatIfBranchVisualToken(branchId) : null;
  const activeSimBranchId =
    !wb.showAllWhatIfBranches && snap.active_branch_id && snap.active_branch_id !== "main"
      ? snap.active_branch_id
      : null;
  const model = buildNodeDetailCardModel({
    node,
    effectiveStatus,
    projectMode: snap.projects.find((p) => p.project_id === snap.active_project_id)?.mode ?? "decision_os",
    scene: snap.scene,
    entityRibbons: snap.scene.entity_ribbons,
    pivotBranches: [...pivotBranches],
    activeSimBranchId,
    fileRelPath: resolveCaseFileRelPath(node.case_id),
    isHistoricalScrub: Boolean(snap.scrubber_timestamp),
    branchBadge: branchToken
      ? { text: `⑂ ${branchToken.shortLabel}`, accentHex: branchToken.accentHex, textHex: branchToken.textHex }
      : null,
    badges: (wb.pluginHost?.evaluateNodeDecorators(node) ?? []).flatMap((dec) => {
      const text = dec.badgeText ?? dec.badge?.text;
      return text ? [{ text, accentHex: dec.colorHex ?? dec.badge?.accentHex ?? DETAIL_CARD_COLORS.muted }] : [];
    }),
    pluginActions: [
      ...resolveStructuredInspectorActions({
        node,
        isHistoricalScrub: Boolean(snap.scrubber_timestamp),
        readOnlyNewerFormat: Boolean(snap.read_only_newer_format),
      }),
      ...(wb.pluginHost?.evaluateCardActionChips(node) ?? []).map((chip) => ({
        key: chip.key,
        label: chip.ctaText?.trim() ? chip.ctaText : chip.label,
        accentHex: chip.accentHex,
        tooltip: chip.ctaText?.trim() && chip.ctaText !== chip.label ? chip.label : undefined,
        onActivate: () => chip.onClick(node),
      })),
    ],
  });

  const cacheKey = `${model.cleanId}::${model.branchId}`;
  const signature = cardLayoutSignature(model);
  const cached = layoutCache.get(cacheKey);
  if (cached && cached.signature === signature) {
    return { model, layout: cached.layout };
  }
  ctx.save();
  const layout = layoutNodeDetailCard(model, (text, font) => {
    ctx.font = font;
    return ctx.measureText(text).width;
  });
  ctx.restore();
  if (layoutCache.size >= MAX_CACHED_LAYOUTS) layoutCache.clear();
  layoutCache.set(cacheKey, { signature, layout });
  return { model, layout };
}

// ── Drawing ──

export interface DetailCardHitSink {
  /** Publish click targets (selectable node, inspect tier visible). */
  isInteractive: boolean;
  /** World position of local card coordinate `(0, 0)` and the local -> world scale. */
  originX: number;
  originY: number;
  scale: number;
  sources: WorldSourceChipHitBox[];
  whatIf: WorldWhatIfChipHitBox[];
  plugins: WorldPluginChipHitBox[];
  relations: WorldCardRelationHitBox[];
  entities?: WorldCardEntityHitBox[];
  tooltips?: WorldCardTooltipHitBox[];
}

function drawRun(ctx: CanvasRenderingContext2D, r: DetailCardTextRun, alpha: number, color = r.color) {
  if (alpha <= 0.01 || !r.text) return;
  ctx.globalAlpha = alpha;
  if (r.boxHex) {
    ctx.fillStyle = hexToRgba(r.boxHex, 0.16);
    drawRoundedRect(ctx, r.x - 5, r.y - 8.5, r.width + 10, 17, 4);
    ctx.fill();
  }
  ctx.font = r.font;
  ctx.fillStyle = color;
  ctx.fillText(r.text, r.x, r.y);
}

/** 1.5px monochrome stroke glyphs, centred on `(cx, cy)` inside an ~11px box. */
function drawCardIcon(
  ctx: CanvasRenderingContext2D,
  icon: DetailCardCounter["icon"],
  cx: number,
  cy: number,
  color: string,
  alpha: number,
) {
  if (alpha <= 0.01) return;
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  if (icon === "in" || icon === "out") {
    const dir = icon === "out" ? 1 : -1;
    ctx.moveTo(cx - 4.5 * dir, cy);
    ctx.lineTo(cx + 4.5 * dir, cy);
    ctx.moveTo(cx + 1.5 * dir, cy - 3);
    ctx.lineTo(cx + 4.5 * dir, cy);
    ctx.lineTo(cx + 1.5 * dir, cy + 3);
  } else if (icon === "source") {
    ctx.moveTo(cx - 3.5, cy - 4.5);
    ctx.lineTo(cx + 1.5, cy - 4.5);
    ctx.lineTo(cx + 3.5, cy - 2.5);
    ctx.lineTo(cx + 3.5, cy + 4.5);
    ctx.lineTo(cx - 3.5, cy + 4.5);
    ctx.closePath();
    ctx.moveTo(cx - 1.5, cy);
    ctx.lineTo(cx + 1.5, cy);
  } else if (icon === "time" || icon === "falsified") {
    ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
    if (icon === "time") {
      ctx.moveTo(cx, cy - 2.5);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + 2, cy + 1.2);
    } else {
      ctx.moveTo(cx - 3.2, cy + 3.2);
      ctx.lineTo(cx + 3.2, cy - 3.2);
    }
  } else if (icon === "people") {
    ctx.arc(cx, cy - 2, 2.2, 0, Math.PI * 2);
    ctx.moveTo(cx - 4, cy + 4.5);
    ctx.quadraticCurveTo(cx, cy - 0.5, cx + 4, cy + 4.5);
  } else {
    ctx.moveTo(cx - 2.5, cy + 4.5);
    ctx.lineTo(cx - 2.5, cy - 4.5);
    ctx.moveTo(cx - 2.5, cy + 1);
    ctx.quadraticCurveTo(cx + 3, cy + 1, cx + 3, cy - 4.5);
  }
  ctx.stroke();
}

function drawDivider(ctx: CanvasRenderingContext2D, layout: DetailCardLayout, y: number, alpha: number) {
  if (alpha <= 0.01) return;
  ctx.globalAlpha = alpha;
  ctx.fillStyle = DETAIL_CARD_COLORS.hairline;
  ctx.fillRect(layout.padX, y, layout.width - layout.padX * 2, 1);
}

/**
 * Draws the card content at local `(left, top)` (the caller owns the plate, clip and transform).
 * `alpha` fades the whole content in with the expand mix; `inspectMix` cross-fades peek -> inspect.
 */
export function drawNodeDetailCardContent(
  ctx: CanvasRenderingContext2D,
  card: ResolvedNodeDetailCard,
  opts: { left: number; top: number; alpha: number; inspectMix: number; accent: string; hits: DetailCardHitSink },
) {
  const { model, layout } = card;
  const { hits } = opts;
  // Multiply by the caller's ambient alpha (node spotlight, temporal presence, branch focus).
  const alpha = opts.alpha * ctx.globalAlpha;
  const m = Math.max(0, Math.min(1, opts.inspectMix));
  const peekAlpha = alpha * (1 - m);
  const inspectAlpha = alpha * m;
  if (alpha <= 0.01) return;

  ctx.save();
  ctx.translate(opts.left, opts.top);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const toWorld = (x: number, y: number, w: number, h: number) => ({
    wx: hits.originX + (opts.left + x) * hits.scale,
    wy: hits.originY + (opts.top + y) * hits.scale,
    ww: w * hits.scale,
    wh: h * hits.scale,
  });
  const pushRunTooltip = (key: string, r: DetailCardTextRun, visAlpha: number) => {
    if (!hits.isInteractive || !hits.tooltips || !r.tooltip || visAlpha <= 0.5) return;
    hits.tooltips.push({
      key,
      node_id: model.cleanId,
      text: r.tooltip,
      ...toWorld(r.x - 2, r.y - 9, r.width + 4, 18),
    });
  };

  // Header: status dot, type · status · plugin badges | branch badge + date (peek) / id (inspect)
  const { header } = layout;
  ctx.globalAlpha = alpha;
  ctx.fillStyle = opts.accent;
  ctx.beginPath();
  ctx.arc(header.dot.x, header.dot.y, header.dot.r, 0, Math.PI * 2);
  ctx.fill();
  header.left.forEach((r, idx) => {
    drawRun(ctx, r, alpha);
    pushRunTooltip(`tip::hdr-left::${model.cleanId}::${idx}`, r, alpha);
  });
  header.peekRight.forEach((r, idx) => {
    drawRun(ctx, r, peekAlpha);
    pushRunTooltip(`tip::hdr-peek::${model.cleanId}::${idx}`, r, peekAlpha);
  });
  header.inspectRight.forEach((r, idx) => {
    drawRun(ctx, r, inspectAlpha);
    pushRunTooltip(`tip::hdr-inspect::${model.cleanId}::${idx}`, r, inspectAlpha);
  });

  // Body: lines shared by both tiers stay put; only the lines that differ cross-fade
  const { peekLines, inspectLines } = layout.body;
  for (let i = 0; i < Math.max(peekLines.length, inspectLines.length); i++) {
    const p = peekLines[i];
    const q = inspectLines[i];
    if (p && q && p.text === q.text) {
      drawRun(ctx, q, alpha);
    } else {
      if (p) drawRun(ctx, p, peekAlpha);
      if (q) drawRun(ctx, q, inspectAlpha);
    }
  }
  const activeBodyLines = m >= 0.5 ? inspectLines : peekLines;
  const activeBodyAlpha = m >= 0.5 ? inspectAlpha : peekAlpha;
  if (hits.isInteractive && hits.tooltips && activeBodyAlpha > 0.5 && activeBodyLines.length > 0 && activeBodyLines[0].tooltip) {
    const topY = activeBodyLines[0].y - 10;
    const bottomY = activeBodyLines[activeBodyLines.length - 1].y + 10;
    hits.tooltips.push({
      key: `tip::body::${model.cleanId}`,
      node_id: model.cleanId,
      text: activeBodyLines[0].tooltip,
      ...toWorld(layout.padX - 2, topY, layout.width - layout.padX * 2 + 4, bottomY - topY),
    });
  }

  // Peek: entities (mini avatars + names) + counters (← in, → out, sources, what-if pivots)
  const activeProjectId = wb.SNAP?.active_project_id;
  if (layout.peekMeta && peekAlpha > 0.01) {
    drawDivider(ctx, layout, layout.peekMeta.dividerY, peekAlpha);
    const peekAvatars = layout.peekMeta.entityAvatars;
    for (let i = 0; i < peekAvatars.length; i++) {
      const av = peekAvatars[i]!;
      ctx.globalAlpha = 1;
      drawEntityAvatar2D(ctx, activeProjectId, av.entityName, av.x, av.y, av.size, {
        radius: 3.5,
        borderColor: i > 0 ? "#141413" : "rgba(250, 249, 245, 0.16)",
        borderWidth: i > 0 ? 1.15 : 0.9,
        alpha: peekAlpha,
      });
    }
    if (layout.peekMeta.left) {
      drawRun(ctx, layout.peekMeta.left, peekAlpha);
      pushRunTooltip(`tip::peek-meta::${model.cleanId}`, layout.peekMeta.left, peekAlpha);
    } else if (peekAvatars.length > 0 && hits.isInteractive && hits.tooltips && peekAlpha > 0.5) {
      const first = peekAvatars[0]!;
      const last = peekAvatars[peekAvatars.length - 1]!;
      hits.tooltips.push({
        key: `tip::peek-meta-avatars::${model.cleanId}`,
        node_id: model.cleanId,
        text: model.entities.join(" · "),
        ...toWorld(first.x - 2, first.y - 2, last.x + last.size - first.x + 4, first.size + 4),
      });
    }
    for (const c of layout.peekMeta.counters) {
      drawCardIcon(ctx, c.icon, c.iconX + 5.5, c.run.y, DETAIL_CARD_COLORS.muted, peekAlpha);
      drawRun(ctx, c.run, peekAlpha);
      if (hits.isInteractive && hits.tooltips && c.run.tooltip && peekAlpha > 0.5) {
        hits.tooltips.push({
          key: `tip::peek-counter::${model.cleanId}::${c.icon}`,
          node_id: model.cleanId,
          text: c.run.tooltip,
          ...toWorld(c.iconX - 2, c.run.y - 9, c.run.x + c.run.width - c.iconX + 4, 18),
        });
      }
    }
  }

  if (inspectAlpha > 0.01) {
    const interactive = hits.isInteractive && inspectAlpha > 0.6;
    const activeHighlightedEntity = wb.SNAP?.highlighted_entity?.replace(/^@+/, "").trim() ?? "";
    for (const section of layout.sections) {
      drawDivider(ctx, layout, section.dividerY, inspectAlpha);
      drawRun(ctx, section.title, inspectAlpha);
      for (const row of section.rows) {
        if (row.entityChips && row.entityChips.length > 0) {
          for (const chip of row.entityChips) {
            const isChipActive = Boolean(
              activeHighlightedEntity && chip.entityName === activeHighlightedEntity,
            );
            const isChipHovered = wb.hoveredCardEntityChipKey === chip.key;
            ctx.globalAlpha = inspectAlpha;
            drawRoundedRect(ctx, chip.x, chip.y, chip.w, chip.h, 5);
            ctx.fillStyle = isChipActive
              ? "rgba(250, 249, 245, 0.09)"
              : isChipHovered
                ? DETAIL_CARD_COLORS.rowHover
                : "rgba(13, 13, 12, 0.72)";
            ctx.fill();
            ctx.strokeStyle = isChipActive
              ? "rgba(250, 249, 245, 0.52)"
              : isChipHovered
                ? DETAIL_CARD_COLORS.buttonBorderHover
                : "rgba(250, 249, 245, 0.12)";
            ctx.lineWidth = 1;
            ctx.stroke();

            ctx.globalAlpha = 1;
            drawEntityAvatar2D(
              ctx,
              activeProjectId,
              chip.entityName,
              chip.avatarX,
              chip.avatarY,
              chip.avatarSize,
              {
                radius: 3.5,
                borderColor: isChipActive
                  ? "rgba(250, 249, 245, 0.48)"
                  : "rgba(255, 255, 255, 0.12)",
                borderWidth: 0.9,
                alpha: inspectAlpha,
              },
            );
            drawRun(
              ctx,
              chip.label,
              inspectAlpha,
              isChipActive || isChipHovered ? DETAIL_CARD_COLORS.ink : DETAIL_CARD_COLORS.body,
            );

            const chipBox = toWorld(chip.x, chip.y, chip.w, chip.h);
            if (hits.isInteractive && hits.tooltips && chip.tooltip && inspectAlpha > 0.5) {
              hits.tooltips.push({
                key: `tip::${chip.key}`,
                node_id: model.cleanId,
                text: chip.tooltip,
                ...chipBox,
              });
            }
            if (interactive && hits.entities) {
              hits.entities.push({
                key: chip.key,
                node_id: model.cleanId,
                entity_name: chip.entityName,
                ...chipBox,
              });
            }
          }
          if (row.entityOverflow) {
            const ov = row.entityOverflow;
            ctx.globalAlpha = inspectAlpha;
            drawRoundedRect(ctx, ov.x, ov.y, ov.w, ov.h, 5);
            ctx.fillStyle = "rgba(13, 13, 12, 0.55)";
            ctx.fill();
            ctx.strokeStyle = "rgba(250, 249, 245, 0.10)";
            ctx.lineWidth = 1;
            ctx.stroke();
            drawRun(ctx, ov.run, inspectAlpha);
            if (hits.isInteractive && hits.tooltips && inspectAlpha > 0.5) {
              hits.tooltips.push({
                key: `tip::entity-overflow::${model.cleanId}`,
                node_id: model.cleanId,
                text: ov.tooltip,
                ...toWorld(ov.x, ov.y, ov.w, ov.h),
              });
            }
          }
          continue;
        }

        const isHovered =
          row.hit?.kind === "source"
            ? wb.hoveredSourceChipKey === row.key
            : row.hit?.kind === "relation"
              ? wb.hoveredCardRelationKey === row.key
              : false;
        if (isHovered) {
          ctx.globalAlpha = inspectAlpha;
          ctx.fillStyle = DETAIL_CARD_COLORS.rowHover;
          drawRoundedRect(ctx, layout.padX - 5, row.top + 1, layout.width - layout.padX * 2 + 10, row.height - 2, 5);
          ctx.fill();
        }
        if (row.icon) {
          drawCardIcon(ctx, row.icon, layout.padX + 5, row.top + row.height / 2, row.iconColor, inspectAlpha);
        }
        for (const r of row.runs) {
          drawRun(ctx, r, inspectAlpha, isHovered && r.color === DETAIL_CARD_COLORS.body ? DETAIL_CARD_COLORS.ink : r.color);
        }
        if (hits.isInteractive && hits.tooltips && inspectAlpha > 0.5 && row.tooltip) {
          hits.tooltips.push({
            key: `tip::${row.key}`,
            node_id: model.cleanId,
            text: row.tooltip,
            ...toWorld(layout.padX - 5, row.top, layout.width - layout.padX * 2 + 10, row.height),
          });
        }
        if (!interactive || !row.hit) continue;
        const box = toWorld(layout.padX - 5, row.top, layout.width - layout.padX * 2 + 10, row.height);
        if (row.hit.kind === "source") {
          hits.sources.push({
            key: row.key,
            node_id: model.cleanId,
            case_id: model.caseId,
            raw_source: row.hit.spec.raw,
            rel_path: row.hit.spec.relPath,
            label: row.hit.spec.label,
            ...box,
          });
        } else {
          const rel = row.hit.relation;
          if (rel.peerCaseId !== null && rel.peerLineNumber !== null) {
            hits.relations.push({
              key: row.key,
              node_id: model.cleanId,
              peer_id: rel.peerId,
              peer_branch_id: rel.peerBranchId,
              peer_case_id: rel.peerCaseId,
              peer_line_number: rel.peerLineNumber,
              ...box,
            });
          }
        }
      }
    }

    drawDivider(ctx, layout, layout.actionsDividerY, inspectAlpha);
    for (const b of layout.buttons) {
      const isHovered =
        b.hit.kind === "what-if" ? wb.hoveredWhatIfChipKey === b.key : wb.hoveredPluginChipKey === b.key;
      ctx.globalAlpha = inspectAlpha;
      drawRoundedRect(ctx, b.x, b.y, b.w, b.h, 6);
      if (isHovered) {
        ctx.fillStyle = DETAIL_CARD_COLORS.buttonHoverFill;
        ctx.fill();
      }
      ctx.strokeStyle = isHovered ? DETAIL_CARD_COLORS.buttonBorderHover : DETAIL_CARD_COLORS.buttonBorder;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle =
        b.dotHex ?? (b.hit.kind === "what-if" ? getWhatIfBranchVisualToken(b.hit.whatIf.branchId).accentHex : opts.accent);
      ctx.beginPath();
      ctx.arc(b.x + 12.5, b.y + b.h / 2, 2.5, 0, Math.PI * 2);
      ctx.fill();
      drawRun(ctx, b.label, inspectAlpha);
      if (hits.isInteractive && hits.tooltips && inspectAlpha > 0.5 && b.tooltip) {
        hits.tooltips.push({
          key: `tip::${b.key}`,
          node_id: model.cleanId,
          text: b.tooltip,
          ...toWorld(b.x, b.y, b.w, b.h),
        });
      }
      if (!interactive) continue;
      const box = toWorld(b.x, b.y, b.w, b.h);
      if (b.hit.kind === "what-if") {
        hits.whatIf.push({ key: b.key, node_id: model.cleanId, branch_id: b.hit.whatIf.branchId, action: b.hit.whatIf.action, ...box });
      } else {
        // A cached layout may predate this frame's model: bind the click to the live plugin action.
        const pluginKey = b.hit.action.key;
        const action = model.pluginActions.find((a) => a.key === pluginKey) ?? b.hit.action;
        hits.plugins.push({ key: b.key, chip_id: action.key, node_id: model.cleanId, onActivate: action.onActivate, ...box });
      }
    }
    if (layout.location) {
      drawRun(ctx, layout.location, inspectAlpha);
      pushRunTooltip(`tip::location::${model.cleanId}`, layout.location, inspectAlpha);
    }
  }
  ctx.restore();
}
