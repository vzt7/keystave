// WebGL2 instanced 2D SDF box / card pass (`T2.4`): renders rest cards, pills, dots, and perimeter dashes.
import type { CanvasNodeDecoratorResult } from "../../../plugins/pluginContracts.ts";
import { nextPowerOfTwoCapacity, sharedSdfStudioRenderer } from "../../../sdfStudioRenderer.ts";
import type { WhatIfBranchDetail } from "../../../types.ts";
import { formatNodeIdHoverTooltip, formatNodeStatusHumanLabel } from "../../core/dom.ts";
import { wb } from "../../core/state.ts";
import { getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
import type { WorldCardTooltipHitBox, WorldWhatIfChipHitBox } from "../canvasTypes.ts";
import { resolveNodeClassBadgeStyle, truncateTextToWidth } from "../drawPrimitives.ts";
import { hexToRgba } from "../edgeStyling.ts";
import type { LodDetailAlphas } from "../lod.ts";
import { orderNodeEntitiesForDisplay } from "../sceneStatic.ts";
import type { CanvasThemeTokens } from "../theme/themeTypes.ts";
import { sharedCanvasAvatarPass } from "./avatarPass.ts";
import { parseCssColorToRgba01, registerGlContextLifecycleListener } from "./glContext.ts";
import { sharedCanvasGlyphPass } from "./glyphPass.ts";
import { resolveTextZoomBucket, sharedCanvasTextAtlas } from "./textAtlas.ts";

const SDF_BOX_VERTEX_SHADER = `#version 300 es
precision highp float;

// Unit quad [0..1]^2
layout(location = 0) in vec2 a_uvQuad;

// Per-instance attributes (16 floats = 4 vec4 attributes)
// a_rect: (wx, wy, ww, wh) in world coordinates
layout(location = 1) in vec4 a_rect;
// a_style: (radius, borderWidth, dashOn, dashOff) in world coordinates
layout(location = 2) in vec4 a_style;
// a_fillColor: straight RGBA
layout(location = 3) in vec4 a_fillColor;
// a_borderColor: straight RGBA
layout(location = 4) in vec4 a_borderColor;

uniform vec2 u_viewport;
uniform float u_dpr;
uniform vec2 u_pan;
uniform float u_zoom;

out vec2 v_screenPos;
flat out vec4 v_screenRect;
flat out vec4 v_stylePx;
flat out vec4 v_fillColor;
flat out vec4 v_borderColor;

void main() {
  vec2 screenOrigin = u_pan + a_rect.xy * u_zoom;
  vec2 screenSize = max(vec2(0.5), a_rect.zw * u_zoom);
  vec4 stylePx = a_style * u_zoom;
  float margin = stylePx.y < -0.001
    ? (max(2.0, -stylePx.y * 1.55) + max(0.0, stylePx.z) + 2.0)
    : max(2.0, stylePx.y * 0.75 + 1.5);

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
  v_stylePx = stylePx;
  v_fillColor = a_fillColor;
  v_borderColor = a_borderColor;
}
`;

const SDF_BOX_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_screenPos;
flat in vec4 v_screenRect;
flat in vec4 v_stylePx;
flat in vec4 v_fillColor;
flat in vec4 v_borderColor;

out vec4 fragColor;

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

float computePerimeterArcLength(vec2 p, vec2 halfSize) {
  float w = halfSize.x * 2.0;
  float h = halfSize.y * 2.0;
  float u = clamp(p.x + halfSize.x, 0.0, w);
  float v = clamp(p.y + halfSize.y, 0.0, h);
  float dTop = abs(p.y + halfSize.y);
  float dBottom = abs(p.y - halfSize.y);
  float dLeft = abs(p.x + halfSize.x);
  float dRight = abs(p.x - halfSize.x);
  float minD = min(min(dTop, dBottom), min(dLeft, dRight));
  if (dTop <= minD + 0.01) {
    return u;
  }
  if (dRight <= minD + 0.01) {
    return w + v;
  }
  if (dBottom <= minD + 0.01) {
    return w + h + (w - u);
  }
  return 2.0 * w + h + (h - v);
}

void main() {
  vec2 halfSize = v_screenRect.zw * 0.5;
  vec2 center = v_screenRect.xy + halfSize;
  vec2 p = v_screenPos - center;
  float rAbs = clamp(abs(v_stylePx.x), 0.0, min(halfSize.x, halfSize.y));
  float r = (v_stylePx.x < -0.001 && p.y > 0.0) ? 0.0 : rAbs;
  float borderW = max(0.0, v_stylePx.y);
  float dashOn = v_stylePx.z;
  float dashOff = v_stylePx.w;

  float d = sdRoundBox(p, halfSize, r);

  // Analytic soft Gaussian elevation shadow mode (encoded via negative borderWidth = -shadowBlur)
  if (v_stylePx.y < -0.001) {
    float blurPx = max(1.0, -v_stylePx.y);
    float spreadPx = v_stylePx.z;
    float dSh = sdRoundBox(p, halfSize + vec2(spreadPx), clamp(r + max(0.0, spreadPx), 0.0, min(halfSize.x, halfSize.y) + max(0.0, spreadPx)));
    float tOuter = clamp((dSh + blurPx * 0.42) / (blurPx * 1.48), 0.0, 1.0);
    float penumbra = (1.0 - tOuter) * (1.0 - tOuter) * (1.0 + 2.0 * tOuter);
    float tInner = clamp((dSh + blurPx * 0.16) / max(1.0, blurPx * 0.56), 0.0, 1.0);
    float contact = (1.0 - tInner) * (1.0 - tInner);
    float shadowMask = clamp(penumbra * 0.72 + contact * 0.28, 0.0, 1.0);
    float outA = shadowMask * v_fillColor.a;
    if (outA < 0.002) {
      discard;
    }
    fragColor = vec4(v_fillColor.rgb * outA, outA);
    return;
  }

  float fillMask = 1.0 - smoothstep(-0.6, 0.6, d);
  if (dashOn > 0.01 && borderW <= 0.01) {
    // Dashed straight line / bar mode
    float axisCoord = halfSize.x >= halfSize.y ? (v_screenPos.x - v_screenRect.x) : (v_screenPos.y - v_screenRect.y);
    float period = max(1.0, dashOn + max(0.5, dashOff));
    float phase = mod(axisCoord, period);
    fillMask *= 1.0 - smoothstep(dashOn - 0.5, dashOn + 0.5, phase);
  }

  float strokeMask = 0.0;
  if (borderW > 0.01 && v_borderColor.a > 0.001) {
    float halfB = max(0.5, borderW * 0.5);
    strokeMask = 1.0 - smoothstep(halfB - 0.6, halfB + 0.6, abs(d));
    if (dashOn > 0.01) {
      float s = computePerimeterArcLength(p, halfSize);
      float period = max(1.0, dashOn + max(0.5, dashOff));
      float phase = mod(s, period);
      strokeMask *= 1.0 - smoothstep(dashOn - 0.5, dashOn + 0.5, phase);
    }
  }

  float aFill = fillMask * v_fillColor.a;
  float aStroke = strokeMask * v_borderColor.a;
  float outA = aStroke + aFill * (1.0 - aStroke);
  if (outA < 0.003) {
    discard;
  }
  vec3 outRgb = (v_borderColor.rgb * aStroke + v_fillColor.rgb * aFill * (1.0 - aStroke)) / max(outA, 1e-4);
  fragColor = vec4(outRgb * outA, outA);
}
`;

const SDF_BOX_FLOATS_PER_INSTANCE = 16;

interface SdfBoxProgramHandles {
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  instanceBuffer: WebGLBuffer;
  u_viewport: WebGLUniformLocation | null;
  u_dpr: WebGLUniformLocation | null;
  u_pan: WebGLUniformLocation | null;
  u_zoom: WebGLUniformLocation | null;
}

export interface SdfBoxInstanceInput {
  wx: number;
  wy: number;
  ww: number;
  wh: number;
  radius?: number;
  /** Round only the top-left and top-right corners while keeping the bottom edge flat. */
  topCornersOnly?: boolean;
  /** Analytic soft Gaussian shadow blur radius (world units); when > 0 renders a soft shadow instead of a hard box. */
  shadowBlur?: number;
  /** Optional spread (world units) for analytic soft shadow mode. */
  shadowSpread?: number;
  fillColor?: string;
  borderColor?: string;
  borderWidth?: number;
  dashOn?: number;
  dashOff?: number;
  alpha?: number;
}

export class CanvasGlSdfBoxPass {
  private boundGl: WebGL2RenderingContext | null = null;
  private handles: SdfBoxProgramHandles | null = null;
  private capacity = 512;
  private allocatedGpuCapacity = 0;
  private instanceData = new Float32Array(512 * SDF_BOX_FLOATS_PER_INSTANCE);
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
    const vs = compile(gl.VERTEX_SHADER, SDF_BOX_VERTEX_SHADER);
    const fs = compile(gl.FRAGMENT_SHADER, SDF_BOX_FRAGMENT_SHADER);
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
    const stride = SDF_BOX_FLOATS_PER_INSTANCE * 4;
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
    };
    return true;
  }

  private ensureCapacity(requiredInstances: number): void {
    if (requiredInstances <= this.capacity) return;
    const nextCap = nextPowerOfTwoCapacity(this.capacity, requiredInstances);
    const nextBuf = new Float32Array(nextCap * SDF_BOX_FLOATS_PER_INSTANCE);
    nextBuf.set(this.instanceData.subarray(0, this.instanceCount * SDF_BOX_FLOATS_PER_INSTANCE));
    this.capacity = nextCap;
    this.instanceData = nextBuf;
  }

  public enqueueBox(input: SdfBoxInstanceInput): void {
    const alpha = input.alpha ?? 1;
    if (alpha <= 0.002 || input.ww <= 0 || input.wh <= 0) return;
    const fillRgba = input.fillColor
      ? parseCssColorToRgba01(input.fillColor, alpha)
      : ([0, 0, 0, 0] as const);
    const borderRgba =
      input.borderColor && (input.borderWidth ?? 0) > 0
        ? parseCssColorToRgba01(input.borderColor, alpha)
        : ([0, 0, 0, 0] as const);
    if (fillRgba[3] <= 0.002 && borderRgba[3] <= 0.002) return;

    const idx = this.instanceCount;
    this.ensureCapacity(idx + 1);
    const base = idx * SDF_BOX_FLOATS_PER_INSTANCE;
    const buf = this.instanceData;

    buf[base + 0] = input.wx;
    buf[base + 1] = input.wy;
    buf[base + 2] = input.ww;
    buf[base + 3] = input.wh;

    const rawRadius = Math.max(0, input.radius ?? 0);
    const shadowBlur = input.shadowBlur ?? 0;
    buf[base + 4] = input.topCornersOnly ? -rawRadius : rawRadius;
    buf[base + 5] = shadowBlur > 0 ? -shadowBlur : (input.borderWidth ?? 0);
    buf[base + 6] = shadowBlur > 0 ? (input.shadowSpread ?? 0) : (input.dashOn ?? 0);
    buf[base + 7] = shadowBlur > 0 ? 0 : (input.dashOff ?? 0);

    buf[base + 8] = fillRgba[0];
    buf[base + 9] = fillRgba[1];
    buf[base + 10] = fillRgba[2];
    buf[base + 11] = fillRgba[3];

    buf[base + 12] = borderRgba[0];
    buf[base + 13] = borderRgba[1];
    buf[base + 14] = borderRgba[2];
    buf[base + 15] = borderRgba[3];

    this.instanceCount = idx + 1;
  }

  public enqueueCircle(params: {
    cx: number;
    cy: number;
    r: number;
    fillColor?: string;
    borderColor?: string;
    borderWidth?: number;
    alpha?: number;
  }): void {
    this.enqueueBox({
      wx: params.cx - params.r,
      wy: params.cy - params.r,
      ww: params.r * 2,
      wh: params.r * 2,
      radius: params.r,
      fillColor: params.fillColor,
      borderColor: params.borderColor,
      borderWidth: params.borderWidth,
      alpha: params.alpha,
    });
  }

  public flush(
    gl: WebGL2RenderingContext,
    params: {
      viewportW: number;
      viewportH: number;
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

    const count = this.instanceCount;
    const physW = Math.max(1, Math.round(params.viewportW * params.dpr));
    const physH = Math.max(1, Math.round(params.viewportH * params.dpr));

    gl.bindFramebuffer(gl.FRAMEBUFFER, sharedSdfStudioRenderer.getTargetFramebuffer());
    gl.viewport(0, 0, physW, physH);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.handles.program);
    gl.uniform2f(this.handles.u_viewport, physW, physH);
    gl.uniform1f(this.handles.u_dpr, params.dpr);
    gl.uniform2f(this.handles.u_pan, params.panX, params.panY);
    gl.uniform1f(this.handles.u_zoom, params.zoom);

    gl.bindVertexArray(this.handles.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.handles.instanceBuffer);
    const sub = this.instanceData.subarray(0, count * SDF_BOX_FLOATS_PER_INSTANCE);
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

export const sharedCanvasCardPass2D = new CanvasGlSdfBoxPass();

const SANS_FONT_TYPE = `600 10.6px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
const MONO_FONT_ID_FAINT = `500 9.0px "JetBrains Mono", "SF Mono", monospace`;
const MONO_FONT_TYPE = `500 9.8px "JetBrains Mono", "SF Mono", "PingFang SC", monospace`;
const MONO_FONT_FOOTER = `600 9.8px "JetBrains Mono", "SF Mono", monospace`;
const MONO_FONT_SRC = `600 8.8px "JetBrains Mono", "SF Mono", monospace`;
const MONO_FONT_BADGE = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
const SANS_FONT_PREVIEW = `450 11.2px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;

export interface RestCardGlRenderInput {
  cleanId: string;
  node: {
    branch_id: string;
    class?: string;
    content: string;
    line_number: number;
  };
  effectiveStatus: string;
  meta: {
    resolvedTypeZh: string;
    resolvedTypeEn: string;
    dateLabel: string;
    linkedSourceCount: number;
    entities?: readonly string[];
  };
  projectId?: string | null;
  activeEntitySpotlightName?: string | null;
  isHighlightedEntity?: boolean;
  nodeWeight: number;
  hoverLift: number;
  emphMix: number;
  restCardW: number;
  restCardH: number;
  worldBoxX: number;
  worldBoxY: number;
  baseAlpha: number;
  isOtherDoc: boolean;
  isEmphasized: boolean;
  accent: string;
  cardFillHex: string;
  headerFillHex: string;
  cornerRadius: number;
  borderAlpha: number;
  ink: Pick<CanvasThemeTokens, "ink.primary" | "ink.body" | "ink.muted"> &
    Partial<Pick<CanvasThemeTokens, "ink.faint">>;
  pivotBranches: WhatIfBranchDetail[];
  decorators: CanvasNodeDecoratorResult[];
  previewW: number;
  allowBadgeHits: boolean;
  whatIfHits: WorldWhatIfChipHitBox[];
  emitIdTooltip?: boolean;
  tooltipHits?: WorldCardTooltipHitBox[];
  lodAlphas: LodDetailAlphas;
}

/**
 * Enqueues a single 2D rest card (`smoothExpand <= 0.01`) into `sharedCanvasCardPass2D`
 * and `sharedCanvasGlyphPass`.
 */
export function enqueueRestNodeCardGl2D(
  gl: WebGL2RenderingContext,
  measureCtx: CanvasRenderingContext2D,
  input: RestCardGlRenderInput,
  dpr: number,
): void {
  const {
    cleanId,
    node,
    effectiveStatus,
    meta,
    projectId,
    activeEntitySpotlightName,
    isHighlightedEntity,
    nodeWeight,
    hoverLift,
    emphMix,
    restCardW: w,
    restCardH: h,
    worldBoxX: x,
    worldBoxY: y,
    baseAlpha,
    isOtherDoc,
    isEmphasized,
    accent,
    cardFillHex,
    headerFillHex,
    cornerRadius,
    borderAlpha,
    ink,
    pivotBranches,
    decorators,
    previewW,
    allowBadgeHits,
    whatIfHits,
    emitIdTooltip,
    tooltipHits,
    lodAlphas,
  } = input;

  if (baseAlpha <= 0.005) return;
  const nodeBranchToken = getWhatIfBranchVisualToken(node.branch_id);
  const bucket = resolveTextZoomBucket(wb.zoom, dpr);

  // 1. Analytic soft elevation drop shadow (subtle grounded ambient shadow + deep lift shadow on hover/hub)
  if (lodAlphas.fullAlpha > 0.01 && !isOtherDoc) {
    const liftNorm = Math.max(0, Math.min(1, hoverLift / 4));
    const shadowAlpha = Math.min(
      0.66,
      (0.24 + nodeWeight * 0.14 + liftNorm * 0.28) * lodAlphas.fullAlpha,
    );
    const shadowBlur = 8.5 + nodeWeight * 4.0 + liftNorm * 10.5;
    const shadowOffsetY = 3.2 + nodeWeight * 1.4 + liftNorm * 4.2;
    sharedCanvasCardPass2D.enqueueBox({
      wx: x,
      wy: y + shadowOffsetY,
      ww: w,
      wh: h,
      radius: cornerRadius,
      shadowBlur,
      shadowSpread: -0.5,
      fillColor: `rgba(0, 0, 0, ${shadowAlpha.toFixed(3)})`,
      alpha: baseAlpha,
    });
  }

  // 2. Card Body Fill, Flush Top-Rounded Header Band & Single 4-Sided Perimeter Border
  const bodyFill = isOtherDoc
    ? "#0E0E13"
    : nodeBranchToken.isWhatIf
      ? nodeBranchToken.cardSurfaceTint
      : cardFillHex;
  const hdrH = 22;
  const hdrFill = isOtherDoc
    ? "#13131A"
    : nodeBranchToken.isWhatIf
      ? nodeBranchToken.cardHeaderTint
      : headerFillHex;
  const hasHeaderBand = hdrFill !== "rgba(0, 0, 0, 0)";
  const ringDec = !isOtherDoc
    ? decorators.find((dec) => Boolean(dec.ringPulse || dec.ring))
    : undefined;
  const ringAccent = ringDec ? (ringDec.ring?.colorHex ?? ringDec.colorHex ?? accent) : null;
  const ringDashed = Boolean(ringDec?.ring?.dashed);

  const perimeterBorderColor =
    nodeBranchToken.isWhatIf && !isOtherDoc
      ? hexToRgba(nodeBranchToken.accentHex, 0.72 + emphMix * 0.28)
      : isOtherDoc
        ? "rgba(255, 255, 255, 0.06)"
        : ringAccent
          ? emphMix > 0.15
            ? ringAccent
            : hexToRgba(ringAccent, 0.62 + nodeWeight * 0.22)
          : lodAlphas.reducedAlpha <= 0.01
            ? hexToRgba(accent, 0.55 + nodeWeight * 0.25)
            : emphMix > 0.15
              ? accent
              : effectiveStatus === "falsified" || effectiveStatus === "stale"
                ? hexToRgba(accent, 0.56)
                : `rgba(255, 255, 255, ${(borderAlpha + 0.065 + nodeWeight * 0.12).toFixed(3)})`;
  const perimeterBorderWidth =
    nodeBranchToken.isWhatIf && !isOtherDoc
      ? 1.2 + emphMix * 0.75
      : 1 + nodeWeight * 0.38 + emphMix * 0.75;
  const perimeterDashOn =
    nodeBranchToken.isWhatIf && !isOtherDoc
      ? (nodeBranchToken.dashPattern2d[0] ?? 6)
      : ringDashed
        ? 4
        : 0;
  const perimeterDashOff =
    nodeBranchToken.isWhatIf && !isOtherDoc
      ? (nodeBranchToken.dashPattern2d[1] ?? 3.5)
      : ringDashed
        ? 3
        : 0;

  if (!hasHeaderBand) {
    sharedCanvasCardPass2D.enqueueBox({
      wx: x,
      wy: y,
      ww: w,
      wh: h,
      radius: cornerRadius,
      fillColor: bodyFill,
      borderColor: perimeterBorderColor,
      borderWidth: perimeterBorderWidth,
      dashOn: perimeterDashOn,
      dashOff: perimeterDashOff,
      alpha: baseAlpha,
    });
  } else {
    sharedCanvasCardPass2D.enqueueBox({
      wx: x,
      wy: y,
      ww: w,
      wh: h,
      radius: cornerRadius,
      fillColor: bodyFill,
      alpha: baseAlpha,
    });
    sharedCanvasCardPass2D.enqueueBox({
      wx: x,
      wy: y,
      ww: w,
      wh: hdrH,
      radius: cornerRadius,
      topCornersOnly: true,
      fillColor: hdrFill,
      alpha: baseAlpha,
    });
    // Subtle 1px top-edge specular catch-light matching Editorial Obsidian elevation (`DESIGN.md`)
    if (!isOtherDoc && lodAlphas.reducedAlpha > 0.01) {
      sharedCanvasCardPass2D.enqueueBox({
        wx: x + Math.min(cornerRadius, 6),
        wy: y + 1,
        ww: Math.max(8, w - Math.min(cornerRadius, 6) * 2),
        wh: 1,
        fillColor: `rgba(255, 255, 255, ${(0.062 + emphMix * 0.05).toFixed(3)})`,
        alpha: baseAlpha * lodAlphas.reducedAlpha,
      });
    }
    sharedCanvasCardPass2D.enqueueBox({
      wx: x,
      wy: y,
      ww: w,
      wh: h,
      radius: cornerRadius,
      borderColor: perimeterBorderColor,
      borderWidth: perimeterBorderWidth,
      dashOn: perimeterDashOn,
      dashOff: perimeterDashOff,
      alpha: baseAlpha,
    });
  }

  // 3. Category Badge Dot (solid / bullseye / ring_dot / hollow per NodeClass)
  const dotCx = x + 11.5;
  const dotCy = y + hdrH * 0.5 + 0.5;
  const dotR = 3.3 + nodeWeight * 1.1;
  const badgeStyle =
    effectiveStatus !== "active" || nodeBranchToken.isWhatIf
      ? "solid"
      : resolveNodeClassBadgeStyle(node.class);
  if (badgeStyle === "solid") {
    sharedCanvasCardPass2D.enqueueCircle({
      cx: dotCx,
      cy: dotCy,
      r: dotR,
      fillColor: accent,
      alpha: baseAlpha,
    });
  } else {
    sharedCanvasCardPass2D.enqueueCircle({
      cx: dotCx,
      cy: dotCy,
      r: dotR,
      borderColor: accent,
      borderWidth: badgeStyle === "hollow" ? 1.35 : 1.2,
      alpha: baseAlpha,
    });
    if (badgeStyle === "bullseye" || badgeStyle === "ring_dot") {
      sharedCanvasCardPass2D.enqueueCircle({
        cx: dotCx,
        cy: dotCy,
        r: dotR * (badgeStyle === "bullseye" ? 0.44 : 0.34),
        fillColor: accent,
        alpha: baseAlpha,
      });
    }
  }

  if (lodAlphas.reducedAlpha <= 0.01) {
    return;
  }

  // 6. Reduced-LOD Header Labels (`resolvedType` primary + faint `#cleanId` secondary packed in one RG8 tile, plus `dateLabel`)
  const reducedAlpha = baseAlpha * lodAlphas.reducedAlpha;
  const resolvedType2d = wb.currentLang === "zh" ? meta.resolvedTypeZh : meta.resolvedTypeEn;
  const idLabel = `#${cleanId}`;
  measureCtx.font = SANS_FONT_TYPE;
  const typeTextW = measureCtx.measureText(resolvedType2d).width;
  measureCtx.font = MONO_FONT_ID_FAINT;
  const idTextW = measureCtx.measureText(idLabel).width;
  const headerMaxW = Math.max(48, w - (meta.dateLabel ? 70 : 30));
  const typeColor = isOtherDoc
    ? "#71717A"
    : nodeBranchToken.isWhatIf
      ? nodeBranchToken.textHex
      : ink["ink.primary"];
  const idColor = isOtherDoc ? "#52525B" : (ink["ink.faint"] ?? ink["ink.muted"]);
  const showIdInHeader = typeTextW + 5 + 16 < headerMaxW;
  const hdrLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
    text: resolvedType2d,
    font: SANS_FONT_TYPE,
    fontSizePx: 10.6,
    maxWidth: headerMaxW,
    maxLines: 1,
    bucket,
    ...(showIdInHeader
      ? {
          secondaryText: idLabel,
          secondaryFont: MONO_FONT_ID_FAINT,
          secondaryOffsetX: 1 + 5 + typeTextW,
          secondaryOffsetY: 10.6,
        }
      : {}),
  });
  sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
    x: x + 20 - 1,
    y: y + 15.8 - 10.6,
    w: hdrLookup.logicalW,
    h: hdrLookup.logicalH,
    lookup: hdrLookup,
    primaryColor: typeColor,
    primaryAlpha: reducedAlpha,
    secondaryColor: idColor,
    secondaryAlpha: reducedAlpha * 0.68,
  });

  if (emitIdTooltip && tooltipHits && !isOtherDoc && showIdInHeader) {
    const tipText = formatNodeIdHoverTooltip(cleanId, {
      includeContent: false,
      includePurpose: true,
      preferredBranchId: node.branch_id,
    });
    if (tipText) {
      const idStartX = x + 20 + typeTextW + 3;
      const clampedW = Math.max(18, Math.min(idTextW + 6, x + 20 + headerMaxW - idStartX + 4));
      tooltipHits.push({
        key: `card-id-tip-2d::${cleanId}::${node.branch_id}`,
        node_id: cleanId,
        text: tipText,
        wx: idStartX,
        wy: y + 3,
        ww: clampedW,
        wh: 16,
      });
    }
  }

  if (meta.dateLabel && lodAlphas.fullAlpha > 0.01) {
    measureCtx.font = MONO_FONT_TYPE;
    const dw = measureCtx.measureText(meta.dateLabel).width;
    const dateLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
      text: meta.dateLabel,
      font: MONO_FONT_TYPE,
      fontSizePx: 9.8,
      maxWidth: Math.max(24, dw + 6),
      maxLines: 1,
      bucket,
    });
    sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
      x: x + w - dw - 9 - 1,
      y: y + 16 - 9.8,
      w: dateLookup.logicalW,
      h: dateLookup.logicalH,
      lookup: dateLookup,
      primaryColor: ink["ink.muted"],
      primaryAlpha: reducedAlpha * lodAlphas.fullAlpha,
    });
  }

  // 7. Body Text: 1-line readable summary at Reduced LOD, expanding to 2-line preview at Full LOD
  const fullAlpha = baseAlpha * lodAlphas.fullAlpha;
  const maxBodyLines =
    lodAlphas.fullAlpha > 0.01 ? (36.5 + 14.0 < h - 18 ? 2 : 1) : 1;
  const bodyAlpha =
    lodAlphas.fullAlpha > 0.01 ? Math.max(fullAlpha, reducedAlpha * 0.9) : reducedAlpha * 0.9;
  const bodyLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
    text: node.content,
    font: SANS_FONT_PREVIEW,
    fontSizePx: 11.2,
    lineHeightPx: 14.0,
    maxWidth: previewW,
    maxLines: maxBodyLines,
    bucket,
  });
  sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
    x: x + 12 - 1,
    y: y + 36.5 - 11.2,
    w: bodyLookup.logicalW,
    h: bodyLookup.logicalH,
    lookup: bodyLookup,
    primaryColor: isOtherDoc || effectiveStatus === "falsified" ? "#71717A" : ink["ink.primary"],
    primaryAlpha: bodyAlpha,
  });

  if (lodAlphas.fullAlpha <= 0.01) {
    return;
  }

  for (let i = 0; i < decorators.length; i++) {
    const dec = decorators[i]!;
    const badgeText = dec.badgeText ?? dec.badge?.text;
    if (!badgeText) continue;
    const badgeAccent = dec.colorHex ?? dec.badge?.accentHex ?? accent;
    measureCtx.font = MONO_FONT_BADGE;
    const bW = measureCtx.measureText(badgeText).width + 12;
    const bX = x + w - bW - 44;
    const bY = y + 3.5;
    sharedCanvasCardPass2D.enqueueBox({
      wx: bX,
      wy: bY,
      ww: bW,
      wh: 15,
      radius: 3.5,
      fillColor: hexToRgba(badgeAccent, 0.22),
      alpha: fullAlpha,
    });
    const badgeLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
      text: badgeText,
      font: MONO_FONT_BADGE,
      fontSizePx: 8.5,
      maxWidth: bW,
      maxLines: 1,
      bucket,
    });
    sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
      x: bX + 6 - 1,
      y: bY + 11 - 8.5,
      w: badgeLookup.logicalW,
      h: badgeLookup.logicalH,
      lookup: badgeLookup,
      primaryColor: dec.colorHex ?? dec.badge?.accentHex ?? "#FAF9F5",
      primaryAlpha: fullAlpha,
    });
  }

  // Footer Status: keep alerts (`stale` / `falsified`) and counterfactual branches vivid,
  // while calming healthy active status labels to muted ink so the header badge & alerts lead.
  const statusText = formatNodeStatusHumanLabel(effectiveStatus, wb.currentLang);
  const isStatusAlertOrBranch =
    effectiveStatus === "stale" || effectiveStatus === "falsified" || nodeBranchToken.isWhatIf;
  const statusLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
    text: statusText,
    font: MONO_FONT_FOOTER,
    fontSizePx: 9.8,
    maxWidth: 96,
    maxLines: 1,
    bucket,
  });
  sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
    x: x + 12 - 1,
    y: y + h - 6.5 - 9.8,
    w: statusLookup.logicalW,
    h: statusLookup.logicalH,
    lookup: statusLookup,
    primaryColor: isStatusAlertOrBranch ? accent : ink["ink.muted"],
    primaryAlpha: fullAlpha * (isStatusAlertOrBranch ? 1.0 : 0.78),
  });

  let footerRightTagX = x + w - 36;
  const srcCount = meta.linkedSourceCount;
  if (srcCount > 0) {
    const srcTag = srcCount > 1 ? `SRC×${srcCount}` : "SRC";
    footerRightTagX -= 38;
    sharedCanvasCardPass2D.enqueueBox({
      wx: footerRightTagX,
      wy: y + h - 17,
      ww: 36,
      wh: 13.5,
      radius: 3,
      fillColor: isOtherDoc ? "rgba(113, 113, 122, 0.14)" : "rgba(129, 140, 248, 0.18)",
      alpha: fullAlpha,
    });
    const srcLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
      text: srcTag,
      font: MONO_FONT_SRC,
      fontSizePx: 8.8,
      maxWidth: 36,
      maxLines: 1,
      bucket,
    });
    sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
      x: footerRightTagX + 5 - 1,
      y: y + h - 7 - 8.8,
      w: srcLookup.logicalW,
      h: srcLookup.logicalH,
      lookup: srcLookup,
      primaryColor: isOtherDoc ? "#71717A" : "#A5B4FC",
      primaryAlpha: fullAlpha,
    });
  }

  if (nodeBranchToken.isWhatIf) {
    measureCtx.font = MONO_FONT_BADGE;
    const wiLabel = nodeBranchToken.badgeText;
    const pillW = Math.min(92, Math.max(38, measureCtx.measureText(wiLabel).width + 17));
    footerRightTagX -= pillW + 4;
    sharedCanvasCardPass2D.enqueueBox({
      wx: footerRightTagX,
      wy: y + h - 17,
      ww: pillW,
      wh: 13.5,
      radius: 3.5,
      fillColor: isOtherDoc ? "rgba(113, 113, 122, 0.14)" : nodeBranchToken.badgeBg,
      alpha: fullAlpha,
    });
    sharedCanvasCardPass2D.enqueueCircle({
      cx: footerRightTagX + 6,
      cy: y + h - 10.2,
      r: 2.0,
      fillColor: isOtherDoc ? "#71717A" : nodeBranchToken.accentHex,
      alpha: fullAlpha,
    });
    const fittedWi = truncateTextToWidth(measureCtx, wiLabel, pillW - 12);
    const wiLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
      text: fittedWi,
      font: MONO_FONT_BADGE,
      fontSizePx: 8.5,
      maxWidth: pillW - 10,
      maxLines: 1,
      bucket,
    });
    sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
      x: footerRightTagX + 10.5 - 1,
      y: y + h - 7 - 8.5,
      w: wiLookup.logicalW,
      h: wiLookup.logicalH,
      lookup: wiLookup,
      primaryColor: isOtherDoc ? "#71717A" : nodeBranchToken.textHex,
      primaryAlpha: fullAlpha,
    });
    if (allowBadgeHits) {
      whatIfHits.push({
        key: `whatif-node-badge-2d::${cleanId}::${node.branch_id}`,
        node_id: cleanId,
        owner_branch_id: node.branch_id,
        branch_id: node.branch_id,
        action: "switch-branch",
        wx: footerRightTagX,
        wy: y + h - 17,
        ww: pillW,
        wh: 13.5,
      });
    }
  } else if (pivotBranches.length > 0) {
    const primaryPivotToken = getWhatIfBranchVisualToken(pivotBranches[0]!.branch_id);
    const wiTag = `⑂ ${pivotBranches.length}`;
    footerRightTagX -= 32;
    sharedCanvasCardPass2D.enqueueBox({
      wx: footerRightTagX,
      wy: y + h - 17,
      ww: 29,
      wh: 13.5,
      radius: 3.5,
      fillColor: isOtherDoc ? "rgba(113, 113, 122, 0.14)" : primaryPivotToken.badgeBg,
      alpha: fullAlpha,
    });
    const pivotLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
      text: wiTag,
      font: MONO_FONT_SRC,
      fontSizePx: 8.8,
      maxWidth: 29,
      maxLines: 1,
      bucket,
    });
    sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
      x: footerRightTagX + 5 - 1,
      y: y + h - 7 - 8.8,
      w: pivotLookup.logicalW,
      h: pivotLookup.logicalH,
      lookup: pivotLookup,
      primaryColor: isOtherDoc ? "#71717A" : primaryPivotToken.textHex,
      primaryAlpha: fullAlpha,
    });
    if (allowBadgeHits) {
      whatIfHits.push({
        key: `whatif-badge-2d::${cleanId}`,
        node_id: cleanId,
        owner_branch_id: node.branch_id,
        branch_id: pivotBranches[0]!.branch_id,
        action: "switch-branch",
        wx: footerRightTagX,
        wy: y + h - 17,
        ww: 29,
        wh: 13.5,
      });
    }
  }

  const lineLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
    text: `L${node.line_number}`,
    font: MONO_FONT_FOOTER,
    fontSizePx: 9.8,
    maxWidth: 36,
    maxLines: 1,
    bucket,
  });
  sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
    x: x + w - 30 - 1,
    y: y + h - 6.5 - 9.8,
    w: lineLookup.logicalW,
    h: lineLookup.logicalH,
    lookup: lineLookup,
    primaryColor: ink["ink.muted"],
    primaryAlpha: fullAlpha,
  });

  // Full-LOD Footer Entity Avatars (up to 2 compact 13.5px rounded-square avatars + `+N`, spotlight entity pinned first)
  const rawEntities = meta.entities;
  if (rawEntities && rawEntities.length > 0 && !isOtherDoc) {
    measureCtx.font = MONO_FONT_FOOTER;
    const statusTextW = measureCtx.measureText(statusText).width;
    const leftLimit = x + 12 + statusTextW + 7;
    const rightLimit = footerRightTagX - 5;
    const availW = rightLimit - leftLimit;
    const avatarSz = 13.5;
    const avatarGap = 2.5;
    const moreW = 18;
    if (availW >= avatarSz) {
      const ordered = orderNodeEntitiesForDisplay(rawEntities, activeEntitySpotlightName);
      let shownCount = 1;
      if (ordered.length >= 2) {
        const twoNeed = avatarSz * 2 + avatarGap + (ordered.length > 2 ? 3 + moreW : 0);
        if (availW >= twoNeed) {
          shownCount = 2;
        } else if (ordered.length === 2 && availW >= avatarSz * 2 + avatarGap) {
          shownCount = 2;
        }
      }
      const overflowCount = ordered.length - shownCount;
      const avatarAlpha = fullAlpha * (isEmphasized || isHighlightedEntity ? 1.0 : 0.88);
      const avatarY = y + h - 17;
      for (let i = 0; i < shownCount; i++) {
        const entName = ordered[i]!;
        sharedCanvasAvatarPass.enqueueAvatar(gl, {
          wx: leftLimit + i * (avatarSz + avatarGap),
          wy: avatarY,
          size: avatarSz,
          radius: 3.5,
          borderWidth: 0,
          alpha: avatarAlpha,
          projectId,
          entityName: entName,
        });
      }
      if (overflowCount > 0) {
        const moreX = leftLimit + shownCount * avatarSz + Math.max(0, shownCount - 1) * avatarGap + 3;
        if (moreX + 14 <= rightLimit) {
          const moreLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
            text: `+${overflowCount}`,
            font: MONO_FONT_BADGE,
            fontSizePx: 8.5,
            maxWidth: moreW,
            maxLines: 1,
            bucket,
          });
          sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
            x: moreX - 1,
            y: y + h - 7 - 8.5,
            w: moreLookup.logicalW,
            h: moreLookup.logicalH,
            lookup: moreLookup,
            primaryColor: ink["ink.muted"],
            primaryAlpha: avatarAlpha,
          });
        }
      }
    }
  }
}
