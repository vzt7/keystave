import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { isAgentByokExplicitlyDisabled } from "../agent/agentContext.ts";
import { returnFromAgentGuide } from "../agent/agentGuide.ts";
import { agentGuideStore, setAgentFollowing } from "../agent/agentGuideStore.ts";
import { t } from "../core/i18n.ts";
import { useHudStore } from "./useHudStore.ts";

/** The same controls stay reachable when navigation closes Chat or opens a document. */
export function AgentGuideIsland() {
  const snap = useHudStore(s => s.snapshot);
  useHudStore(s => s.lang);
  const { following, origin, restoring, turn } = useStore(agentGuideStore);
  const host = document.getElementById("agent-guide-controls");
  if (!host || !snap?.active_project_id || snap.has_active_project === false) return null;
  if (!origin && isAgentByokExplicitlyDisabled(snap)) return null;
  const label = following ? t(turn ? "agent.guidePause" : "agent.guideFollow") : t("agent.guideReferences");
  const hint = t(following ? "agent.guideFollowTip" : "agent.guideReferencesTip");
  const back = t(restoring ? "agent.guideReturning" : "agent.guideReturn");
  return createPortal(
    <>
      {origin && (
        <button type="button" id="agent-guide-return" className="ks-btn" disabled={restoring}
          aria-label={back} title={t("agent.guideReturnTip")} aria-keyshortcuts="Alt+ArrowLeft"
          onClick={() => void returnFromAgentGuide()}>
          <Icon name="undo" /><span className="ks-guide-label">{back}</span>
        </button>
      )}
      <button type="button" id="agent-guide-toggle" className="ks-btn" disabled={restoring}
        aria-pressed={following} aria-label={t("agent.guideFollow")} title={hint}
        onClick={() => setAgentFollowing(!following)}>
        <Icon name={following ? "eye" : "eyeOff"} />
        <span className="ks-guide-label" aria-live="polite">{label}</span>
      </button>
    </>, host,
  );
}
