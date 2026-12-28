// 3D sandbox ground basis and screen <-> ground projection.
import { KeystaveCameraRig3D } from "../../cameraRig3d.ts";
import { resolveActiveEffectiveLayoutAlgo, wb } from "../core/state.ts";
import type { ViewPresetId } from "../core/types.ts";
import type { ProjectSpatialLayoutResult } from "../layout/layoutTypes.ts";
import { computeProjectSpatialLayout } from "../layout/projectLayout.ts";

/** The camera's look-at height belongs to the preset, including when restoring a project. */
export const SANDBOX_PRESETS = {
  "3d_iso": { yaw: -0.14, pitch: 0.72, lookAtZ: 0 },
  "3d_low": { yaw: 0.22, pitch: 0.56, lookAtZ: 0 },
  "3d_west": { yaw: -0.32, pitch: 0.66, lookAtZ: 0 },
  "3d_top": { yaw: 0, pitch: 0.88, lookAtZ: 0 },
  "3d_space_iso": { yaw: -0.28, pitch: 0.48, lookAtZ: 90 },
  "3d_space_horizon": { yaw: 0.18, pitch: 0.24, lookAtZ: 110 },
  "3d_space_zenith": { yaw: 0, pitch: 0.92, lookAtZ: 60 },
} satisfies Record<Exclude<ViewPresetId, "2d_workflow">, { yaw: number; pitch: number; lookAtZ: number }>;

export function setSandboxPresetTarget(preset: Exclude<ViewPresetId, "2d_workflow">): void {
  const pose = SANDBOX_PRESETS[preset];
  wb.targetCameraYaw = pose.yaw;
  wb.targetCameraPitch = pose.pitch;
  wb.targetSandboxLookAtZ = pose.lookAtZ;
}

export function getSandboxGroundBasis(yaw = wb.cameraYaw, pitch = wb.cameraPitch) {
  const rig = new KeystaveCameraRig3D({
    yaw,
    pitch,
    lookAtX: wb.activeSandboxLookAtX,
    lookAtY: wb.activeSandboxLookAtY,
    orthoBlend: 1.0,
  });
  return {
    ux: rig.rightAxis[0],
    uy: rig.screenDownAxis[0],
    vx: rig.rightAxis[1],
    vy: rig.screenDownAxis[1],
    pitch: rig.sinPitch,
    zScale: rig.cosPitch,
  };
}

export function projectSandbox3DPoint(
  wx: number,
  wy: number,
  wz = 0,
  yaw = wb.cameraYaw,
  pitch = wb.cameraPitch,
): { x: number; y: number } {
  const rig =
    yaw === wb.cameraYaw && pitch === wb.cameraPitch
      ? wb.activeSandboxCameraRig
      : new KeystaveCameraRig3D({
          yaw,
          pitch,
          lookAtX: wb.activeSandboxLookAtX,
          lookAtY: wb.activeSandboxLookAtY,
          orthoBlend: 0.42,
          sceneReach: liveSandboxSceneReach3D(),
        });
  const pt = rig.projectPoint(wx, wy, wz);
  return { x: pt.x, y: pt.y };
}

export function unprojectSandboxScreenDeltaToGround(
  dxWorld: number,
  dyWorld: number,
  yaw = wb.cameraYaw,
  pitch = wb.cameraPitch,
): { dWx: number; dWy: number } {
  const rig =
    yaw === wb.cameraYaw && pitch === wb.cameraPitch
      ? wb.activeSandboxCameraRig
      : new KeystaveCameraRig3D({
          yaw,
          pitch,
          lookAtX: wb.activeSandboxLookAtX,
          lookAtY: wb.activeSandboxLookAtY,
          orthoBlend: 0.42,
          sceneReach: liveSandboxSceneReach3D(),
        });
  return rig.unprojectDeltaToGround(dxWorld, dyWorld);
}

/** Ground padding around each territory deck and dragged node: rims, corner props and caption pills. */
export const SANDBOX_SCENE_REACH_PAD = 96;

/** Height padding above the tallest node: sculpture crowns and capped 3D arches. */
export const SANDBOX_SCENE_REACH_HEIGHT_PAD = 320;

/** Scene reach is rounded up to this step so a small layout change does not change the eye distance. */
export const SANDBOX_SCENE_REACH_STEP = 256;

/** Rounds a measured reach up to `SANDBOX_SCENE_REACH_STEP`; 0 stays 0. */
export function quantizeSandboxSceneReach3D(reach: number): number {
  if (!Number.isFinite(reach) || reach <= 0) return 0;
  return Math.ceil(reach / SANDBOX_SCENE_REACH_STEP) * SANDBOX_SCENE_REACH_STEP;
}

/**
 * Scene reach of a 3D layout from `(lookAtX, lookAtY, 0)`: the farthest padded corner of any territory deck
 * (deck bounds enclose their nodes on the ground), raised by the tallest node offset, or of any `extraPoints`
 * such as dragged node positions, rounded by `quantizeSandboxSceneReach3D`. The rig turns it into an eye
 * distance (`resolveSandboxFocalDistance`) that keeps the whole scene in front of the eye at every yaw and pitch.
 */
export function measureLayoutSceneReach3D(
  layout: Pick<ProjectSpatialLayoutResult, "territories" | "territoryBounds" | "nodeOffsets">,
  extraPoints: Iterable<{ wx: number; wy: number; wz?: number }>,
  lookAtX: number,
  lookAtY: number,
): number {
  const pad = SANDBOX_SCENE_REACH_PAD;
  let maxAbsDz = 0;
  for (const offset of layout.nodeOffsets.values()) {
    const dz = offset.dz ?? 0;
    if (Number.isFinite(dz)) maxAbsDz = Math.max(maxAbsDz, Math.abs(dz));
  }
  let maxSq = 0;
  const reachSq = (dx: number, dy: number, dz: number) => {
    const sq = dx * dx + dy * dy + dz * dz;
    if (Number.isFinite(sq)) maxSq = Math.max(maxSq, sq);
  };
  for (const [tid, tinfo] of layout.territories) {
    const bnd = layout.territoryBounds.get(tid);
    const minX = tinfo.originX + (bnd?.localMinX ?? 0) - pad;
    const maxX = tinfo.originX + (bnd?.localMaxX ?? 0) + pad;
    const minY = tinfo.originY + (bnd?.localMinY ?? 0) - pad;
    const maxY = tinfo.originY + (bnd?.localMaxY ?? 0) + pad;
    reachSq(
      Math.max(Math.abs(minX - lookAtX), Math.abs(maxX - lookAtX)),
      Math.max(Math.abs(minY - lookAtY), Math.abs(maxY - lookAtY)),
      Math.abs(tinfo.originZ ?? 0) + maxAbsDz + SANDBOX_SCENE_REACH_HEIGHT_PAD,
    );
  }
  for (const p of extraPoints) {
    reachSq(
      Math.abs(p.wx - lookAtX) + pad,
      Math.abs(p.wy - lookAtY) + pad,
      Math.abs(p.wz ?? 0) + SANDBOX_SCENE_REACH_HEIGHT_PAD,
    );
  }
  return quantizeSandboxSceneReach3D(Math.sqrt(maxSq));
}

/**
 * Points a reach measurement must cover beyond the layout: nodes dragged to custom 3D positions in the active
 * project and layout (keys from `getCustomNodePosKey`).
 */
export function collectCustom3DNodePositions(): Array<{ wx: number; wy: number; wz?: number }> {
  const prefix = `${wb.SNAP?.active_project_id ?? "default"}::${resolveActiveEffectiveLayoutAlgo("3d")}::3d::`;
  const out: Array<{ wx: number; wy: number; wz?: number }> = [];
  for (const [key, pos] of wb.customNodePosMap) {
    if (key.startsWith(prefix)) out.push(pos);
  }
  return out;
}

/**
 * Syncs the reach the 3D rig uses with the scene static's: the live reach eases toward it in the frame loop,
 * and snaps to it when the project changes, so a switched project never renders with another project's eye.
 */
export function syncSandboxSceneReach3D(projectId: string, reach: number): void {
  wb.targetSandboxSceneReach3D = reach;
  if (wb.sandboxSceneReachProjectId !== projectId) {
    wb.sandboxSceneReachProjectId = projectId;
    wb.activeSandboxSceneReach3D = reach;
  }
}

/** Measures the active project's 3D reach from its layout and syncs it, before any 3D frame has (entering 3D). */
export function refreshSandboxSceneReach3D(): void {
  const reach = measureLayoutSceneReach3D(
    computeProjectSpatialLayout({ mode: "3d" }),
    collectCustom3DNodePositions(),
    wb.activeSandboxLookAtX,
    wb.activeSandboxLookAtY,
  );
  syncSandboxSceneReach3D(wb.SNAP?.active_project_id ?? "default", reach);
}

/** Scene reach for the live 3D rig: the eased reach plus the look-at height. */
export function liveSandboxSceneReach3D(): number {
  return wb.activeSandboxSceneReach3D + Math.abs(wb.activeSandboxLookAtZ);
}

/** Scene reach for a rig that frames the settled scene (fit, view presets). */
export function targetSandboxSceneReach3D(): number {
  return wb.targetSandboxSceneReach3D + Math.abs(wb.targetSandboxLookAtZ);
}
