// The canvas following the assistant is independent of the composer following selection.
import { createStore } from "zustand/vanilla";
import { cancelPendingLayoutFit } from "../canvas/layoutFit.ts";
import { saveMcpFollowPreference } from "../core/mcpFollowPreference.ts";
import { wb } from "../core/state.ts";
import { bumpTraySettingsRevision } from "../tray/traySettingsStore.ts";
import type { AgentGuideOrigin } from "./agentGuideOrigin.ts";

interface AgentGuideState {
  following: boolean;
  owner: "builtin" | "mcp" | null;
  origin: AgentGuideOrigin | null;
  restoring: boolean;
  /** A turn can be interrupted before its first tool arrives. */
  turn: string | null;
  /** A new answer or explicitly resumed MCP visit takes its own return point. */
  firstJump: boolean;
  /** In-flight host calls must settle before a return can restore the starting branch. */
  pending: Promise<void> | null;
  revision: number;
}

export const agentGuideStore = createStore<AgentGuideState>(() => ({
  following: true, owner: null, origin: null, restoring: false, turn: null, firstJump: true, revision: 0, pending: null,
}));

export function resetAgentGuide() {
  agentGuideStore.setState(({ revision, following }) => ({
    ...agentGuideStore.getInitialState(), revision: revision + 1, following,
  }));
}

export function beginAgentGuideTurn(messageId: string) {
  agentGuideStore.setState({ turn: messageId, firstJump: true });
  return () => {
    if (agentGuideStore.getState().turn === messageId) agentGuideStore.setState({ turn: null });
  };
}

function interruptVisit(pausing: boolean) {
  const { origin } = agentGuideStore.getState();
  if (origin) cancelPendingLayoutFit();
  if (origin && pausing && wb.activeCanvasViewId === "builtin") {
    // A reveal resolves as soon as it sets the destination. The camera springs
    // can still be moving when the next pointer or wheel event takes control.
    wb.targetPanX = wb.panX;
    wb.targetPanY = wb.panY;
    wb.targetZoom = wb.zoom;
    wb.panVelX = wb.panVelY = wb.logZoomVelocity = 0;
    wb.targetCameraYaw = wb.cameraYaw;
    wb.targetCameraPitch = wb.cameraPitch;
    wb.targetSandboxLookAtZ = wb.activeSandboxLookAtZ;
    wb.orbitPivotLock = null;
    wb.isCameraResettingOrbit = false;
    wb.cameraTimelineLeadSec = 0;
    wb.dimensionMorphPlan = null;
  }
  agentGuideStore.setState(({ revision }) => ({ revision: revision + 1, restoring: false }));
}

export function setAgentFollowing(following: boolean) {
  const state = agentGuideStore.getState();
  if (state.owner !== "mcp") interruptVisit(state.following && !following);
  agentGuideStore.setState({ following });
}

export function setMcpFollowing(following: boolean) {
  if (agentGuideStore.getState().owner === "mcp") interruptVisit(wb.autoFollowExternalAgent && !following);
  if (wb.autoFollowExternalAgent === following) return;
  if (following && agentGuideStore.getState().owner === "mcp") agentGuideStore.setState({ firstJump: true });
  wb.autoFollowExternalAgent = following;
  saveMcpFollowPreference(following);
  bumpTraySettingsRevision();
}

/** A deliberate canvas gesture owns the view until the user explicitly resumes.
 * Ordinary exploration outside a turn or a visit doesn't change the preference. */
export function takeOverAgentGuide() {
  const { owner, following, origin, turn, restoring, pending } = agentGuideStore.getState();
  // A reference opened manually while paused can still have a delayed host reply.
  if (owner === "mcp") {
    if ((wb.autoFollowExternalAgent && origin) || restoring || pending) setMcpFollowing(false);
    if (turn && following) setAgentFollowing(false);
  } else if ((following && (origin || turn)) || restoring || pending) {
    setAgentFollowing(false);
  }
}
