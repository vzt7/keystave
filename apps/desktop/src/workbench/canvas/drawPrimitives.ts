// Canvas 2D drawing primitives, color helpers and text wrapping.
import { isNodeClass, resolveKindFromModeSchema } from "../../modeCatalog.ts";
import { sharedSdfStudioRenderer } from "../../sdfStudioRenderer.ts";
import type { NodeClass } from "../../types.ts";
import { wb } from "../core/state.ts";
import { getWhatIfBranchVisualToken } from "../dock/whatIfModel.ts";
import { getActiveCanvasGlRuntime } from "./gl/glContext.ts";
import { type FrameTheme, sdfStyleInputs } from "./theme/frameTheme.ts";
import { DEFAULT_CANVAS_THEME_ID, getCanvasTheme } from "./theme/themeRegistry.ts";

export { lerpHexColor } from "./theme/themeColor.ts";

// Memoized CJK text wrapping cache in logical world units -> 100% eliminates zoom text jitter!
const textWrapCache = new Map<string, string[]>();

// At fit-to-view the screen can contain tens of thousands of dots. Tile a
// single high-resolution cell with the same world-locked pitch and offset.
const dotTiles = new WeakMap<CanvasRenderingContext2D, {
  ink: string;
  size: number;
  pattern: CanvasPattern;
}>();

function fillDotGrid(
  ctx: CanvasRenderingContext2D, w: number, h: number,
  step: number, size: number, ox: number, oy: number, ink: string,
) {
  if (step > 12 || !ctx.createPattern || typeof document === "undefined") return false;
  const pitch = 32;
  const diameter = size * pitch / step;
  let tile = dotTiles.get(ctx);
  if (!tile || tile.ink !== ink || tile.size !== diameter) {
    const cell = document.createElement("canvas");
    cell.width = cell.height = pitch;
    const dots = cell.getContext("2d");
    if (!dots) return false;
    dots.fillStyle = ink;
    dots.fillRect(0, 0, diameter, diameter);
    const pattern = ctx.createPattern(cell, "repeat");
    if (!pattern?.setTransform) return false;
    tile = { ink, size: diameter, pattern };
    dotTiles.set(ctx, tile);
  }
  tile.pattern.setTransform({ a: step / pitch, d: step / pitch, e: ox, f: oy });
  ctx.fillStyle = tile.pattern;
  ctx.fillRect(ox, oy, w - ox, h - oy);
  return true;
}

export function truncateTextToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (maxWidth <= 12) return "";
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${text.slice(0, mid)}…`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${text.slice(0, lo)}…` : "…";
}

export function drawScreenBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  frame: FrameTheme,
  viewMode: "2d" | "3d",
  animTick = 0,
  options: { clearOverlay?: boolean } = {},
) {
  const glRuntime = getActiveCanvasGlRuntime();
  const directGl = sharedSdfStudioRenderer.isDirectScreenMode();

  // When WebGL2 renders directly to `#bitemporal-graph-canvas`, `ctx` is `#ks-canvas-overlay` on top,
  // so it must clear to transparent rather than painting an opaque `canvas.ground` over the GL layer.
  if (directGl) {
    // A 2D↔3D transition renders both GL layers before compositing them. The overlay is
    // composited in the same pass, so only the outgoing layer may clear it. Clearing again
    // for the incoming layer erases the outgoing captions/edges before their alpha is applied.
    if (options.clearOverlay !== false) {
      ctx.clearRect(0, 0, w, h);
    }
    if (viewMode === "2d" && glRuntime?.isGlActive()) {
      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      glRuntime.renderBackdrop2DPass(w, h, dpr, wb.panX, wb.panY, wb.zoom, frame);
      return;
    }
    if (viewMode === "3d") {
      if (!wb.SNAP || !wb.SNAP.scene) {
        const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
        sharedSdfStudioRenderer.renderBackdropPass(ctx, {
          pixelWidth: ctx.canvas.width || Math.round(w * dpr),
          pixelHeight: ctx.canvas.height || Math.round(h * dpr),
          dpr,
          panX: wb.panX,
          panY: wb.panY,
          zoom: wb.zoom,
          ...sdfStyleInputs(frame),
          rig: wb.activeSandboxCameraRig,
          animTick,
          slabs: [],
          nodes: [],
        });
      }
      return;
    }
  }

  // The Tauri host presents no native wgpu surface behind the webview, so both modes always paint
  // their own ground here (PIT-28).
  if (viewMode === "2d") {
    ctx.fillStyle = frame.blend("canvas.ground");
    ctx.fillRect(0, 0, w, h);

    // The `backdrop2d` module: a world-locked dot matrix, hairline grid or nothing (zero zoom/pan drift)
    const { pattern, spacing, size } = frame.backdrop2d;
    if (pattern === "none") return;
    const worldStep = spacing * (wb.zoom < 0.35 ? 4 : wb.zoom < 0.7 ? 2 : 1);
    const step = Math.max(4, worldStep * wb.zoom);
    const ox = ((wb.panX % step) + step) % step;
    const oy = ((wb.panY % step) + step) % step;
    const ink = frame.blend("canvas.grid");
    ctx.fillStyle = ink;
    if (pattern === "lines") {
      for (let x = ox; x < w; x += step) ctx.fillRect(x, 0, size, h);
      for (let y = oy; y < h; y += step) ctx.fillRect(0, y, w, size);
      return;
    }
    if (fillDotGrid(ctx, w, h, step, size, ox, oy, ink)) return;
    for (let x = ox; x < w; x += step) {
      for (let y = oy; y < h; y += step) {
        ctx.fillRect(x, y, size, size);
      }
    }
    return;
  }

  // In 3D mode, render the Unified 3D World-Space Stage Plane (Z = -22).
  // When SNAP.scene is active, render3DIsometricSandboxScene invokes renderBackdropPass(ctx, sdfScene)
  // with all territory slabs and 3D nodes so the world floor physically wraps around every island!
  ctx.fillStyle = frame.blend("canvas.ground");
  ctx.fillRect(0, 0, w, h);

  if (!wb.SNAP || !wb.SNAP.scene) {
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    sharedSdfStudioRenderer.renderBackdropPass(ctx, {
      pixelWidth: ctx.canvas.width || Math.round(w * dpr),
      pixelHeight: ctx.canvas.height || Math.round(h * dpr),
      dpr,
      panX: wb.panX,
      panY: wb.panY,
      zoom: wb.zoom,
      ...sdfStyleInputs(frame),
      rig: wb.activeSandboxCameraRig,
      animTick,
      slabs: [],
      nodes: [],
    });
  }
}

export function computeNodeAnimPhase(cleanId: string): number {
  let h = 2166136261;
  for (let i = 0; i < cleanId.length; i++) {
    h ^= cleanId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 628) * 0.01;
}

/** C2 semantic accents shared by the graph, its endpoints, legend, and selection backlight. */
export const SEMANTIC_HUE_FAMILIES = {
  observe: "#A29F9B",
  reason: "#53BFD3",
  inquire: "#BC91EC",
  act: "#729ADB",
  decide: "#C1CFE0",
  guide: "#F3E6BD",
  neutral: "#9A9892",
} as const;

export const NODE_CLASS_COLORS: Readonly<Record<NodeClass, string>> = {
  evidence: SEMANTIC_HUE_FAMILIES.observe,
  outcome: SEMANTIC_HUE_FAMILIES.act,
  claim: SEMANTIC_HUE_FAMILIES.reason,
  question: SEMANTIC_HUE_FAMILIES.inquire,
  option: SEMANTIC_HUE_FAMILIES.act,
  decision: SEMANTIC_HUE_FAMILIES.decide,
  principle: SEMANTIC_HUE_FAMILIES.guide,
  goal: SEMANTIC_HUE_FAMILIES.guide,
  unclassified: SEMANTIC_HUE_FAMILIES.neutral,
};

/**
 * 2D badge / legend dot geometry that separates classes sharing a hue family:
 * - `solid`: filled circle (`evidence`, `claim`, `decision`, `principle`)
 * - `bullseye`: outer ring + center core dot (`outcome`, `goal`)
 * - `ring_dot`: hollow ring + subtle inner dot (`question`)
 * - `hollow`: crisp 1.35px stroke ring (`option`, `unclassified`)
 */
export type NodeClassBadgeStyle = "solid" | "bullseye" | "ring_dot" | "hollow";

export function resolveNodeClassBadgeStyle(cls: NodeClass | string | null | undefined): NodeClassBadgeStyle {
  switch (cls) {
    case "outcome":
    case "goal":
      return "bullseye";
    case "question":
      return "ring_dot";
    case "option":
    case "unclassified":
      return "hollow";
    default:
      return "solid";
  }
}

export function normalizeNodeClass(
  classOrKind: NodeClass | string | null | undefined,
): NodeClass {
  if (isNodeClass(classOrKind)) {
    return classOrKind;
  }
  const token = String(classOrKind ?? "").trim();
  if (!token) return "evidence";
  return resolveKindFromModeSchema(token, wb.SNAP?.active_mode_schema).class;
}

/** Fixed semantic color of a `NodeClass` (with optional theme `ink.muted` override for `unclassified`). */
export function resolveNodeClassAccentColor(
  classOrKind: NodeClass | string | null | undefined,
  inkMutedHex: string = SEMANTIC_HUE_FAMILIES.neutral,
): string {
  const cls = normalizeNodeClass(classOrKind);
  if (cls === "unclassified") return inkMutedHex;
  return NODE_CLASS_COLORS[cls];
}

/**
 * Node accent: status and what-if branch colors win; when `classOrKind` is supplied by the scene builder,
 * an active mainline node takes its semantic class color (else `mainlineAccentHex`).
 */
export function statusAccentColor(
  status: string,
  branchId: string,
  mainlineAccentHex = getCanvasTheme(DEFAULT_CANVAS_THEME_ID).tokens["accent.primary"],
  classOrKind?: NodeClass | string | null,
  inkMutedHex?: string,
): string {
  if (status === "falsified") return "#F43F5E";
  if (status === "stale") return "#F59E0B";
  if (branchId && branchId !== "main") return getWhatIfBranchVisualToken(branchId).accentHex;
  if (classOrKind !== undefined && classOrKind !== null && classOrKind !== "") {
    return resolveNodeClassAccentColor(classOrKind, inkMutedHex);
  }
  return mainlineAccentHex;
}

export function evalCubicBezier(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  tVal: number,
): { x: number; y: number } {
  const mt = 1 - tVal;
  const x =
    mt * mt * mt * x0 + 3 * mt * mt * tVal * x1 + 3 * mt * tVal * tVal * x2 + tVal * tVal * tVal * x3;
  const y =
    mt * mt * mt * y0 + 3 * mt * mt * tVal * y1 + 3 * mt * tVal * tVal * y2 + tVal * tVal * tVal * y3;
  return { x, y };
}

/**
 * Memoized CJK text wrapper at fixed logical width -> 100% prevents line-break oscillation during zoom!
 */
export function wrapCjkTextCached(
  ctx: CanvasRenderingContext2D,
  text: string,
  logicalMaxWidth: number,
  maxLines: number,
): string[] {
  const cacheKey = `${text}::${logicalMaxWidth}::${maxLines}`;
  const cached = textWrapCache.get(cacheKey);
  if (cached) return cached;

  const lines: string[] = [];
  let current = "";
  for (const ch of text) {
    const test = current + ch;
    if (ctx.measureText(test).width > logicalMaxWidth && current.length > 0) {
      lines.push(current);
      if (lines.length >= maxLines) {
        const last = lines[lines.length - 1];
        lines[lines.length - 1] = `${last.slice(0, Math.max(1, last.length - 1))}…`;
        textWrapCache.set(cacheKey, lines);
        return lines;
      }
      current = ch;
    } else {
      current = test;
    }
  }
  if (current) {
    lines.push(current);
  }
  textWrapCache.set(cacheKey, lines);
  return lines;
}

export function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
