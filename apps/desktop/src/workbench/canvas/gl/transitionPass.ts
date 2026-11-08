// Dual-FBO scene transition compositor for 2D <-> 3D morphs and theme cross-dissolves (T2.7).
//
// In WebGL2 mode (`gl`), outgoing (`from`) and incoming (`to`) scenes render directly into two
// RGBA8 framebuffers (`fbo0` and `fbo1`) via `sharedSdfStudioRenderer.setTargetFramebuffer(...)`
// and are composited to the screen in a single fullscreen triangle-strip draw call without any
// offscreen Canvas 2D or `drawImage` readback.

import { sharedSdfStudioRenderer } from "../../../sdfStudioRenderer.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import { getActiveCanvasGlRuntime, registerGlContextLifecycleListener } from "./glContext.ts";

const TRANSITION_VERT_GLSL = `#version 300 es
precision highp float;

out vec2 v_uv;

void main() {
  vec2 pos = vec2(
    (gl_VertexID & 1) == 0 ? -1.0 : 1.0,
    (gl_VertexID & 2) == 0 ? -1.0 : 1.0
  );
  v_uv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

const TRANSITION_FRAG_GLSL = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_fromTex;
uniform sampler2D u_toTex;
uniform float u_alpha;
out vec4 fragColor;

void main() {
  vec4 cFrom = texture(u_fromTex, v_uv);
  vec4 cTo = texture(u_toTex, v_uv);
  float a = clamp(u_alpha, 0.0, 1.0);
  // Premultiplied source-over of (cTo * a) over cFrom (for opaque scenes, equals mix(cFrom, cTo, a))
  fragColor = cFrom * (1.0 - cTo.a * a) + cTo * a;
}
`;

export interface CrossDissolveTransitionParams {
  ctx: CanvasRenderingContext2D;
  pixelWidth: number;
  pixelHeight: number;
  alpha: number;
  renderFrom: (targetCtx: CanvasRenderingContext2D) => void;
  renderTo: (targetCtx: CanvasRenderingContext2D) => void;
}

export function isThemeCrossDissolveActive(frame: FrameTheme): boolean {
  return frame.mix > 0.001 && frame.mix < 0.999 && frame.previous.id !== frame.theme.id;
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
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

export class CanvasGlTransitionPass {
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private fbo0: WebGLFramebuffer | null = null;
  private tex0: WebGLTexture | null = null;
  private fbo1: WebGLFramebuffer | null = null;
  private tex1: WebGLTexture | null = null;
  private fboWidth = 0;
  private fboHeight = 0;
  private uFromTexLoc: WebGLUniformLocation | null = null;
  private uToTexLoc: WebGLUniformLocation | null = null;
  private uAlphaLoc: WebGLUniformLocation | null = null;

  // Fallback 2D canvas used only when WebGL2 is unavailable (`canvas2d` mode)
  private fallbackCanvas2d: HTMLCanvasElement | null = null;
  private fallbackCtx2d: CanvasRenderingContext2D | null = null;

  private fboPassCount = 0;
  private compositeCount = 0;
  private fallback2dCount = 0;
  private lastAlpha = 0;

  constructor() {
    registerGlContextLifecycleListener({
      onLost: () => this.resetGlHandles(),
    });
  }

  resetGlHandles(): void {
    this.gl = null;
    this.program = null;
    this.vao = null;
    this.fbo0 = null;
    this.tex0 = null;
    this.fbo1 = null;
    this.tex1 = null;
    this.fboWidth = 0;
    this.fboHeight = 0;
    this.uFromTexLoc = null;
    this.uToTexLoc = null;
    this.uAlphaLoc = null;
  }

  resetDiagnostics(): void {
    this.fboPassCount = 0;
    this.compositeCount = 0;
    this.fallback2dCount = 0;
    this.lastAlpha = 0;
  }

  getDiagnostics(): {
    fboPassCount: number;
    compositeCount: number;
    fallback2dCount: number;
    lastAlpha: number;
  } {
    return {
      fboPassCount: this.fboPassCount,
      compositeCount: this.compositeCount,
      fallback2dCount: this.fallback2dCount,
      lastAlpha: this.lastAlpha,
    };
  }

  private ensureProgram(gl: WebGL2RenderingContext): boolean {
    if (this.gl === gl && this.program && this.vao) {
      return true;
    }
    this.resetGlHandles();
    this.gl = gl;

    const vs = compileShader(gl, gl.VERTEX_SHADER, TRANSITION_VERT_GLSL);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, TRANSITION_FRAG_GLSL);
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
    if (!vao) {
      gl.deleteProgram(program);
      return false;
    }

    this.program = program;
    this.vao = vao;
    this.uFromTexLoc = gl.getUniformLocation(program, "u_fromTex");
    this.uToTexLoc = gl.getUniformLocation(program, "u_toTex");
    this.uAlphaLoc = gl.getUniformLocation(program, "u_alpha");
    return true;
  }

  private ensureTargets(
    gl: WebGL2RenderingContext,
    pixelWidth: number,
    pixelHeight: number,
  ): boolean {
    const w = Math.max(1, Math.round(pixelWidth));
    const h = Math.max(1, Math.round(pixelHeight));
    if (
      this.fbo0 &&
      this.tex0 &&
      this.fbo1 &&
      this.tex1 &&
      this.fboWidth === w &&
      this.fboHeight === h
    ) {
      return true;
    }

    if (!this.tex0) this.tex0 = gl.createTexture();
    if (!this.fbo0) this.fbo0 = gl.createFramebuffer();
    if (!this.tex1) this.tex1 = gl.createTexture();
    if (!this.fbo1) this.fbo1 = gl.createFramebuffer();
    if (!this.tex0 || !this.fbo0 || !this.tex1 || !this.fbo1) {
      return false;
    }

    const setupPair = (fbo: WebGLFramebuffer, tex: WebGLTexture): boolean => {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      return ok;
    };

    if (!setupPair(this.fbo0, this.tex0) || !setupPair(this.fbo1, this.tex1)) {
      return false;
    }
    this.fboWidth = w;
    this.fboHeight = h;
    return true;
  }

  renderCrossDissolveTransition(params: CrossDissolveTransitionParams): void {
    const { ctx, pixelWidth, pixelHeight, alpha, renderFrom, renderTo } = params;
    const clampedAlpha = Math.max(0, Math.min(1, alpha));
    this.lastAlpha = clampedAlpha;

    const glRuntime = getActiveCanvasGlRuntime();
    const gl = glRuntime?.getGlContext() ?? null;
    if (
      gl &&
      this.ensureProgram(gl) &&
      this.ensureTargets(gl, pixelWidth, pixelHeight) &&
      this.fbo0 &&
      this.tex0 &&
      this.fbo1 &&
      this.tex1
    ) {
      const prevTargetFbo = sharedSdfStudioRenderer.getTargetFramebuffer();
      try {
        // 1. Render outgoing scene (`from`) into FBO 0
        sharedSdfStudioRenderer.setTargetFramebuffer(this.fbo0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo0);
        gl.viewport(0, 0, this.fboWidth, this.fboHeight);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        renderFrom(ctx);
        this.fboPassCount++;

        // 2. Render incoming scene (`to`) into FBO 1
        sharedSdfStudioRenderer.setTargetFramebuffer(this.fbo1);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo1);
        gl.viewport(0, 0, this.fboWidth, this.fboHeight);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        renderTo(ctx);
        this.fboPassCount++;

        // 3. Composite FBO 0 and FBO 1 to the destination framebuffer (screen `null`)
        sharedSdfStudioRenderer.setTargetFramebuffer(prevTargetFbo);
        gl.bindFramebuffer(gl.FRAMEBUFFER, prevTargetFbo);
        gl.viewport(0, 0, this.fboWidth, this.fboHeight);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);

        gl.useProgram(this.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.tex0);
        if (this.uFromTexLoc !== null) {
          gl.uniform1i(this.uFromTexLoc, 0);
        }

        if (typeof gl.TEXTURE1 === "number") {
          gl.activeTexture(gl.TEXTURE1);
        } else {
          gl.activeTexture(gl.TEXTURE0 + 1);
        }
        gl.bindTexture(gl.TEXTURE_2D, this.tex1);
        if (this.uToTexLoc !== null) {
          gl.uniform1i(this.uToTexLoc, 1);
        }

        if (this.uAlphaLoc !== null) {
          gl.uniform1f(this.uAlphaLoc, clampedAlpha);
        }

        gl.bindVertexArray(this.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.bindVertexArray(null);
        gl.activeTexture(gl.TEXTURE0);
        this.compositeCount++;
      } finally {
        sharedSdfStudioRenderer.setTargetFramebuffer(prevTargetFbo);
      }
      return;
    }

    // Fallback for `canvas2d` mode when WebGL2 is inactive
    renderFrom(ctx);
    if (!this.fallbackCanvas2d && typeof document !== "undefined") {
      try {
        this.fallbackCanvas2d = document.createElement("canvas");
        this.fallbackCtx2d = this.fallbackCanvas2d.getContext("2d");
      } catch {
        this.fallbackCanvas2d = null;
        this.fallbackCtx2d = null;
      }
    }
    if (this.fallbackCanvas2d && this.fallbackCtx2d) {
      const pxW = Math.max(1, Math.round(pixelWidth));
      const pxH = Math.max(1, Math.round(pixelHeight));
      if (this.fallbackCanvas2d.width !== pxW || this.fallbackCanvas2d.height !== pxH) {
        this.fallbackCanvas2d.width = pxW;
        this.fallbackCanvas2d.height = pxH;
      }
      this.fallbackCtx2d.setTransform(1, 0, 0, 1, 0, 0);
      this.fallbackCtx2d.clearRect(0, 0, pxW, pxH);
      renderTo(this.fallbackCtx2d);

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = clampedAlpha;
      ctx.drawImage(this.fallbackCanvas2d, 0, 0);
      ctx.restore();
      this.fallback2dCount++;
    } else {
      renderTo(ctx);
    }
  }
}

export const sharedCanvasTransitionPass = new CanvasGlTransitionPass();
