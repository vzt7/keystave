// OffscreenCanvas 2D -> WebGL2 RG8 shelf-packed text atlas with LRU eviction and 48-block/frame cap (T2.3).
import { truncateTextToWidth, wrapCjkTextCached } from "../drawPrimitives.ts";
import { registerGlContextLifecycleListener } from "./glContext.ts";

export const TEXT_ATLAS_SIZE = 4096;
export const MAX_NEW_TEXT_BLOCKS_PER_FRAME = 48;
export const TEXT_ZOOM_BUCKETS = [0.5, 0.75, 1.0, 1.5, 2.0] as const;

export type TextZoomBucket = (typeof TEXT_ZOOM_BUCKETS)[number];

/**
 * Selects the rasterization scale bucket (`{0.5, 0.75, 1, 1.5, 2} * dpr`) from the current camera
 * zoom and devicePixelRatio, always >= `zoom * dpr` up to 2.0 to avoid upscaling low-res tiles.
 * Logical layout always runs at unscaled world units first so line breaks never shift (PIT-08).
 */
export function resolveTextZoomBucket(zoom: number, dpr = 1): number {
  const safeDpr = Math.max(1, Number.isFinite(dpr) ? dpr : 1);
  const bucket: TextZoomBucket =
    zoom <= 0.5
      ? 0.5
      : zoom <= 0.75
        ? 0.75
        : zoom <= 1.0
          ? 1.0
          : zoom <= 1.5
            ? 1.5
            : 2.0;
  return bucket * safeDpr;
}

export interface TextAtlasKeyInput {
  text: string;
  secondaryText?: string;
  font: string;
  secondaryFont?: string;
  maxWidth: number;
  maxLines: number;
  bucket: number;
}

/**
 * Canonical cache key `text::font::maxWidth::maxLines::bucket` (including optional secondary text/font).
 */
export function buildTextAtlasKey(input: TextAtlasKeyInput): string {
  const wQuant = Math.round(Math.max(0, input.maxWidth) * 10) / 10;
  const bQuant = Math.round(input.bucket * 100) / 100;
  if (input.secondaryText || input.secondaryFont) {
    return `${input.text}::${input.secondaryText ?? ""}::${input.font}::${input.secondaryFont ?? ""}::${wQuant}::${input.maxLines}::${bQuant}`;
  }
  return `${input.text}::${input.font}::${wQuant}::${input.maxLines}::${bQuant}`;
}

export interface TextAtlasEntry {
  key: string;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  pixelX: number;
  pixelY: number;
  pixelW: number;
  pixelH: number;
  logicalW: number;
  logicalH: number;
  shelfIdx: number;
  lastUsedFrame: number;
}

export interface TextBlockRequest {
  text: string;
  secondaryText?: string;
  secondaryOffsetX?: number;
  secondaryOffsetY?: number;
  font: string;
  secondaryFont?: string;
  fontSizePx: number;
  lineHeightPx?: number;
  maxWidth: number;
  maxLines?: number;
  bucket: number;
  /** Fixed-width, single-line slots can defer measurement along with rasterization. */
  allowFullWidthPlaceholder?: boolean;
}

export interface TextBlockLookupResult {
  entry: TextAtlasEntry | null;
  isPlaceholder: boolean;
  logicalW: number;
  logicalH: number;
}

interface AtlasShelf {
  index: number;
  y: number;
  height: number;
  cursorX: number;
  lastUsedFrame: number;
  keys: Set<string>;
}

const TILE_PAD_PX = 1;

export class CanvasTextAtlas {
  public readonly atlasSize: number;
  public readonly maxNewBlocksPerFrame: number;
  private entries = new Map<string, TextAtlasEntry>();
  private shelves: AtlasShelf[] = [];
  private nextShelfY = 0;
  private frameCounter = 1;
  private newBlocksThisFrame = 0;

  private boundGl: WebGL2RenderingContext | null = null;
  private texture: WebGLTexture | null = null;
  private rg8Supported = true;
  private mipmapsEnabled = false;
  private mipmapDirty = false;
  private maxAnisotropy = 1;
  private scratchCanvas: HTMLCanvasElement | OffscreenCanvas | null = null;
  private scratchCtx:
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null = null;

  public constructor(
    atlasSize = TEXT_ATLAS_SIZE,
    maxNewBlocksPerFrame = MAX_NEW_TEXT_BLOCKS_PER_FRAME,
  ) {
    this.atlasSize = atlasSize;
    this.maxNewBlocksPerFrame = maxNewBlocksPerFrame;
    registerGlContextLifecycleListener({
      onLost: () => this.resetGlHandles(),
      onFrameStart: () => this.beginFrame(),
    });
  }

  public resetGlHandles(): void {
    this.boundGl = null;
    this.texture = null;
    this.mipmapsEnabled = false;
    this.mipmapDirty = false;
    this.maxAnisotropy = 1;
    this.entries.clear();
    this.shelves.length = 0;
    this.nextShelfY = 0;
    this.newBlocksThisFrame = 0;
  }

  public getMaxAnisotropy(): number {
    return this.maxAnisotropy;
  }

  public beginFrame(): void {
    this.frameCounter += 1;
    this.newBlocksThisFrame = 0;
  }

  public getEntryCount(): number {
    return this.entries.size;
  }

  public getShelfCount(): number {
    return this.shelves.length;
  }

  public getNewBlocksThisFrame(): number {
    return this.newBlocksThisFrame;
  }

  public ensureTexture(gl: WebGL2RenderingContext): WebGLTexture | null {
    if (this.boundGl === gl && this.texture) {
      return this.texture;
    }
    this.resetGlHandles();
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const canMipmap =
      typeof gl.generateMipmap === "function" &&
      typeof gl.LINEAR_MIPMAP_LINEAR === "number" &&
      typeof gl.TEXTURE_MAX_LEVEL === "number";
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      canMipmap ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (canMipmap) {
      // 1-level mipmap keeps oblique 2.5D slab text shimmer-free without inter-tile bleed or full pyramid cost
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 1);
      const anisoExt =
        gl.getExtension("EXT_texture_filter_anisotropic") ||
        gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic");
      if (anisoExt && typeof gl.getParameter === "function") {
        const ext = anisoExt as {
          MAX_TEXTURE_MAX_ANISOTROPY_EXT?: number;
          TEXTURE_MAX_ANISOTROPY_EXT?: number;
        };
        if (
          typeof ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT === "number" &&
          typeof ext.TEXTURE_MAX_ANISOTROPY_EXT === "number"
        ) {
          const hwMax = Number(gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) || 1;
          this.maxAnisotropy = Math.min(8, Math.max(1, hwMax));
          gl.texParameterf?.(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, this.maxAnisotropy);
        }
      }
    }
    this.mipmapsEnabled = canMipmap;
    this.mipmapDirty = canMipmap;
    gl.pixelStorei?.(gl.UNPACK_ALIGNMENT ?? 0x0cf5, 1);

    try {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RG8,
        this.atlasSize,
        this.atlasSize,
        0,
        gl.RG,
        gl.UNSIGNED_BYTE,
        null,
      );
      this.rg8Supported = true;
    } catch {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA8,
        this.atlasSize,
        this.atlasSize,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
      this.rg8Supported = false;
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.boundGl = gl;
    this.texture = tex;
    return tex;
  }

  private getScratch2DContext(
    minW: number,
    minH: number,
  ): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null {
    const w = Math.max(64, Math.ceil(minW));
    const h = Math.max(32, Math.ceil(minH));
    if (!this.scratchCanvas) {
      if (typeof OffscreenCanvas !== "undefined") {
        this.scratchCanvas = new OffscreenCanvas(w, h);
        this.scratchCtx = this.scratchCanvas.getContext("2d", {
          willReadFrequently: true,
        }) as OffscreenCanvasRenderingContext2D | null;
      } else if (typeof document !== "undefined") {
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        this.scratchCanvas = c;
        this.scratchCtx = c.getContext("2d", { willReadFrequently: true });
      }
    }
    if (this.scratchCanvas && (this.scratchCanvas.width < w || this.scratchCanvas.height < h)) {
      this.scratchCanvas.width = Math.max(this.scratchCanvas.width, w);
      this.scratchCanvas.height = Math.max(this.scratchCanvas.height, h);
    }
    return this.scratchCtx;
  }

  /**
   * Allocates a `(pixelW, pixelH)` slot in the shelf packer, evicting the least-recently-used
   * shelf of sufficient height when the atlas is full.
   */
  public allocateSlot(
    key: string,
    pixelW: number,
    pixelH: number,
    logicalW: number,
    logicalH: number,
  ): TextAtlasEntry | null {
    const reqW = Math.min(this.atlasSize, Math.max(1, Math.ceil(pixelW)) + TILE_PAD_PX * 2);
    const reqH = Math.min(this.atlasSize, Math.max(1, Math.ceil(pixelH)) + TILE_PAD_PX * 2);

    // 1. Try existing shelves with compatible height and remaining horizontal room
    let bestShelf: AtlasShelf | null = null;
    for (let i = 0; i < this.shelves.length; i++) {
      const shelf = this.shelves[i]!;
      if (
        shelf.height >= reqH &&
        shelf.height <= reqH * 1.75 &&
        shelf.cursorX + reqW <= this.atlasSize
      ) {
        if (!bestShelf || shelf.height < bestShelf.height) {
          bestShelf = shelf;
        }
      }
    }

    // 2. Open a new shelf if vertical space remains
    if (!bestShelf && this.nextShelfY + reqH <= this.atlasSize) {
      const shelfHeight = Math.min(this.atlasSize - this.nextShelfY, Math.max(reqH, 16));
      bestShelf = {
        index: this.shelves.length,
        y: this.nextShelfY,
        height: shelfHeight,
        cursorX: 0,
        lastUsedFrame: this.frameCounter,
        keys: new Set<string>(),
      };
      this.shelves.push(bestShelf);
      this.nextShelfY += shelfHeight;
    }

    // 3. LRU eviction: evict the least-recently-used shelf tall enough for `reqH`
    if (!bestShelf) {
      let lruShelf: AtlasShelf | null = null;
      for (let i = 0; i < this.shelves.length; i++) {
        const shelf = this.shelves[i]!;
        if (shelf.height >= reqH) {
          if (!lruShelf || shelf.lastUsedFrame < lruShelf.lastUsedFrame) {
            lruShelf = shelf;
          }
        }
      }
      if (!lruShelf && this.shelves.length > 0) {
        // Full reset of all shelves if no single shelf was tall enough
        this.entries.clear();
        this.shelves.length = 0;
        this.nextShelfY = 0;
        const shelfHeight = Math.min(this.atlasSize, Math.max(reqH, 16));
        bestShelf = {
          index: 0,
          y: 0,
          height: shelfHeight,
          cursorX: 0,
          lastUsedFrame: this.frameCounter,
          keys: new Set<string>(),
        };
        this.shelves.push(bestShelf);
        this.nextShelfY = shelfHeight;
      } else if (lruShelf) {
        for (const oldKey of lruShelf.keys) {
          this.entries.delete(oldKey);
        }
        lruShelf.keys.clear();
        lruShelf.cursorX = 0;
        lruShelf.lastUsedFrame = this.frameCounter;
        bestShelf = lruShelf;
      }
    }

    if (!bestShelf) return null;

    const px = bestShelf.cursorX + TILE_PAD_PX;
    const py = bestShelf.y + TILE_PAD_PX;
    const pw = Math.max(1, Math.ceil(pixelW));
    const ph = Math.max(1, Math.ceil(pixelH));
    bestShelf.cursorX += reqW;
    bestShelf.lastUsedFrame = this.frameCounter;
    bestShelf.keys.add(key);

    const invSize = 1 / this.atlasSize;
    const entry: TextAtlasEntry = {
      key,
      u0: px * invSize,
      v0: py * invSize,
      u1: (px + pw) * invSize,
      v1: (py + ph) * invSize,
      pixelX: px,
      pixelY: py,
      pixelW: pw,
      pixelH: ph,
      logicalW,
      logicalH,
      shelfIdx: bestShelf.index,
      lastUsedFrame: this.frameCounter,
    };
    this.entries.set(key, entry);
    return entry;
  }

  public getOrRasterizeBlock(
    gl: WebGL2RenderingContext | null,
    measureCtx: CanvasRenderingContext2D,
    req: TextBlockRequest,
  ): TextBlockLookupResult {
    const maxLines = Math.max(1, req.maxLines ?? 1);
    const lineHeight = req.lineHeightPx ?? Math.ceil(req.fontSizePx * 1.28);
    const key = buildTextAtlasKey({
      text: req.text,
      secondaryText: req.secondaryText,
      font: req.font,
      secondaryFont: req.secondaryFont,
      maxWidth: req.maxWidth,
      maxLines,
      bucket: req.bucket,
    });

    const cached = this.entries.get(key);
    if (cached) {
      cached.lastUsedFrame = this.frameCounter;
      const shelf = this.shelves[cached.shelfIdx];
      if (shelf) shelf.lastUsedFrame = this.frameCounter;
      return {
        entry: cached,
        isPlaceholder: false,
        logicalW: cached.logicalW,
        logicalH: cached.logicalH,
      };
    }

    // A zoom can reveal hundreds of card labels at once. Avoid truncating
    // uncached strings on every frame while they wait for their upload slot.
    if (this.newBlocksThisFrame >= this.maxNewBlocksPerFrame && maxLines === 1 && req.allowFullWidthPlaceholder) {
      return {
        entry: null,
        isPlaceholder: true,
        logicalW: Math.max(12, Math.ceil(req.maxWidth)),
        logicalH: Math.max(Math.ceil(req.fontSizePx + 4), Math.ceil(lineHeight + 2)),
      };
    }

    // Measure & wrap in logical world units so line breaks never jitter on zoom (PIT-08)
    measureCtx.font = req.font;
    const lines =
      maxLines > 1
        ? wrapCjkTextCached(measureCtx, req.text, req.maxWidth, maxLines)
        : [truncateTextToWidth(measureCtx, req.text, req.maxWidth)];
    let measuredW = 8;
    for (let i = 0; i < lines.length; i++) {
      measuredW = Math.max(measuredW, measureCtx.measureText(lines[i]!).width);
    }
    if (req.secondaryText) {
      measureCtx.font = req.secondaryFont ?? req.font;
      const secW = measureCtx.measureText(req.secondaryText).width + (req.secondaryOffsetX ?? 0);
      measuredW = Math.max(measuredW, secW);
    }
    const logicalW = Math.min(Math.max(12, Math.ceil(req.maxWidth)), Math.ceil(measuredW + 4));
    const logicalH = Math.max(
      Math.ceil(req.fontSizePx + 4),
      Math.ceil(lines.length * lineHeight + 2),
    );

    if (this.newBlocksThisFrame >= this.maxNewBlocksPerFrame) {
      return {
        entry: null,
        isPlaceholder: true,
        logicalW,
        logicalH,
      };
    }

    this.newBlocksThisFrame += 1;
    const scale = Math.max(0.5, req.bucket);
    const pixelW = Math.max(2, Math.ceil(logicalW * scale));
    const pixelH = Math.max(2, Math.ceil(logicalH * scale));
    const quadLogicalW = pixelW / scale;
    const quadLogicalH = pixelH / scale;
    const entry = this.allocateSlot(key, pixelW, pixelH, quadLogicalW, quadLogicalH);
    if (!entry) {
      return {
        entry: null,
        isPlaceholder: true,
        logicalW,
        logicalH,
      };
    }

    if (gl) {
      const tex = this.ensureTexture(gl);
      if (tex) {
        const scratch = this.getScratch2DContext(pixelW, pixelH);
        let uploadBytes: Uint8Array;
        if (scratch && typeof scratch.getImageData === "function") {
          scratch.save();
          scratch.setTransform(1, 0, 0, 1, 0, 0);
          // Opaque black clear prevents getImageData() from un-premultiplying edge AA alpha to 255.
          scratch.globalCompositeOperation = "source-over";
          scratch.fillStyle = "#000000";
          scratch.fillRect(0, 0, pixelW, pixelH);
          scratch.globalCompositeOperation = "lighter";
          scratch.scale(scale, scale);
          scratch.textBaseline = "alphabetic";
          scratch.font = req.font;
          scratch.fillStyle = "#FF0000";
          for (let i = 0; i < lines.length; i++) {
            scratch.fillText(lines[i]!, 1, req.fontSizePx + i * lineHeight);
          }
          if (req.secondaryText) {
            scratch.font = req.secondaryFont ?? req.font;
            scratch.fillStyle = "#00FF00";
            scratch.fillText(
              req.secondaryText,
              req.secondaryOffsetX ?? 1,
              req.secondaryOffsetY ?? req.fontSizePx,
            );
          }
          scratch.restore();
          const img = scratch.getImageData(0, 0, pixelW, pixelH).data;
          if (this.rg8Supported) {
            uploadBytes = new Uint8Array(pixelW * pixelH * 2);
            for (let p = 0; p < pixelW * pixelH; p++) {
              uploadBytes[p * 2] = img[p * 4]!;
              uploadBytes[p * 2 + 1] = img[p * 4 + 1]!;
            }
          } else {
            uploadBytes = new Uint8Array(img.buffer, img.byteOffset, img.byteLength);
          }
        } else {
          const channels = this.rg8Supported ? 2 : 4;
          uploadBytes = new Uint8Array(pixelW * pixelH * channels);
        }

        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texSubImage2D?.(
          gl.TEXTURE_2D,
          0,
          entry.pixelX,
          entry.pixelY,
          entry.pixelW,
          entry.pixelH,
          this.rg8Supported ? gl.RG : gl.RGBA,
          gl.UNSIGNED_BYTE,
          uploadBytes,
        );
        if (this.mipmapsEnabled) {
          this.mipmapDirty = true;
        }
      }
    }

    return {
      entry,
      isPlaceholder: false,
      logicalW: quadLogicalW,
      logicalH: quadLogicalH,
    };
  }

  /** Refreshes the 1-level mipmap at most once per frame when new glyph blocks were uploaded. */
  public syncMipmapsIfDirty(gl: WebGL2RenderingContext): void {
    if (!this.mipmapsEnabled || !this.mipmapDirty || !this.texture || this.boundGl !== gl) return;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.mipmapDirty = false;
  }
}

export const sharedCanvasTextAtlas = new CanvasTextAtlas();
