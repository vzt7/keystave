/**
 * Keystave 4x4 `Mat4` CameraRig & True 3D Mesh Projection Engine (Plan B)
 *
 * Mirrors `crates/keystave-renderer/src/camera.rs` (`glam::Mat4::look_at_rh`,
 * `perspective_rh`, `orthographic_rh`, and `ortho_blend` matrix interpolation)
 * so that the 2.5D/3D spatial canvas projects:
 *  - Infinite 3D ground grid lines (with true perspective convergence)
 *  - 3D rounded-rectangle territory slabs (`draw3DRoundedSlabMesh`)
 *  - 3D low-poly architectural node meshes (`draw3DBoxMesh`, `draw3DPyramidMesh`, `draw3DOctahedronMesh`)
 * through one unified 4x4 View-Projection pipeline orbiting around the live viewport `look_at` target.
 */

export type Vec3 = [number, number, number];
export type Mat4 = Float64Array; // 16 elements, column-major (matching glam::Mat4)

export interface ProjectedVertex3D {
  x: number;
  y: number;
  depth: number;
  scale: number;
}

export interface CameraRig3DConfig {
  yaw: number;
  pitch: number;
  lookAtX: number;
  lookAtY: number;
  lookAtZ?: number;
  orthoBlend?: number;
  /** Explicit eye distance; when omitted it comes from `sceneReach` (`resolveSandboxFocalDistance`). */
  focalDistance?: number;
  /** Distance from `lookAt` to the farthest scene point (`measureLayoutSceneReach3D`); 0 keeps the base eye distance. */
  sceneReach?: number;
  aspectRatio?: number;
  /** When true, permits full volumetric pitch range `[-0.45, 0.98]` (upward, eye-level, zenith). */
  allowVolumetricPitch?: boolean;
}

/** Eye distance from `lookAt` for any scene that reaches less than about 2,420 world units from it. */
export const SANDBOX_BASE_FOCAL_DISTANCE = 2600;

/** Lowest perspective divisor a scene point may reach, kept above the horizon cut (`HORIZON_MIN_WCLIP_3D`). */
export const SANDBOX_SCENE_MIN_WCLIP = 0.46;

/**
 * Eye distance that keeps every point within `sceneReach` of `lookAt` in front of the eye at any yaw and
 * pitch: `1 + (1 - orthoBlend) * camDepth / focal >= SANDBOX_SCENE_MIN_WCLIP` whenever `|camDepth| <= sceneReach`.
 * Pan and zoom scale the projected canvas, not the eye, so with a fixed eye a turn could leave part of a
 * large scene behind it, cut at the horizon, and no amount of zooming out would bring it back.
 */
export function resolveSandboxFocalDistance(sceneReach: number, orthoBlend: number): number {
  const reach = Number.isFinite(sceneReach) ? Math.max(0, sceneReach) : 0;
  const perspStrength = 1.0 - Math.max(0, Math.min(1, orthoBlend));
  return Math.max(
    SANDBOX_BASE_FOCAL_DISTANCE,
    (perspStrength * reach) / (1.0 - SANDBOX_SCENE_MIN_WCLIP),
  );
}

/**
 * Exact 3D Ray-AABB slab intersection matching `NODE_FRAGMENT_TEMPLATE` in `sdfStudioRenderer.ts`.
 * Safe at all camera pitch angles including horizontal (`raySlope.z = 0`) and upward (`raySlope.z > 0`).
 */
export function computeRayAabbSlabInterval(
  pPlane: Vec3,
  raySlope: Vec3,
  boxMin: Vec3,
  boxMax: Vec3,
): { tStart: number; tEnd: number; hit: boolean } {
  const safeSx = Math.abs(raySlope[0]) > 1e-5 ? raySlope[0] : raySlope[0] >= 0 ? 1e-5 : -1e-5;
  const safeSy = Math.abs(raySlope[1]) > 1e-5 ? raySlope[1] : raySlope[1] >= 0 ? 1e-5 : -1e-5;
  const safeSz = Math.abs(raySlope[2]) > 1e-5 ? raySlope[2] : raySlope[2] >= 0 ? 1e-5 : -1e-5;

  const tx0 = (boxMin[0] - pPlane[0]) / safeSx;
  const tx1 = (boxMax[0] - pPlane[0]) / safeSx;
  const ty0 = (boxMin[1] - pPlane[1]) / safeSy;
  const ty1 = (boxMax[1] - pPlane[1]) / safeSy;
  const tz0 = (boxMin[2] - pPlane[2]) / safeSz;
  const tz1 = (boxMax[2] - pPlane[2]) / safeSz;

  const tNearX = Math.min(tx0, tx1);
  const tFarX = Math.max(tx0, tx1);
  const tNearY = Math.min(ty0, ty1);
  const tFarY = Math.max(ty0, ty1);
  const tNearZ = Math.min(tz0, tz1);
  const tFarZ = Math.max(tz0, tz1);

  const tStart = Math.max(tNearX, tNearY, tNearZ);
  const tEnd = Math.min(tFarX, tFarY, tFarZ);
  return { tStart, tEnd, hit: tEnd >= tStart };
}

export function mat4Identity(): Mat4 {
  const m = new Float64Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

export function mat4Mul(a: Mat4, b: Mat4): Mat4 {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[0 * 4 + row] * b[col * 4 + 0] +
        a[1 * 4 + row] * b[col * 4 + 1] +
        a[2 * 4 + row] * b[col * 4 + 2] +
        a[3 * 4 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

export function mat4Lerp(a: Mat4, b: Mat4, t: number): Mat4 {
  const clamped = Math.max(0, Math.min(1, t));
  const out = new Float64Array(16);
  for (let i = 0; i < 16; i++) {
    out[i] = a[i] + (b[i] - a[i]) * clamped;
  }
  return out;
}

/**
 * Right-handed look-at view matrix matching `glam::Mat4::look_at_rh(eye, center, up)`.
 */
export function mat4LookAtRh(eye: Vec3, center: Vec3, up: Vec3): Mat4 {
  let fx = center[0] - eye[0];
  let fy = center[1] - eye[1];
  let fz = center[2] - eye[2];
  const fLen = Math.hypot(fx, fy, fz) || 1;
  fx /= fLen;
  fy /= fLen;
  fz /= fLen;

  let sx = fy * up[2] - fz * up[1];
  let sy = fz * up[0] - fx * up[2];
  let sz = fx * up[1] - fy * up[0];
  const sLen = Math.hypot(sx, sy, sz) || 1;
  sx /= sLen;
  sy /= sLen;
  sz /= sLen;

  const ux = sy * fz - sz * fy;
  const uy = sz * fx - sx * fz;
  const uz = sx * fy - sy * fx;

  const out = new Float64Array(16);
  out[0] = sx;
  out[1] = ux;
  out[2] = -fx;
  out[3] = 0;

  out[4] = sy;
  out[5] = uy;
  out[6] = -fy;
  out[7] = 0;

  out[8] = sz;
  out[9] = uz;
  out[10] = -fz;
  out[11] = 0;

  out[12] = -(sx * eye[0] + sy * eye[1] + sz * eye[2]);
  out[13] = -(ux * eye[0] + uy * eye[1] + uz * eye[2]);
  out[14] = fx * eye[0] + fy * eye[1] + fz * eye[2];
  out[15] = 1;
  return out;
}

/**
 * Right-handed perspective projection matrix matching `glam::Mat4::perspective_rh`.
 */
export function mat4PerspectiveRh(
  fovYRadians: number,
  aspectRatio: number,
  zNear: number,
  zFar: number,
): Mat4 {
  const f = 1.0 / Math.tan(fovYRadians * 0.5);
  const invNf = 1.0 / (zNear - zFar);
  const out = new Float64Array(16);
  out[0] = f / Math.max(0.1, aspectRatio);
  out[5] = f;
  out[10] = zFar * invNf;
  out[11] = -1.0;
  out[14] = zNear * zFar * invNf;
  return out;
}

/**
 * Right-handed orthographic projection matrix matching `glam::Mat4::orthographic_rh`.
 */
export function mat4OrthographicRh(
  left: number,
  right: number,
  bottom: number,
  top: number,
  zNear: number,
  zFar: number,
): Mat4 {
  const rml = right - left || 1;
  const tmb = top - bottom || 1;
  const fmn = zFar - zNear || 1;
  const out = new Float64Array(16);
  out[0] = 2.0 / rml;
  out[5] = 2.0 / tmb;
  out[10] = -1.0 / fmn;
  out[12] = -(right + left) / rml;
  out[13] = -(top + bottom) / tmb;
  out[14] = -zNear / fmn;
  out[15] = 1.0;
  return out;
}

/**
 * Unified 3D CameraRig matching `crates/keystave-renderer/src/camera.rs`.
 * Orbits around `lookAt = (lookAtX, lookAtY, lookAtZ)` in right-handed 3D world space:
 * - World `+X`: East (right at `yaw = 0`)
 * - World `+Y`: South (toward viewer at `yaw = 0`)
 * - World `+Z`: Up (elevation above tabletop ground plane)
 */
export class KeystaveCameraRig3D {
  readonly yaw: number;
  readonly pitch: number; // sin(elevation) in [0.35, 0.96]
  readonly sinPitch: number;
  readonly cosPitch: number;
  readonly cosYaw: number;
  readonly sinYaw: number;
  readonly lookAtX: number;
  readonly lookAtY: number;
  readonly lookAtZ: number;
  readonly orthoBlend: number;
  readonly focalDistance: number;
  readonly eye: Vec3;
  readonly viewMatrix: Mat4;
  readonly viewProjMatrix: Mat4;

  // Orthonormal camera basis vectors in 3D world space:
  // `rightAxis`: Screen +X (right)
  // `screenDownAxis`: Screen +Y (down)
  // `depthAxis`: Optical axis pointing from camera into scene (+depth is further away)
  readonly rightAxis: Vec3;
  readonly screenDownAxis: Vec3;
  readonly depthAxis: Vec3;

  constructor(cfg: CameraRig3DConfig) {
    this.yaw = cfg.yaw;
    const minPitch = cfg.allowVolumetricPitch || cfg.pitch < 0.35 ? -0.45 : 0.35;
    const maxPitch = cfg.allowVolumetricPitch ? 0.98 : 0.96;
    this.pitch = Math.max(minPitch, Math.min(maxPitch, cfg.pitch));
    this.sinPitch = this.pitch;
    this.cosPitch = Math.sqrt(Math.max(0.04, 1.0 - this.sinPitch * this.sinPitch));
    this.cosYaw = Math.cos(this.yaw);
    this.sinYaw = Math.sin(this.yaw);

    this.lookAtX = cfg.lookAtX;
    this.lookAtY = cfg.lookAtY;
    this.lookAtZ = cfg.lookAtZ ?? 0;
    this.orthoBlend = cfg.orthoBlend ?? 0.42;
    this.focalDistance =
      cfg.focalDistance ?? resolveSandboxFocalDistance(cfg.sceneReach ?? 0, this.orthoBlend);

    // Orthonormal 3D rotation basis R = [rightAxis, screenDownAxis, depthAxis]^T in SO(3):
    // At yaw = 0:
    // - rightAxis = (1, 0, 0)
    // - screenDownAxis = (0, sinPitch, -cosPitch)
    // - depthAxis = (0, -cosPitch, -sinPitch) (points toward -Y and -Z, i.e., away from camera in front/above)
    this.rightAxis = [this.cosYaw, -this.sinYaw, 0];
    this.screenDownAxis = [
      this.sinYaw * this.sinPitch,
      this.cosYaw * this.sinPitch,
      -this.cosPitch,
    ];
    this.depthAxis = [
      -this.sinYaw * this.cosPitch,
      -this.cosYaw * this.cosPitch,
      -this.sinPitch,
    ];

    this.eye = [
      this.lookAtX - this.depthAxis[0] * this.focalDistance,
      this.lookAtY - this.depthAxis[1] * this.focalDistance,
      this.lookAtZ - this.depthAxis[2] * this.focalDistance,
    ];

    const aspect = cfg.aspectRatio ?? 16 / 9;
    this.viewMatrix = mat4LookAtRh(
      this.eye,
      [this.lookAtX, this.lookAtY, this.lookAtZ],
      [0, 0, 1],
    );
    const persp = mat4PerspectiveRh((45 * Math.PI) / 180, aspect, 10, 10000);
    const orthoHalfH = 540;
    const orthoHalfW = orthoHalfH * aspect;
    const ortho = mat4OrthographicRh(
      -orthoHalfW,
      orthoHalfW,
      -orthoHalfH,
      orthoHalfH,
      -4000,
      8000,
    );
    const blendedProj = mat4Lerp(persp, ortho, this.orthoBlend);
    this.viewProjMatrix = mat4Mul(blendedProj, this.viewMatrix);
  }

  /**
   * Projects a 3D world point `(wx, wy, wz)` through the 4x4 View-Projection pipeline
   * into world-space canvas coordinates centered at `(lookAtX, lookAtY)`.
   */
  projectPoint(wx: number, wy: number, wz = 0): ProjectedVertex3D {
    const dx = wx - this.lookAtX;
    const dy = wy - this.lookAtY;
    const dz = wz - this.lookAtZ;

    // 1. Transform into 3D camera view space via orthonormal basis (SO(3))
    const camX =
      dx * this.rightAxis[0] + dy * this.rightAxis[1] + dz * this.rightAxis[2];
    const camY =
      dx * this.screenDownAxis[0] +
      dy * this.screenDownAxis[1] +
      dz * this.screenDownAxis[2];
    const camDepth =
      dx * this.depthAxis[0] + dy * this.depthAxis[1] + dz * this.depthAxis[2];

    // 2. Apply perspective division blended with orthographic (`orthoBlend` from Rust `CameraRig`)
    const perspStrength = 1.0 - this.orthoBlend;
    const wClip = 1.0 + (perspStrength * camDepth) / this.focalDistance;
    const scale = 1.0 / Math.max(0.42, Math.min(2.2, wClip));

    return {
      x: this.lookAtX + camX * scale,
      y: this.lookAtY + camY * scale,
      depth: camDepth,
      scale,
    };
  }

  /**
   * Unprojects a 2D canvas delta `(dxCanvas, dyCanvas)` back onto the `Z = 0` ground plane `(dWx, dWy)`.
   */
  unprojectDeltaToGround(dxCanvas: number, dyCanvas: number): { dWx: number; dWy: number } {
    const ux = this.rightAxis[0];
    const uy = this.screenDownAxis[0];
    const vx = this.rightAxis[1];
    const vy = this.screenDownAxis[1];
    const det = ux * vy - vx * uy || 1;
    return {
      dWx: (vy * dxCanvas - vx * dyCanvas) / det,
      dWy: (-uy * dxCanvas + ux * dyCanvas) / det,
    };
  }

  /**
   * Unprojects an absolute 2D world-canvas coordinate `(cx, cy)` to its exact `(wx, wy, wz)` point
   * on the horizontal plane `Z = targetZ` (`0` by default), inverting the perspective-blended
   * projection in `projectPoint` (`wClip = clamp(1 + perspK * camDepth, 0.42, 2.2)`).
   * At grazing/horizon camera pitch (`|depthAxis[2]| < 0.18`), falls back smoothly to the
   * camera-facing plane passing through `(lookAtX, lookAtY, targetZ)` to avoid horizon blowup.
   */
  unprojectPointToGround(
    cx: number,
    cy: number,
    targetZ = 0,
  ): { wx: number; wy: number; wz: number } {
    const uvX = cx - this.lookAtX;
    const uvY = cy - this.lookAtY;
    const offX = uvX * this.rightAxis[0] + uvY * this.screenDownAxis[0];
    const offY = uvX * this.rightAxis[1] + uvY * this.screenDownAxis[1];
    const offZ = uvX * this.rightAxis[2] + uvY * this.screenDownAxis[2];

    const perspK = (1.0 - this.orthoBlend) / this.focalDistance;
    const dzTarget = targetZ - this.lookAtZ;
    if (Math.abs(this.depthAxis[2]) < 0.18) {
      const camDepth = dzTarget * this.depthAxis[2];
      const clampedWClip = Math.max(0.42, Math.min(2.2, 1.0 + perspK * camDepth));
      return {
        wx: this.lookAtX + clampedWClip * offX + camDepth * this.depthAxis[0],
        wy: this.lookAtY + clampedWClip * offY + camDepth * this.depthAxis[1],
        wz: this.lookAtZ + clampedWClip * offZ + camDepth * this.depthAxis[2],
      };
    }

    const safeDepthZ = this.depthAxis[2];
    const denom = safeDepthZ + perspK * offZ;
    let camDepth: number | undefined;
    let clampedWClip: number | undefined;

    if (Math.abs(denom) > 1e-6) {
      const rawCamDepth = (dzTarget - offZ) / denom;
      const rawW = 1.0 + perspK * rawCamDepth;
      if (rawW >= 0.42 && rawW <= 2.2) {
        camDepth = rawCamDepth;
        clampedWClip = rawW;
      }
    }
    if (camDepth === undefined || clampedWClip === undefined) {
      const camDepthLow = (dzTarget - 0.42 * offZ) / safeDepthZ;
      const camDepthHigh = (dzTarget - 2.2 * offZ) / safeDepthZ;
      if (1.0 + perspK * camDepthLow <= 0.42) {
        camDepth = camDepthLow;
        clampedWClip = 0.42;
      } else if (1.0 + perspK * camDepthHigh >= 2.2) {
        camDepth = camDepthHigh;
        clampedWClip = 2.2;
      } else {
        camDepth = Math.max(-this.focalDistance, Math.min(this.focalDistance, dzTarget * safeDepthZ));
        clampedWClip = Math.max(0.42, Math.min(2.2, 1.0 + perspK * camDepth));
      }
    }

    return {
      wx: this.lookAtX + clampedWClip * offX + camDepth * this.depthAxis[0],
      wy: this.lookAtY + clampedWClip * offY + camDepth * this.depthAxis[1],
      wz: this.lookAtZ + clampedWClip * offZ + camDepth * this.depthAxis[2],
    };
  }

  /**
   * Unprojects a 2D world-canvas coordinate `(cx, cy)` to a bounded 3D orbit pivot `(wx, wy, wz)`
   * along the exact projection ray of `(cx, cy)` so `this.projectPoint(wx, wy, wz)` always equals
   * `(cx, cy)` (`< 1e-12` error) while keeping `camDepth` within `[-maxCamDepth, maxCamDepth]`
   * and smoothly blending from the horizontal `Z = targetZ` plane to the camera-facing plane near
   * the horizon (`|depthAxis[2]| < 0.38`).
   */
  unprojectOrbitPivot(
    cx: number,
    cy: number,
    targetZ = this.lookAtZ,
    maxCamDepth = 1200,
  ): { wx: number; wy: number; wz: number } {
    const uvX = cx - this.lookAtX;
    const uvY = cy - this.lookAtY;
    const offX = uvX * this.rightAxis[0] + uvY * this.screenDownAxis[0];
    const offY = uvX * this.rightAxis[1] + uvY * this.screenDownAxis[1];
    const offZ = uvX * this.rightAxis[2] + uvY * this.screenDownAxis[2];
    const perspK = (1.0 - this.orthoBlend) / this.focalDistance;
    const dzTarget = targetZ - this.lookAtZ;
    const absDepthZ = Math.abs(this.depthAxis[2]);

    let camDepth = dzTarget * this.depthAxis[2];
    if (absDepthZ >= 0.18) {
      const safeDepthZ = this.depthAxis[2];
      const denom = safeDepthZ + perspK * offZ;
      let planeDepth: number | undefined;
      if (Math.abs(denom) > 1e-6) {
        const rawCamDepth = (dzTarget - offZ) / denom;
        const rawW = 1.0 + perspK * rawCamDepth;
        if (rawW >= 0.42 && rawW <= 2.2) {
          planeDepth = rawCamDepth;
        }
      }
      if (planeDepth === undefined) {
        const camDepthLow = (dzTarget - 0.42 * offZ) / safeDepthZ;
        const camDepthHigh = (dzTarget - 2.2 * offZ) / safeDepthZ;
        if (1.0 + perspK * camDepthLow <= 0.42) {
          planeDepth = camDepthLow;
        } else if (1.0 + perspK * camDepthHigh >= 2.2) {
          planeDepth = camDepthHigh;
        } else {
          planeDepth = dzTarget * safeDepthZ;
        }
      }
      const tPlane = Math.max(0, Math.min(1, (absDepthZ - 0.18) / 0.20));
      const smoothT = tPlane * tPlane * (3 - 2 * tPlane);
      const blendedDepth = camDepth + (planeDepth - camDepth) * smoothT;
      camDepth = Math.max(-maxCamDepth, Math.min(maxCamDepth, blendedDepth));
    } else {
      camDepth = Math.max(-maxCamDepth, Math.min(maxCamDepth, camDepth));
    }

    const clampedWClip = Math.max(0.42, Math.min(2.2, 1.0 + perspK * camDepth));
    return {
      wx: this.lookAtX + clampedWClip * offX + camDepth * this.depthAxis[0],
      wy: this.lookAtY + clampedWClip * offY + camDepth * this.depthAxis[1],
      wz: this.lookAtZ + clampedWClip * offZ + camDepth * this.depthAxis[2],
    };
  }

  /**
   * Unprojects a 2D canvas delta `(dxCanvas, dyCanvas)` at a 3D world point `(wx, wy, wz)`.
   * - When `altVerticalMode` is true (`Alt + Drag` in 3D space), vertical pointer motion maps
   *   directly to world `dWz` and horizontal pointer motion maps along the camera right axis.
   * - Otherwise, unprojects onto the horizontal plane at `Z = wz` when `|depthAxis[2]| >= 0.32`,
   *   or onto the camera-facing plane at grazing/horizon angles (`|depthAxis[2]| < 0.32`).
   */
  unprojectScreenDeltaAt3DPoint(
    dxCanvas: number,
    dyCanvas: number,
    wx: number,
    wy: number,
    wz: number,
    altVerticalMode = false,
  ): { dWx: number; dWy: number; dWz: number } {
    const proj = this.projectPoint(wx, wy, wz);
    const invScale = 1.0 / Math.max(0.25, proj.scale);
    if (altVerticalMode) {
      const dWz = (-dyCanvas * invScale) / Math.max(0.35, this.cosPitch) || 0;
      return {
        dWx: dxCanvas * invScale * this.rightAxis[0] || 0,
        dWy: dxCanvas * invScale * this.rightAxis[1] || 0,
        dWz,
      };
    }
    if (Math.abs(this.depthAxis[2]) >= 0.32) {
      const ux = this.rightAxis[0];
      const uy = this.screenDownAxis[0];
      const vx = this.rightAxis[1];
      const vy = this.screenDownAxis[1];
      const det = ux * vy - vx * uy || 1;
      return {
        dWx: ((vy * dxCanvas - vx * dyCanvas) * invScale) / det,
        dWy: ((-uy * dxCanvas + ux * dyCanvas) * invScale) / det,
        dWz: 0,
      };
    }
    return {
      dWx: (dxCanvas * this.rightAxis[0] + dyCanvas * this.screenDownAxis[0]) * invScale,
      dWy: (dxCanvas * this.rightAxis[1] + dyCanvas * this.screenDownAxis[1]) * invScale,
      dWz: (dxCanvas * this.rightAxis[2] + dyCanvas * this.screenDownAxis[2]) * invScale,
    };
  }
}

/**
 * Generates perimeter vertices `(x, y)` + unit outward 2D normals `(nx, ny)` for a rounded rectangle
 * `[minX, maxX] × [minY, maxY]` in the 3D ground plane.
 */
export function buildRoundedRectPerimeter3D(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  radius: number,
  segmentsPerCorner = 6,
): Array<{ x: number; y: number; nx: number; ny: number }> {
  const r = Math.max(2, Math.min(radius, (maxX - minX) * 0.45, (maxY - minY) * 0.45));
  const pts: Array<{ x: number; y: number; nx: number; ny: number }> = [];

  // Clockwise in (X right, Y down) ground plane:
  // Corner 0: Top-Left (cx = minX + r, cy = minY + r), angle PI -> 1.5*PI
  // Corner 1: Top-Right (cx = maxX - r, cy = minY + r), angle -0.5*PI -> 0
  // Corner 2: Bottom-Right (cx = maxX - r, cy = maxY - r), angle 0 -> 0.5*PI
  // Corner 3: Bottom-Left (cx = minX + r, cy = maxY - r), angle 0.5*PI -> PI
  const corners = [
    { cx: minX + r, cy: minY + r, a0: Math.PI, a1: Math.PI * 1.5 },
    { cx: maxX - r, cy: minY + r, a0: -Math.PI * 0.5, a1: 0 },
    { cx: maxX - r, cy: maxY - r, a0: 0, a1: Math.PI * 0.5 },
    { cx: minX + r, cy: maxY - r, a0: Math.PI * 0.5, a1: Math.PI },
  ];

  for (const c of corners) {
    for (let s = 0; s <= segmentsPerCorner; s++) {
      const a = c.a0 + ((c.a1 - c.a0) * s) / segmentsPerCorner;
      const nx = Math.cos(a);
      const ny = Math.sin(a);
      pts.push({
        x: c.cx + nx * r,
        y: c.cy + ny * r,
        nx,
        ny,
      });
    }
  }
  return pts;
}

/**
 * Shades an RGB hex color (`#RRGGBB`) by a brightness multiplier `factor` (e.g. `0.65 .. 1.35`).
 */
export function shadeHexColor(hex: string, factor: number): string {
  const clean = hex.replace(/^#/, "");
  if (clean.length !== 6) return hex;
  const r = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(0, 2), 16) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(2, 4), 16) * factor)));
  const b = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(4, 6), 16) * factor)));
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Draws a true 3D axis-aligned box `[cx - hx, cx + hx] × [cy - hy, cy + hy] × [baseZ, baseZ + heightZ]`
 * projected through `KeystaveCameraRig3D` with 3D backface culling, depth sorting, and directional sun shading.
 * Because all 8 vertices live in 3D world space, the box rotates and foreshortens in 100% lockstep with
 * the ground plane when `Shift + Drag` orbits `yaw` and `pitch`!
 */
export function draw3DBoxMesh(
  ctx: CanvasRenderingContext2D,
  rig: KeystaveCameraRig3D,
  cx: number,
  cy: number,
  baseZ: number,
  hx: number,
  hy: number,
  heightZ: number,
  topColor: string,
  sideColorA: string,
  sideColorB: string,
  strokeColor = "rgba(255, 255, 255, 0.18)",
) {
  const z0 = baseZ;
  const z1 = baseZ + heightZ;

  // 8 vertices of the 3D box in world space:
  // Bottom ring (0..3) clockwise in XY: NW, NE, SE, SW
  // Top ring (4..7) clockwise in XY: NW, NE, SE, SW
  const v = [
    rig.projectPoint(cx - hx, cy - hy, z0), // 0: bot NW
    rig.projectPoint(cx + hx, cy - hy, z0), // 1: bot NE
    rig.projectPoint(cx + hx, cy + hy, z0), // 2: bot SE
    rig.projectPoint(cx - hx, cy + hy, z0), // 3: bot SW
    rig.projectPoint(cx - hx, cy - hy, z1), // 4: top NW
    rig.projectPoint(cx + hx, cy - hy, z1), // 5: top NE
    rig.projectPoint(cx + hx, cy + hy, z1), // 6: top SE
    rig.projectPoint(cx - hx, cy + hy, z1), // 7: top SW
  ];

  // 4 vertical side faces (ordered so outward normal has positive 2D clockwise area on screen when visible)
  // + 1 top face
  const sideFaces: Array<{
    indices: [number, number, number, number];
    nx: number;
    ny: number;
    baseColor: string;
  }> = [
    // North face (y = cy - hy, outward normal (0, -1, 0)): top NE -> top NW -> bot NW -> bot NE
    { indices: [5, 4, 0, 1], nx: 0, ny: -1, baseColor: sideColorB },
    // East face (x = cx + hx, outward normal (+1, 0, 0)): top SE -> top NE -> bot NE -> bot SE
    { indices: [6, 5, 1, 2], nx: 1, ny: 0, baseColor: sideColorB },
    // South face (y = cy + hy, outward normal (0, +1, 0)): top SW -> top SE -> bot SE -> bot SW
    { indices: [7, 6, 2, 3], nx: 0, ny: 1, baseColor: sideColorA },
    // West face (x = cx - hx, outward normal (-1, 0, 0)): top NW -> top SW -> bot SW -> bot NW
    { indices: [4, 7, 3, 0], nx: -1, ny: 0, baseColor: sideColorA },
  ];

  // Filter visible side faces via 3D view-space normal test (`dot(normal, depthAxis) < 0` means facing camera)
  const visibleSides = sideFaces
    .filter((f) => {
      const dotCam = f.nx * rig.depthAxis[0] + f.ny * rig.depthAxis[1];
      return dotCam < 0.02;
    })
    .map((f) => {
      const [i0, i1, i2, i3] = f.indices;
      const avgDepth = (v[i0].depth + v[i1].depth + v[i2].depth + v[i3].depth) * 0.25;
      // Directional light from SW-Top in camera space
      const camNx = f.nx * rig.rightAxis[0] + f.ny * rig.rightAxis[1];
      const shade = 0.88 + camNx * -0.14;
      return {
        pts: [v[i0], v[i1], v[i2], v[i3]],
        avgDepth,
        fill: shadeHexColor(f.baseColor, shade),
      };
    })
    .sort((a, b) => b.avgDepth - a.avgDepth);

  ctx.lineWidth = 0.85;
  ctx.strokeStyle = strokeColor;

  for (const side of visibleSides) {
    ctx.fillStyle = side.fill;
    ctx.beginPath();
    ctx.moveTo(side.pts[0].x, side.pts[0].y);
    ctx.lineTo(side.pts[1].x, side.pts[1].y);
    ctx.lineTo(side.pts[2].x, side.pts[2].y);
    ctx.lineTo(side.pts[3].x, side.pts[3].y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // Top face (always visible since camera is above ground plane `sinPitch > 0`)
  ctx.fillStyle = topColor;
  ctx.beginPath();
  ctx.moveTo(v[4].x, v[4].y);
  ctx.lineTo(v[5].x, v[5].y);
  ctx.lineTo(v[6].x, v[6].y);
  ctx.lineTo(v[7].x, v[7].y);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
}

/**
 * Draws a true 3D 4-sided pyramid / dome roof on top of `(cx, cy, baseZ)` with half-sizes `(hx, hy)` and apex `heightZ`.
 */
export function draw3DPyramidMesh(
  ctx: CanvasRenderingContext2D,
  rig: KeystaveCameraRig3D,
  cx: number,
  cy: number,
  baseZ: number,
  hx: number,
  hy: number,
  heightZ: number,
  colorA: string,
  colorB: string,
  strokeColor = "rgba(255, 255, 255, 0.22)",
) {
  const b0 = rig.projectPoint(cx - hx, cy - hy, baseZ);
  const b1 = rig.projectPoint(cx + hx, cy - hy, baseZ);
  const b2 = rig.projectPoint(cx + hx, cy + hy, baseZ);
  const b3 = rig.projectPoint(cx - hx, cy + hy, baseZ);
  const apex = rig.projectPoint(cx, cy, baseZ + heightZ);

  const faces = [
    { pts: [b0, b1, apex], fill: colorB },
    { pts: [b1, b2, apex], fill: colorB },
    { pts: [b2, b3, apex], fill: colorA },
    { pts: [b3, b0, apex], fill: colorA },
  ]
    .map((f) => ({
      ...f,
      avgDepth: (f.pts[0].depth + f.pts[1].depth + f.pts[2].depth) / 3,
    }))
    .sort((a, b) => b.avgDepth - a.avgDepth);

  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 0.85;
  for (const f of faces) {
    ctx.fillStyle = f.fill;
    ctx.beginPath();
    ctx.moveTo(f.pts[0].x, f.pts[0].y);
    ctx.lineTo(f.pts[1].x, f.pts[1].y);
    ctx.lineTo(f.pts[2].x, f.pts[2].y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

/**
 * Draws a true 3D octahedron crystal centered at `(cx, cy, centerZ)` with horizontal radius `rXY`,
 * vertical half-height `rZ`, and optional Z-axis rotation `rotRad` for continuous 3D crystal spin.
 */
export function draw3DOctahedronMesh(
  ctx: CanvasRenderingContext2D,
  rig: KeystaveCameraRig3D,
  cx: number,
  cy: number,
  centerZ: number,
  rXY: number,
  rZ: number,
  topColor: string,
  botColor: string,
  strokeColor: string,
  rotRad = 0,
) {
  const top = rig.projectPoint(cx, cy, centerZ + rZ);
  const bot = rig.projectPoint(cx, cy, centerZ - rZ);
  const angles = [
    Math.PI + rotRad,
    -Math.PI * 0.5 + rotRad,
    rotRad,
    Math.PI * 0.5 + rotRad,
  ];
  const ringWorld = angles.map((a) => ({
    wx: cx + Math.cos(a) * rXY,
    wy: cy + Math.sin(a) * rXY,
    nx: Math.cos(a),
    ny: Math.sin(a),
  }));
  const ring = ringWorld.map((p) => rig.projectPoint(p.wx, p.wy, centerZ));

  const tris: Array<{
    pts: [ProjectedVertex3D, ProjectedVertex3D, ProjectedVertex3D];
    fill: string;
    depth: number;
  }> = [];
  for (let i = 0; i < 4; i++) {
    const next = (i + 1) % 4;
    const p0 = ring[i];
    const p1 = ring[next];
    const avgNx = (ringWorld[i].nx + ringWorld[next].nx) * 0.5;
    const avgNy = (ringWorld[i].ny + ringWorld[next].ny) * 0.5;
    const camNx = avgNx * rig.rightAxis[0] + avgNy * rig.rightAxis[1];
    const topShade = Math.max(0.74, Math.min(1.18, 0.96 - camNx * 0.16));
    const botShade = Math.max(0.66, Math.min(1.06, 0.84 - camNx * 0.14));

    tris.push({
      pts: [p0, p1, top],
      fill: shadeHexColor(topColor, topShade),
      depth: (p0.depth + p1.depth + top.depth) / 3,
    });
    tris.push({
      pts: [p1, p0, bot],
      fill: shadeHexColor(botColor, botShade),
      depth: (p0.depth + p1.depth + bot.depth) / 3,
    });
  }
  tris.sort((a, b) => b.depth - a.depth);

  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 1.0;
  for (const t of tris) {
    ctx.fillStyle = t.fill;
    ctx.beginPath();
    ctx.moveTo(t.pts[0].x, t.pts[0].y);
    ctx.lineTo(t.pts[1].x, t.pts[1].y);
    ctx.lineTo(t.pts[2].x, t.pts[2].y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

/**
 * Draws a true 3D tapered architectural frustum (beveled plinth, tapered obelisk, ziggurat step)
 * from bottom half-extents `(hx0, hy0)` at `baseZ` to top half-extents `(hx1, hy1)` at `baseZ + heightZ`.
 */
export function draw3DFrustumMesh(
  ctx: CanvasRenderingContext2D,
  rig: KeystaveCameraRig3D,
  cx: number,
  cy: number,
  baseZ: number,
  hx0: number,
  hy0: number,
  hx1: number,
  hy1: number,
  heightZ: number,
  topColor: string,
  sideColorA: string,
  sideColorB: string,
  strokeColor = "rgba(255, 255, 255, 0.20)",
  rotRad = 0,
) {
  const z0 = baseZ;
  const z1 = baseZ + heightZ;
  const c = Math.cos(rotRad);
  const s = Math.sin(rotRad);

  const rotPt = (lx: number, ly: number, z: number) =>
    rig.projectPoint(cx + lx * c - ly * s, cy + lx * s + ly * c, z);
  const rotNorm = (nx: number, ny: number) => ({
    nx: nx * c - ny * s,
    ny: nx * s + ny * c,
  });

  const v = [
    rotPt(-hx0, -hy0, z0),
    rotPt(hx0, -hy0, z0),
    rotPt(hx0, hy0, z0),
    rotPt(-hx0, hy0, z0),
    rotPt(-hx1, -hy1, z1),
    rotPt(hx1, -hy1, z1),
    rotPt(hx1, hy1, z1),
    rotPt(-hx1, hy1, z1),
  ];

  const rawSides: Array<{
    indices: [number, number, number, number];
    nx: number;
    ny: number;
    baseColor: string;
  }> = [
    { indices: [5, 4, 0, 1], ...rotNorm(0, -1), baseColor: sideColorB },
    { indices: [6, 5, 1, 2], ...rotNorm(1, 0), baseColor: sideColorB },
    { indices: [7, 6, 2, 3], ...rotNorm(0, 1), baseColor: sideColorA },
    { indices: [4, 7, 3, 0], ...rotNorm(-1, 0), baseColor: sideColorA },
  ];

  const visibleSides = rawSides
    .filter((f) => f.nx * rig.depthAxis[0] + f.ny * rig.depthAxis[1] < 0.14)
    .map((f) => {
      const [i0, i1, i2, i3] = f.indices;
      const avgDepth = (v[i0].depth + v[i1].depth + v[i2].depth + v[i3].depth) * 0.25;
      const camNx = f.nx * rig.rightAxis[0] + f.ny * rig.rightAxis[1];
      const shade = 0.90 + camNx * -0.16;
      return {
        pts: [v[i0], v[i1], v[i2], v[i3]],
        avgDepth,
        fill: shadeHexColor(f.baseColor, shade),
      };
    })
    .sort((a, b) => b.avgDepth - a.avgDepth);

  ctx.lineWidth = 0.9;
  ctx.strokeStyle = strokeColor;

  for (const side of visibleSides) {
    ctx.fillStyle = side.fill;
    ctx.beginPath();
    ctx.moveTo(side.pts[0].x, side.pts[0].y);
    ctx.lineTo(side.pts[1].x, side.pts[1].y);
    ctx.lineTo(side.pts[2].x, side.pts[2].y);
    ctx.lineTo(side.pts[3].x, side.pts[3].y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  if (hx1 > 0.5 && hy1 > 0.5) {
    ctx.fillStyle = topColor;
    ctx.beginPath();
    ctx.moveTo(v[4].x, v[4].y);
    ctx.lineTo(v[5].x, v[5].y);
    ctx.lineTo(v[6].x, v[6].y);
    ctx.lineTo(v[7].x, v[7].y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

/**
 * Draws a true 3D N-sided polygonal prism / cylinder / dome cap (`sides` facets, `rBot` to `rTop`)
 * with per-facet directional sun shading and depth sorting.
 */
export function draw3DCylinderMesh(
  ctx: CanvasRenderingContext2D,
  rig: KeystaveCameraRig3D,
  cx: number,
  cy: number,
  baseZ: number,
  rBot: number,
  rTop: number,
  heightZ: number,
  sides: number,
  topColor: string,
  sideBaseHex: string,
  strokeColor = "rgba(255, 255, 255, 0.18)",
  rotRad = 0,
) {
  const n = Math.max(3, Math.min(20, Math.round(sides)));
  const z0 = baseZ;
  const z1 = baseZ + heightZ;

  const botPts: ProjectedVertex3D[] = [];
  const topPts: ProjectedVertex3D[] = [];
  const angles: number[] = [];

  for (let i = 0; i < n; i++) {
    const a = rotRad + (i / n) * Math.PI * 2;
    angles.push(a);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    botPts.push(rig.projectPoint(cx + ca * rBot, cy + sa * rBot, z0));
    topPts.push(rig.projectPoint(cx + ca * rTop, cy + sa * rTop, z1));
  }

  const facets: Array<{
    pts: [ProjectedVertex3D, ProjectedVertex3D, ProjectedVertex3D, ProjectedVertex3D];
    avgDepth: number;
    fill: string;
  }> = [];

  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const midAngle = rotRad + ((i + 0.5) / n) * Math.PI * 2;
    const nx = Math.cos(midAngle);
    const ny = Math.sin(midAngle);
    const dotCam = nx * rig.depthAxis[0] + ny * rig.depthAxis[1];
    if (dotCam < 0.18) {
      const pB0 = botPts[i];
      const pB1 = botPts[next];
      const pT1 = topPts[next];
      const pT0 = topPts[i];
      const avgDepth = (pB0.depth + pB1.depth + pT1.depth + pT0.depth) * 0.25;
      const camNx = nx * rig.rightAxis[0] + ny * rig.rightAxis[1];
      const camNy = nx * rig.screenDownAxis[0] + ny * rig.screenDownAxis[1];
      const shade = Math.max(0.68, Math.min(1.22, 0.90 - camNx * 0.18 + camNy * 0.08));
      facets.push({
        pts: [pT0, pT1, pB1, pB0],
        avgDepth,
        fill: shadeHexColor(sideBaseHex, shade),
      });
    }
  }

  facets.sort((a, b) => b.avgDepth - a.avgDepth);

  ctx.lineWidth = 0.85;
  ctx.strokeStyle = strokeColor;
  for (const f of facets) {
    ctx.fillStyle = f.fill;
    ctx.beginPath();
    ctx.moveTo(f.pts[0].x, f.pts[0].y);
    ctx.lineTo(f.pts[1].x, f.pts[1].y);
    ctx.lineTo(f.pts[2].x, f.pts[2].y);
    ctx.lineTo(f.pts[3].x, f.pts[3].y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  if (rTop > 0.6) {
    ctx.fillStyle = topColor;
    ctx.beginPath();
    ctx.moveTo(topPts[0].x, topPts[0].y);
    for (let i = 1; i < n; i++) {
      ctx.lineTo(topPts[i].x, topPts[i].y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

/**
 * Projects a true 3D tilted orbital ring / gyroscope / astrolabe dial around `(cx, cy, cz)`
 * with optional orbiting satellite beads at `spinRad`.
 */
export function draw3DOrbitalRing(
  ctx: CanvasRenderingContext2D,
  rig: KeystaveCameraRig3D,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  tiltX: number,
  tiltY: number,
  spinRad: number,
  strokeColor: string,
  lineWidth = 1.2,
  satelliteCount = 0,
  satelliteColor = "#FAF9F5",
  segments = 28,
) {
  const pts: ProjectedVertex3D[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const lx = Math.cos(a) * radius;
    const ly = Math.sin(a) * radius;
    const lz = lx * Math.sin(tiltX) + ly * Math.sin(tiltY);
    pts.push(rig.projectPoint(cx + lx, cy + ly, cz + lz));
  }

  ctx.save();
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i].x, pts[i].y);
  }
  ctx.closePath();
  ctx.stroke();

  if (satelliteCount > 0) {
    for (let s = 0; s < satelliteCount; s++) {
      const a = spinRad + (s / satelliteCount) * Math.PI * 2;
      const lx = Math.cos(a) * radius;
      const ly = Math.sin(a) * radius;
      const lz = lx * Math.sin(tiltX) + ly * Math.sin(tiltY);
      const sp = rig.projectPoint(cx + lx, cy + ly, cz + lz);
      ctx.fillStyle = satelliteColor;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, lineWidth + 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/**
 * Draws a 3D technical CAD wireframe bounding cage with an optional animated horizontal laser scan-slice.
 */
export function draw3DWireframeBox(
  ctx: CanvasRenderingContext2D,
  rig: KeystaveCameraRig3D,
  cx: number,
  cy: number,
  baseZ: number,
  hx: number,
  hy: number,
  heightZ: number,
  wireColor: string,
  scanRatio: number | null = null,
  scanColor = "#38BDF8",
) {
  const z0 = baseZ;
  const z1 = baseZ + heightZ;
  const b = [
    rig.projectPoint(cx - hx, cy - hy, z0),
    rig.projectPoint(cx + hx, cy - hy, z0),
    rig.projectPoint(cx + hx, cy + hy, z0),
    rig.projectPoint(cx - hx, cy + hy, z0),
  ];
  const t = [
    rig.projectPoint(cx - hx, cy - hy, z1),
    rig.projectPoint(cx + hx, cy - hy, z1),
    rig.projectPoint(cx + hx, cy + hy, z1),
    rig.projectPoint(cx - hx, cy + hy, z1),
  ];

  ctx.save();
  ctx.strokeStyle = wireColor;
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const next = (i + 1) % 4;
    ctx.moveTo(b[i].x, b[i].y);
    ctx.lineTo(b[next].x, b[next].y);
    ctx.moveTo(t[i].x, t[i].y);
    ctx.lineTo(t[next].x, t[next].y);
    ctx.moveTo(b[i].x, b[i].y);
    ctx.lineTo(t[i].x, t[i].y);
  }
  ctx.stroke();

  if (scanRatio !== null) {
    const clamped = Math.max(0, Math.min(1, scanRatio));
    const zScan = z0 + heightZ * clamped;
    const sRing = [
      rig.projectPoint(cx - hx - 2, cy - hy - 2, zScan),
      rig.projectPoint(cx + hx + 2, cy - hy - 2, zScan),
      rig.projectPoint(cx + hx + 2, cy + hy + 2, zScan),
      rig.projectPoint(cx - hx - 2, cy + hy + 2, zScan),
    ];
    ctx.fillStyle = "rgba(56, 189, 248, 0.12)";
    ctx.strokeStyle = scanColor;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(sRing[0].x, sRing[0].y);
    ctx.lineTo(sRing[1].x, sRing[1].y);
    ctx.lineTo(sRing[2].x, sRing[2].y);
    ctx.lineTo(sRing[3].x, sRing[3].y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}


// ============================================================================
// CRITICALLY-DAMPED LOG-SPACE ZOOM SPRING & FOCAL-ANCHOR KINEMATICS
// ============================================================================

/** Ordinary wheel floor. A larger scene can extend this range to include its fitted view. */
export const ZOOM_MIN = 0.01;
export const ZOOM_MAX = 2.1;
/** Positive numerical guard for division and log-space interpolation, including sub-1% fits. */
export const ZOOM_EPSILON = 1e-6;

export function clampCanvasZoom(zoom: number): number {
  return Number.isFinite(zoom) ? Math.max(ZOOM_EPSILON, Math.min(ZOOM_MAX, zoom)) : 0.92;
}

export function formatCanvasZoom(zoom: number): string {
  const percent = clampCanvasZoom(zoom) * 100;
  return `${percent < 10 ? Number(percent.toPrecision(2)) : Math.round(percent)}%`;
}

export interface ZoomDampingSpringState {
  zoom: number;
  targetZoom: number;
  logZoomVelocity: number;
  panX: number;
  panY: number;
  targetPanX: number;
  targetPanY: number;
  panVelX: number;
  panVelY: number;
  anchorScreenX: number;
  anchorScreenY: number;
  /**
   * When `true` (default, used for wheel/pinch zoom), `panX/panY` and `targetPanX/targetPanY`
   * pivot around `(anchorScreenX, anchorScreenY)` by `zoomRatio` so the world point under the
   * cursor stays fixed. When `false` (used for camera reset/fit or programmatic centering),
   * `targetPanX/targetPanY` already represent the exact destination at `targetZoom` and must
   * not be shifted by `zoomRatio`.
   */
  pivotAroundAnchor?: boolean;
}

/**
 * Applies a continuous, magnitude-proportional wheel or trackpad pinch impulse in logarithmic
 * zoom space (`ln(zoom)`) with soft boundary resistance near the active limits.
 */
export function applyWheelZoomImpulse(
  state: ZoomDampingSpringState,
  rawDeltaY: number,
  deltaMode: number,
  anchorScreenX: number,
  anchorScreenY: number,
  isPinchGesture = false,
  minZoom = ZOOM_MIN,
  maxZoom = ZOOM_MAX,
): number {
  if (!Number.isFinite(rawDeltaY) || Math.abs(rawDeltaY) < 1e-5) {
    return state.targetZoom;
  }

  // 1. Normalize browser wheel delta across pixel (0), line (1), and page (2) modes
  const modeScale = deltaMode === 1 ? 18 : deltaMode === 2 ? 120 : 1;
  const normDelta = rawDeltaY * modeScale;

  // 2. Smooth saturation (`tanh`-like soft clamp) so trackpad micro-ticks (0.5..4px) are silky
  //    while fast mouse wheel flicks never jump abruptly
  const maxStepDelta = isPinchGesture ? 36 : 54;
  const softDelta = maxStepDelta * Math.tanh(normDelta / maxStepDelta);

  // 3. Log-space sensitivity (perceptually uniform across all magnification levels)
  const sensitivity = isPinchGesture ? 0.0072 : 0.0024;
  let dLogZoom = -softDelta * sensitivity;

  // 4. Soft boundary cushion as `targetZoom` approaches `minZoom` or `maxZoom`
  // A resize or a restored view can place the camera below the current floor.
  // Allow zooming back in from there without snapping to the new limit.
  const floor = Math.min(minZoom, clampCanvasZoom(state.targetZoom));
  const logMin = Math.log(floor);
  const logMax = Math.log(maxZoom);
  const curLogTarget = Math.log(Math.min(maxZoom, clampCanvasZoom(state.targetZoom)));
  // Keep the cushion within the last ~2x, independent of the size of the scene.
  const cushionWidth = Math.min(Math.log(2), Math.max(0.1, logMax - logMin) * 0.22);
  if (dLogZoom > 0) {
    const remainingUp = Math.max(0, (logMax - curLogTarget) / cushionWidth);
    const cushion = Math.min(1.0, 0.28 + 0.72 * remainingUp);
    dLogZoom *= cushion;
  } else if (dLogZoom < 0) {
    const remainingDown = Math.max(0, (curLogTarget - logMin) / cushionWidth);
    const cushion = Math.min(1.0, 0.28 + 0.72 * remainingDown);
    dLogZoom *= cushion;
  }

  const nextLogTarget = Math.max(logMin, Math.min(logMax, curLogTarget + dLogZoom));
  state.targetZoom = nextLogTarget === logMin ? floor : nextLogTarget === logMax ? maxZoom : Math.exp(nextLogTarget);
  state.anchorScreenX = anchorScreenX;
  state.anchorScreenY = anchorScreenY;
  state.pivotAroundAnchor = true;
  return state.targetZoom;
}

/**
 * Advances both the logarithmic zoom (`ln(zoom)`) and pan (`panX, panY`) using exact analytical
 * second-order critically-damped springs ($\zeta = 1.0$), while pivoting `panX/panY` by the exact
 * per-frame scale ratio around `(anchorScreenX, anchorScreenY)` when `pivotAroundAnchor !== false`
 * so the world point under the cursor never drifts during wheel/pinch zoom.
 */
export function stepCriticallyDampedZoomSpring(
  state: ZoomDampingSpringState,
  dtSeconds = 1 / 60,
  zoomOmega = 14.5,
  panOmega = 16.0,
): { zoomRatio: number; isZooming: boolean } {
  const dt = Math.max(0.001, Math.min(0.05, dtSeconds));
  const prevZoom = state.zoom;

  // 1. Exact closed-form critically-damped spring ($\zeta = 1$) in logarithmic zoom space `u = ln(zoom)`
  const uCur = Math.log(Math.max(ZOOM_EPSILON, state.zoom));
  const uTarget = Math.log(Math.max(ZOOM_EPSILON, state.targetZoom));
  const x0 = uCur - uTarget;
  // A reversal or a closer destination must not carry us past the new limit.
  const v0 = x0 * state.logZoomVelocity < 0
    ? Math.sign(state.logZoomVelocity) * Math.min(Math.abs(state.logZoomVelocity), zoomOmega * Math.abs(x0))
    : 0;

  if (Math.abs(x0) > 1e-5 || Math.abs(v0) > 1e-4) {
    const expTerm = Math.exp(-zoomOmega * dt);
    const c1 = v0 + zoomOmega * x0;
    const xNext = (x0 + c1 * dt) * expTerm;
    const vNext = (v0 - c1 * zoomOmega * dt) * expTerm;
    state.zoom = Math.exp(uTarget + xNext);
    state.logZoomVelocity = vNext;
  } else {
    state.zoom = state.targetZoom;
    state.logZoomVelocity = 0;
  }

  const zoomRatio = state.zoom / prevZoom;
  const isZooming = Math.abs(zoomRatio - 1.0) > 1e-5;

  // 2. Pivot `panX / panY` and `targetPanX / targetPanY` around `(anchorScreenX, anchorScreenY)`
  //    by the exact `zoomRatio` of this frame when wheel/pinch zooming -> 0.000px cursor anchor drift!
  //    Skip when `pivotAroundAnchor === false` (camera reset/fit or programmatic centering) so
  //    `targetPanX / targetPanY` are never shifted away from the destination center.
  if (state.pivotAroundAnchor !== false && zoomRatio !== 1) {
    const ax = state.anchorScreenX;
    const ay = state.anchorScreenY;
    state.panX = ax - (ax - state.panX) * zoomRatio;
    state.panY = ay - (ay - state.panY) * zoomRatio;
    state.targetPanX = ax - (ax - state.targetPanX) * zoomRatio;
    state.targetPanY = ay - (ay - state.targetPanY) * zoomRatio;
  } else if (state.pivotAroundAnchor === false && (Math.abs(x0) > 1e-5 || v0 !== 0)) {
    // During a fit, keep a world point's screen position between its two endpoints.
    // Independent pan and log-zoom springs can sweep a distant graph offscreen en route.
    const t = (state.zoom - prevZoom) / (state.targetZoom - prevZoom);
    state.panX += (state.targetPanX - state.panX) * t;
    state.panY += (state.targetPanY - state.panY) * t;
    state.panVelX = 0;
    state.panVelY = 0;
    return { zoomRatio, isZooming };
  }

  // 3. Critically-damped spring for any remaining translational pan offset (`targetPanX - panX`)
  const px0 = state.panX - state.targetPanX;
  const py0 = state.panY - state.targetPanY;
  if (
    Math.hypot(px0, py0) > 0.02 ||
    Math.hypot(state.panVelX, state.panVelY) > 0.1
  ) {
    const expPan = Math.exp(-panOmega * dt);
    const cx = state.panVelX + panOmega * px0;
    const cy = state.panVelY + panOmega * py0;
    state.panX = state.targetPanX + (px0 + cx * dt) * expPan;
    state.panY = state.targetPanY + (py0 + cy * dt) * expPan;
    state.panVelX = (state.panVelX - cx * panOmega * dt) * expPan;
    state.panVelY = (state.panVelY - cy * panOmega * dt) * expPan;
  } else {
    state.panX = state.targetPanX;
    state.panY = state.targetPanY;
    state.panVelX = 0;
    state.panVelY = 0;
  }

  return { zoomRatio, isZooming };
}

