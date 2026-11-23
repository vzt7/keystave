// Canvas 2D drawing primitives, color helpers and text wrapping.
import { sharedSdfStudioRenderer } from "../../sdfStudioRenderer.ts";
import { wb } from "../core/state.ts";
import { getWhatIfBranchVisualToken } from "../dock/whatIfModel.ts";
import { getActiveCanvasGlRuntime } from "./gl/glContext.ts";
import { type FrameTheme, sdfStyleInputs } from "./theme/frameTheme.ts";
import { DEFAULT_CANVAS_THEME_ID, getCanvasTheme } from "./theme/themeRegistry.ts";

export { lerpHexColor } from "./theme/themeColor.ts";

// Memoized CJK text wrapping cache in logical world units -> 100% eliminates zoom text jitter!
const textWrapCache = new Map<string, string[]>();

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
) {
  const glRuntime = getActiveCanvasGlRuntime();
  const directGl = sharedSdfStudioRenderer.isDirectScreenMode();

  // When WebGL2 renders directly to `#bitemporal-graph-canvas`, `ctx` is `#ks-canvas-overlay` on top,
  // so it must clear to transparent rather than painting an opaque `canvas.ground` over the GL layer.
  if (directGl) {
    ctx.clearRect(0, 0, w, h);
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
    ctx.fillStyle = frame.blend("canvas.grid");
    if (pattern === "lines") {
      for (let x = ox; x < w; x += step) ctx.fillRect(x, 0, size, h);
      for (let y = oy; y < h; y += step) ctx.fillRect(0, y, w, size);
      return;
    }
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

export function normalizeCognitiveLayerRank(
  layerOrType: number | string | null | undefined,
): 1 | 2 | 3 | 4 | 5 {
  if (typeof layerOrType === "number" && Number.isFinite(layerOrType)) {
    const clamped = Math.max(1, Math.min(5, Math.round(layerOrType)));
    return clamped as 1 | 2 | 3 | 4 | 5;
  }
  const token = String(layerOrType ?? "")
    .trim()
    .toLowerCase();
  if (
    token === "5" ||
    token === "principle" ||
    token === "invariant" ||
    token === "axiom" ||
    token === "guardrail" ||
    token === "rule"
  ) {
    return 5;
  }
  if (
    token === "4" ||
    token === "decision" ||
    token === "commitment" ||
    token === "fix" ||
    token === "conclusion" ||
    token === "adr"
  ) {
    return 4;
  }
  if (
    token === "3" ||
    token === "idea" ||
    token === "hypothesis" ||
    token === "option" ||
    token === "proposal" ||
    token === "experiment"
  ) {
    return 3;
  }
  if (
    token === "2" ||
    token === "note" ||
    token === "reference" ||
    token === "constraint" ||
    token === "context" ||
    token === "log"
  ) {
    return 2;
  }
  return 1;
}

/**
 * Node color of each cognitive layer (`docs/standards/frontend-and-canvas.md` §1), the same in every theme.
 * Layers 1–4 sit at OKLCH L ≈ 0.72 every 50° of hue between the stale amber (70°) and the falsified
 * rose (16°); Layer 5 is the ivory of the HUD's primary action, so a principle never reads as stale.
 */
export const COGNITIVE_LAYER_COLORS = {
  /** Fact / observation: emerald, hue 158° */
  1: "#45BF82",
  /** Note / analysis: cyan, hue 212° */
  2: "#2DBED7",
  /** Idea / hypothesis: orchid, hue 312° */
  3: "#C487E8",
  /** Decision / commitment: cornflower, hue 262° */
  4: "#6D9DF5",
  /** Principle / invariant: ivory */
  5: "#EDE8D9",
} as const satisfies Record<1 | 2 | 3 | 4 | 5, string>;

/** The fixed color of a cognitive layer (`1..5` or a node type), independent of the theme accent. */
export function resolveCognitiveLayerAccentColor(layerOrType: number | string): string {
  return COGNITIVE_LAYER_COLORS[normalizeCognitiveLayerRank(layerOrType)];
}

/**
 * Node accent: status and what-if branch colors win; when `layerOrType` is supplied by the scene builder,
 * an active mainline node takes its cognitive layer's fixed color (else `mainlineAccentHex`).
 */
export function statusAccentColor(
  status: string,
  branchId: string,
  mainlineAccentHex = getCanvasTheme(DEFAULT_CANVAS_THEME_ID).tokens["accent.primary"],
  layerOrType?: number | string,
): string {
  if (status === "falsified") return "#F43F5E";
  if (status === "stale") return "#F59E0B";
  if (branchId && branchId !== "main") return getWhatIfBranchVisualToken(branchId).accentHex;
  if (layerOrType !== undefined && layerOrType !== null && layerOrType !== "") {
    return resolveCognitiveLayerAccentColor(layerOrType);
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
