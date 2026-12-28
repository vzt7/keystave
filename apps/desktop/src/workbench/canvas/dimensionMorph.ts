// Camera and node geometry for the 2D <-> 3D morph (pure). At `sandboxMorph = 0` the 3D layer is seen
// from overhead with every node under its 2D card; at `1` it is the 3D layout at its 3D camera pose.
// One ground point stays pinned to the same screen point the whole way, so the tilt never drifts.
import { KeystaveCameraRig3D } from "../../cameraRig3d.ts";

/** Steepest orbit pitch (`sin(elevation)`): the diorama reads almost like the flat 2D board. */
export const PLAN_VIEW_PITCH = 0.95;
const SANDBOX_ORTHO_BLEND = 0.42;
/** World size of a 2D rest card (`CARD_W` x `CARD_H`); nodes start under the card centers. */
const CARD_HALF_W = 114;
const CARD_HALF_H = 41;

export interface DimensionMorphPlan {
  /** Scale at the 2D end and (when different) at the 3D end. */
  zoom: number;
  zoom3D?: number;
  volumetric?: boolean;
  endLookAtZ?: number;
  /** 2D layer pan for the whole transition */
  pan2D: { x: number; y: number };
  /** Ground point kept at `(screenX, screenY)` while the camera tilts */
  anchor: { wx: number; wy: number; wz?: number; screenX: number; screenY: number };
  lookAtX: number;
  lookAtY: number;
  /** Scene reach the morph rig keeps in front of its eye (`resolveSandboxFocalDistance`); 0 when omitted */
  sceneReach?: number;
  /** 3D camera pose at `sandboxMorph = 1` */
  endYaw: number;
  endPitch: number;
  /** Ground position under each 2D card center at the overhead pose, keyed `cleanId::branchId` */
  planNodePositions: Map<string, { wx: number; wy: number }>;
}

export interface DimensionMorphCamera {
  zoom: number;
  yaw: number;
  pitch: number;
  panX: number;
  panY: number;
  rig: KeystaveCameraRig3D;
}

/** Overhead yaw: the multiple of `2π` nearest to `endYaw`, so the tilt takes the short way round. */
function resolvePlanYaw(endYaw: number): number {
  const turns = Math.round(endYaw / (Math.PI * 2));
  return turns === 0 ? 0 : turns * Math.PI * 2;
}

/** 3D camera and pan for `morph` in `[0, 1]`, keeping the plan's anchor on its screen point. */
export function resolveDimensionMorphCamera(
  plan: Omit<DimensionMorphPlan, "planNodePositions">,
  morph: number,
  aspectRatio?: number,
): DimensionMorphCamera {
  const m = Math.max(0, Math.min(1, morph));
  const planYaw = resolvePlanYaw(plan.endYaw);
  const yaw = planYaw + (plan.endYaw - planYaw) * m;
  const pitch = PLAN_VIEW_PITCH + (plan.endPitch - PLAN_VIEW_PITCH) * m;
  const zoom3D = plan.zoom3D ?? plan.zoom;
  const zoom = m === 1 ? zoom3D : plan.zoom * Math.pow(zoom3D / plan.zoom, m);
  const rig = new KeystaveCameraRig3D({
    yaw,
    pitch,
    lookAtX: plan.lookAtX,
    lookAtY: plan.lookAtY,
    lookAtZ: (plan.endLookAtZ ?? 0) * m,
    orthoBlend: plan.volumetric ? SANDBOX_ORTHO_BLEND - 0.24 * m : SANDBOX_ORTHO_BLEND,
    allowVolumetricPitch: plan.volumetric,
    sceneReach: plan.sceneReach ?? 0,
    aspectRatio,
  });
  const anchorProj = rig.projectPoint(plan.anchor.wx, plan.anchor.wy, plan.anchor.wz ?? 0);
  return {
    yaw,
    pitch,
    zoom,
    panX: plan.anchor.screenX - anchorProj.x * zoom,
    panY: plan.anchor.screenY - anchorProj.y * zoom,
    rig,
  };
}

/**
 * Builds the morph plan. `cards` are 2D rest-card top-left corners in 2D world space; each node's
 * overhead start position is the ground point that projects onto its card center on screen.
 */
export function buildDimensionMorphPlan(input: Omit<DimensionMorphPlan, "planNodePositions"> & {
  cards: Iterable<{ key: string; wx: number; wy: number }>;
}): DimensionMorphPlan {
  const { cards, ...geometry } = input;
  const overhead = resolveDimensionMorphCamera(geometry, 0);
  const planNodePositions = new Map<string, { wx: number; wy: number }>();
  for (const card of cards) {
    const screenX = (card.wx + CARD_HALF_W) * input.zoom + input.pan2D.x;
    const screenY = (card.wy + CARD_HALF_H) * input.zoom + input.pan2D.y;
    planNodePositions.set(
      card.key,
      overhead.rig.unprojectPointToGround(
        (screenX - overhead.panX) / input.zoom,
        (screenY - overhead.panY) / input.zoom,
      ),
    );
  }
  return { ...geometry, planNodePositions };
}
