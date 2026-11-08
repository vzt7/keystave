// Offscreen Canvas 2D -> WebGL2 texture pass for plugin `under-nodes` canvas overlays (T2.6).
//
// When no active plugin registers a `canvas.overlay` with `layer: "under-nodes"`, this pass is a
// complete no-op (zero offscreen clears, zero texture uploads, zero GL draw calls). When a plugin
// registers an `under-nodes` overlay and the WebGL2 renderer is active, the overlay is drawn into
// an offscreen 2D canvas using the unchanged `CanvasOverlayDrawParams` contract, uploaded to a
// premultiplied RGBA texture, and composited into the bound WebGL2 framebuffer at the
// `under_node_overlays` layer. `over-nodes` overlays continue drawing directly onto `#ks-canvas-overlay`.

import { sharedSdfStudioRenderer } from "../../../sdfStudioRenderer.ts";
import { wb } from "../../core/state.ts";
import type { RuntimeSnapshot } from "../../core/types.ts";
import { getActiveCanvasGlRuntime, registerGlContextLifecycleListener } from "./glContext.ts";

const OVERLAY_VERT_GLSL = `#version 300 es
precision highp float;

out vec2 v_uv;

void main() {
  // Fullscreen triangle strip: (-1,-1), (1,-1), (-1,1), (1,1)
  vec2 pos = vec2(
    (gl_VertexID & 1) == 0 ? -1.0 : 1.0,
    (gl_VertexID & 2) == 0 ? -1.0 : 1.0
  );
  // Flip V so Canvas 2D top-left (0,0) maps to WebGL top-left (-1,+1)
  v_uv = vec2(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5);
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

const OVERLAY_FRAG_GLSL = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_tex;
out vec4 fragColor;

void main() {
  fragColor = texture(u_tex, v_uv);
}
`;

export interface UnderNodeOverlayPassParams {
  snap: RuntimeSnapshot;
  fallbackCtx: CanvasRenderingContext2D;
  mode: "2d" | "3d";
  animTick: number;
  viewportW: number;
  viewportH: number;
  nodePositions: ReadonlyMap<string, { wx: number; wy: number; wz: number }>;
  projectPoint: (wx: number, wy: number, wz?: number) => { x: number; y: number };
}

export interface OffscreenOverlaySurface {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  resize: (width: number, height: number) => void;
}

export type OffscreenOverlaySurfaceFactory = (
  width: number,
  height: number,
) => OffscreenOverlaySurface | null;

function defaultCreateOffscreenOverlaySurface(
  width: number,
  height: number,
): OffscreenOverlaySurface | null {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (typeof OffscreenCanvas !== "undefined") {
    try {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext("2d") as unknown as CanvasRenderingContext2D | null;
      if (ctx) {
        return {
          canvas,
          ctx,
          resize(nextW: number, nextH: number) {
            if (canvas.width !== nextW || canvas.height !== nextH) {
              canvas.width = nextW;
              canvas.height = nextH;
            }
          },
        };
      }
    } catch {
      // Fall through to HTMLCanvasElement
    }
  }
  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        return {
          canvas,
          ctx,
          resize(nextW: number, nextH: number) {
            if (canvas.width !== nextW || canvas.height !== nextH) {
              canvas.width = nextW;
              canvas.height = nextH;
            }
          },
        };
      }
    } catch {
      // Unavailable in headless mock environments
    }
  }
  return null;
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export class CanvasGlOverlayTexturePass {
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private texture: WebGLTexture | null = null;
  private uTexLoc: WebGLUniformLocation | null = null;
  private surface: OffscreenOverlaySurface | null = null;
  private surfaceFactory: OffscreenOverlaySurfaceFactory = defaultCreateOffscreenOverlaySurface;
  private uploadCount = 0;
  private drawCount = 0;
  private lastPixelWidth = 0;
  private lastPixelHeight = 0;

  constructor() {
    registerGlContextLifecycleListener({
      onLost: () => this.resetGlHandles(),
    });
  }

  setSurfaceFactoryForTest(factory: OffscreenOverlaySurfaceFactory | null): void {
    this.surfaceFactory = factory ?? defaultCreateOffscreenOverlaySurface;
    this.surface = null;
  }

  resetDiagnostics(): void {
    this.uploadCount = 0;
    this.drawCount = 0;
    this.lastPixelWidth = 0;
    this.lastPixelHeight = 0;
  }

  getDiagnostics(): {
    uploadCount: number;
    drawCount: number;
    lastPixelWidth: number;
    lastPixelHeight: number;
  } {
    return {
      uploadCount: this.uploadCount,
      drawCount: this.drawCount,
      lastPixelWidth: this.lastPixelWidth,
      lastPixelHeight: this.lastPixelHeight,
    };
  }

  resetGlHandles(): void {
    this.gl = null;
    this.program = null;
    this.vao = null;
    this.texture = null;
    this.uTexLoc = null;
  }

  private ensureInitialized(gl: WebGL2RenderingContext): boolean {
    if (this.gl === gl && this.program && this.vao && this.texture) {
      return true;
    }
    this.resetGlHandles();
    this.gl = gl;

    const vs = compileShader(gl, gl.VERTEX_SHADER, OVERLAY_VERT_GLSL);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, OVERLAY_FRAG_GLSL);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return false;
    }
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return false;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return false;
    }

    const vao = gl.createVertexArray();
    const texture = gl.createTexture();
    if (!vao || !texture) {
      gl.deleteProgram(program);
      if (vao) gl.deleteVertexArray(vao);
      if (texture) gl.deleteTexture(texture);
      return false;
    }

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.program = program;
    this.vao = vao;
    this.texture = texture;
    this.uTexLoc = gl.getUniformLocation(program, "u_tex");
    return true;
  }

  drawUnderNodeOverlays(params: UnderNodeOverlayPassParams): void {
    const host = wb.pluginHost;
    if (!host || !host.hasCanvasOverlays("under-nodes")) {
      // Zero cost when no plugin registers an `under-nodes` overlay.
      return;
    }

    const glRuntime = getActiveCanvasGlRuntime();
    const gl = glRuntime?.getGlContext() ?? null;
    if (!gl) {
      host.drawCanvasOverlays("under-nodes", {
        ctx: params.fallbackCtx,
        mode: params.mode,
        zoom: wb.zoom,
        panX: wb.panX,
        panY: wb.panY,
        animTick: params.animTick,
        snapshot: params.snap,
        nodePositions: params.nodePositions,
        projectPoint: params.projectPoint,
      });
      return;
    }

    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const pixelWidth = Math.max(
      1,
      Math.round((gl.drawingBufferWidth || params.viewportW * dpr)),
    );
    const pixelHeight = Math.max(
      1,
      Math.round((gl.drawingBufferHeight || params.viewportH * dpr)),
    );
    if (!this.surface) {
      this.surface = this.surfaceFactory(pixelWidth, pixelHeight);
    } else {
      this.surface.resize(pixelWidth, pixelHeight);
    }

    if (!this.surface || !this.ensureInitialized(gl)) {
      host.drawCanvasOverlays("under-nodes", {
        ctx: params.fallbackCtx,
        mode: params.mode,
        zoom: wb.zoom,
        panX: wb.panX,
        panY: wb.panY,
        animTick: params.animTick,
        snapshot: params.snap,
        nodePositions: params.nodePositions,
        projectPoint: params.projectPoint,
      });
      return;
    }

    const offCtx = this.surface.ctx;
    offCtx.save();
    if (typeof offCtx.setTransform === "function") {
      offCtx.setTransform(1, 0, 0, 1, 0, 0);
    }
    if (typeof offCtx.clearRect === "function") {
      offCtx.clearRect(0, 0, pixelWidth, pixelHeight);
    }
    const scaleX = pixelWidth / Math.max(1, params.viewportW);
    const scaleY = pixelHeight / Math.max(1, params.viewportH);
    if (typeof offCtx.scale === "function") {
      offCtx.scale(scaleX, scaleY);
    }
    if (typeof offCtx.translate === "function") {
      offCtx.translate(wb.panX, wb.panY);
    }
    if (typeof offCtx.scale === "function") {
      offCtx.scale(wb.zoom, wb.zoom);
    }

    const drawnCount = host.drawCanvasOverlays("under-nodes", {
      ctx: offCtx,
      mode: params.mode,
      zoom: wb.zoom,
      panX: wb.panX,
      panY: wb.panY,
      animTick: params.animTick,
      snapshot: params.snap,
      nodePositions: params.nodePositions,
      projectPoint: params.projectPoint,
    });
    offCtx.restore();

    if (drawnCount <= 0) {
      return;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, sharedSdfStudioRenderer.getTargetFramebuffer());
    gl.viewport(0, 0, pixelWidth, pixelHeight);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    if (typeof gl.pixelStorei === "function") {
      if (typeof gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL === "number") {
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
      }
      if (typeof gl.UNPACK_FLIP_Y_WEBGL === "number") {
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      }
    }
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this.surface.canvas as TexImageSource,
    );
    this.uploadCount++;
    this.lastPixelWidth = pixelWidth;
    this.lastPixelHeight = pixelHeight;

    gl.useProgram(this.program);
    if (this.uTexLoc !== null) {
      gl.uniform1i(this.uTexLoc, 0);
    }
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    this.drawCount++;
  }
}

export const sharedCanvasOverlayTexturePass = new CanvasGlOverlayTexturePass();
