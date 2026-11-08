// WebGL2 instanced text-block / placeholder quad pass backed by `sharedCanvasTextAtlas` (T2.3, T2.4, T2.5).
import { nextPowerOfTwoCapacity, sharedSdfStudioRenderer } from "../../../sdfStudioRenderer.ts";
import { parseCssColorToRgb01, registerGlContextLifecycleListener } from "./glContext.ts";
import { sharedCanvasTextAtlas, type TextBlockLookupResult } from "./textAtlas.ts";

const GLYPH_VERTEX_SHADER = `#version 300 es
precision highp float;

// Unit quad [0..1]^2
layout(location = 0) in vec2 a_uvQuad;

// Per-instance attributes (20 floats = 5 vec4 attributes)
// a_originAxisX: (originX, originY, axisXx, axisXy)
layout(location = 1) in vec4 a_originAxisX;
// a_axisYUv0: (axisYx, axisYy, u0, v0)
layout(location = 2) in vec4 a_axisYUv0;
// a_uv1Mode: (u1, v1, isPlaceholder, cornerRadiusPx)
layout(location = 3) in vec4 a_uv1Mode;
// a_primaryColor: (r, g, b, alpha)
layout(location = 4) in vec4 a_primaryColor;
// a_secondaryColor: (r, g, b, alpha)
layout(location = 5) in vec4 a_secondaryColor;

uniform vec2 u_viewport;
uniform float u_dpr;
uniform vec2 u_pan;
uniform float u_zoom;

out vec2 v_uv;
out vec2 v_local01;
flat out float v_isPlaceholder;
flat out vec4 v_primaryColor;
flat out vec4 v_secondaryColor;

void main() {
  vec2 origin = a_originAxisX.xy;
  vec2 axisX = a_originAxisX.zw;
  vec2 axisY = a_axisYUv0.xy;
  vec2 uv0 = a_axisYUv0.zw;
  vec2 uv1 = a_uv1Mode.xy;

  vec2 worldPos = origin + axisX * a_uvQuad.x + axisY * a_uvQuad.y;
  vec2 logicalScreen = u_pan + worldPos * u_zoom;
  vec2 physPos = logicalScreen * u_dpr;
  vec2 ndc = vec2(
    (physPos.x / u_viewport.x) * 2.0 - 1.0,
    1.0 - (physPos.y / u_viewport.y) * 2.0
  );

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_uv = mix(uv0, uv1, a_uvQuad);
  v_local01 = a_uvQuad;
  v_isPlaceholder = a_uv1Mode.z;
  v_primaryColor = a_primaryColor;
  v_secondaryColor = a_secondaryColor;
}
`;

const GLYPH_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_uv;
in vec2 v_local01;
flat in float v_isPlaceholder;
flat in vec4 v_primaryColor;
flat in vec4 v_secondaryColor;

uniform sampler2D u_atlasTex;

out vec4 fragColor;

void main() {
  if (v_isPlaceholder > 0.5) {
    // Greyed placeholder bar while text block waits for rasterization budget (T2.3)
    vec2 dEdge = min(v_local01, 1.0 - v_local01);
    float edgeMask = smoothstep(0.0, 0.12, min(dEdge.x, dEdge.y));
    float barAlpha = v_primaryColor.a * 0.28 * edgeMask;
    if (barAlpha < 0.005) discard;
    fragColor = vec4(v_primaryColor.rgb * barAlpha, barAlpha);
    return;
  }

  vec2 rg = texture(u_atlasTex, v_uv).rg;
  float aPrimary = rg.r * v_primaryColor.a;
  float aSecondary = rg.g * v_secondaryColor.a;
  float outA = aPrimary + aSecondary * (1.0 - aPrimary);
  if (outA < 0.005) {
    discard;
  }
  vec3 outRgb = (v_primaryColor.rgb * aPrimary + v_secondaryColor.rgb * aSecondary * (1.0 - aPrimary)) / max(outA, 1e-4);
  fragColor = vec4(outRgb * outA, outA);
}
`;

const GLYPH_FLOATS_PER_INSTANCE = 20;

interface GlyphProgramHandles {
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  instanceBuffer: WebGLBuffer;
  u_viewport: WebGLUniformLocation | null;
  u_dpr: WebGLUniformLocation | null;
  u_pan: WebGLUniformLocation | null;
  u_zoom: WebGLUniformLocation | null;
  u_atlasTex: WebGLUniformLocation | null;
}

export class CanvasGlGlyphPass {
  private boundGl: WebGL2RenderingContext | null = null;
  private handles: GlyphProgramHandles | null = null;
  private capacity = 512;
  private instanceData = new Float32Array(512 * GLYPH_FLOATS_PER_INSTANCE);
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
    const vs = compile(gl.VERTEX_SHADER, GLYPH_VERTEX_SHADER);
    const fs = compile(gl.FRAGMENT_SHADER, GLYPH_FRAGMENT_SHADER);
    if (!vs || !fs) return false;
    const prog = gl.createProgram();
    if (!prog) return false;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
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
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const strideBytes = GLYPH_FLOATS_PER_INSTANCE * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, instVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.instanceData.byteLength, gl.DYNAMIC_DRAW);
    for (let attr = 0; attr < 5; attr++) {
      const loc = 1 + attr;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, strideBytes, attr * 16);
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

  public enqueueAffineGlyph(params: {
    originX: number;
    originY: number;
    axisXx: number;
    axisXy: number;
    axisYx: number;
    axisYy: number;
    lookup: TextBlockLookupResult;
    primaryHex: string;
    primaryAlpha: number;
    secondaryHex?: string;
    secondaryAlpha?: number;
  }): void {
    const idx = this.instanceCount;
    if (idx + 1 > this.capacity) {
      const nextCap = nextPowerOfTwoCapacity(this.capacity, idx + 1);
      const nextBuf = new Float32Array(nextCap * GLYPH_FLOATS_PER_INSTANCE);
      nextBuf.set(this.instanceData);
      this.capacity = nextCap;
      this.instanceData = nextBuf;
    }

    const { lookup } = params;
    const entry = lookup.entry;
    const isPlaceholder = lookup.isPlaceholder || !entry ? 1.0 : 0.0;
    const pRgb = parseCssColorToRgb01(params.primaryHex);
    const sRgb = params.secondaryHex ? parseCssColorToRgb01(params.secondaryHex) : pRgb;

    const data = this.instanceData;
    const off = idx * GLYPH_FLOATS_PER_INSTANCE;
    data[off + 0] = params.originX;
    data[off + 1] = params.originY;
    data[off + 2] = params.axisXx;
    data[off + 3] = params.axisXy;
    data[off + 4] = params.axisYx;
    data[off + 5] = params.axisYy;
    data[off + 6] = entry ? entry.u0 : 0;
    data[off + 7] = entry ? entry.v0 : 0;
    data[off + 8] = entry ? entry.u1 : 0;
    data[off + 9] = entry ? entry.v1 : 0;
    data[off + 10] = isPlaceholder;
    data[off + 11] = 0;
    data[off + 12] = pRgb[0];
    data[off + 13] = pRgb[1];
    data[off + 14] = pRgb[2];
    data[off + 15] = params.primaryAlpha;
    data[off + 16] = sRgb[0];
    data[off + 17] = sRgb[1];
    data[off + 18] = sRgb[2];
    data[off + 19] = params.secondaryAlpha ?? 0;
    this.instanceCount = idx + 1;
  }

  public enqueueAxisAlignedGlyph(params: {
    wx?: number;
    wy?: number;
    ww?: number;
    wh?: number;
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    scale?: number;
    lookup: TextBlockLookupResult;
    primaryHex?: string;
    primaryColor?: string;
    primaryAlpha: number;
    secondaryHex?: string;
    secondaryColor?: string;
    secondaryAlpha?: number;
  }): void {
    const scale = params.scale ?? 1.0;
    const w = (params.ww ?? params.w ?? params.lookup.logicalW) * scale;
    const h = (params.wh ?? params.h ?? params.lookup.logicalH) * scale;
    this.enqueueAffineGlyph({
      originX: params.wx ?? params.x ?? 0,
      originY: params.wy ?? params.y ?? 0,
      axisXx: w,
      axisXy: 0,
      axisYx: 0,
      axisYy: h,
      lookup: params.lookup,
      primaryHex: params.primaryHex ?? params.primaryColor ?? "#FAF9F5",
      primaryAlpha: params.primaryAlpha,
      secondaryHex: params.secondaryHex ?? params.secondaryColor,
      secondaryAlpha: params.secondaryAlpha,
    });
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
  ): boolean {
    if (this.instanceCount === 0) return true;
    if (!this.ensureInitialized(gl) || !this.handles) {
      this.instanceCount = 0;
      return false;
    }
    const tex = sharedCanvasTextAtlas.ensureTexture(gl);
    if (!tex) {
      this.instanceCount = 0;
      return false;
    }

    const count = this.instanceCount;
    this.instanceCount = 0;
    const physW =
      params.pixelWidth ?? Math.max(1, Math.floor((params.viewportW ?? 1) * params.dpr));
    const physH =
      params.pixelHeight ?? Math.max(1, Math.floor((params.viewportH ?? 1) * params.dpr));

    gl.bindFramebuffer(gl.FRAMEBUFFER, sharedSdfStudioRenderer.getTargetFramebuffer());
    gl.viewport(0, 0, physW, physH);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.handles.program);
    gl.uniform2f(this.handles.u_viewport, physW, physH);
    gl.uniform1f(this.handles.u_dpr, params.dpr);
    gl.uniform2f(this.handles.u_pan, params.panX, params.panY);
    gl.uniform1f(this.handles.u_zoom, params.zoom);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(this.handles.u_atlasTex, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.handles.instanceBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      this.instanceData.subarray(0, count * GLYPH_FLOATS_PER_INSTANCE),
      gl.DYNAMIC_DRAW,
    );
    gl.bindVertexArray(this.handles.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
    gl.bindVertexArray(null);
    return true;
  }
}

export const sharedCanvasGlyphPass = new CanvasGlGlyphPass();
