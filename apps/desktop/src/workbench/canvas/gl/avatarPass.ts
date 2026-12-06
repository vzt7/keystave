// WebGL2 RGBA8 entity avatar atlas + instanced rounded-square sprite pass (`sharedCanvasAvatarPass`).
// Renders crisp multi-color built-in entity avatars on 2D rest cards and 3D spotlight captions
// in O(1) draw calls per layer batch, participating natively in dual-FBO transitions and honoring
// `PIT-22` premultiplied alpha + `webglcontextlost` recovery.
import { nextPowerOfTwoCapacity, sharedSdfStudioRenderer } from "../../../sdfStudioRenderer.ts";
import {
  beginEntityAvatarBitmapFrame,
  ENTITY_AVATAR_TILE_PX,
  ENTITY_AVATAR_WELL_RGB,
  getOrRequestEntityAvatarBitmap,
} from "../entityAvatarBitmapCache.ts";
import { parseCssColorToRgba01, registerGlContextLifecycleListener } from "./glContext.ts";

export const AVATAR_ATLAS_SIZE = 1024;
export const AVATAR_ATLAS_TILE_PX = ENTITY_AVATAR_TILE_PX;
export const AVATAR_ATLAS_PAD_PX = 1;
export const AVATAR_ATLAS_CELL_PX = AVATAR_ATLAS_TILE_PX + AVATAR_ATLAS_PAD_PX * 2;
export const AVATAR_ATLAS_GRID_COLS = Math.floor(AVATAR_ATLAS_SIZE / AVATAR_ATLAS_CELL_PX);
export const AVATAR_ATLAS_MAX_SLOTS = AVATAR_ATLAS_GRID_COLS * AVATAR_ATLAS_GRID_COLS;
export const MAX_NEW_AVATAR_UPLOADS_PER_FRAME = 12;

const AVATAR_VERTEX_SHADER = `#version 300 es
precision highp float;

// Unit quad [0..1]^2
layout(location = 0) in vec2 a_uvQuad;

// Per-instance attributes (16 floats = 4 vec4 attributes)
// a_rect: (wx, wy, ww, wh) in world coordinates
layout(location = 1) in vec4 a_rect;
// a_uvRect: (u0, v0, u1, v1) in atlas texture coordinates
layout(location = 2) in vec4 a_uvRect;
// a_style: (radiusWorld, borderWidthWorld, alpha, hasTexture)
layout(location = 3) in vec4 a_style;
// a_borderColor: straight RGBA (r, g, b, borderAlpha)
layout(location = 4) in vec4 a_borderColor;

uniform vec2 u_viewport;
uniform float u_dpr;
uniform vec2 u_pan;
uniform float u_zoom;

out vec2 v_screenPos;
flat out vec4 v_screenRect;
flat out vec4 v_uvRect;
flat out vec4 v_stylePx;
flat out vec4 v_borderColor;

void main() {
  vec2 screenOrigin = u_pan + a_rect.xy * u_zoom;
  vec2 screenSize = max(vec2(0.5), a_rect.zw * u_zoom);
  float radiusPx = a_style.x * u_zoom;
  float borderPx = a_style.y * u_zoom;
  float margin = max(1.5, borderPx * 0.75 + 1.25);

  vec2 expandedOrigin = screenOrigin - vec2(margin);
  vec2 expandedSize = screenSize + vec2(margin * 2.0);
  vec2 screenPos = expandedOrigin + a_uvQuad * expandedSize;

  vec2 physPos = screenPos * u_dpr;
  vec2 ndc = vec2(
    (physPos.x / u_viewport.x) * 2.0 - 1.0,
    1.0 - (physPos.y / u_viewport.y) * 2.0
  );

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_screenPos = screenPos;
  v_screenRect = vec4(screenOrigin, screenSize);
  v_uvRect = a_uvRect;
  v_stylePx = vec4(radiusPx, borderPx, a_style.z, a_style.w);
  v_borderColor = a_borderColor;
}
`;

const AVATAR_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_screenPos;
flat in vec4 v_screenRect;
flat in vec4 v_uvRect;
flat in vec4 v_stylePx;
flat in vec4 v_borderColor;

uniform sampler2D u_atlasTex;

out vec4 fragColor;

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

void main() {
  vec2 halfSize = v_screenRect.zw * 0.5;
  vec2 center = v_screenRect.xy + halfSize;
  vec2 p = v_screenPos - center;
  float r = clamp(v_stylePx.x, 0.0, min(halfSize.x, halfSize.y));
  float borderW = max(0.0, v_stylePx.y);
  float alpha = v_stylePx.z;
  float hasTex = v_stylePx.w;

  float d = sdRoundBox(p, halfSize, r);
  float fillMask = 1.0 - smoothstep(-0.55, 0.55, d);

  float strokeMask = 0.0;
  if (borderW > 0.01 && v_borderColor.a > 0.001) {
    float halfB = max(0.45, borderW * 0.5);
    strokeMask = 1.0 - smoothstep(halfB - 0.55, halfB + 0.55, abs(d));
  }

  vec3 baseRgb = vec3(13.0 / 255.0, 13.0 / 255.0, 12.0 / 255.0);
  if (hasTex > 0.5) {
    vec2 localUv = clamp((v_screenPos - v_screenRect.xy) / max(vec2(1e-4), v_screenRect.zw), 0.0, 1.0);
    vec2 texUv = mix(v_uvRect.xy, v_uvRect.zw, localUv);
    baseRgb = texture(u_atlasTex, texUv).rgb;
  } else {
    float dotR = max(1.2, min(halfSize.x, halfSize.y) * 0.30);
    float dotMask = 1.0 - smoothstep(dotR - 0.5, dotR + 0.5, length(p));
    baseRgb = mix(baseRgb, vec3(160.0 / 255.0, 157.0 / 255.0, 150.0 / 255.0), dotMask * 0.36);
  }

  float aFill = fillMask * alpha;
  float aStroke = strokeMask * v_borderColor.a * alpha;
  float outA = aStroke + aFill * (1.0 - aStroke);
  if (outA < 0.003) {
    discard;
  }
  vec3 outRgb = (v_borderColor.rgb * aStroke + baseRgb * aFill * (1.0 - aStroke)) / max(outA, 1e-4);
  fragColor = vec4(outRgb * outA, outA);
}
`;

export interface AvatarAtlasSlot {
  readonly key: string;
  readonly slotIndex: number;
  readonly pixelX: number;
  readonly pixelY: number;
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
  lastUsedFrame: number;
}

export class CanvasAvatarAtlas {
  public readonly atlasSize: number;
  public readonly tilePx: number;
  public readonly padPx: number;
  public readonly cellPx: number;
  public readonly gridCols: number;
  public readonly maxSlots: number;
  public readonly maxUploadsPerFrame: number;

  private boundGl: WebGL2RenderingContext | null = null;
  private texture: WebGLTexture | null = null;
  private slotsByKey = new Map<string, AvatarAtlasSlot>();
  private keyBySlotIndex: Array<string | null> = [];
  private nextFreeSlot = 0;
  private frameCounter = 1;
  private uploadsThisFrame = 0;
  private paddedUploadBuffer: Uint8Array;

  public constructor(
    atlasSize = AVATAR_ATLAS_SIZE,
    tilePx = AVATAR_ATLAS_TILE_PX,
    padPx = AVATAR_ATLAS_PAD_PX,
    maxUploadsPerFrame = MAX_NEW_AVATAR_UPLOADS_PER_FRAME,
  ) {
    this.atlasSize = atlasSize;
    this.tilePx = tilePx;
    this.padPx = padPx;
    this.cellPx = tilePx + padPx * 2;
    this.gridCols = Math.max(1, Math.floor(atlasSize / this.cellPx));
    this.maxSlots = this.gridCols * this.gridCols;
    this.maxUploadsPerFrame = maxUploadsPerFrame;
    this.paddedUploadBuffer = new Uint8Array(this.cellPx * this.cellPx * 4);
    registerGlContextLifecycleListener({
      onLost: () => this.resetGlHandles(),
      onFrameStart: () => this.beginFrame(),
    });
  }

  public resetGlHandles(): void {
    this.boundGl = null;
    this.texture = null;
    this.slotsByKey.clear();
    this.keyBySlotIndex.length = 0;
    this.nextFreeSlot = 0;
    this.uploadsThisFrame = 0;
  }

  public beginFrame(): void {
    this.frameCounter += 1;
    this.uploadsThisFrame = 0;
    beginEntityAvatarBitmapFrame();
  }

  public getSlotCount(): number {
    return this.slotsByKey.size;
  }

  public getUploadsThisFrame(): number {
    return this.uploadsThisFrame;
  }

  public ensureTexture(gl: WebGL2RenderingContext): WebGLTexture | null {
    if (this.boundGl === gl && this.texture) {
      return this.texture;
    }
    this.resetGlHandles();
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei?.(gl.UNPACK_ALIGNMENT ?? 0x0cf5, 1);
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
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.boundGl = gl;
    this.texture = tex;
    return tex;
  }

  private packPaddedTile(srcRgba: Uint8Array): Uint8Array {
    const out = this.paddedUploadBuffer;
    const cell = this.cellPx;
    const tile = this.tilePx;
    const pad = this.padPx;
    const [wr, wg, wb] = ENTITY_AVATAR_WELL_RGB;

    // Fill 1px gutter with `#0d0d0c` so `gl.LINEAR` never samples neighboring tiles
    for (let i = 0; i < cell * cell; i++) {
      const off = i * 4;
      out[off] = wr;
      out[off + 1] = wg;
      out[off + 2] = wb;
      out[off + 3] = 255;
    }

    const expectedBytes = tile * tile * 4;
    if (srcRgba.byteLength >= expectedBytes) {
      for (let y = 0; y < tile; y++) {
        const srcRow = y * tile * 4;
        const dstRow = ((y + pad) * cell + pad) * 4;
        out.set(srcRgba.subarray(srcRow, srcRow + tile * 4), dstRow);
      }
    }
    return out;
  }

  private allocateSlotIndex(): number {
    if (this.nextFreeSlot < this.maxSlots) {
      return this.nextFreeSlot++;
    }
    // LRU eviction across occupied slots
    let lruIdx = 0;
    let lruFrame = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.keyBySlotIndex.length; i++) {
      const key = this.keyBySlotIndex[i];
      if (!key) return i;
      const entry = this.slotsByKey.get(key);
      if (!entry) return i;
      if (entry.lastUsedFrame < lruFrame) {
        lruFrame = entry.lastUsedFrame;
        lruIdx = i;
      }
    }
    const evictedKey = this.keyBySlotIndex[lruIdx];
    if (evictedKey) {
      this.slotsByKey.delete(evictedKey);
      this.keyBySlotIndex[lruIdx] = null;
    }
    return lruIdx;
  }

  /**
   * Resolves an atlas UV slot for `(projectId, entityName)`. Returns `null` while the avatar is
   * decoding asynchronously or waiting on the per-frame upload budget (caller renders placeholder).
   */
  public getOrUploadSlot(
    gl: WebGL2RenderingContext,
    projectId: string | null | undefined,
    entityName: string,
  ): AvatarAtlasSlot | null {
    const tex = this.ensureTexture(gl);
    if (!tex) return null;

    const bitmap = getOrRequestEntityAvatarBitmap(projectId, entityName, this.tilePx);
    if (!bitmap) return null;

    const hit = this.slotsByKey.get(bitmap.key);
    if (hit) {
      hit.lastUsedFrame = this.frameCounter;
      return hit;
    }

    if (bitmap.status !== "ready" || !bitmap.rgbaPixels) {
      return null;
    }

    if (this.uploadsThisFrame >= this.maxUploadsPerFrame) {
      return null;
    }

    const slotIndex = this.allocateSlotIndex();
    const col = slotIndex % this.gridCols;
    const row = Math.floor(slotIndex / this.gridCols);
    const cellX = col * this.cellPx;
    const cellY = row * this.cellPx;
    const innerX = cellX + this.padPx;
    const innerY = cellY + this.padPx;

    const packed = this.packPaddedTile(bitmap.rgbaPixels);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texSubImage2D?.(
      gl.TEXTURE_2D,
      0,
      cellX,
      cellY,
      this.cellPx,
      this.cellPx,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      packed,
    );
    gl.bindTexture(gl.TEXTURE_2D, null);

    const inv = 1 / this.atlasSize;
    const slot: AvatarAtlasSlot = {
      key: bitmap.key,
      slotIndex,
      pixelX: innerX,
      pixelY: innerY,
      u0: innerX * inv,
      v0: innerY * inv,
      u1: (innerX + this.tilePx) * inv,
      v1: (innerY + this.tilePx) * inv,
      lastUsedFrame: this.frameCounter,
    };
    this.slotsByKey.set(bitmap.key, slot);
    this.keyBySlotIndex[slotIndex] = bitmap.key;
    this.uploadsThisFrame += 1;
    return slot;
  }
}

export const sharedCanvasAvatarAtlas = new CanvasAvatarAtlas();

const AVATAR_FLOATS_PER_INSTANCE = 16;

interface AvatarProgramHandles {
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  instanceBuffer: WebGLBuffer;
  u_viewport: WebGLUniformLocation | null;
  u_dpr: WebGLUniformLocation | null;
  u_pan: WebGLUniformLocation | null;
  u_zoom: WebGLUniformLocation | null;
  u_atlasTex: WebGLUniformLocation | null;
}

export interface AvatarSpriteInput {
  wx: number;
  wy: number;
  size: number;
  radius?: number;
  borderColor?: string;
  borderWidth?: number;
  alpha?: number;
  projectId?: string | null;
  entityName: string;
}

export class CanvasGlAvatarPass {
  private boundGl: WebGL2RenderingContext | null = null;
  private handles: AvatarProgramHandles | null = null;
  private capacity = 256;
  private allocatedGpuCapacity = 0;
  private instanceData = new Float32Array(256 * AVATAR_FLOATS_PER_INSTANCE);
  private instanceCount = 0;

  public constructor() {
    registerGlContextLifecycleListener({
      onLost: () => {
        this.resetGlHandles();
        this.clearQueue();
      },
    });
  }

  public resetGlHandles(): void {
    this.boundGl = null;
    this.handles = null;
    this.allocatedGpuCapacity = 0;
  }

  public clearQueue(): void {
    this.instanceCount = 0;
  }

  public getQueuedCount(): number {
    return this.instanceCount;
  }

  private ensureInitialized(gl: WebGL2RenderingContext): boolean {
    if (this.boundGl === gl && this.handles) return true;
    this.resetGlHandles();

    const compile = (type: number, src: string): WebGLShader | null => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };
    const vs = compile(gl.VERTEX_SHADER, AVATAR_VERTEX_SHADER);
    const fs = compile(gl.FRAGMENT_SHADER, AVATAR_FRAGMENT_SHADER);
    if (!vs || !fs) return false;
    const prog = gl.createProgram();
    if (!prog) return false;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return false;
    }

    const vao = gl.createVertexArray();
    const quadVbo = gl.createBuffer();
    const instVbo = gl.createBuffer();
    if (!vao || !quadVbo || !instVbo) return false;

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.vertexAttribDivisor(0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, instVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.instanceData.byteLength, gl.DYNAMIC_DRAW);
    this.allocatedGpuCapacity = this.capacity;
    const stride = AVATAR_FLOATS_PER_INSTANCE * 4;
    for (let i = 0; i < 4; i++) {
      const loc = 1 + i;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, stride, i * 16);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);

    this.boundGl = gl;
    this.handles = {
      program: prog,
      vao,
      instanceBuffer: instVbo,
      u_viewport: gl.getUniformLocation(prog, "u_viewport"),
      u_dpr: gl.getUniformLocation(prog, "u_dpr"),
      u_pan: gl.getUniformLocation(prog, "u_pan"),
      u_zoom: gl.getUniformLocation(prog, "u_zoom"),
      u_atlasTex: gl.getUniformLocation(prog, "u_atlasTex"),
    };
    return true;
  }

  private ensureCapacity(requiredInstances: number): void {
    if (requiredInstances <= this.capacity) return;
    const nextCap = nextPowerOfTwoCapacity(this.capacity, requiredInstances);
    const nextBuf = new Float32Array(nextCap * AVATAR_FLOATS_PER_INSTANCE);
    nextBuf.set(this.instanceData.subarray(0, this.instanceCount * AVATAR_FLOATS_PER_INSTANCE));
    this.capacity = nextCap;
    this.instanceData = nextBuf;
  }

  public enqueueAvatar(gl: WebGL2RenderingContext, input: AvatarSpriteInput): void {
    const alpha = input.alpha ?? 1;
    if (alpha <= 0.004 || input.size <= 0.5) return;

    const slot = sharedCanvasAvatarAtlas.getOrUploadSlot(gl, input.projectId, input.entityName);
    const borderWidth = input.borderWidth ?? 0;
    const borderRgba =
      input.borderColor && borderWidth > 0
        ? parseCssColorToRgba01(input.borderColor, 1)
        : ([0, 0, 0, 0] as const);

    const idx = this.instanceCount;
    this.ensureCapacity(idx + 1);
    const off = idx * AVATAR_FLOATS_PER_INSTANCE;
    const buf = this.instanceData;

    buf[off + 0] = input.wx;
    buf[off + 1] = input.wy;
    buf[off + 2] = input.size;
    buf[off + 3] = input.size;

    buf[off + 4] = slot ? slot.u0 : 0;
    buf[off + 5] = slot ? slot.v0 : 0;
    buf[off + 6] = slot ? slot.u1 : 0;
    buf[off + 7] = slot ? slot.v1 : 0;

    buf[off + 8] = input.radius ?? Math.min(4, Math.max(2.5, input.size * 0.27));
    buf[off + 9] = borderWidth;
    buf[off + 10] = alpha;
    buf[off + 11] = slot ? 1.0 : 0.0;

    buf[off + 12] = borderRgba[0];
    buf[off + 13] = borderRgba[1];
    buf[off + 14] = borderRgba[2];
    buf[off + 15] = borderRgba[3];

    this.instanceCount = idx + 1;
  }

  public flush(
    gl: WebGL2RenderingContext,
    params: {
      pixelWidth?: number;
      pixelHeight?: number;
      viewportW?: number;
      viewportH?: number;
      dpr: number;
      panX: number;
      panY: number;
      zoom: number;
    },
  ): number {
    if (this.instanceCount === 0) return 0;
    if (!this.ensureInitialized(gl) || !this.handles) {
      this.clearQueue();
      return 0;
    }
    const tex = sharedCanvasAvatarAtlas.ensureTexture(gl);
    if (!tex) {
      this.clearQueue();
      return 0;
    }

    const count = this.instanceCount;
    const physW =
      params.pixelWidth !== undefined
        ? Math.max(1, Math.round(params.pixelWidth))
        : Math.max(1, Math.round((params.viewportW ?? 1) * params.dpr));
    const physH =
      params.pixelHeight !== undefined
        ? Math.max(1, Math.round(params.pixelHeight))
        : Math.max(1, Math.round((params.viewportH ?? 1) * params.dpr));

    gl.bindFramebuffer(gl.FRAMEBUFFER, sharedSdfStudioRenderer.getTargetFramebuffer());
    gl.viewport(0, 0, physW, physH);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.handles.program);
    gl.uniform2f(this.handles.u_viewport, physW, physH);
    gl.uniform1f(this.handles.u_dpr, params.dpr);
    gl.uniform2f(this.handles.u_pan, params.panX, params.panY);
    gl.uniform1f(this.handles.u_zoom, params.zoom);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(this.handles.u_atlasTex, 0);

    gl.bindVertexArray(this.handles.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.handles.instanceBuffer);
    const sub = this.instanceData.subarray(0, count * AVATAR_FLOATS_PER_INSTANCE);
    if (this.capacity > this.allocatedGpuCapacity || typeof gl.bufferSubData !== "function") {
      gl.bufferData(gl.ARRAY_BUFFER, this.instanceData.byteLength, gl.DYNAMIC_DRAW);
      this.allocatedGpuCapacity = this.capacity;
    }
    if (typeof gl.bufferSubData === "function") {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, sub);
    } else {
      gl.bufferData(gl.ARRAY_BUFFER, sub, gl.DYNAMIC_DRAW);
    }
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
    gl.bindVertexArray(null);

    this.clearQueue();
    return 1;
  }
}

export const sharedCanvasAvatarPass = new CanvasGlAvatarPass();
