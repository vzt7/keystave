// Async offline bitmap cache & Canvas 2D helper for built-in DiceBear `@entity` avatars.
// Pure `.ts` module: zero `.tsx` imports, safe under headless `node --test`, bounded LRU memory,
// and `#0d0d0c`-composited opaque tiles so WebGL2 `gl.LINEAR` filtering never produces alpha fringes.
import {
  type EntityAvatarStyleId,
  normalizeEntitySeed,
  renderEntityAvatarDataUri,
  resolveEntityAvatarChoice,
} from "../../entityAvatar.ts";
import { getEntityAvatarSelection } from "../sidebar/entityAvatarStore.ts";
import { drawRoundedRect } from "./drawPrimitives.ts";

export const ENTITY_AVATAR_TILE_PX = 48;
export const MAX_AVATAR_BITMAP_CACHE = 400;
export const MAX_NEW_AVATAR_DECODES_PER_FRAME = 12;
export const ENTITY_AVATAR_WELL_BG = "#0d0d0c";
export const ENTITY_AVATAR_WELL_RGB: readonly [number, number, number] = [13, 13, 12];

export interface EntityAvatarBitmapEntry {
  readonly key: string;
  readonly styleId: EntityAvatarStyleId;
  readonly seed: string;
  readonly tilePx: number;
  status: "loading" | "ready" | "error";
  canvas: HTMLCanvasElement | OffscreenCanvas | null;
  rgbaPixels: Uint8Array | null;
  lastUsedFrame: number;
}

const bitmapCache = new Map<string, EntityAvatarBitmapEntry>();
let frameCounter = 1;
let newDecodesThisFrame = 0;

/** Advances the bitmap cache frame counter and resets the per-frame decode budget. */
export function beginEntityAvatarBitmapFrame(): void {
  frameCounter += 1;
  newDecodesThisFrame = 0;
}

export function getEntityAvatarBitmapCacheSize(): number {
  return bitmapCache.size;
}

export function getEntityAvatarNewDecodesThisFrame(): number {
  return newDecodesThisFrame;
}

function evictOldestBitmapIfNeeded(): void {
  if (bitmapCache.size < MAX_AVATAR_BITMAP_CACHE) return;
  let oldestKey: string | null = null;
  let oldestFrame = Number.POSITIVE_INFINITY;
  for (const [k, entry] of bitmapCache.entries()) {
    if (entry.lastUsedFrame < oldestFrame) {
      oldestFrame = entry.lastUsedFrame;
      oldestKey = k;
    }
  }
  if (oldestKey !== null) {
    bitmapCache.delete(oldestKey);
  }
}

function rasterizeImageToOpaqueTile(
  img: CanvasImageSource,
  tilePx: number,
): { canvas: HTMLCanvasElement | OffscreenCanvas; rgbaPixels: Uint8Array | null } | null {
  let canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
  let ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
  if (typeof document !== "undefined") {
    const el = document.createElement("canvas");
    el.width = tilePx;
    el.height = tilePx;
    canvas = el;
    ctx = el.getContext("2d", { willReadFrequently: true });
  } else if (typeof OffscreenCanvas !== "undefined") {
    const off = new OffscreenCanvas(tilePx, tilePx);
    canvas = off;
    ctx = off.getContext("2d", { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | null;
  }
  if (!canvas || !ctx) return null;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  // Composite onto the opaque Editorial Obsidian avatar well so every texel has alpha=255
  // (prevents dark/white bilinear fringes under WebGL2 `gl.LINEAR` sampling).
  ctx.fillStyle = ENTITY_AVATAR_WELL_BG;
  ctx.fillRect(0, 0, tilePx, tilePx);
  ctx.drawImage(img, 0, 0, tilePx, tilePx);
  ctx.restore();

  let rgbaPixels: Uint8Array | null = null;
  try {
    const data = ctx.getImageData(0, 0, tilePx, tilePx).data;
    rgbaPixels = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  } catch {
    rgbaPixels = null;
  }
  return { canvas, rgbaPixels };
}

/**
 * Looks up or asynchronously decodes a rasterized tile for `(projectId, entityName)`.
 * Always returns immediately without blocking the render frame.
 */
export function getOrRequestEntityAvatarBitmap(
  projectId: string | null | undefined,
  entityName: string,
  tilePx = ENTITY_AVATAR_TILE_PX,
  opts?: { ignoreFrameBudget?: boolean },
): EntityAvatarBitmapEntry | null {
  const cleanEntity = normalizeEntitySeed(entityName);
  const selection = getEntityAvatarSelection(projectId, cleanEntity);
  const choice = resolveEntityAvatarChoice(cleanEntity, selection);
  const key = `${choice.styleId}::${choice.seed}::${tilePx}`;

  const existing = bitmapCache.get(key);
  if (existing) {
    existing.lastUsedFrame = frameCounter;
    return existing;
  }

  if (!opts?.ignoreFrameBudget && newDecodesThisFrame >= MAX_NEW_AVATAR_DECODES_PER_FRAME) {
    return null;
  }

  evictOldestBitmapIfNeeded();
  const entry: EntityAvatarBitmapEntry = {
    key,
    styleId: choice.styleId,
    seed: choice.seed,
    tilePx,
    status: "loading",
    canvas: null,
    rgbaPixels: null,
    lastUsedFrame: frameCounter,
  };
  bitmapCache.set(key, entry);
  newDecodesThisFrame += 1;

  if (typeof Image === "undefined") {
    return entry;
  }

  const dataUri = renderEntityAvatarDataUri(cleanEntity, tilePx, selection);
  const img = new Image();
  img.decoding = "async";

  const finalizeReady = () => {
    const raster = rasterizeImageToOpaqueTile(img, tilePx);
    if (raster) {
      entry.canvas = raster.canvas;
      entry.rgbaPixels = raster.rgbaPixels;
      entry.status = "ready";
    } else {
      entry.status = "error";
    }
  };

  img.onload = finalizeReady;
  img.onerror = () => {
    entry.status = "error";
  };
  img.src = dataUri;
  if (typeof img.decode === "function") {
    img
      .decode()
      .then(() => {
        if (entry.status === "loading") {
          finalizeReady();
        }
      })
      .catch(() => {
        // `onload` / `onerror` handles fallback in WebKit/Chromium
      });
  }

  return entry;
}

/**
 * Draws a rounded-square entity avatar onto a Canvas 2D context (`#ks-canvas-overlay` detail cards
 * or `canvas2d` fallback), falling back to a crisp `#0d0d0c` framed placeholder while decoding.
 */
export function drawEntityAvatar2D(
  ctx: CanvasRenderingContext2D,
  projectId: string | null | undefined,
  entityName: string,
  x: number,
  y: number,
  size: number,
  opts?: {
    radius?: number;
    borderColor?: string;
    borderWidth?: number;
    alpha?: number;
  },
): boolean {
  const alpha = opts?.alpha ?? 1;
  if (alpha <= 0.01 || size <= 0.5) return false;

  const radius = opts?.radius ?? Math.min(4.5, Math.max(2.5, size * 0.26));
  const borderColor = opts?.borderColor ?? "rgba(255, 255, 255, 0.14)";
  const borderWidth = opts?.borderWidth ?? 1;
  const entry = getOrRequestEntityAvatarBitmap(projectId, entityName, ENTITY_AVATAR_TILE_PX);

  ctx.save();
  ctx.globalAlpha *= alpha;

  // Rounded-square dark well backdrop (matches `.ks-entity-avatar`)
  ctx.fillStyle = ENTITY_AVATAR_WELL_BG;
  drawRoundedRect(ctx, x, y, size, size, radius);
  ctx.fill();

  const drewBitmap = Boolean(entry && entry.status === "ready" && entry.canvas);
  if (drewBitmap && entry?.canvas) {
    ctx.save();
    drawRoundedRect(ctx, x, y, size, size, radius);
    ctx.clip();
    ctx.drawImage(entry.canvas, x, y, size, size);
    ctx.restore();
  } else {
    // Subtle neutral center dot while decoding or in headless environments
    ctx.fillStyle = "rgba(160, 157, 150, 0.36)";
    ctx.beginPath();
    ctx.arc(x + size * 0.5, y + size * 0.5, Math.max(1.5, size * 0.16), 0, Math.PI * 2);
    ctx.fill();
  }

  if (borderWidth > 0.01 && borderColor) {
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = borderWidth;
    drawRoundedRect(ctx, x + borderWidth * 0.5, y + borderWidth * 0.5, size - borderWidth, size - borderWidth, Math.max(0.5, radius - borderWidth * 0.35));
    ctx.stroke();
  }

  ctx.restore();
  return drewBitmap;
}

let pendingPrewarmHandle: number | ReturnType<typeof setTimeout> | null = null;

/**
 * Gently prewarms project entity avatars in idle slices so hover detail cards and entity spotlight
 * badges render without first-frame decode flicker.
 */
export function prewarmProjectEntityAvatars(
  projectId: string | null | undefined,
  entityNames: ReadonlyArray<string>,
  limit = 48,
): void {
  if (typeof Image === "undefined" || entityNames.length === 0) return;
  const queue = Array.from(new Set(entityNames.map(normalizeEntitySeed).filter(Boolean))).slice(
    0,
    limit,
  );
  if (queue.length === 0) return;

  if (pendingPrewarmHandle !== null) {
    if (typeof cancelIdleCallback === "function") {
      try {
        cancelIdleCallback(pendingPrewarmHandle as number);
      } catch {
        clearTimeout(pendingPrewarmHandle as ReturnType<typeof setTimeout>);
      }
    } else {
      clearTimeout(pendingPrewarmHandle as ReturnType<typeof setTimeout>);
    }
    pendingPrewarmHandle = null;
  }

  let cursor = 0;
  const runBatch = () => {
    pendingPrewarmHandle = null;
    const end = Math.min(queue.length, cursor + 8);
    for (; cursor < end; cursor++) {
      getOrRequestEntityAvatarBitmap(projectId, queue[cursor]!, ENTITY_AVATAR_TILE_PX, {
        ignoreFrameBudget: true,
      });
    }
    if (cursor < queue.length) {
      scheduleNext();
    }
  };

  const scheduleNext = () => {
    if (typeof requestIdleCallback === "function") {
      pendingPrewarmHandle = requestIdleCallback(() => runBatch(), { timeout: 220 });
    } else {
      pendingPrewarmHandle = setTimeout(runBatch, 16);
    }
  };

  scheduleNext();
}

/** Immediately decodes a single prioritized entity avatar (e.g. after picker save or hover spotlight). */
export function prewarmSingleEntityAvatar(
  projectId: string | null | undefined,
  entityName: string,
): void {
  if (typeof Image === "undefined" || !entityName.trim()) return;
  getOrRequestEntityAvatarBitmap(projectId, entityName, ENTITY_AVATAR_TILE_PX, {
    ignoreFrameBudget: true,
  });
}

/** Injects a synthetic ready RGBA tile for headless unit tests without browser Image decoding. */
export function injectEntityAvatarBitmapForTest(
  projectId: string | null | undefined,
  entityName: string,
  rgbaPixels: Uint8Array,
  tilePx = ENTITY_AVATAR_TILE_PX,
): EntityAvatarBitmapEntry {
  const cleanEntity = normalizeEntitySeed(entityName);
  const selection = getEntityAvatarSelection(projectId, cleanEntity);
  const choice = resolveEntityAvatarChoice(cleanEntity, selection);
  const key = `${choice.styleId}::${choice.seed}::${tilePx}`;
  const entry: EntityAvatarBitmapEntry = {
    key,
    styleId: choice.styleId,
    seed: choice.seed,
    tilePx,
    status: "ready",
    canvas: null,
    rgbaPixels,
    lastUsedFrame: frameCounter,
  };
  bitmapCache.set(key, entry);
  return entry;
}

export function resetEntityAvatarBitmapCacheForTest(): void {
  bitmapCache.clear();
  frameCounter = 1;
  newDecodesThisFrame = 0;
}
