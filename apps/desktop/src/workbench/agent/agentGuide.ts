import type { NavigationOutcome } from "../../piUserActions.ts";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { projectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import { captureAgentGuideOrigin, restoreAgentGuideOrigin, type AgentGuideOrigin } from "./agentGuideOrigin.ts";
import { agentGuideStore, setMcpFollowing, takeOverAgentGuide } from "./agentGuideStore.ts";

function guardGuideStep(revision: number) {
  const { project_id, project_root } = projectScope(wb.SNAP);
  return () => {
    const live = projectScope(wb.SNAP);
    return agentGuideStore.getState().revision === revision &&
      live.project_id === project_id && live.project_root === project_root;
  };
}

/** A manual link remains usable in references-only mode. Never replay skipped moves on resume. */
export async function visitAgentTarget(
  automatic: boolean,
  visit: (stillCurrent: () => boolean) => Promise<void>,
  beforeWrite?: AgentGuideOrigin | null,
  owner: "builtin" | "mcp" = "builtin",
): Promise<NavigationOutcome> {
  if (!automatic) takeOverAgentGuide();
  const state = agentGuideStore.getState();
  const external = owner === "mcp";
  if (automatic && (external ? !wb.autoFollowExternalAgent : !state.following)) return "suggested";
  const newVisit = !state.origin || state.owner !== owner || state.firstJump;
  const origin = newVisit ? beforeWrite ?? captureAgentGuideOrigin() : state.origin;
  const revision = state.revision + 1;
  agentGuideStore.setState({ owner, origin, revision, firstJump: false });
  const stillCurrent = guardGuideStep(revision);
  const run = async () => {
    if (state.pending) await state.pending;
    if (stillCurrent()) await visit(stillCurrent);
  };
  const action = run();
  const pending = action.catch(() => {});
  agentGuideStore.setState({ pending });
  try {
    await action;
    if (!stillCurrent()) return "interrupted";
  } catch (error) {
    if (!stillCurrent()) return "interrupted";
    agentGuideStore.setState({ owner: state.owner, origin: state.origin, firstJump: state.firstJump });
    if (automatic) throw error;
    showToast(t("agent.guideOpenFailed"), "AGENT");
  } finally {
    if (agentGuideStore.getState().pending === pending) agentGuideStore.setState({ pending: null });
  }
}

export async function returnFromAgentGuide() {
  const state = agentGuideStore.getState();
  if (!state.origin || state.restoring) return;
  if (state.owner === "mcp") setMcpFollowing(false);
  const revision = agentGuideStore.getState().revision + 1;
  agentGuideStore.setState({
    following: state.owner === "mcp" && !state.turn ? state.following : false,
    restoring: true, revision,
  });
  const stillCurrent = guardGuideStep(revision);
  let restored = false;
  try {
    if (state.pending) await state.pending;
    if (stillCurrent()) restored = await restoreAgentGuideOrigin(state.origin, stillCurrent);
  } catch {
    // A rejected editor flush or host request must leave the return point available.
  } finally {
    if (stillCurrent()) {
      agentGuideStore.setState({ restoring: false, origin: restored ? null : state.origin, owner: restored ? null : state.owner });
      if (!restored) showToast(t("agent.guideReturnFailed"), "AGENT");
    }
  }
}
