// Single WebGL2 screen context (`#bitemporal-graph-canvas`), Canvas 2D overlay (`#ks-canvas-overlay`),
// `webglcontextlost` fallback to `canvas2d`, 2D backdrop shader, and §5.7 pass scheduler (T2.1).
import { sharedSdfStudioRenderer } from "../../../sdfStudioRenderer.ts";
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
  "under_node_overlays",
  "sculptures",
  "node_captions",
  "overlay",
] as const;

export const CANVAS_PASS_ORDER_2D = [
  "backdrop2d",
  "territories2d",
  "under_node_overlays",
  "edges",
  "particles",
  "cards2d",
  "overlay",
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
void main() {
  gl_Position = vec4(a_quad, 0.0, 1.0);
}
`;

const BACKDROP_2D_FS = `#version 300 es
precision highp float;

uniform vec2 u_logicalSize;
uniform float u_dpr;
uniform vec2 u_offset;
uniform float u_step;
uniform float u_dotSize;
uniform int u_pattern; // 0 = none, 1 = dots, 2 = lines
uniform vec3 u_groundColor;
uniform vec3 u_gridColor;

out vec4 fragColor;

void main() {
  if (u_pattern == 0) {
    fragColor = vec4(u_groundColor, 1.0);
    return;
  }
  vec2 logicalPos = vec2(
    gl_FragCoord.x / u_dpr,
    u_logicalSize.y - (gl_FragCoord.y / u_dpr)
  );
  vec2 cell = mod(logicalPos - u_offset + u_step * 1024.0, u_step);
  bool hit = false;
  if (u_pattern == 1) {
    hit = cell.x < u_dotSize && cell.y < u_dotSize;
  } else {
    hit = cell.x < u_dotSize || cell.y < u_dotSize;
  }
  vec3 col = hit ? u_gridColor : u_groundColor;
  fragColor = vec4(col, 1.0);
}
`;

interface Backdrop2DGlProgram {
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  u_logicalSize: WebGLUniformLocation | null;
  u_dpr: WebGLUniformLocation | null;
  u_offset: WebGLUniformLocation | null;
  u_step: WebGLUniformLocation | null;
  u_dotSize: WebGLUniformLocation | null;
  u_pattern: WebGLUniformLocation | null;
  u_groundColor: WebGLUniformLocation | null;
  u_gridColor: WebGLUniformLocation | null;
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
  private glInitAttempted = false;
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
    if (this.requestedMode === mode) return;
    this.requestedMode = mode;
    if (mode === "gl") {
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
    if (this.requestedMode !== "gl" || this.contextLost) {
      return "canvas2d";
    }
    if (!this.gl && !this.ensureGlReady()) {
      return "canvas2d";
    }
    return this.gl ? "gl" : "canvas2d";
  }

  public isGlActive(): boolean {
    return this.getEffectiveMode() === "gl";
  }

  public getGlContext(): WebGL2RenderingContext | null {
    return this.isGlActive() ? this.gl : null;
  }

  public handleContextLost(): void {
    this.contextLost = true;
    this.backdrop2dProgram = null;
    sharedSdfStudioRenderer.attachScreenGlContext(null);
    for (const listener of contextLostListeners) {
      listener();
    }
  }

  public handleContextRestored(): void {
    this.contextLost = false;
    this.glInitAttempted = false;
    this.backdrop2dProgram = null;
    if (this.requestedMode === "gl" && this.ensureGlReady() && this.gl) {
      for (const listener of contextRestoredListeners) {
        listener(this.gl);
      }
    }
  }

  private ensureGlReady(): boolean {
    if (this.contextLost) return false;
    // Can only acquire WebGL2 on `mainCanvas` when `overlayCanvas` owns the 2D overlay context
    if (!this.overlayCanvas && this.overlayCtx) {
      return false;
    }
    if (!this.gl && !this.glInitAttempted) {
      this.glInitAttempted = true;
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
    if (!this.gl) return false;
    if (!sharedSdfStudioRenderer.isDirectScreenMode()) {
      if (!sharedSdfStudioRenderer.attachScreenGlContext(this.gl)) {
        return false;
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
    } else if (mode === "gl" && !this.contextLost) {
      this.ensureGlReady();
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
      u_offset: gl.getUniformLocation(program, "u_offset"),
      u_step: gl.getUniformLocation(program, "u_step"),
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
    if (!prog || pattern === "none") {
      gl.clearColor(groundRgb[0], groundRgb[1], groundRgb[2], 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return true;
    }

    const worldStep = spacing * (zoom < 0.35 ? 4 : zoom < 0.7 ? 2 : 1);
    const step = Math.max(4, worldStep * zoom);
    const ox = ((panX % step) + step) % step;
    const oy = ((panY % step) + step) % step;

    gl.disable(gl.BLEND);
    gl.useProgram(prog.program);
    gl.uniform2f(prog.u_logicalSize, logicalW, logicalH);
    gl.uniform1f(prog.u_dpr, dpr);
    gl.uniform2f(prog.u_offset, ox, oy);
    gl.uniform1f(prog.u_step, step);
    gl.uniform1f(prog.u_dotSize, size);
    gl.uniform1i(prog.u_pattern, pattern === "lines" ? 2 : 1);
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
