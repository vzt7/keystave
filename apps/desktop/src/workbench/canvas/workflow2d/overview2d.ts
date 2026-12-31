// The software overview has no text on resting cards or animated decoration
// on resting wires. Keep those two layers in world coordinates. An incident
// wire is never baked into the layer below its live highlight.
import { wb } from "../../core/state.ts";
import type { RuntimeSnapshot } from "../../core/types.ts";
import type { WorldNodeHitBox } from "../canvasTypes.ts";
import { getActiveCanvasGlRuntime } from "../gl/glContext.ts";
import type { LodDetailAlphas } from "../lod.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import { isBezierControlPolygonVisible, isBoxVisible, isRectOverlapping, type VisibleWorldRect } from "../viewCulling.ts";
import { drawWorkflowEdges2D, type WorkflowEdgeRoutes2D } from "./edges2d.ts";
import { drawWorkflowNodeCards2D } from "./nodeCards2d.ts";
import type { WorkflowScene2D } from "./scene2d.ts";
import type { WorkflowTerritoryPass2D } from "./territories2d.ts";

type Cards = WorkflowScene2D["primaryWorkflowEntries"];
type Wires = WorkflowEdgeRoutes2D["preparedEdges2d"];
type Layer = CanvasRenderingContext2D;
const PIXELS_PER_LAYER = 4 * 1024 * 1024;
const REFRESH_BATCH = 384;

function makeLayer(width: number, height: number, x: number, y: number, scale: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const layer = canvas.getContext("2d");
  if (!layer || layer.isContextLost?.()) return null;
  layer.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
  return layer;
}

function include(wires: Wires, bounds: Float64Array, offset: number) {
  for (const wire of wires) {
    bounds[offset++] = Math.min(wire.sx, wire.c1x, wire.c2x, wire.tx) - 24;
    bounds[offset++] = Math.min(wire.sy, wire.c1y, wire.c2y, wire.ty) - 24;
    bounds[offset++] = Math.max(wire.sx, wire.c1x, wire.c2x, wire.tx) + 24;
    bounds[offset++] = Math.max(wire.sy, wire.c1y, wire.c2y, wire.ty) + 24;
  }
}

function createOverview(scene: WorkflowScene2D, frame: FrameTheme, dpr: number) {
  const cards: Cards = [], liveCards: Cards = [];
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const entry of scene.primaryWorkflowEntries) {
    const node = entry[1];
    if (isLive(node)) liveCards.push(entry);
    else cards.push(entry);
    left = Math.min(left, node.nodeWx);
    top = Math.min(top, node.nodeWy);
    right = Math.max(right, node.nodeWx + scene.CARD_W);
    bottom = Math.max(bottom, node.nodeWy + scene.CARD_H);
  }
  // Leave room for the control hulls. If even one curve escapes, use the
  // normal vector passes instead of clipping anything to the cache.
  const x = left - 2048, y = top - 2048;
  const w = right - x + 2048, h = bottom - y + 2048;
  const scale = Math.min(
    Math.max(wb.zoom * 1.5, Math.min(wb.zoom * 2.5, wb.targetZoom * 1.3)) * dpr,
    4095 / w, 4095 / h, Math.sqrt((PIXELS_PER_LAYER - 8192) / (w * h)),
  );
  if (!Number.isFinite(scale) || !(scale >= wb.zoom * dpr) || !cards.length) return null;
  const width = Math.ceil(w * scale), height = Math.ceil(h * scale);
  const cardLayer = makeLayer(width, height, x, y, scale);
  const wires = makeLayer(width, height, x, y, scale);
  const staging = makeLayer(width, height, x, y, scale);
  if (!cardLayer || !wires || !staging) return null;
  const blit = (ctx: Layer, layer: Layer) => {
    ctx.drawImage(layer.canvas, x, y, width / scale, height / scale);
  };
  const count = scene.sceneStatic.staticEdges.length;
  const poses = scene.primaryWorkflowEntries.map(([, n]) => ({
    x: n.nodeWx, y: n.nodeWy, accent: n.smoothAccent, active: n.isActiveDoc, other: n.isOtherDoc,
    status: n.effectiveStatus, live: isLive(n),
  }));
  return {
    poses, theme: frame.theme, intensity: wb.activeEdgeIntensity, dpr, scale,
    x, y, w, h, cardLayer, wires, staging, blit,
    liveCards, cards, hits: [] as WorldNodeHitBox[],
    liveIndices: [] as number[], order: [] as number[],
    bounds: new Float64Array(count * 4), nextBounds: new Float64Array(count * 4),
    offset: 0, fresh: true, fading: false,
  };
}

type Overview = NonNullable<ReturnType<typeof createOverview>>;
let layers = new WeakMap<WorkflowScene2D["sceneStatic"], Overview>();

// Resolving fonts on a DOM-attached canvas can synchronously lay out the
// whole workbench after every HUD update. Draw the live overlay at exactly
// the destination's pixel size and matrix, detached from that layout.
let overlay: Layer | null = null;
export function overviewSurface(destination: Layer) {
  const { width, height } = destination.canvas;
  if (!width || !height || width * height > PIXELS_PER_LAYER || !destination.getTransform) return destination;
  if (!overlay || overlay.canvas.width !== width || overlay.canvas.height !== height || overlay.isContextLost?.()) {
    overlay = makeLayer(width, height, 0, 0, 1);
  }
  if (!overlay) return destination;
  overlay.resetTransform();
  overlay.clearRect(0, 0, width, height);
  overlay.setTransform(destination.getTransform());
  return overlay;
}

function isLive(n: Cards[number][1]) {
  return n.meta.selectionKey === wb.hoveredNodeId ||
    n.hoverLift !== 0 || n.emphMix !== 0 || n.expandMix !== 0 || n.inspectMix !== 0;
}

function isFading(wire: Wires[number]) {
  const p = wire.edgeProfile;
  return Math.abs(p.targetHighlight - p.smoothHighlight) > 1e-3;
}

export function prepareOverview2D(
  ctx: Layer, scene: WorkflowScene2D, frame: FrameTheme, lod: LodDetailAlphas, dragging: boolean,
) {
  const key = scene.sceneStatic;
  if (!ctx.drawImage || typeof document === "undefined" || getActiveCanvasGlRuntime()?.getGlContext() ||
      key.staticEdges.length < 2000 || frame.mix !== 1 || ctx.globalAlpha !== 1 ||
      lod.tier !== "minimal" || lod.reducedAlpha || lod.fullAlpha ||
      dragging || scene.hasSelection || scene.spotlightSet || scene.activeEntitySpotlightName ||
      wb.hoveredEdgeBundleKey || !scene.primaryWorkflowEntries.length) {
    layers.delete(key);
    return null;
  }
  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  const prev = layers.get(key);
  let matches = prev && prev.poses.length === scene.primaryWorkflowEntries.length &&
    prev.theme === frame.theme && prev.intensity === wb.activeEdgeIntensity &&
    prev.dpr === dpr && wb.zoom * dpr <= prev.scale && wb.zoom * dpr * 3 >= prev.scale &&
    !prev.cardLayer.isContextLost?.() && !prev.wires.isContextLost?.() && !prev.staging.isContextLost?.();
  for (let i = 0; i < scene.primaryWorkflowEntries.length; i++) {
    const n = scene.primaryWorkflowEntries[i][1];
    const mapped = scene.mappedNodes[i];
    const custom = wb.customNodePosMap.size ? wb.customNodePosMap.get(mapped.customKey) : undefined;
    if (n.temporalPresence !== 1 || n.temporalPulse || n.isHighlightedEntity ||
        n.spotMix !== (n.isOtherDoc ? 0 : 1) || mapped.meta !== n.meta ||
        Math.abs((custom?.wx ?? mapped.baseTargetOriginX) - n.nodeWx) > 1e-3 ||
        Math.abs((custom?.wy ?? mapped.baseTargetOriginY) - n.nodeWy) > 1e-3) {
      layers.delete(key);
      return null;
    }
    if (matches && prev) {
      const p = prev.poses[i];
      if (p.x !== n.nodeWx || p.y !== n.nodeWy || p.accent !== n.smoothAccent ||
          p.status !== n.effectiveStatus || p.active !== n.isActiveDoc || p.other !== n.isOtherDoc ||
          p.live !== isLive(n)) matches = false;
    }
  }
  if (matches && prev) return prev;
  // Retain at most one scene even when several layouts remain in the LRU.
  layers = new WeakMap();
  const next = createOverview(scene, frame, dpr);
  if (next) layers.set(key, next);
  return next;
}

export function nextOverviewBatch(overview: Overview) {
  return overview.order.slice(overview.offset, overview.offset + REFRESH_BATCH);
}

function withinLayer(layer: Overview, wires: Wires) {
  return wires.every(wire =>
    Math.min(wire.sx, wire.c1x, wire.c2x, wire.tx) >= layer.x + 16 &&
    Math.min(wire.sy, wire.c1y, wire.c2y, wire.ty) >= layer.y + 16 &&
    Math.max(wire.sx, wire.c1x, wire.c2x, wire.tx) <= layer.x + layer.w - 16 &&
    Math.max(wire.sy, wire.c1y, wire.c2y, wire.ty) <= layer.y + layer.h - 16,
  );
}

export function drawOverviewWires2D(
  layer: Overview, snap: RuntimeSnapshot, ctx: Layer, frame: FrameTheme, animTick: number,
  routes: WorkflowEdgeRoutes2D, refresh?: WorkflowEdgeRoutes2D,
) {
  const draw = (target: Layer, batch: WorkflowEdgeRoutes2D, preparedEdges2d: Wires) =>
    drawWorkflowEdges2D(snap, target, frame, animTick, { ...batch, preparedEdges2d });
  let live = routes.preparedEdges2d;
  if (layer.fresh) {
    const rest: Wires = [];
    live = [];
    for (const wire of routes.preparedEdges2d) {
      const incident = isLive(wire.s) || isLive(wire.tNode);
      if (wire.isEdgeHighlighted || incident || isFading(wire)) {
        if (!incident && isFading(wire)) layer.fading = true;
        layer.liveIndices.push(wire.orderIdx);
        live.push(wire);
      } else {
        layer.order.push(wire.orderIdx);
        rest.push(wire);
      }
    }
    if (!withinLayer(layer, rest)) {
      layers.delete(routes.sceneStatic);
      return null;
    }
    include(rest, layer.bounds, 0);
    draw(layer.wires, routes, rest);
  } else if (refresh) {
    // Continue obstacle solving behind the current complete layer. Never
    // present an unfinished batch or also draw the same wire in foreground.
    const batch = refresh.preparedEdges2d;
    if (!batch.length || !withinLayer(layer, batch)) {
      layers.delete(routes.sceneStatic);
    } else {
      if (layer.offset === 0) layer.staging.clearRect(layer.x, layer.y, layer.w + 1 / layer.scale, layer.h + 1 / layer.scale);
      include(batch, layer.nextBounds, layer.offset * 4);
      draw(layer.staging, refresh, batch);
      layer.offset += batch.length;
      if (layer.offset === layer.order.length) {
        [layer.wires, layer.staging] = [layer.staging, layer.wires];
        [layer.bounds, layer.nextBounds] = [layer.nextBounds, layer.bounds];
        layer.offset = 0;
      }
    }
  }
  // A wire can finish easing later than the cards. Restore the original
  // layer order once per group, after the final detached wire has settled.
  if (layer.fading && !live.some(wire => !isLive(wire.s) && !isLive(wire.tNode) && isFading(wire))) {
    layers.delete(routes.sceneStatic);
  }
  layer.blit(ctx, layer.wires);
  draw(ctx, routes, live);
  let visible = 0;
  for (const edge of live) {
    if (edge.isEdgeHighlighted || isBezierControlPolygonVisible(
      edge.sx, edge.sy, edge.c1x, edge.c1y, edge.c2x, edge.c2y, edge.tx, edge.ty, routes.viewRect2d,
    )) visible++;
  }
  const b = layer.bounds;
  for (let i = 0; i < layer.order.length * 4; i += 4) {
    if (isRectOverlapping(b[i], b[i + 1], b[i + 2], b[i + 3], routes.viewRect2d)) visible++;
  }
  return visible;
}

export function drawOverviewCards2D(
  layer: Overview, snap: RuntimeSnapshot, ctx: Layer, frame: FrameTheme, scene: WorkflowScene2D,
  territories: WorkflowTerritoryPass2D, lod: LodDetailAlphas, view: VisibleWorldRect, w: number, h: number,
) {
  const draw = (target: Layer, primaryWorkflowEntries: Cards, capture: boolean) =>
    drawWorkflowNodeCards2D(snap, target, frame, w, h, { ...scene, primaryWorkflowEntries },
      territories, null, lod, capture);
  if (layer.fresh) {
    draw(layer.cardLayer, layer.cards, true);
    layer.hits = wb.renderedNodeHitBoxes;
    layer.fresh = false;
  }
  layer.blit(ctx, layer.cardLayer);
  const foreground = draw(ctx, layer.liveCards, false);
  const hits = layer.hits.filter(b => isBoxVisible(b.wx, b.wy, b.ww, b.wh, view));
  const visibleNodeCount = hits.length + foreground.visibleNodeCount;
  for (const box of wb.renderedNodeHitBoxes) hits.push(box);
  wb.renderedNodeHitBoxes = hits;
  return { visibleNodeCount };
}
