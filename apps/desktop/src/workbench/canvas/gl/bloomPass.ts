// RGBA16F Linear HDR offscreen scene FBO + 4-level Dual-Kawase selective Bloom compositor (Phase 2).
//
// Captures the 3D/2D world geometry into an unclamped RGBA16F FBO, extracts only pixels above the
// HDR luminance threshold (> 1.02: emissive sculpture lenses, falsified cuts, specular peaks, and
// highlighted liquid-fiber causal pulses), filters them across a 4-level Dual-Kawase mip pyramid,
// and composites back onto the outer target framebuffer (screen `null` or `transitionPass` FBO)
// using `texelFetch` on the base scene so 1px edges and planar text remain bit-exact sharp.
// Falls back cleanly to direct SDR rendering when float FBO extensions are unavailable.

import { sharedSdfStudioRenderer } from "../../../sdfStudioRenderer.ts";
import { registerGlContextLifecycleListener } from "./glContext.ts";

const BLOOM_FULLSCREEN_VS = `#version 300 es
precision highp float;

out vec2 v_uv;

void main() {
  vec2 pos = vec2(
    gl_VertexID == 1 ? 3.0 : -1.0,
    gl_VertexID == 2 ? 3.0 : -1.0
  );
  v_uv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

// Pass A: Soft-knee HDR bright-pass extraction with 4-tap box downsample + Karis firefly weight
const BLOOM_PREFILTER_FS = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_srcTex;
uniform vec2 u_texelSize;
uniform float u_threshold;
uniform float u_knee;

out vec4 fragColor;

vec3 extractBright(vec3 c, float threshold, float knee) {
  vec3 safeC = max(c, vec3(0.0));
  float brightness = max(safeC.r, max(safeC.g, safeC.b));
  float rq = clamp(brightness - (threshold - knee), 0.0, 2.0 * knee);
  rq = (rq * rq) / max(4.0 * knee, 1e-4);
  float contrib = max(rq, brightness - threshold) / max(brightness, 1e-4);
  return min(safeC * contrib, vec3(5.0));
}

float karisWeight(vec3 c) {
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return 1.0 / (1.0 + luma);
}

void main() {
  vec2 h = u_texelSize * 0.5;
  vec3 c0 = extractBright(texture(u_srcTex, v_uv + vec2(-h.x, -h.y)).rgb, u_threshold, u_knee);
  vec3 c1 = extractBright(texture(u_srcTex, v_uv + vec2( h.x, -h.y)).rgb, u_threshold, u_knee);
  vec3 c2 = extractBright(texture(u_srcTex, v_uv + vec2(-h.x,  h.y)).rgb, u_threshold, u_knee);
  vec3 c3 = extractBright(texture(u_srcTex, v_uv + vec2( h.x,  h.y)).rgb, u_threshold, u_knee);
  float w0 = karisWeight(c0);
  float w1 = karisWeight(c1);
  float w2 = karisWeight(c2);
  float w3 = karisWeight(c3);
  vec3 avg = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / max(w0 + w1 + w2 + w3, 1e-4);
  fragColor = vec4(avg, 1.0);
}
`;

// Pass B: Dual-Kawase 5-tap downsample (smooth wide optical kernel, zero blocky grid artifacts)
const BLOOM_DOWNSAMPLE_FS = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_srcTex;
uniform vec2 u_halfPixel;

out vec4 fragColor;

void main() {
  vec3 sum = texture(u_srcTex, v_uv).rgb * 4.0;
  sum += texture(u_srcTex, v_uv - u_halfPixel.xy).rgb;
  sum += texture(u_srcTex, v_uv + u_halfPixel.xy).rgb;
  sum += texture(u_srcTex, v_uv + vec2(u_halfPixel.x, -u_halfPixel.y)).rgb;
  sum += texture(u_srcTex, v_uv - vec2(u_halfPixel.x, -u_halfPixel.y)).rgb;
  fragColor = vec4(sum * 0.125, 1.0);
}
`;

// Pass C: Dual-Kawase 8-tap tent upsample (blended additively back up the pyramid)
const BLOOM_UPSAMPLE_FS = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_srcTex;
uniform vec2 u_halfPixel;
uniform float u_weight;

out vec4 fragColor;

void main() {
  vec2 hp = u_halfPixel;
  vec3 sum = texture(u_srcTex, v_uv + vec2(-hp.x * 2.0, 0.0)).rgb;
  sum += texture(u_srcTex, v_uv + vec2(-hp.x,  hp.y)).rgb * 2.0;
  sum += texture(u_srcTex, v_uv + vec2(0.0,  hp.y * 2.0)).rgb;
  sum += texture(u_srcTex, v_uv + vec2( hp.x,  hp.y)).rgb * 2.0;
  sum += texture(u_srcTex, v_uv + vec2( hp.x * 2.0, 0.0)).rgb;
  sum += texture(u_srcTex, v_uv + vec2( hp.x, -hp.y)).rgb * 2.0;
  sum += texture(u_srcTex, v_uv + vec2(0.0, -hp.y * 2.0)).rgb;
  sum += texture(u_srcTex, v_uv + vec2(-hp.x, -hp.y)).rgb * 2.0;
  fragColor = vec4((sum / 12.0) * u_weight, 1.0);
}
`;

// Pass D: Bit-exact native-pixel scene composite + smooth HDR shoulder roll-off + blue-noise dither
const BLOOM_COMPOSITE_FS = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_sceneTex;
uniform sampler2D u_bloomTex;
uniform float u_bloomIntensity;

out vec4 fragColor;

// C1-continuous hue-preserving highlight shoulder: bit-exact identity below knee, jewel-like chroma above
vec3 softHighlightShoulder(vec3 hdr) {
  const float knee = 0.92;
  const float headroom = 1.0 - knee;
  float peak = max(hdr.r, max(hdr.g, hdr.b));
  if (peak <= knee) {
    return hdr;
  }
  float over = peak - knee;
  float compressedPeak = knee + headroom * (over / (over + headroom));
  vec3 rolled = hdr * (compressedPeak / max(peak, 1e-4));
  // Subtle incandescent white core only on intense optical peaks (> 1.55, e.g. active comet heads)
  float coreMix = smoothstep(1.55, 3.4, peak) * 0.18;
  return mix(rolled, vec3(compressedPeak), coreMix);
}

void main() {
  vec4 base = texelFetch(u_sceneTex, ivec2(gl_FragCoord.xy), 0);
  vec3 bloom = max(texture(u_bloomTex, v_uv).rgb, vec3(0.0)) * u_bloomIntensity;
  // Softly compress wide bloom accumulation so overlapping glows stay atmospheric, never washed out
  bloom = bloom / (vec3(1.0) + bloom * 0.42);
  vec3 combined = softHighlightShoulder(max(base.rgb, vec3(0.0)) + bloom);

  // Subtle 1/255 blue-noise dither eliminates 8-bit banding in dark bloom tails
  float dither = (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  vec3 outRgb = clamp(combined + dither, 0.0, 1.0);
  float bloomAlpha = clamp(max(bloom.r, max(bloom.g, bloom.b)), 0.0, 1.0);
  float outA = clamp(max(base.a, bloomAlpha), 0.0, 1.0);
  fragColor = vec4(outRgb, outA);
}
`;

const BLOOM_MIP_LEVELS = 4;

interface BloomMipTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  width: number;
  height: number;
}

interface BloomProgramHandles {
  vao: WebGLVertexArrayObject;
  prefilter: {
    program: WebGLProgram;
    u_srcTex: WebGLUniformLocation | null;
    u_texelSize: WebGLUniformLocation | null;
    u_threshold: WebGLUniformLocation | null;
    u_knee: WebGLUniformLocation | null;
  };
  downsample: {
    program: WebGLProgram;
    u_srcTex: WebGLUniformLocation | null;
    u_halfPixel: WebGLUniformLocation | null;
  };
  upsample: {
    program: WebGLProgram;
    u_srcTex: WebGLUniformLocation | null;
    u_halfPixel: WebGLUniformLocation | null;
    u_weight: WebGLUniformLocation | null;
  };
  composite: {
    program: WebGLProgram;
    u_sceneTex: WebGLUniformLocation | null;
    u_bloomTex: WebGLUniformLocation | null;
    u_bloomIntensity: WebGLUniformLocation | null;
  };
}

export interface HdrBloomResolveOptions {
  /** Final bloom blend intensity (default 0.36 for 3D, ~0.26 for 2D). */
  bloomIntensity?: number;
  /** Luminance threshold above which optical radiance extracts into bloom (default 1.02). */
  threshold?: number;
  /** Soft knee width around threshold (default 0.24). */
  knee?: number;
}

export class CanvasGlHdrBloomPass {
  private boundGl: WebGL2RenderingContext | null = null;
  private hdrSupported = false;
  private handles: BloomProgramHandles | null = null;

  private sceneFbo: WebGLFramebuffer | null = null;
  private sceneTex: WebGLTexture | null = null;
  private sceneWidth = 0;
  private sceneHeight = 0;

  private mips: BloomMipTarget[] = [];

  private activeCapture = false;
  private savedOuterTargetFbo: WebGLFramebuffer | null = null;
  private capturePixelW = 0;
  private capturePixelH = 0;

  // Diagnostics for unit tests & perf instrumentation
  private resolveCount = 0;

  public constructor() {
    registerGlContextLifecycleListener({
      onLost: () => this.resetGlHandles(),
    });
  }

  public resetGlHandles(): void {
    if (this.activeCapture) {
      sharedSdfStudioRenderer.setHdrOutputActive(false);
      sharedSdfStudioRenderer.setTargetFramebuffer(this.savedOuterTargetFbo);
    }
    this.boundGl = null;
    this.hdrSupported = false;
    this.handles = null;
    this.sceneFbo = null;
    this.sceneTex = null;
    this.sceneWidth = 0;
    this.sceneHeight = 0;
    this.mips = [];
    this.activeCapture = false;
    this.savedOuterTargetFbo = null;
    this.capturePixelW = 0;
    this.capturePixelH = 0;
  }

  public isSceneCaptureActive(): boolean {
    return this.activeCapture;
  }

  public isHdrSupported(): boolean {
    return this.hdrSupported;
  }

  public getDiagnostics(): { resolveCount: number; mipLevels: number; hdrSupported: boolean } {
    return {
      resolveCount: this.resolveCount,
      mipLevels: this.mips.length,
      hdrSupported: this.hdrSupported,
    };
  }

  public resetDiagnostics(): void {
    this.resolveCount = 0;
  }

  private compileProgram(
    gl: WebGL2RenderingContext,
    vsSource: string,
    fsSource: string,
  ): WebGLProgram | null {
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
    const vs = compile(gl.VERTEX_SHADER, vsSource);
    const fs = compile(gl.FRAGMENT_SHADER, fsSource);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return null;
    }
    const prog = gl.createProgram();
    if (!prog) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return null;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  private ensureInitialized(gl: WebGL2RenderingContext): boolean {
    if (this.boundGl === gl) {
      return this.hdrSupported && this.handles !== null;
    }
    this.resetGlHandles();
    this.boundGl = gl;

    const hasRgba16f = typeof gl.RGBA16F === "number" && gl.RGBA16F > 0;
    const hasHalfFloat = typeof gl.HALF_FLOAT === "number" && gl.HALF_FLOAT > 0;
    const hasColorBufferFloat = gl.getExtension("EXT_color_buffer_float") !== null;
    const hasFloatBlend = gl.getExtension("EXT_float_blend") !== null;
    const hasFloatLinear = gl.getExtension("OES_texture_float_linear") !== null;

    if (!hasRgba16f || !hasHalfFloat || !hasColorBufferFloat || !hasFloatBlend || !hasFloatLinear) {
      this.hdrSupported = false;
      return false;
    }

    const vao = gl.createVertexArray();
    const prefilterProg = this.compileProgram(gl, BLOOM_FULLSCREEN_VS, BLOOM_PREFILTER_FS);
    const downsampleProg = this.compileProgram(gl, BLOOM_FULLSCREEN_VS, BLOOM_DOWNSAMPLE_FS);
    const upsampleProg = this.compileProgram(gl, BLOOM_FULLSCREEN_VS, BLOOM_UPSAMPLE_FS);
    const compositeProg = this.compileProgram(gl, BLOOM_FULLSCREEN_VS, BLOOM_COMPOSITE_FS);

    if (!vao || !prefilterProg || !downsampleProg || !upsampleProg || !compositeProg) {
      if (prefilterProg) gl.deleteProgram(prefilterProg);
      if (downsampleProg) gl.deleteProgram(downsampleProg);
      if (upsampleProg) gl.deleteProgram(upsampleProg);
      if (compositeProg) gl.deleteProgram(compositeProg);
      this.hdrSupported = false;
      return false;
    }

    this.handles = {
      vao,
      prefilter: {
        program: prefilterProg,
        u_srcTex: gl.getUniformLocation(prefilterProg, "u_srcTex"),
        u_texelSize: gl.getUniformLocation(prefilterProg, "u_texelSize"),
        u_threshold: gl.getUniformLocation(prefilterProg, "u_threshold"),
        u_knee: gl.getUniformLocation(prefilterProg, "u_knee"),
      },
      downsample: {
        program: downsampleProg,
        u_srcTex: gl.getUniformLocation(downsampleProg, "u_srcTex"),
        u_halfPixel: gl.getUniformLocation(downsampleProg, "u_halfPixel"),
      },
      upsample: {
        program: upsampleProg,
        u_srcTex: gl.getUniformLocation(upsampleProg, "u_srcTex"),
        u_halfPixel: gl.getUniformLocation(upsampleProg, "u_halfPixel"),
        u_weight: gl.getUniformLocation(upsampleProg, "u_weight"),
      },
      composite: {
        program: compositeProg,
        u_sceneTex: gl.getUniformLocation(compositeProg, "u_sceneTex"),
        u_bloomTex: gl.getUniformLocation(compositeProg, "u_bloomTex"),
        u_bloomIntensity: gl.getUniformLocation(compositeProg, "u_bloomIntensity"),
      },
    };
    this.hdrSupported = true;
    return true;
  }

  private allocateRgba16fTarget(
    gl: WebGL2RenderingContext,
    existingFbo: WebGLFramebuffer | null,
    existingTex: WebGLTexture | null,
    w: number,
    h: number,
  ): { fbo: WebGLFramebuffer; tex: WebGLTexture } | null {
    const fbo = existingFbo ?? gl.createFramebuffer();
    const tex = existingTex ?? gl.createTexture();
    if (!fbo || !tex) return null;

    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (!complete) return null;
    return { fbo, tex };
  }

  private ensureTargets(
    gl: WebGL2RenderingContext,
    pixelWidth: number,
    pixelHeight: number,
  ): boolean {
    const w = Math.max(1, Math.round(pixelWidth));
    const h = Math.max(1, Math.round(pixelHeight));
    if (w < 64 || h < 64) return false;
    if (
      this.sceneFbo &&
      this.sceneTex &&
      this.sceneWidth === w &&
      this.sceneHeight === h &&
      this.mips.length === BLOOM_MIP_LEVELS
    ) {
      return true;
    }

    const sceneTarget = this.allocateRgba16fTarget(gl, this.sceneFbo, this.sceneTex, w, h);
    if (!sceneTarget) {
      this.hdrSupported = false;
      return false;
    }
    this.sceneFbo = sceneTarget.fbo;
    this.sceneTex = sceneTarget.tex;

    const nextMips: BloomMipTarget[] = [];
    let mw = w;
    let mh = h;
    for (let i = 0; i < BLOOM_MIP_LEVELS; i++) {
      mw = Math.max(2, mw >> 1);
      mh = Math.max(2, mh >> 1);
      const prev = this.mips[i];
      const target = this.allocateRgba16fTarget(
        gl,
        prev?.fbo ?? null,
        prev?.tex ?? null,
        mw,
        mh,
      );
      if (!target) {
        this.hdrSupported = false;
        return false;
      }
      nextMips.push({ fbo: target.fbo, tex: target.tex, width: mw, height: mh });
    }
    this.mips = nextMips;
    this.sceneWidth = w;
    this.sceneHeight = h;
    return true;
  }

  /**
   * Redirects subsequent WebGL2 passes into the offscreen `RGBA16F` HDR scene framebuffer.
   * Returns `false` if HDR float FBOs are unsupported (caller continues drawing to SDR target).
   */
  public beginHdrScene(
    gl: WebGL2RenderingContext | null,
    pixelWidth: number,
    pixelHeight: number,
  ): boolean {
    if (!gl || this.activeCapture) return false;
    if (!this.ensureInitialized(gl) || !this.ensureTargets(gl, pixelWidth, pixelHeight)) {
      return false;
    }
    if (!this.sceneFbo) return false;

    this.savedOuterTargetFbo = sharedSdfStudioRenderer.getTargetFramebuffer();
    this.capturePixelW = this.sceneWidth;
    this.capturePixelH = this.sceneHeight;
    this.activeCapture = true;
    sharedSdfStudioRenderer.setTargetFramebuffer(this.sceneFbo);
    sharedSdfStudioRenderer.setHdrOutputActive(true);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo);
    gl.viewport(0, 0, this.sceneWidth, this.sceneHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return true;
  }

  /**
   * Resolves the active `RGBA16F` HDR scene through 4-level Dual-Kawase selective Bloom
   * and composites it onto the saved outer framebuffer (`null` or `transitionPass` FBO).
   */
  public resolveHdrScene(
    gl: WebGL2RenderingContext | null,
    options: HdrBloomResolveOptions = {},
  ): boolean {
    if (!this.activeCapture) return false;
    const outerTarget = this.savedOuterTargetFbo;
    this.activeCapture = false;
    this.savedOuterTargetFbo = null;
    sharedSdfStudioRenderer.setHdrOutputActive(false);
    sharedSdfStudioRenderer.setTargetFramebuffer(outerTarget);

    if (!gl || !this.handles || !this.sceneTex || this.mips.length < BLOOM_MIP_LEVELS) {
      return false;
    }

    const bloomIntensity = options.bloomIntensity ?? 0.36;
    const threshold = options.threshold ?? 1.02;
    const knee = options.knee ?? 0.24;
    const { vao, prefilter, downsample, upsample, composite } = this.handles;

    gl.bindVertexArray(vao);
    gl.disable(gl.BLEND);

    // 1. Prefilter + first 1/2-res downsample: HDR scene -> mip[0]
    const mip0 = this.mips[0]!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, mip0.fbo);
    gl.viewport(0, 0, mip0.width, mip0.height);
    gl.useProgram(prefilter.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.uniform1i(prefilter.u_srcTex, 0);
    gl.uniform2f(
      prefilter.u_texelSize,
      1.0 / Math.max(1, this.capturePixelW),
      1.0 / Math.max(1, this.capturePixelH),
    );
    gl.uniform1f(prefilter.u_threshold, threshold);
    gl.uniform1f(prefilter.u_knee, knee);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2. Dual-Kawase Downsample chain: mip[0] -> mip[1] -> mip[2] -> mip[3]
    gl.useProgram(downsample.program);
    for (let i = 1; i < this.mips.length; i++) {
      const src = this.mips[i - 1]!;
      const dst = this.mips[i]!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      gl.viewport(0, 0, dst.width, dst.height);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform1i(downsample.u_srcTex, 0);
      gl.uniform2f(
        downsample.u_halfPixel,
        0.5 / Math.max(1, src.width),
        0.5 / Math.max(1, src.height),
      );
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // 3. Dual-Kawase Progressive Additive Upsample chain: mip[3] -> mip[2] -> mip[1] -> mip[0]
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(upsample.program);
    for (let i = this.mips.length - 1; i >= 1; i--) {
      const src = this.mips[i]!;
      const dst = this.mips[i - 1]!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      gl.viewport(0, 0, dst.width, dst.height);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform1i(upsample.u_srcTex, 0);
      gl.uniform2f(
        upsample.u_halfPixel,
        0.5 / Math.max(1, dst.width),
        0.5 / Math.max(1, dst.height),
      );
      gl.uniform1f(upsample.u_weight, 0.68);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // 4. Bit-exact base scene + silky selective bloom composite -> outerTarget
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, outerTarget);
    gl.viewport(0, 0, this.capturePixelW, this.capturePixelH);
    gl.useProgram(composite.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.uniform1i(composite.u_sceneTex, 0);
    const tex1Unit = typeof gl.TEXTURE1 === "number" ? gl.TEXTURE1 : gl.TEXTURE0 + 1;
    gl.activeTexture(tex1Unit);
    gl.bindTexture(gl.TEXTURE_2D, mip0.tex);
    gl.uniform1i(composite.u_bloomTex, 1);
    gl.uniform1f(composite.u_bloomIntensity, bloomIntensity);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    this.resolveCount += 1;
    return true;
  }

  /** Safety guard for `finally` blocks: restores target framebuffer if an error bypassed `resolveHdrScene`. */
  public abortIfActive(gl: WebGL2RenderingContext | null): void {
    if (!this.activeCapture) return;
    const outerTarget = this.savedOuterTargetFbo;
    this.activeCapture = false;
    this.savedOuterTargetFbo = null;
    sharedSdfStudioRenderer.setHdrOutputActive(false);
    sharedSdfStudioRenderer.setTargetFramebuffer(outerTarget);
    if (gl) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, outerTarget);
    }
  }
}

export const sharedCanvasHdrBloomPass = new CanvasGlHdrBloomPass();
