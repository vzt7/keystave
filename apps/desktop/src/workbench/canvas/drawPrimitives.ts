// Canvas 2D drawing primitives, color helpers, text wrapping and theme transitions.
import { sharedSdfStudioRenderer } from "../../sdfStudioRenderer.ts";
import { isNativeTauriWindow } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { getWhatIfBranchVisualToken } from "../dock/whatIfModel.ts";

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
let themeTransitionTo = "maquette";

export function stepThemeTransition(
  targetTheme: string,
  dt: number,
): { prevTheme: string; activeTheme: string; mix: number } {
  if (targetTheme !== themeTransitionTo) {
    wb.themeTransitionFrom = wb.themeTransitionMix < 0.5 ? wb.themeTransitionFrom : themeTransitionTo;
    themeTransitionTo = targetTheme;
    wb.themeTransitionMix = 0.0;
  }
  if (wb.themeTransitionMix < 1.0) {
    const safeDt = Number.isFinite(dt) ? Math.min(0.08, Math.max(0.008, dt)) : 0.016;
    wb.themeTransitionMix = Math.min(1.0, wb.themeTransitionMix + safeDt * 2.25);
  }
  return {
    prevTheme: wb.themeTransitionFrom,
    activeTheme: themeTransitionTo,
    mix: wb.themeTransitionMix,
  };
}

export function lerpHexColor(hexA: string, hexB: string, t: number): string {
  if (t >= 0.999 || hexA === hexB) return hexB;
  if (t <= 0.001) return hexA;
  const smoothT = t * t * (3 - 2 * t);
  const a = hexA.replace("#", "").trim();
  const b = hexB.replace("#", "").trim();
  if (a.length !== 6 || b.length !== 6) return hexB;
  const rA = parseInt(a.slice(0, 2), 16);
  const gA = parseInt(a.slice(2, 4), 16);
  const bA = parseInt(a.slice(4, 6), 16);
  const rB = parseInt(b.slice(0, 2), 16);
  const gB = parseInt(b.slice(2, 4), 16);
  const bB = parseInt(b.slice(4, 6), 16);
  const r = Math.round(rA + (rB - rA) * smoothT);
  const g = Math.round(gA + (gB - gA) * smoothT);
  const bl = Math.round(bA + (bB - bA) * smoothT);
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${bl.toString(16).padStart(2, "0")}`;
}

function getThemeFallbackBgHex(theme: string): string {
  return theme === "glass"
    ? "#081020"
    : theme === "tabletop"
      ? "#050710"
      : theme === "terrain"
        ? "#06141D"
        : "#060915";
}

export function drawScreenBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  theme: string,
  viewMode: "2d" | "3d",
  animTick = 0,
) {
  const nativeWgpuUnderlay = isNativeTauriWindow();

  if (viewMode === "2d") {
    if (nativeWgpuUnderlay) {
      ctx.clearRect(0, 0, w, h);
    } else {
      ctx.fillStyle = "#090B12";
      ctx.fillRect(0, 0, w, h);
    }

    // Clean 2D Workflow Dot-Matrix Grid (world-locked floating-point step, zero zoom/pan drift)
    const worldStep = wb.zoom < 0.35 ? 88 : wb.zoom < 0.7 ? 44 : 22;
    const step = worldStep * wb.zoom;
    const ox = ((wb.panX % step) + step) % step;
    const oy = ((wb.panY % step) + step) % step;
    ctx.fillStyle = "rgba(255, 255, 255, 0.055)";
    for (let x = ox; x < w; x += step) {
      for (let y = oy; y < h; y += step) {
        ctx.fillRect(x, y, 1.2, 1.2);
      }
    }
    return;
  }

  // In 3D mode, render the Unified 3D World-Space Stage Plane (Z = -22).
  // When SNAP.scene is active, render3DIsometricSandboxScene invokes renderBackdropPass(ctx, sdfScene)
  // with all territory slabs and 3D nodes so the world floor physically wraps around every island!
  if (nativeWgpuUnderlay) {
    ctx.clearRect(0, 0, w, h);
    return;
  }

  ctx.fillStyle = lerpHexColor(
    getThemeFallbackBgHex(wb.themeTransitionFrom),
    getThemeFallbackBgHex(theme),
    wb.themeTransitionMix,
  );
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
      theme,
      prevTheme: wb.themeTransitionFrom,
      themeMix: wb.themeTransitionMix,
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

export function statusAccentColor(status: string, branchId: string, theme = "maquette"): string {
  if (status === "falsified") return "#F43F5E";
  if (status === "stale") return "#F59E0B";
  if (branchId && branchId !== "main") return getWhatIfBranchVisualToken(branchId).accentHex;
  if (theme === "maquette") return "#38BDF8"; // Deep Cosmos: Astral Cyan-Blue
  if (theme === "tabletop") return "#06B6D4"; // Cyber Metropolis: Electric Neon Cyan
  if (theme === "terrain") return "#14B8A6"; // Monument Oasis: Oasis Turquoise-Jade
  return "#10B981"; // Celestial Sky (`glass`): Serene Celadon-Emerald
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
