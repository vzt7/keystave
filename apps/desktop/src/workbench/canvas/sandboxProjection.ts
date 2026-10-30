// 3D sandbox ground basis and screen <-> ground projection.
import { KeystaveCameraRig3D } from "../../cameraRig3d.ts";
import { wb } from "../core/state.ts";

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
        });
  return rig.unprojectDeltaToGround(dxWorld, dyWorld);
}
