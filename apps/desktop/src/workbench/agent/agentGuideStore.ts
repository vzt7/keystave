// The canvas following the assistant is independent of the composer following selection.
import { createStore } from "zustand/vanilla";
import { cancelPendingLayoutFit } from "../canvas/layoutFit.ts";
import type { AgentGuideOrigin } from "./agentGuideOrigin.ts";

interface AgentGuideState {
  following: boolean;
  origin: AgentGuideOrigin | null;
  restoring: boolean;
  /** A turn can be interrupted before its first tool arrives. */
  turn: string | null;
  /** Only the first jump of a new answer replaces the previous return point. */
  firstJump: boolean;
  /** In-flight host calls must settle before a return can restore the starting branch. */
  pending: Promise<void> | null;
  revision: number;
}

export const agentGuideStore = createStore<AgentGuideState>(() => ({
  following: true, origin: null, restoring: false, turn: null, firstJump: true, revision: 0, pending: null,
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

export function setAgentFollowing(following: boolean) {
  if (!following && agentGuideStore.getState().origin) cancelPendingLayoutFit();
  agentGuideStore.setState(({ revision }) => ({ following, revision: revision + 1, restoring: false }));
}

/** A deliberate canvas gesture owns the view until the user explicitly resumes.
 * Ordinary exploration outside a turn or a visit doesn't change the preference. */
export function takeOverAgentGuide() {
  const { following, origin, turn, restoring, pending } = agentGuideStore.getState();
  // A reference opened manually while paused can still have a delayed host reply.
  if ((following && (origin || turn)) || restoring || pending) setAgentFollowing(false);
}
