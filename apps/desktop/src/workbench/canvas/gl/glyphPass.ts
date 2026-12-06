// WebGL2 instanced text-block / placeholder quad pass backed by `sharedCanvasTextAtlas` (T2.3, T2.4, T2.5).
import { nextPowerOfTwoCapacity, sharedSdfStudioRenderer } from "../../../sdfStudioRenderer.ts";
import { wb } from "../../core/state.ts";
import {
  parseCssColorToRgb01,
  parseCssColorToRgba01,
  registerGlContextLifecycleListener,
} from "./glContext.ts";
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
// a_uv1Mode: (u1, v1, mode, extra)
layout(location = 3) in vec4 a_uv1Mode;
// a_primaryColor: (r, g, b, alpha)
layout(location = 4) in vec4 a_primaryColor;
// a_secondaryColor: (r, g, b, alpha)
layout(location = 5) in vec4 a_secondaryColor;

uniform vec2 u_viewport;
uniform float u_dpr;
uniform vec2 u_pan;
uniform float u_zoom;
uniform float u_snapPixels;

out vec2 v_uv;
out vec2 v_local01;
flat out vec4 v_procParams;
flat out vec2 v_modeExtra;
flat out vec4 v_primaryColor;
flat out vec4 v_secondaryColor;
flat out float v_isTilted;

void main() {
  vec2 origin = a_originAxisX.xy;
  vec2 axisX = a_originAxisX.zw;
  vec2 axisY = a_axisYUv0.xy;
  vec2 uv0 = a_axisYUv0.zw;
  vec2 uv1 = a_uv1Mode.xy;
  float mode = a_uv1Mode.z;

  vec2 physOrigin = (u_pan + origin * u_zoom) * u_dpr;
  bool isAxisAligned = abs(axisX.y) < 1e-4 && abs(axisY.x) < 1e-4;
  if (u_snapPixels > 0.5 && mode < 0.5 && isAxisAligned) {
    physOrigin = floor(physOrigin + 0.5);
  }
  vec2 physPos = physOrigin + (axisX * a_uvQuad.x + axisY * a_uvQuad.y) * (u_zoom * u_dpr);
  vec2 ndc = vec2(
    (physPos.x / u_viewport.x) * 2.0 - 1.0,
    1.0 - (physPos.y / u_viewport.y) * 2.0
  );

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_uv = mix(uv0, uv1, a_uvQuad);
  v_local01 = a_uvQuad;
  v_procParams = vec4(uv0, uv1);
  v_modeExtra = a_uv1Mode.zw;
  v_primaryColor = a_primaryColor;
  v_secondaryColor = a_secondaryColor;
  v_isTilted = isAxisAligned ? 0.0 : 1.0;
}
`;

const GLYPH_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_uv;
in vec2 v_local01;
flat in vec4 v_procParams;
flat in vec2 v_modeExtra;
flat in vec4 v_primaryColor;
flat in vec4 v_secondaryColor;
flat in float v_isTilted;

uniform sampler2D u_atlasTex;

out vec4 fragColor;

float computeQuadPerimeterCoord(vec2 p, vec2 span) {
  float dTop = p.y;
  float dBot = span.y - p.y;
  float dLeft = p.x;
  float dRight = span.x - p.x;
  float minD = min(min(dTop, dBot), min(dLeft, dRight));
  if (dTop <= minD + 0.01) return p.x;
  if (dRight <= minD + 0.01) return span.x + p.y;
  if (dBot <= minD + 0.01) return span.x + span.y + (span.x - p.x);
  return 2.0 * span.x + span.y + (span.y - p.y);
}

void main() {
  float mode = v_modeExtra.x;
  if (mode > 3.5) {
    // Mode 4.0: Procedural affine SDF rounded rectangle / pill / foreshortened ellipse
    // Shares the exact (origin, axisX, axisY) plane basis with tilted 3D captions and swimlane titles.
    vec2 size = max(vec2(0.5), v_procParams.xy);
    vec2 halfSize = size * 0.5;
    float pad = max(0.0, v_modeExtra.y);
    vec2 p = (v_local01 - 0.5) * (size + 2.0 * pad);
    float r = clamp(v_procParams.z, 0.0, min(halfSize.x, halfSize.y));
    vec2 q = abs(p) - halfSize + vec2(r);
    float d = min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;

    // Exact directional screen-space pixel scale along the local SDF normal (singularity-free for tiny dots)
    vec2 s = vec2(p.x >= 0.0 ? 1.0 : -1.0, p.y >= 0.0 ? 1.0 : -1.0);
    vec2 n;
    if (q.x > 0.0 || q.y > 0.0) {
      n = s * normalize(max(q, vec2(1e-5)));
    } else if (q.x > q.y) {
      n = vec2(s.x, 0.0);
    } else {
      n = vec2(0.0, s.y);
    }
    vec2 dpdx = dFdx(p);
    vec2 dpdy = dFdy(p);
    float grad = max(1e-4, length(vec2(dot(n, dpdx), dot(n, dpdy))));
    float dPx = d / grad;

    float fillMask = 1.0 - smoothstep(-0.65, 0.65, dPx);
    float strokeMask = 0.0;
    float borderW = v_procParams.w;
    if (borderW > 0.001 && v_secondaryColor.a > 0.001) {
      float halfStrokePx = max(0.55, (borderW * 0.5) / grad);
      strokeMask = 1.0 - smoothstep(halfStrokePx - 0.65, halfStrokePx + 0.65, abs(dPx));
    }

    float aFill = fillMask * v_primaryColor.a;
    float aStroke = strokeMask * v_secondaryColor.a;
    float outA = aStroke + aFill * (1.0 - aStroke);
    if (outA < 0.003) discard;
    vec3 outRgb = (v_secondaryColor.rgb * aStroke + v_primaryColor.rgb * aFill * (1.0 - aStroke)) / max(outA, 1e-4);
    fragColor = vec4(outRgb * outA, outA);
    return;
  }

  if (mode > 2.5) {
    // Mode 3.0: Procedural affine dashed ellipse ring (3D what-if plinth rings at Z = 1.5)
    vec2 q = (v_local01 - 0.5) * 2.30;
    float rNorm = length(q);
    float dr = max(1e-4, fwidth(rNorm));
    float dPx = abs(rNorm - 1.0) / dr;
    float halfStrokePx = max(0.65, v_procParams.z * 0.5);
    float ringMask = 1.0 - smoothstep(halfStrokePx - 0.65, halfStrokePx + 0.65, dPx);
    float ang = atan(q.y, q.x) + 3.14159265;
    float dashPhase = fract(ang * (24.0 / 6.2831853));
    float duty = clamp(v_procParams.w, 0.2, 0.9);
    ringMask *= 1.0 - smoothstep(duty - 0.06, duty + 0.06, dashPhase);
    float outA = v_primaryColor.a * ringMask;
    if (outA < 0.004) discard;
    fragColor = vec4(v_primaryColor.rgb * outA, outA);
    return;
  }

  if (mode > 1.5) {
    // Mode 2.0: Procedural affine parallelogram quad or dashed line (3D swimlanes & time-band dividers)
    vec2 spanWorld = max(vec2(0.5), v_procParams.xy);
    vec2 pWorld = v_local01 * spanWorld;
    float dEdge = min(min(pWorld.x, spanWorld.x - pWorld.x), min(pWorld.y, spanWorld.y - pWorld.y));
    float edgeAa = max(0.35, fwidth(dEdge));
    float borderW = v_procParams.z;
    float dashOn = v_procParams.w;
    float dashOff = v_modeExtra.y;

    float fillMask = 1.0 - smoothstep(-edgeAa, 0.0, -dEdge);
    if (borderW <= 0.001 && dashOn > 0.01) {
      float axisCoord = spanWorld.x >= spanWorld.y ? pWorld.x : pWorld.y;
      float period = max(1.0, dashOn + max(0.5, dashOff));
      float phase = mod(axisCoord, period);
      fillMask *= 1.0 - smoothstep(dashOn - 0.4, dashOn + 0.4, phase);
    }

    float strokeMask = 0.0;
    if (borderW > 0.001 && v_secondaryColor.a > 0.001) {
      strokeMask = (1.0 - smoothstep(borderW - edgeAa * 0.5, borderW + edgeAa * 0.5, dEdge)) * fillMask;
      if (dashOn > 0.01) {
        float s = computeQuadPerimeterCoord(pWorld, spanWorld);
        float period = max(1.0, dashOn + max(0.5, dashOff));
        float phase = mod(s, period);
        strokeMask *= 1.0 - smoothstep(dashOn - 0.4, dashOn + 0.4, phase);
      }
    }

    float aFill = fillMask * v_primaryColor.a;
    float aStroke = strokeMask * v_secondaryColor.a;
    float outA = aStroke + aFill * (1.0 - aStroke);
    if (outA < 0.003) discard;
    vec3 outRgb = (v_secondaryColor.rgb * aStroke + v_primaryColor.rgb * aFill * (1.0 - aStroke)) / max(outA, 1e-4);
    fragColor = vec4(outRgb * outA, outA);
    return;
  }

  if (mode > 0.5) {
    // Mode 1.0: Greyed placeholder bar while text block waits for rasterization budget (T2.3)
    vec2 dEdge = min(v_local01, 1.0 - v_local01);
    float edgeMask = smoothstep(0.0, 0.12, min(dEdge.x, dEdge.y));
    float barAlpha = v_primaryColor.a * 0.28 * edgeMask;
    if (barAlpha < 0.005) discard;
    fragColor = vec4(v_primaryColor.rgb * barAlpha, barAlpha);
    return;
  }

  vec2 rg = texture(u_atlasTex, v_uv).rg;
  if (v_isTilted > 0.5) {
    // Crisp contrast shaping on oblique 2.5D plane captions (counters foreshortened mip softening)
    rg = smoothstep(vec2(0.05), vec2(0.93), rg);
  }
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
  u_snapPixels: WebGLUniformLocation | null;
}

export class CanvasGlGlyphPass {
  private boundGl: WebGL2RenderingContext | null = null;
  private handles: GlyphProgramHandles | null = null;
  private capacity = 512;
  private allocatedGpuCapacity = 0;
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
    this.allocatedGpuCapacity = this.capacity;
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
      u_snapPixels: gl.getUniformLocation(prog, "u_snapPixels"),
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

  /**
   * Enqueues a procedural affine parallelogram (or dashed line segment) in world coordinates
   * (`mode = 2.0`), used for 3D `what-if/*` swimlane decks (`Z = 1.2`) and 3D chronological
   * time-band divider lines (`Z = 0.35`).
   */
  public enqueueAffineQuad(params: {
    originX: number;
    originY: number;
    axisXx: number;
    axisXy: number;
    axisYx: number;
    axisYy: number;
    fillColor: string;
    borderColor?: string;
    borderWidth?: number;
    dashOn?: number;
    dashOff?: number;
    alpha?: number;
  }): void {
    const idx = this.instanceCount;
    if (idx + 1 > this.capacity) {
      const nextCap = nextPowerOfTwoCapacity(this.capacity, idx + 1);
      const nextBuf = new Float32Array(nextCap * GLYPH_FLOATS_PER_INSTANCE);
      nextBuf.set(this.instanceData);
      this.capacity = nextCap;
      this.instanceData = nextBuf;
    }

    const alpha = params.alpha ?? 1.0;
    const fillRgba = parseCssColorToRgba01(params.fillColor, alpha);
    const borderRgba = params.borderColor
      ? parseCssColorToRgba01(params.borderColor, alpha)
      : ([0, 0, 0, 0] as const);
    const spanX = Math.max(0.5, Math.hypot(params.axisXx, params.axisXy));
    const spanY = Math.max(0.5, Math.hypot(params.axisYx, params.axisYy));

    const data = this.instanceData;
    const off = idx * GLYPH_FLOATS_PER_INSTANCE;
    data[off + 0] = params.originX;
    data[off + 1] = params.originY;
    data[off + 2] = params.axisXx;
    data[off + 3] = params.axisXy;
    data[off + 4] = params.axisYx;
    data[off + 5] = params.axisYy;
    data[off + 6] = spanX;
    data[off + 7] = spanY;
    data[off + 8] = params.borderWidth ?? 0;
    data[off + 9] = params.dashOn ?? 0;
    data[off + 10] = 2.0;
    data[off + 11] = params.dashOff ?? 0;
    data[off + 12] = fillRgba[0];
    data[off + 13] = fillRgba[1];
    data[off + 14] = fillRgba[2];
    data[off + 15] = fillRgba[3];
    data[off + 16] = borderRgba[0];
    data[off + 17] = borderRgba[1];
    data[off + 18] = borderRgba[2];
    data[off + 19] = borderRgba[3];
    this.instanceCount = idx + 1;
  }

  /**
   * Enqueues a procedural affine dashed ellipse ring (`mode = 3.0`), used for 3D `what-if/*`
   * counterfactual plinth rings on the slab floor (`Z = 1.5`) beneath sculptures.
   */
  public enqueueAffineDashedRing(params: {
    centerX: number;
    centerY: number;
    semiAxisAx: number;
    semiAxisAy: number;
    semiAxisBx: number;
    semiAxisBy: number;
    strokeColor: string;
    lineWidthPx: number;
    dashDuty?: number;
    alpha?: number;
  }): void {
    const idx = this.instanceCount;
    if (idx + 1 > this.capacity) {
      const nextCap = nextPowerOfTwoCapacity(this.capacity, idx + 1);
      const nextBuf = new Float32Array(nextCap * GLYPH_FLOATS_PER_INSTANCE);
      nextBuf.set(this.instanceData);
      this.capacity = nextCap;
      this.instanceData = nextBuf;
    }

    const alpha = params.alpha ?? 1.0;
    const strokeRgba = parseCssColorToRgba01(params.strokeColor, alpha);
    const pad = 1.15;
    const originX = params.centerX - (params.semiAxisAx + params.semiAxisBx) * pad;
    const originY = params.centerY - (params.semiAxisAy + params.semiAxisBy) * pad;
    const axisXx = params.semiAxisAx * 2.0 * pad;
    const axisXy = params.semiAxisAy * 2.0 * pad;
    const axisYx = params.semiAxisBx * 2.0 * pad;
    const axisYy = params.semiAxisBy * 2.0 * pad;

    const data = this.instanceData;
    const off = idx * GLYPH_FLOATS_PER_INSTANCE;
    data[off + 0] = originX;
    data[off + 1] = originY;
    data[off + 2] = axisXx;
    data[off + 3] = axisXy;
    data[off + 4] = axisYx;
    data[off + 5] = axisYy;
    data[off + 6] = 1.0;
    data[off + 7] = 1.0;
    data[off + 8] = Math.max(1.0, params.lineWidthPx);
    data[off + 9] = params.dashDuty ?? 5.0 / 8.5;
    data[off + 10] = 3.0;
    data[off + 11] = 0;
    data[off + 12] = strokeRgba[0];
    data[off + 13] = strokeRgba[1];
    data[off + 14] = strokeRgba[2];
    data[off + 15] = strokeRgba[3];
    data[off + 16] = 0;
    data[off + 17] = 0;
    data[off + 18] = 0;
    data[off + 19] = 0;
    this.instanceCount = idx + 1;
  }

  /**
   * Enqueues a procedural affine SDF rounded rectangle (`mode = 4.0`) in local plane units
   * `(localW, localH)` mapped through `(originX, originY, tx, ty, bx, by)`.
   * Used for tilted 2.5D territory/swimlane hover pills, foreshortened dots, and 3D volumetric header plaques.
   */
  public enqueueAffineRoundedRect(params: {
    originX: number;
    originY: number;
    tx: number;
    ty: number;
    bx: number;
    by: number;
    localW: number;
    localH: number;
    radius?: number;
    fillColor?: string;
    borderColor?: string;
    borderWidth?: number;
    alpha?: number;
  }): void {
    const alpha = params.alpha ?? 1.0;
    if (alpha <= 0.002 || params.localW <= 0 || params.localH <= 0) return;
    const fillRgba = params.fillColor
      ? parseCssColorToRgba01(params.fillColor, alpha)
      : ([0, 0, 0, 0] as const);
    const borderW = params.borderWidth ?? 0;
    const borderRgba =
      params.borderColor && borderW > 0
        ? parseCssColorToRgba01(params.borderColor, alpha)
        : ([0, 0, 0, 0] as const);
    if (fillRgba[3] <= 0.002 && borderRgba[3] <= 0.002) return;

    const idx = this.instanceCount;
    if (idx + 1 > this.capacity) {
      const nextCap = nextPowerOfTwoCapacity(this.capacity, idx + 1);
      const nextBuf = new Float32Array(nextCap * GLYPH_FLOATS_PER_INSTANCE);
      nextBuf.set(this.instanceData);
      this.capacity = nextCap;
      this.instanceData = nextBuf;
    }

    const minAxisScale = Math.max(
      0.2,
      Math.min(Math.hypot(params.tx, params.ty), Math.hypot(params.bx, params.by)),
    );
    const zoomSafe = Math.max(0.25, wb.zoom || 1);
    const aaLocalMargin = Math.min(16, 2.5 / (minAxisScale * zoomSafe));
    const pad = Math.max(2.0 + Math.max(0, borderW) * 0.5, aaLocalMargin);
    const spanW = params.localW + 2 * pad;
    const spanH = params.localH + 2 * pad;
    const originX = params.originX - params.tx * pad - params.bx * pad;
    const originY = params.originY - params.ty * pad - params.by * pad;

    const data = this.instanceData;
    const off = idx * GLYPH_FLOATS_PER_INSTANCE;
    data[off + 0] = originX;
    data[off + 1] = originY;
    data[off + 2] = params.tx * spanW;
    data[off + 3] = params.ty * spanW;
    data[off + 4] = params.bx * spanH;
    data[off + 5] = params.by * spanH;
    data[off + 6] = params.localW;
    data[off + 7] = params.localH;
    data[off + 8] = Math.max(0, params.radius ?? 0);
    data[off + 9] = Math.max(0, borderW);
    data[off + 10] = 4.0;
    data[off + 11] = pad;
    data[off + 12] = fillRgba[0];
    data[off + 13] = fillRgba[1];
    data[off + 14] = fillRgba[2];
    data[off + 15] = fillRgba[3];
    data[off + 16] = borderRgba[0];
    data[off + 17] = borderRgba[1];
    data[off + 18] = borderRgba[2];
    data[off + 19] = borderRgba[3];
    this.instanceCount = idx + 1;
  }

  /**
   * Enqueues a foreshortened planar circle/dot (`mode = 4.0`, `radius = r`) centered at
   * `(localCx, localCy)` in the caption's affine plane `(originX, originY, tx, ty, bx, by)`.
   */
  public enqueueAffineEllipse(params: {
    originX: number;
    originY: number;
    tx: number;
    ty: number;
    bx: number;
    by: number;
    localCx: number;
    localCy: number;
    r: number;
    fillColor?: string;
    borderColor?: string;
    borderWidth?: number;
    alpha?: number;
  }): void {
    const r = Math.max(0.25, params.r);
    const lx = params.localCx - r;
    const ly = params.localCy - r;
    this.enqueueAffineRoundedRect({
      originX: params.originX + params.tx * lx + params.bx * ly,
      originY: params.originY + params.ty * lx + params.by * ly,
      tx: params.tx,
      ty: params.ty,
      bx: params.bx,
      by: params.by,
      localW: r * 2,
      localH: r * 2,
      radius: r,
      fillColor: params.fillColor,
      borderColor: params.borderColor,
      borderWidth: params.borderWidth,
      alpha: params.alpha,
    });
  }

  /** Read-only snapshot of a queued instance's affine geometry and mode (used by unit tests). */
  public readQueuedInstance(index: number): {
    originX: number;
    originY: number;
    axisXx: number;
    axisXy: number;
    axisYx: number;
    axisYy: number;
    mode: number;
    localW: number;
    localH: number;
    radius: number;
    borderWidth: number;
    fillAlpha: number;
    borderAlpha: number;
  } | null {
    if (index < 0 || index >= this.instanceCount) return null;
    const off = index * GLYPH_FLOATS_PER_INSTANCE;
    const d = this.instanceData;
    return {
      originX: d[off + 0]!,
      originY: d[off + 1]!,
      axisXx: d[off + 2]!,
      axisXy: d[off + 3]!,
      axisYx: d[off + 4]!,
      axisYy: d[off + 5]!,
      localW: d[off + 6]!,
      localH: d[off + 7]!,
      radius: d[off + 8]!,
      borderWidth: d[off + 9]!,
      mode: d[off + 10]!,
      fillAlpha: d[off + 15]!,
      borderAlpha: d[off + 19]!,
    };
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
      snapPixels?: boolean;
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
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const shouldSnap =
      params.snapPixels ?? (wb.cameraMotionEnergy <= 0 && wb.dimensionMorphFrame === null);
    gl.useProgram(this.handles.program);
    gl.uniform2f(this.handles.u_viewport, physW, physH);
    gl.uniform1f(this.handles.u_dpr, params.dpr);
    gl.uniform2f(this.handles.u_pan, params.panX, params.panY);
    gl.uniform1f(this.handles.u_zoom, params.zoom);
    gl.uniform1f(this.handles.u_snapPixels, shouldSnap ? 1.0 : 0.0);

    gl.activeTexture(gl.TEXTURE0);
    sharedCanvasTextAtlas.syncMipmapsIfDirty(gl);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(this.handles.u_atlasTex, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.handles.instanceBuffer);
    const sub = this.instanceData.subarray(0, count * GLYPH_FLOATS_PER_INSTANCE);
    if (this.capacity > this.allocatedGpuCapacity || typeof gl.bufferSubData !== "function") {
      gl.bufferData(gl.ARRAY_BUFFER, this.instanceData.byteLength, gl.DYNAMIC_DRAW);
      this.allocatedGpuCapacity = this.capacity;
    }
    if (typeof gl.bufferSubData === "function") {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, sub);
    } else {
      gl.bufferData(gl.ARRAY_BUFFER, sub, gl.DYNAMIC_DRAW);
    }
    gl.bindVertexArray(this.handles.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
    gl.bindVertexArray(null);
    return true;
  }
}

export const sharedCanvasGlyphPass = new CanvasGlGlyphPass();
