// Single WebGL2 screen context (`#bitemporal-graph-canvas`), Canvas 2D overlay (`#ks-canvas-overlay`),
// `webglcontextlost` fallback to `canvas2d`, 2D backdrop shader, and §5.7 pass scheduler (T2.1).
import { sharedSdfStudioRenderer } from "../../../sdfStudioRenderer.ts";
import { wakeCanvasFrameLoop } from "../idleThrottle.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";

export const CANVAS_RENDERER_STORAGE_KEY = "keystave_canvas_renderer_v1";
export type CanvasRendererMode = "gl" | "canvas2d";

export const DEFAULT_CANVAS_RENDERER_MODE: CanvasRendererMode = "gl";

export const CANVAS_PASS_ORDER_3D = [
  "territory_field",
  "backdrop",
  "ao_splat",
  "slabs",
  "territory_captions",
  "what_if_rings",
  "edges",
  "particles",
  "caption_order",
  "sculptures",
  "node_captions",
] as const;

export const CANVAS_PASS_ORDER_2D = [
  "backdrop2d",
  "territories2d",
  "edges",
  "particles",
  "cards2d",
] as const;

export type CanvasPass3DName = (typeof CANVAS_PASS_ORDER_3D)[number];
export type CanvasPass2DName = (typeof CANVAS_PASS_ORDER_2D)[number];
export type CanvasPassName = CanvasPass3DName | CanvasPass2DName;

let fallbackMemoryRendererMode: CanvasRendererMode | null = null;
const contextLostListeners = new Set<() => void>();
const contextRestoredListeners = new Set<(gl: WebGL2RenderingContext) => void>();
const frameStartListeners = new Set<() => void>();

export function registerGlContextLifecycleListener(handlers: {
  onLost?: () => void;
  onRestored?: (gl: WebGL2RenderingContext) => void;
  onFrameStart?: () => void;
}): () => void {
  if (handlers.onLost) contextLostListeners.add(handlers.onLost);
  if (handlers.onRestored) contextRestoredListeners.add(handlers.onRestored);
  if (handlers.onFrameStart) frameStartListeners.add(handlers.onFrameStart);
  return () => {
    if (handlers.onLost) contextLostListeners.delete(handlers.onLost);
    if (handlers.onRestored) contextRestoredListeners.delete(handlers.onRestored);
    if (handlers.onFrameStart) frameStartListeners.delete(handlers.onFrameStart);
  };
}

export function getCanvasRendererMode(): CanvasRendererMode {
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(CANVAS_RENDERER_STORAGE_KEY);
      if (raw === "gl" || raw === "canvas2d") {
        return raw;
      }
    }
  } catch {
    // Ignore restricted localStorage access in headless environments
  }
  return fallbackMemoryRendererMode ?? DEFAULT_CANVAS_RENDERER_MODE;
}

export function setCanvasRendererMode(mode: CanvasRendererMode): void {
  fallbackMemoryRendererMode = mode;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(CANVAS_RENDERER_STORAGE_KEY, mode);
    }
  } catch {
    // Ignore restricted localStorage access in headless environments
  }
  if (activeCanvasGlRuntime) {
    activeCanvasGlRuntime.setRequestedMode(mode);
  }
}

/**
 * Runs the registered callbacks for `mode` in the exact §5.7 pass order and returns the list
 * of pass names that executed.
 */
export function runScheduledCanvasPasses(
  mode: "2d" | "3d",
  handlers: Partial<Record<CanvasPassName, () => void>>,
): CanvasPassName[] {
  const order: readonly CanvasPassName[] =
    mode === "3d" ? CANVAS_PASS_ORDER_3D : CANVAS_PASS_ORDER_2D;
  const executed: CanvasPassName[] = [];
  for (let i = 0; i < order.length; i++) {
    const passName = order[i]!;
    const fn = handlers[passName];
    if (fn) {
      fn();
      executed.push(passName);
    }
  }
  return executed;
}

const BACKDROP_2D_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_quad;
out vec2 v_ndc;
void main() {
  v_ndc = a_quad;
  gl_Position = vec4(a_quad, 0.0, 1.0);
}
`;

const BACKDROP_2D_FS = `#version 300 es
precision highp float;

in vec2 v_ndc;

uniform vec2 u_logicalSize;
uniform float u_dpr;
uniform vec2 u_pan;
uniform float u_zoom;
uniform float u_spacing;
uniform float u_dotSize;
uniform int u_pattern; // 0 = none, 1 = dots, 2 = lines
uniform vec3 u_groundColor;
uniform vec3 u_gridColor;

out vec4 fragColor;

void main() {
  vec3 col = u_groundColor;
  if (u_pattern != 0) {
    vec2 logicalPos = vec2(
      gl_FragCoord.x / max(u_dpr, 1.0),
      u_logicalSize.y - (gl_FragCoord.y / max(u_dpr, 1.0))
    );
    float safeZoom = max(0.05, u_zoom);
    float safeSpacing = max(4.0, u_spacing);
    vec2 worldPos = (logicalPos - u_pan) / safeZoom;

    // Continuous dual-octave adaptive LOD grid (smooth zoom transitions, zero aliasing or snap pops)
    float rawOct = max(0.0, log2(max(1.0, 18.0 / max(0.5, safeSpacing * safeZoom))));
    float octFloor = floor(rawOct * 0.5) * 2.0; // powers of 4 so major grid stays world-locked
    float minorStepWorld = safeSpacing * exp2(octFloor);
    float majorStepWorld = minorStepWorld * 4.0;
    float minorPx = minorStepWorld * safeZoom;
    float majorPx = majorStepWorld * safeZoom;
    float aa = 0.68 / max(1.0, u_dpr);

    vec2 minorCellPx = (fract(worldPos / minorStepWorld + 0.5) - 0.5) * minorPx;
    vec2 majorCellPx = (fract(worldPos / majorStepWorld + 0.5) - 0.5) * majorPx;

    float minorFade = smoothstep(7.5, 18.0, minorPx);
    float majorFade = smoothstep(10.0, 26.0, majorPx);
    float gridMask = 0.0;

    if (u_pattern == 1) {
      float minorR = max(0.55, u_dotSize * 0.58);
      float majorR = max(0.80, u_dotSize * 0.82);
      float dMinor = length(minorCellPx);
      float dMajor = length(majorCellPx);
      float mMinor = (1.0 - smoothstep(minorR - aa, minorR + aa, dMinor)) * minorFade * 0.78;
      float mMajor = (1.0 - smoothstep(majorR - aa, majorR + aa, dMajor)) * majorFade * 1.15;
      gridMask = clamp(max(mMinor, mMajor), 0.0, 1.0);
    } else {
      float halfMinor = max(0.35, u_dotSize * 0.5);
      float halfMajor = max(0.45, u_dotSize * 0.65);
      float dMinor = min(abs(minorCellPx.x), abs(minorCellPx.y));
      float dMajor = min(abs(majorCellPx.x), abs(majorCellPx.y));
      float mMinor = (1.0 - smoothstep(halfMinor - aa, halfMinor + aa, dMinor)) * minorFade * 0.52;
      float mMajor = (1.0 - smoothstep(halfMajor - aa, halfMajor + aa, dMajor)) * majorFade * 0.92;
      gridMask = clamp(max(mMinor, mMajor), 0.0, 1.0);
    }

    // Subtle radial focus falloff on the grid so outer canvas margins breathe cleanly
    float radialAtten = 1.0 - dot(v_ndc, v_ndc) * 0.14;
    col = mix(u_groundColor, u_gridColor, gridMask * clamp(radialAtten, 0.65, 1.0));
  }

  // Ultra-subtle editorial studio vignette + 8-bit band-free dither
  float vig = 1.0 - dot(v_ndc, v_ndc) * 0.055;
  col *= clamp(vig, 0.88, 1.0);
  float dither = (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  fragColor = vec4(clamp(col + dither, 0.0, 1.0), 1.0);
}
`;

interface Backdrop2DGlProgram {
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  u_logicalSize: WebGLUniformLocation | null;
  u_dpr: WebGLUniformLocation | null;
  u_pan: WebGLUniformLocation | null;
  u_zoom: WebGLUniformLocation | null;
  u_spacing: WebGLUniformLocation | null;
  u_dotSize: WebGLUniformLocation | null;
  u_pattern: WebGLUniformLocation | null;
  u_groundColor: WebGLUniformLocation | null;
  u_gridColor: WebGLUniformLocation | null;
}

// Edge and sculpture batches repeatedly read a small theme palette. Bound the
// cache even during theme cross-fades, and keep the public parser value-based.
const batchColors = new Map<string, [number, number, number]>();
export function batchColorRgb01(color: string): [number, number, number] {
  const cached = batchColors.get(color);
  if (cached) return cached;
  const rgb = parseCssColorToRgb01(color);
  if (batchColors.size >= 1024) batchColors.clear();
  batchColors.set(color, rgb);
  return rgb;
}

export function parseCssColorToRgb01(color: string): [number, number, number] {
  const [r, g, b] = parseCssColorToRgba01(color, 1);
  return [r, g, b];
}

export function parseCssColorToRgba01(
  color: string,
  alphaMultiplier = 1,
): [number, number, number, number] {
  const trimmed = color.trim();
  if (!trimmed || trimmed === "transparent") {
    return [0, 0, 0, 0];
  }
  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      return [
        parseInt(hex[0]! + hex[0]!, 16) / 255,
        parseInt(hex[1]! + hex[1]!, 16) / 255,
        parseInt(hex[2]! + hex[2]!, 16) / 255,
        Math.max(0, Math.min(1, alphaMultiplier)),
      ];
    }
    if (hex.length >= 6) {
      const aHex = hex.length >= 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return [
        parseInt(hex.slice(0, 2), 16) / 255,
        parseInt(hex.slice(2, 4), 16) / 255,
        parseInt(hex.slice(4, 6), 16) / 255,
        Math.max(0, Math.min(1, aHex * alphaMultiplier)),
      ];
    }
  }
  const rgbaMatch = trimmed.match(
    /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i,
  );
  if (rgbaMatch) {
    const intrinsicA = rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1;
    return [
      Math.max(0, Math.min(255, Number(rgbaMatch[1]))) / 255,
      Math.max(0, Math.min(255, Number(rgbaMatch[2]))) / 255,
      Math.max(0, Math.min(255, Number(rgbaMatch[3]))) / 255,
      Math.max(0, Math.min(1, intrinsicA * alphaMultiplier)),
    ];
  }
  return [0.05, 0.05, 0.05, Math.max(0, Math.min(1, alphaMultiplier))];
}

export class CanvasGlRuntime {
  public readonly mainCanvas: HTMLCanvasElement;
  public readonly overlayCanvas: HTMLCanvasElement | null;
  public readonly overlayCtx: CanvasRenderingContext2D | null;
  private gl: WebGL2RenderingContext | null = null;
  private requestedMode: CanvasRendererMode;
  private contextLost = false;
  private restorePending = false;
  private retryAfterMs = 0;
  private backdrop2dProgram: Backdrop2DGlProgram | null = null;

  public constructor(
    mainCanvas: HTMLCanvasElement,
    overlayCanvas: HTMLCanvasElement | null = null,
    initialMode: CanvasRendererMode = getCanvasRendererMode(),
  ) {
    this.mainCanvas = mainCanvas;
    this.overlayCanvas = overlayCanvas;
    this.requestedMode = initialMode;

    // Acquire 2D context on `#ks-canvas-overlay` when present so `#bitemporal-graph-canvas` stays free for WebGL2.
    this.overlayCtx = overlayCanvas
      ? overlayCanvas.getContext("2d")
      : mainCanvas.getContext("2d");

    if (typeof mainCanvas.addEventListener === "function") {
      mainCanvas.addEventListener("webglcontextlost", (event) => {
        if (typeof event.preventDefault === "function") {
          event.preventDefault();
        }
        this.handleContextLost();
      });
      mainCanvas.addEventListener("webglcontextrestored", () => {
        this.handleContextRestored();
      });
    }

    if (this.requestedMode === "gl") {
      this.ensureGlReady();
    }
  }

  public setRequestedMode(mode: CanvasRendererMode): void {
    if (this.requestedMode === mode && (mode === "canvas2d" || this.isGlActive())) return;
    this.requestedMode = mode;
    if (mode === "gl") {
      this.retryAfterMs = 0;
      this.ensureGlReady();
    } else {
      sharedSdfStudioRenderer.attachScreenGlContext(null);
      if (this.gl) {
        this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
        this.gl.clearColor(0, 0, 0, 0);
        this.gl.clear(this.gl.COLOR_BUFFER_BIT);
      }
    }
  }

  public getRequestedMode(): CanvasRendererMode {
    return this.requestedMode;
  }

  public isContextLost(): boolean {
    return this.contextLost;
  }

  public getEffectiveMode(): CanvasRendererMode {
    // A browser context can exist even when the SDF programs or buffers failed to initialize.
    return this.requestedMode === "gl" && !this.contextLost && this.gl &&
      sharedSdfStudioRenderer.isDirectScreenMode() && sharedSdfStudioRenderer.getActiveGlContext() === this.gl
      ? "gl" : "canvas2d";
  }

  public isGlActive(): boolean {
    return this.getEffectiveMode() === "gl";
  }

  public getGlContext(): WebGL2RenderingContext | null {
    return this.isGlActive() ? this.gl : null;
  }

  public handleContextLost(): void {
    this.contextLost = true;
    this.gl = null;
    this.restorePending = false;
    this.backdrop2dProgram = null;
    sharedSdfStudioRenderer.attachScreenGlContext(null);
    for (const listener of contextLostListeners) {
      listener();
    }
    wakeCanvasFrameLoop();
  }

  public handleContextRestored(): void {
    this.contextLost = false;
    this.restorePending = true;
    this.retryAfterMs = 0;
    this.backdrop2dProgram = null;
    if (this.requestedMode === "gl") this.ensureGlReady();
    wakeCanvasFrameLoop();
  }

  private ensureGlReady(): boolean {
    if (this.contextLost) return false;
    // Can only acquire WebGL2 on `mainCanvas` when `overlayCanvas` owns the 2D overlay context
    if (!this.overlayCanvas && this.overlayCtx) {
      return false;
    }
    if (!this.gl) {
      try {
        this.gl = this.mainCanvas.getContext("webgl2", {
          alpha: true,
          antialias: true,
          premultipliedAlpha: true,
          powerPreference: "high-performance",
        }) as WebGL2RenderingContext | null;
      } catch {
        this.gl = null;
      }
    }
    if (!this.gl || !sharedSdfStudioRenderer.attachScreenGlContext(this.gl)) return false;
    if (this.restorePending) {
      this.restorePending = false;
      for (const listener of contextRestoredListeners) {
        listener(this.gl);
      }
    }
    return true;
  }

  public syncCanvasDimensions(pixelWidth: number, pixelHeight: number, dpr = 1): void {
    for (const fn of frameStartListeners) {
      fn();
    }
    const w = Math.max(1, Math.round(pixelWidth));
    const h = Math.max(1, Math.round(pixelHeight));
    const safeDpr = dpr > 0 ? dpr : 1;
    const cssW = `${w / safeDpr}px`;
    const cssH = `${h / safeDpr}px`;
    if (this.mainCanvas.width !== w || this.mainCanvas.height !== h) {
      this.mainCanvas.width = w;
      this.mainCanvas.height = h;
    }
    if (this.mainCanvas.style) {
      if (this.mainCanvas.style.width !== cssW) this.mainCanvas.style.width = cssW;
      if (this.mainCanvas.style.height !== cssH) this.mainCanvas.style.height = cssH;
    }
    if (this.overlayCanvas) {
      if (this.overlayCanvas.width !== w || this.overlayCanvas.height !== h) {
        this.overlayCanvas.width = w;
        this.overlayCanvas.height = h;
      }
      if (this.overlayCanvas.style) {
        if (this.overlayCanvas.style.width !== cssW) this.overlayCanvas.style.width = cssW;
        if (this.overlayCanvas.style.height !== cssH) this.overlayCanvas.style.height = cssH;
      }
    }
    const mode = getCanvasRendererMode();
    if (mode !== this.requestedMode) {
      this.setRequestedMode(mode);
    } else if (mode === "gl" && !this.contextLost && !this.isGlActive() && performance.now() >= this.retryAfterMs) {
      // Retry on the first fallback frame, then limit repeated failures to once per second.
      if (!this.ensureGlReady()) this.retryAfterMs = performance.now() + 1000;
    }
  }

  private ensureBackdrop2DProgram(gl: WebGL2RenderingContext): Backdrop2DGlProgram | null {
    if (this.backdrop2dProgram) return this.backdrop2dProgram;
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
    const vs = compile(gl.VERTEX_SHADER, BACKDROP_2D_VS);
    const fs = compile(gl.FRAGMENT_SHADER, BACKDROP_2D_FS);
    if (!vs || !fs) return null;
    const program = gl.createProgram();
    if (!program) return null;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) return null;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.backdrop2dProgram = {
      program,
      vao,
      u_logicalSize: gl.getUniformLocation(program, "u_logicalSize"),
      u_dpr: gl.getUniformLocation(program, "u_dpr"),
      u_pan: gl.getUniformLocation(program, "u_pan"),
      u_zoom: gl.getUniformLocation(program, "u_zoom"),
      u_spacing: gl.getUniformLocation(program, "u_spacing"),
      u_dotSize: gl.getUniformLocation(program, "u_dotSize"),
      u_pattern: gl.getUniformLocation(program, "u_pattern"),
      u_groundColor: gl.getUniformLocation(program, "u_groundColor"),
      u_gridColor: gl.getUniformLocation(program, "u_gridColor"),
    };
    return this.backdrop2dProgram;
  }

  public renderBackdrop2DPass(
    logicalW: number,
    logicalH: number,
    dpr: number,
    panX: number,
    panY: number,
    zoom: number,
    frame: FrameTheme,
  ): boolean {
    const gl = this.getGlContext();
    if (!gl) return false;
    const prog = this.ensureBackdrop2DProgram(gl);
    const groundRgb = parseCssColorToRgb01(frame.blend("canvas.ground"));
    const gridRgb = parseCssColorToRgb01(frame.blend("canvas.grid"));
    const pixelW = Math.max(1, Math.round(logicalW * dpr));
    const pixelH = Math.max(1, Math.round(logicalH * dpr));

    gl.bindFramebuffer(gl.FRAMEBUFFER, sharedSdfStudioRenderer.getTargetFramebuffer());
    gl.viewport(0, 0, pixelW, pixelH);
    const { pattern, spacing, size } = frame.backdrop2d;
    if (!prog) {
      gl.clearColor(groundRgb[0], groundRgb[1], groundRgb[2], 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return true;
    }

    const patternCode = pattern === "none" ? 0 : pattern === "lines" ? 2 : 1;
    gl.disable(gl.BLEND);
    gl.useProgram(prog.program);
    gl.uniform2f(prog.u_logicalSize, logicalW, logicalH);
    gl.uniform1f(prog.u_dpr, dpr);
    gl.uniform2f(prog.u_pan, panX, panY);
    gl.uniform1f(prog.u_zoom, zoom);
    gl.uniform1f(prog.u_spacing, spacing);
    gl.uniform1f(prog.u_dotSize, size);
    gl.uniform1i(prog.u_pattern, patternCode);
    gl.uniform3f(prog.u_groundColor, groundRgb[0], groundRgb[1], groundRgb[2]);
    gl.uniform3f(prog.u_gridColor, gridRgb[0], gridRgb[1], gridRgb[2]);
    gl.bindVertexArray(prog.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
    return true;
  }
}

let activeCanvasGlRuntime: CanvasGlRuntime | null = null;

export function initCanvasGlRuntime(
  mainCanvas: HTMLCanvasElement,
  overlayCanvas: HTMLCanvasElement | null = null,
): CanvasGlRuntime {
  activeCanvasGlRuntime = new CanvasGlRuntime(mainCanvas, overlayCanvas);
  return activeCanvasGlRuntime;
}

export function getActiveCanvasGlRuntime(): CanvasGlRuntime | null {
  return activeCanvasGlRuntime;
}
