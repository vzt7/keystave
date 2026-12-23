// WebGL2 instanced edge strip and particle / chevron / ring sprite pass (T2.2).
import type { KeystaveCameraRig3D } from "../../../cameraRig3d.ts";
import type { WorldArch3D } from "../edgeSplines.ts";
import { nextPowerOfTwoCapacity, sharedSdfStudioRenderer } from "../../../sdfStudioRenderer.ts";
import {
  EDGE_PARTICLE_SPEED,
  type EdgeEndpointColorPair,
  type EdgeEndpointFadeProfile,
  EDGE_CHEVRON_T,
  EDGE_RELATION_MARK_T,
  edgeParticlePhaseAt,
  packetEdgeColors,
  packetStreamAlpha,
  sampleEdgeFadeAlphaAtT,
} from "../edgeStyling.ts";
import { WireEndpointTexture, type WireEndpoint } from "./edgeEndpoints.ts";
import { batchColorRgb01, registerGlContextLifecycleListener } from "./glContext.ts";
import {
  EDGE_SPRITE_FRAGMENT_SHADER,
  EDGE_STRIP_FRAGMENT_SHADER,
} from "./shaders/edge.frag.glsl.ts";
import {
  EDGE_SPRITE_VERTEX_SHADER,
  EDGE_STRIP_VERTEX_SHADER,
} from "./shaders/edge.vert.glsl.ts";

export type EdgeSegmentTier = 8 | 16 | 32;

/**
 * Selects the cubic Bezier tessellation tier (8 / 16 / 32 segments) from the edge's approximate
 * screen-space length (`px`).
 */
export function resolveEdgeSegmentTier(screenLengthPx: number, coarse = false): EdgeSegmentTier {
  if (coarse) return 8;
  if (screenLengthPx < 120) return 8;
  if (screenLengthPx < 360) return 16;
  return 32;
}

/**
 * Evaluates the exact GPU vertex-shader comet particle phase (`t` in `[0, 1)`), matching
 * `edgeParticlePhaseAt(animTick, phaseOffset)` on the CPU (PIT-26).
 */
export function evaluateGpuCometParticlePhase(
  animTick: number,
  phaseOffset = 0,
  trailIdx = 0,
): number {
  const headPhase = edgeParticlePhaseAt(animTick, phaseOffset);
  const trailOff = trailIdx * 0.026;
  const p = (headPhase - trailOff) % 1.0;
  return p < 0 ? p + 1.0 : p;
}

export function encodeCometSpriteExtra(
  trailIdx: number,
  targetParticleWeight: number,
  is3dMode: boolean,
): number {
  const clampedTrail = Math.max(0, Math.min(3, Math.round(trailIdx)));
  const quantizedTargetW = Math.max(0, Math.min(100, Math.round(targetParticleWeight * 100)));
  const modeBit = is3dMode ? 128 : 0;
  return clampedTrail + 4 * (quantizedTargetW + modeBit);
}

export function measureEdgeStrip(
  sx: number, sy: number, c1x: number, c1y: number,
  c2x: number, c2y: number, tx: number, ty: number,
): number {
  const chordLen = Math.hypot(tx - sx, ty - sy);
  const ctrlLen =
    Math.hypot(c1x - sx, c1y - sy) +
    Math.hypot(c2x - c1x, c2y - c1y) +
    Math.hypot(tx - c2x, ty - c2y);
  return Math.max(1, (chordLen + ctrlLen) * 0.5);
}

export interface GlEdgeCamera {
  rig: KeystaveCameraRig3D;
  minDepth: number;
  depthSpan: number;
  coreWidth: number;
  neutralRgb?: [number, number, number];
  /** Identity changes if any instance (including order or tier) changes. */
  staticBatch?: object;
  endpoints?: readonly (WireEndpoint | undefined)[];
  steady?: { scene: object; frame: number; order: Uint32Array };
}

/** Owned by one background world arch while its geometry and pigments match. */
export interface GlStillStrip {
  cached?: GlCachedStrip;
  /** Invalidated data can be overwritten after the new arch has been packed. */
  spare?: GlCachedStrip;
}

export interface GlCachedStrip {
  /** Immutable geometry. The five dynamic style fields below can change in place. */
  packedFrame?: object;
  packedSlot?: number;
  /** Solid background strips can index the two current crowns and spot mixes.
   * Sign selects dim/rest and magnitude 2 marks an associative link. */
  background?: {
    source: number;
    target: number;
    sourceWeight: number;
    targetWeight: number;
    mode: number;
  };
  coarse?: boolean;
  data: Float32Array;
  length: number;
  colors: GlEdgeInstanceInput["colors"];
  fadeProfile: EdgeEndpointFadeProfile;
  widthScale: number;
  smoothHighlight: number;
}

/** Only solid strips can reuse the dash period slot for an endpoint index. */
export function supportsIndexedEndpoints(strip: GlCachedStrip): boolean {
  return strip.data[22] === 0;
}

export interface GlEdgeInstanceInput {
  /** Minimal 3D only. coreWidth is the base before applying the theme and highlight. */
  world?: WorldArch3D;
  widthScale?: number;
  /** 0 keeps fixed colors. Codes 1..4 encode the two alert endpoint bits plus one. */
  tintCode?: number;
  /** Reuse the projected length while the camera and arch stay fixed. */
  still?: GlStillStrip;
  /** Minimal background strip while navigating a dense 3D view. */
  coarse?: boolean;
  depthAlphaScale?: number;
  sx: number;
  sy: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  tx: number;
  ty: number;
  colors: EdgeEndpointColorPair & {
    startRgb?: [number, number, number];
    endRgb?: [number, number, number];
  };
  fadeProfile: EdgeEndpointFadeProfile;
  coreWidth: number;
  coreAlphaScale: number;
  auraWidth: number;
  auraAlpha: number;
  ribbonWidth: number;
  ribbonAlpha: number;
  dashPeriod: number;
  dashDuty: number;
  dashPhase: number;
  smoothHighlight: number;
  smoothParticle: number;
  edgeTemporalPresence: number;
  allowParticles: boolean;
  particleStyle: "comet" | "packet" | "none";
  particleTintHex?: string;
  phaseOffset: number;
  showChevron: boolean;
  chevronLen: number;
  chevronStrokeWidth: number;
  /** Negative relation mark near the target (`resolveEdgeRelationStyle(...).terminal`). */
  relationMark: "none" | "cross" | "bar";
  relationMarkSize: number;
  showForkOriginRing: boolean;
  forkRingRadius: number;
  show3dTerminals: boolean;
  terminalRadius: number;
}

const STRIP_FLOATS_PER_INSTANCE = 32;
const SPRITE_FLOATS_PER_INSTANCE = 20;

interface EdgeStripProgramHandles {
  program: WebGLProgram;
  u_focus: WebGLUniformLocation | null;
  u_right: WebGLUniformLocation | null;
  u_down: WebGLUniformLocation | null;
  u_depth: WebGLUniformLocation | null;
  u_edgeStyle: WebGLUniformLocation | null;
  u_endpoints: WebGLUniformLocation | null;
  u_neutral: WebGLUniformLocation | null;
  vaoByTier: Record<EdgeSegmentTier, WebGLVertexArrayObject>;
  instanceBufferByTier: Record<EdgeSegmentTier, WebGLBuffer>;
  u_viewport: WebGLUniformLocation | null;
  u_dpr: WebGLUniformLocation | null;
  u_pan: WebGLUniformLocation | null;
  u_zoom: WebGLUniformLocation | null;
  u_time: WebGLUniformLocation | null;
  u_hdrOutput: WebGLUniformLocation | null;
}

interface EdgeSpriteProgramHandles {
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  instanceBuffer: WebGLBuffer;
  u_viewport: WebGLUniformLocation | null;
  u_dpr: WebGLUniformLocation | null;
  u_pan: WebGLUniformLocation | null;
  u_zoom: WebGLUniformLocation | null;
  u_time: WebGLUniformLocation | null;
  u_hdrOutput: WebGLUniformLocation | null;
}

/** Each adjacent pair of segments shares both vertices at its joint. */
export function buildStripVertices(segments: EdgeSegmentTier): Float32Array {
  const out = new Float32Array((segments + 1) * 4);
  for (let i = 0; i <= segments; i++) {
    out[i * 4] = out[i * 4 + 2] = i / segments;
    out[i * 4 + 1] = -1;
    out[i * 4 + 3] = 1;
  }
  return out;
}

export class CanvasGlEdgePass {
  private residentBatch?: object;
  private endpointTexture = new WireEndpointTexture();
  private usesEndpoints = false;
  private steady?: GlEdgeCamera["steady"];
  private steadyZoom = 0;
  private steadySlots = new Int32Array(0);
  private steadyIds = new Uint32Array(0);
  private packedFrame: object = {};
  private dirtyStart: Record<EdgeSegmentTier, number> = { 8: Infinity, 16: Infinity, 32: Infinity };
  private boundGl: WebGL2RenderingContext | null = null;
  private stripHandles: EdgeStripProgramHandles | null = null;
  private spriteHandles: EdgeSpriteProgramHandles | null = null;

  private stripCapByTier: Record<EdgeSegmentTier, number> = { 8: 256, 16: 256, 32: 128 };
  private stripDataByTier: Record<EdgeSegmentTier, Float32Array> = {
    8: new Float32Array(256 * STRIP_FLOATS_PER_INSTANCE),
    16: new Float32Array(256 * STRIP_FLOATS_PER_INSTANCE),
    32: new Float32Array(128 * STRIP_FLOATS_PER_INSTANCE),
  };
  private stripCountByTier: Record<EdgeSegmentTier, number> = { 8: 0, 16: 0, 32: 0 };

  private spriteCapacity = 512;
  private spriteData = new Float32Array(512 * SPRITE_FLOATS_PER_INSTANCE);
  private spriteCount = 0;

  public constructor() {
    registerGlContextLifecycleListener({
      onLost: () => this.resetGlHandles(),
    });
  }

  public resetGlHandles(): void {
    this.residentBatch = undefined;
    this.packedFrame = {};
    this.boundGl = null;
    this.usesEndpoints = false;
    this.steady = undefined;
    this.endpointTexture = new WireEndpointTexture();
    this.stripHandles = null;
    this.spriteHandles = null;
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
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    if (!prog) return null;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  private ensureInitialized(gl: WebGL2RenderingContext): boolean {
    if (this.boundGl === gl && this.stripHandles && this.spriteHandles) {
      return true;
    }
    this.resetGlHandles();
    const stripProg = this.compileProgram(
      gl,
      EDGE_STRIP_VERTEX_SHADER,
      EDGE_STRIP_FRAGMENT_SHADER,
    );
    const spriteProg = this.compileProgram(
      gl,
      EDGE_SPRITE_VERTEX_SHADER,
      EDGE_SPRITE_FRAGMENT_SHADER,
    );
    if (!stripProg || !spriteProg) return false;

    const tiers: EdgeSegmentTier[] = [8, 16, 32];
    const vaoByTier = {} as Record<EdgeSegmentTier, WebGLVertexArrayObject>;
    const instanceBufferByTier = {} as Record<EdgeSegmentTier, WebGLBuffer>;
    const strideBytes = STRIP_FLOATS_PER_INSTANCE * 4;

    for (const tier of tiers) {
      const vao = gl.createVertexArray();
      const geomVbo = gl.createBuffer();
      const instVbo = gl.createBuffer();
      if (!vao || !geomVbo || !instVbo) return false;

      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, geomVbo);
      gl.bufferData(gl.ARRAY_BUFFER, buildStripVertices(tier), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, instVbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.stripDataByTier[tier].byteLength, gl.DYNAMIC_DRAW);
      for (let attr = 0; attr < 8; attr++) {
        const loc = 1 + attr;
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, strideBytes, attr * 16);
        gl.vertexAttribDivisor(loc, 1);
      }
      gl.bindVertexArray(null);
      vaoByTier[tier] = vao;
      instanceBufferByTier[tier] = instVbo;
    }

    const spriteVao = gl.createVertexArray();
    const quadVbo = gl.createBuffer();
    const spriteInstVbo = gl.createBuffer();
    if (!spriteVao || !quadVbo || !spriteInstVbo) return false;

    gl.bindVertexArray(spriteVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const spriteStrideBytes = SPRITE_FLOATS_PER_INSTANCE * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, spriteInstVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.spriteData.byteLength, gl.DYNAMIC_DRAW);
    for (let attr = 0; attr < 5; attr++) {
      const loc = 1 + attr;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, spriteStrideBytes, attr * 16);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);

    this.boundGl = gl;
    this.stripHandles = {
      program: stripProg,
      u_endpoints: gl.getUniformLocation(stripProg, "u_endpoints"),
      u_focus: gl.getUniformLocation(stripProg, "u_focus"),
      u_right: gl.getUniformLocation(stripProg, "u_right"),
      u_down: gl.getUniformLocation(stripProg, "u_down"),
      u_depth: gl.getUniformLocation(stripProg, "u_depth"),
      u_edgeStyle: gl.getUniformLocation(stripProg, "u_edgeStyle"),
      u_neutral: gl.getUniformLocation(stripProg, "u_neutral"),
      vaoByTier,
      instanceBufferByTier,
      u_viewport: gl.getUniformLocation(stripProg, "u_viewport"),
      u_dpr: gl.getUniformLocation(stripProg, "u_dpr"),
      u_pan: gl.getUniformLocation(stripProg, "u_pan"),
      u_zoom: gl.getUniformLocation(stripProg, "u_zoom"),
      u_time: gl.getUniformLocation(stripProg, "u_time"),
      u_hdrOutput: gl.getUniformLocation(stripProg, "u_hdrOutput"),
    };
    this.spriteHandles = {
      program: spriteProg,
      vao: spriteVao,
      instanceBuffer: spriteInstVbo,
      u_viewport: gl.getUniformLocation(spriteProg, "u_viewport"),
      u_dpr: gl.getUniformLocation(spriteProg, "u_dpr"),
      u_pan: gl.getUniformLocation(spriteProg, "u_pan"),
      u_zoom: gl.getUniformLocation(spriteProg, "u_zoom"),
      u_time: gl.getUniformLocation(spriteProg, "u_time"),
      u_hdrOutput: gl.getUniformLocation(spriteProg, "u_hdrOutput"),
    };
    return true;
  }

  private reserveStrip(gl: WebGL2RenderingContext, tier: EdgeSegmentTier): number {
    const idx = this.stripCountByTier[tier];
    if (idx + 1 > this.stripCapByTier[tier]) {
      const nextCap = nextPowerOfTwoCapacity(this.stripCapByTier[tier], idx + 1);
      const nextBuf = new Float32Array(nextCap * STRIP_FLOATS_PER_INSTANCE);
      nextBuf.set(this.stripDataByTier[tier]);
      this.stripCapByTier[tier] = nextCap;
      this.dirtyStart[tier] = 0; // bufferData discards even a matching prefix.
      this.stripDataByTier[tier] = nextBuf;
      if (this.stripHandles) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.stripHandles.instanceBufferByTier[tier]);
        gl.bufferData(gl.ARRAY_BUFFER, nextBuf.byteLength, gl.DYNAMIC_DRAW);
      }
    }
    this.stripCountByTier[tier] = idx + 1;
    return idx * STRIP_FLOATS_PER_INSTANCE;
  }

  private pushStripInstance(
    gl: WebGL2RenderingContext,
    tier: EdgeSegmentTier,
    sx: number,
    sy: number,
    c1x: number,
    c1y: number,
    c2x: number,
    c2y: number,
    tx: number,
    ty: number,
    startRgb: [number, number, number],
    endRgb: [number, number, number],
    startAlpha: number,
    midAlpha: number,
    endAlpha: number,
    coreWidth: number,
    auraWidth: number,
    ribbonWidth: number,
    auraAlpha: number,
    ribbonAlpha: number,
    dashPeriod: number,
    dashDuty: number,
    dashPhase: number,
    coreAlphaScale: number,
    approxLen: number,
    colorHold: number,
    pulsePhaseOffset = 0,
    pulseAlpha = 0,
    sourceParticleWeight = 1,
    targetParticleWeight = 1,
  ): void {
    const off = this.reserveStrip(gl, tier);
    if (off < this.dirtyStart[tier]) this.dirtyStart[tier] = off;
    const data = this.stripDataByTier[tier];
    data[off + 0] = sx;
    data[off + 1] = sy;
    data[off + 2] = c1x;
    data[off + 3] = c1y;
    data[off + 4] = c2x;
    data[off + 5] = c2y;
    data[off + 6] = tx;
    data[off + 7] = ty;
    data[off + 8] = startRgb[0];
    data[off + 9] = startRgb[1];
    data[off + 10] = startRgb[2];
    data[off + 11] = startAlpha;
    data[off + 12] = endRgb[0];
    data[off + 13] = endRgb[1];
    data[off + 14] = endRgb[2];
    data[off + 15] = endAlpha;
    data[off + 16] = coreWidth;
    data[off + 17] = auraWidth;
    data[off + 18] = ribbonWidth;
    data[off + 19] = midAlpha;
    data[off + 20] = auraAlpha;
    data[off + 21] = ribbonAlpha;
    data[off + 22] = dashPeriod;
    data[off + 23] = dashDuty;
    data[off + 24] = dashPhase;
    data[off + 25] = coreAlphaScale;
    data[off + 26] = approxLen;
    data[off + 27] = colorHold;
    data[off + 28] = pulsePhaseOffset;
    data[off + 29] = pulseAlpha;
    data[off + 30] = sourceParticleWeight;
    data[off + 31] = targetParticleWeight;
  }

  private pushSpriteInstance(
    gl: WebGL2RenderingContext,
    sx: number,
    sy: number,
    c1x: number,
    c1y: number,
    c2x: number,
    c2y: number,
    tx: number,
    ty: number,
    startRgb: [number, number, number],
    endRgb: [number, number, number],
    baseAlpha: number,
    sWeight: number,
    kind: 0 | 1 | 2 | 3 | 4 | 5,
    phaseOrT: number,
    sizeWorld: number,
    extra: number,
  ): void {
    const idx = this.spriteCount;
    if (idx + 1 > this.spriteCapacity) {
      const nextCap = nextPowerOfTwoCapacity(this.spriteCapacity, idx + 1);
      const nextBuf = new Float32Array(nextCap * SPRITE_FLOATS_PER_INSTANCE);
      nextBuf.set(this.spriteData);
      this.spriteCapacity = nextCap;
      this.spriteData = nextBuf;
      if (this.spriteHandles) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteHandles.instanceBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, nextBuf.byteLength, gl.DYNAMIC_DRAW);
      }
    }
    const data = this.spriteData;
    const off = idx * SPRITE_FLOATS_PER_INSTANCE;
    data[off + 0] = sx;
    data[off + 1] = sy;
    data[off + 2] = c1x;
    data[off + 3] = c1y;
    data[off + 4] = c2x;
    data[off + 5] = c2y;
    data[off + 6] = tx;
    data[off + 7] = ty;
    data[off + 8] = startRgb[0];
    data[off + 9] = startRgb[1];
    data[off + 10] = startRgb[2];
    data[off + 11] = baseAlpha;
    data[off + 12] = endRgb[0];
    data[off + 13] = endRgb[1];
    data[off + 14] = endRgb[2];
    data[off + 15] = sWeight;
    data[off + 16] = kind;
    data[off + 17] = phaseOrT;
    data[off + 18] = sizeWorld;
    data[off + 19] = extra;
    this.spriteCount = idx + 1;
  }

  public renderEdges(
    gl: WebGL2RenderingContext,
    params: {
      mode: "2d" | "3d";
      pixelWidth: number;
      pixelHeight: number;
      dpr: number;
      panX: number;
      panY: number;
      zoom: number;
      animTick: number;
      camera?: GlEdgeCamera;
      // A producer can reuse one scratch instance. Each read is packed into
      // the tier buffer synchronously before the next edge is requested.
      edges: readonly GlEdgeInstanceInput[] | { length: number; read(index: number): GlEdgeInstanceInput | GlCachedStrip };
    },
  ): boolean {
    if (params.edges.length === 0) return true;
    if (!this.ensureInitialized(gl) || !this.stripHandles || !this.spriteHandles) {
      return false;
    }

    const batch = params.camera?.staticBatch;
    const resident = batch !== undefined && this.residentBatch === batch;
    const lastPack = this.packedFrame;
    const endpoints = params.camera?.endpoints;
    let indexed = resident && this.usesEndpoints;
    if (indexed && (!endpoints || !this.endpointTexture.bind(gl, endpoints, true))) return false;
    let indexAvailable = Boolean(endpoints) && !resident;
    if (!resident) {
      this.packedFrame = {};
      this.dirtyStart[8] = this.dirtyStart[16] = this.dirtyStart[32] = Infinity;
      this.residentBatch = undefined;
      this.stripCountByTier[8] = 0;
      this.stripCountByTier[16] = 0;
      this.stripCountByTier[32] = 0;
      this.spriteCount = 0;
    }

    const { zoom, animTick, mode } = params;
    const is3d = mode === "3d";

    const edges = params.edges;
    const read = "read" in edges ? edges.read : (i: number) => edges[i]!;
    const packCount = resident ? 0 : edges.length;
    const steady = params.camera?.steady;
    const previous = this.steady;
    this.steady = undefined;
    const keep = steady && previous && steady.scene === previous.scene &&
      steady.frame === previous.frame + 1 && this.steadyZoom === zoom && this.usesEndpoints;
    const slots = this.steadySlots;
    const ids = this.steadyIds;
    if (steady && slots.length < packCount) {
      this.steadySlots = new Int32Array(packCount);
      this.steadyIds = new Uint32Array(packCount);
    }
    if (keep && endpoints) indexed = this.endpointTexture.bind(gl, endpoints, false);
    for (let i = 0; i < packCount; i++) {
      // Matching steady ids have identical geometry, style, blend order
      // and tier. Different foreground tiers can still change their offsets.
      const id = steady ? steady.order[i]! : 0;
      if (steady) {
        const match = keep && indexed && id !== 0 && ids[i] === id;
        this.steadyIds[i] = id;
        if (match) {
          const slot = slots[i]!;
          const tier = (slot & 31) + 1 as EdgeSegmentTier;
          if ((slot >>> 5) === this.stripCountByTier[tier]) {
            this.stripCountByTier[tier]++;
            this.steadySlots[i] = slot;
            continue;
          }
        }
      }
      const e = read(i);
      if ("data" in e) {
        // Blend order and zoom-dependent segment tier can still change.
        const tier = resolveEdgeSegmentTier(e.length * zoom, e.coarse);
        const off = this.reserveStrip(gl, tier);
        if (id) this.steadySlots[i] = off + tier - 1;
        const data = this.stripDataByTier[tier];
        // The same immutable arch in the same tier and slot can keep
        // its geometry. Compare the actual float32 payload, since a fade
        // profile may advance in place. Every instance is still drawn.
        const slot = off * 3 + (tier === 8 ? 0 : tier === 16 ? 1 : 2);
        let same = e.packedFrame === lastPack && e.packedSlot === slot;
        e.packedFrame = this.packedFrame;
        e.packedSlot = slot;
        const background = e.background;
        if (background?.mode && (indexed || indexAvailable)) {
          if (!indexed) {
            indexed = this.endpointTexture.bind(gl, endpoints!, false);
            indexAvailable = false;
          }
          if (indexed) {
            // A negative dash period tags an indexed solid wire. Geometry
            // and static style survive changes to the node texture.
            const light = Math.fround(e.smoothHighlight);
            if (same && data[off + 22] < 0 && data[off] === background.mode &&
                data[off + 18] === light && data[off + 17] === Math.fround(e.widthScale)) continue;
            if (off < this.dirtyStart[tier]) this.dirtyStart[tier] = off;
            if (!same || data[off + 22] >= 0) {
              data.set(e.data, off);
              data[off + 1] = background.sourceWeight;
              data[off + 2] = background.targetWeight;
              data[off + 22] = -1 - background.source;
              data[off + 23] = background.target;
            }
            data[off] = background.mode;
            data[off + 17] = e.widthScale;
            data[off + 18] = light;
            continue;
          }
        }
        if (same && data[off + 22] < 0) same = false;
        if (same && data[off + 11] === Math.fround(e.fadeProfile.startAlpha) &&
            data[off + 15] === Math.fround(e.fadeProfile.endAlpha) &&
            data[off + 17] === Math.fround(e.widthScale) &&
            data[off + 18] === Math.fround(e.smoothHighlight) &&
            data[off + 19] === Math.fround(e.fadeProfile.midAlpha)) continue;
        if (off < this.dirtyStart[tier]) this.dirtyStart[tier] = off;
        if (!same) data.set(e.data, off);
        data[off + 11] = e.fadeProfile.startAlpha;
        data[off + 15] = e.fadeProfile.endAlpha;
        data[off + 17] = e.widthScale;
        data[off + 18] = e.smoothHighlight;
        data[off + 19] = e.fadeProfile.midAlpha;
        continue;
      }
      // Length only selects a tier. The shader measures curved dash positions
      // independently, so fixed-tier strips can skip all four CPU distances.
      let approxLen = 1;
      if (!e.coarse) {
        approxLen = measureEdgeStrip(e.sx, e.sy, e.c1x, e.c1y, e.c2x, e.c2y, e.tx, e.ty);
      }
      const tier = resolveEdgeSegmentTier(approxLen * zoom, e.coarse);

      const startRgb = e.colors.startRgb ?? batchColorRgb01(e.colors.startHex);
      const endRgb = e.colors.endRgb ?? batchColorRgb01(e.colors.endHex);

      const world = e.world;
      if (world && params.camera) {
        // Keep the same 8-vec4 stride, tier and blend order as screen-space
        // strips. A negative length selects the overview branch in the shader.
        this.pushStripInstance(
          gl, tier,
          world.sx, world.sy, world.sz, world.sourceBaseZ,
          world.tx, world.ty, world.tz, world.targetBaseZ,
          startRgb, endRgb,
          e.fadeProfile.startAlpha, e.fadeProfile.midAlpha, e.fadeProfile.endAlpha,
          e.coreWidth, e.widthScale ?? 1, e.smoothHighlight,
          world.c1x, world.c1y, e.dashPeriod, e.dashDuty, e.dashPhase,
          e.coreAlphaScale, -1 - 2 * (e.tintCode ?? 0) - world.vertSpanMix, e.colors.colorHold ?? 0,
          world.c1z, world.c2x, world.c2y, world.c2z,
        );
        if (e.still) {
          const end = this.stripCountByTier[tier] * STRIP_FLOATS_PER_INSTANCE;
          const cached = e.still.spare ?? e.still.cached;
          const data = this.stripDataByTier[tier];
          const from = end - STRIP_FLOATS_PER_INSTANCE;
          if (cached) {
            for (let j = 0; j < STRIP_FLOATS_PER_INSTANCE; ++j) cached.data[j] = data[from + j]!;
            cached.packedFrame = undefined;
            cached.length = e.coarse ? 0 : approxLen;
            cached.coarse = e.coarse;
            cached.colors = e.colors;
            cached.fadeProfile = e.fadeProfile;
            cached.widthScale = e.widthScale ?? 1;
            cached.smoothHighlight = e.smoothHighlight;
            if (cached.background) cached.background.mode = 0;
            e.still.spare = undefined;
            e.still.cached = cached;
          } else {
            e.still.cached = {
              data: data.slice(from, end),
              colors: e.colors, length: e.coarse ? 0 : approxLen, fadeProfile: e.fadeProfile,
              coarse: e.coarse,
              widthScale: e.widthScale ?? 1, smoothHighlight: e.smoothHighlight,
            };
          }
        }
        continue;
      }

      // Fade is linear. Apply the per-frame depth factor here so the CPU
      // can keep one immutable fade profile for a settled wire.
      const depthAlpha = e.depthAlphaScale ?? 1;
      const hasCometPulse =
        e.allowParticles &&
        e.particleStyle === "comet" &&
        e.smoothParticle > 0.03 &&
        e.edgeTemporalPresence > 0.05;
      const cometPulseAlpha = hasCometPulse
        ? Math.min(0.96, e.smoothParticle * 0.96) * e.edgeTemporalPresence
        : 0;

      this.pushStripInstance(
        gl,
        tier,
        e.sx,
        e.sy,
        e.c1x,
        e.c1y,
        e.c2x,
        e.c2y,
        e.tx,
        e.ty,
        startRgb,
        endRgb,
        e.fadeProfile.startAlpha * depthAlpha,
        e.fadeProfile.midAlpha * depthAlpha,
        e.fadeProfile.endAlpha * depthAlpha,
        e.coreWidth,
        e.auraWidth,
        e.ribbonWidth,
        e.auraAlpha,
        e.ribbonAlpha,
        e.dashPeriod,
        e.dashDuty,
        e.dashPhase,
        e.coreAlphaScale,
        approxLen,
        e.colors.colorHold ?? 0,
        e.phaseOffset,
        cometPulseAlpha,
        e.fadeProfile.sourceParticleWeight,
        e.fadeProfile.targetParticleWeight,
      );

      if (e.coarse) continue;

      // Packet particle mode: second dashed strip pass along the same Bezier curve, only while the
      // edge is highlighted (`packetStreamAlpha`)
      const pktAlphaScale =
        e.allowParticles && e.particleStyle === "packet"
          ? packetStreamAlpha(e.smoothParticle, e.smoothHighlight, e.edgeTemporalPresence)
          : 0;
      if (pktAlphaScale > 0.03 && e.edgeTemporalPresence > 0.05) {
        const pktColors: EdgeEndpointColorPair = e.particleTintHex
          ? {
              startHex: e.particleTintHex,
              midHex: e.particleTintHex,
              endHex: e.particleTintHex,
            }
          : packetEdgeColors(e.colors);
        const pktStartRgb = batchColorRgb01(pktColors.startHex);
        const pktEndRgb = batchColorRgb01(pktColors.endHex);
        const pktPeriod = is3d ? 11.5 : 12.2;
        const pktDuty = (is3d ? 3.0 : 3.2) / pktPeriod;
        const pktPhase = animTick * 34 + e.phaseOffset * 25;
        this.pushStripInstance(
          gl,
          tier,
          e.sx,
          e.sy,
          e.c1x,
          e.c1y,
          e.c2x,
          e.c2y,
          e.tx,
          e.ty,
          pktStartRgb,
          pktEndRgb,
          e.fadeProfile.startAlpha * depthAlpha,
          e.fadeProfile.midAlpha * depthAlpha,
          e.fadeProfile.endAlpha * depthAlpha,
          (is3d ? 2.4 : 2.6) + e.smoothHighlight * (is3d ? 1.1 : 1.2),
          0,
          0,
          0,
          0,
          pktPeriod,
          pktDuty,
          pktPhase,
          pktAlphaScale,
          approxLen,
          pktColors.colorHold ?? 0,
          0,
          -1,
          1,
          1,
        );
      }

      // Fork origin ring (◎) at t = 0
      if (e.showForkOriginRing) {
        this.pushSpriteInstance(
          gl,
          e.sx,
          e.sy,
          e.c1x,
          e.c1y,
          e.c2x,
          e.c2y,
          e.tx,
          e.ty,
          startRgb,
          endRgb,
          Math.min(0.95, e.fadeProfile.startAlpha * depthAlpha * 1.25),
          1.0,
          2,
          0.0,
          e.forkRingRadius,
          1.35,
        );
      }

      // 3D emitter / receiver terminal discs
      if (e.show3dTerminals) {
        this.pushSpriteInstance(
          gl,
          e.sx,
          e.sy,
          e.c1x,
          e.c1y,
          e.c2x,
          e.c2y,
          e.tx,
          e.ty,
          startRgb,
          endRgb,
          e.fadeProfile.startAlpha * depthAlpha,
          1.0,
          3,
          0.0,
          e.terminalRadius,
          0.0,
        );
        this.pushSpriteInstance(
          gl,
          e.sx,
          e.sy,
          e.c1x,
          e.c1y,
          e.c2x,
          e.c2y,
          e.tx,
          e.ty,
          endRgb,
          endRgb,
          e.fadeProfile.endAlpha * depthAlpha,
          1.0,
          3,
          1.0,
          e.terminalRadius,
          0.0,
        );
      }

      // Directional chevron at t = 0.82
      if (e.showChevron) {
        this.pushSpriteInstance(
          gl,
          e.sx,
          e.sy,
          e.c1x,
          e.c1y,
          e.c2x,
          e.c2y,
          e.tx,
          e.ty,
          startRgb,
          endRgb,
          sampleEdgeFadeAlphaAtT(e.fadeProfile, EDGE_CHEVRON_T) * depthAlpha,
          1.0,
          1,
          EDGE_CHEVRON_T,
          e.chevronLen,
          e.chevronStrokeWidth,
        );
      }

      // Negative relation mark near the target: falsifies cross, supersedes bar
      if (e.relationMark !== "none") {
        this.pushSpriteInstance(
          gl,
          e.sx,
          e.sy,
          e.c1x,
          e.c1y,
          e.c2x,
          e.c2y,
          e.tx,
          e.ty,
          endRgb,
          endRgb,
          Math.min(0.95, sampleEdgeFadeAlphaAtT(e.fadeProfile, EDGE_RELATION_MARK_T) * depthAlpha * 1.4),
          1.0,
          e.relationMark === "cross" ? 4 : 5,
          EDGE_RELATION_MARK_T,
          e.relationMarkSize,
          e.chevronStrokeWidth,
        );
      }

      // Comet head spark orb (continuous liquid-fiber tail renders in EDGE_STRIP_FRAGMENT_SHADER)
      if (hasCometPulse) {
        const pStartRgb = e.particleTintHex
          ? batchColorRgb01(e.particleTintHex)
          : startRgb;
        const pEndRgb = e.particleTintHex ? batchColorRgb01(e.particleTintHex) : endRgb;
        const baseRadius = is3d
          ? 1.7 + e.smoothHighlight * 0.75
          : 1.9 + e.smoothHighlight * 1.05;
        this.pushSpriteInstance(
          gl,
          e.sx,
          e.sy,
          e.c1x,
          e.c1y,
          e.c2x,
          e.c2y,
          e.tx,
          e.ty,
          pStartRgb,
          pEndRgb,
          cometPulseAlpha,
          e.fadeProfile.sourceParticleWeight,
          0,
          e.phaseOffset,
          baseRadius,
          encodeCometSpriteExtra(0, e.fadeProfile.targetParticleWeight, is3d),
        );
      }
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, sharedSdfStudioRenderer.getTargetFramebuffer());
    gl.viewport(0, 0, params.pixelWidth, params.pixelHeight);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const hdrFlag = sharedSdfStudioRenderer.isHdrOutputActive() ? 1.0 : 0.0;

    // Draw instanced Bezier strips by segment tier (8 / 16 / 32)
    gl.useProgram(this.stripHandles.program);
    gl.uniform2f(this.stripHandles.u_viewport, params.pixelWidth, params.pixelHeight);
    gl.uniform1f(this.stripHandles.u_dpr, params.dpr);
    gl.uniform2f(this.stripHandles.u_pan, params.panX, params.panY);
    gl.uniform1f(this.stripHandles.u_zoom, params.zoom);
    gl.uniform1f(this.stripHandles.u_time, params.animTick);
    gl.uniform1f(this.stripHandles.u_hdrOutput, hdrFlag);
    gl.uniform1i(this.stripHandles.u_endpoints, 6);
    this.usesEndpoints = indexed;
    if (params.camera) {
      const { rig, minDepth, depthSpan, coreWidth } = params.camera;
      const handles = this.stripHandles;
      gl.uniform4f(handles.u_focus, rig.lookAtX, rig.lookAtY, rig.lookAtZ,
        (1 - rig.orthoBlend) / rig.focalDistance);
      gl.uniform3f(handles.u_right, ...rig.rightAxis);
      gl.uniform3f(handles.u_down, ...rig.screenDownAxis);
      gl.uniform3f(handles.u_depth, ...rig.depthAxis);
      gl.uniform3f(handles.u_edgeStyle, minDepth, depthSpan, coreWidth);
      if (params.camera.neutralRgb) gl.uniform3f(handles.u_neutral, ...params.camera.neutralRgb);
    }

    const tiers: EdgeSegmentTier[] = [8, 16, 32];
    for (const tier of tiers) {
      const count = this.stripCountByTier[tier];
      if (count === 0) continue;
      const first = this.dirtyStart[tier];
      if (!resident && first < count * STRIP_FLOATS_PER_INSTANCE) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.stripHandles.instanceBufferByTier[tier]);
        gl.bufferSubData(
          gl.ARRAY_BUFFER,
          first * Float32Array.BYTES_PER_ELEMENT,
          this.stripDataByTier[tier].subarray(first, count * STRIP_FLOATS_PER_INSTANCE),
        );
      }
      gl.bindVertexArray(this.stripHandles.vaoByTier[tier]);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (tier + 1) * 2, count);
    }

    this.residentBatch = batch;
    if (steady && indexed) {
      if (packCount < this.steadyIds.length) this.steadyIds.fill(0, packCount);
      this.steady = steady;
      this.steadyZoom = zoom;
    }

    // Draw instanced particles, chevrons, fork rings, and terminal discs
    if (this.spriteCount > 0) {
      gl.useProgram(this.spriteHandles.program);
      gl.uniform2f(this.spriteHandles.u_viewport, params.pixelWidth, params.pixelHeight);
      gl.uniform1f(this.spriteHandles.u_dpr, params.dpr);
      gl.uniform2f(this.spriteHandles.u_pan, params.panX, params.panY);
      gl.uniform1f(this.spriteHandles.u_zoom, params.zoom);
      gl.uniform1f(this.spriteHandles.u_time, params.animTick);
      gl.uniform1f(this.spriteHandles.u_hdrOutput, hdrFlag);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteHandles.instanceBuffer);
      gl.bufferSubData(
        gl.ARRAY_BUFFER,
        0,
        this.spriteData.subarray(0, this.spriteCount * SPRITE_FLOATS_PER_INSTANCE),
      );
      gl.bindVertexArray(this.spriteHandles.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.spriteCount);
    }

    gl.bindVertexArray(null);
    return true;
  }
}

export const sharedCanvasEdgePass = new CanvasGlEdgePass();
export { EDGE_PARTICLE_SPEED };
