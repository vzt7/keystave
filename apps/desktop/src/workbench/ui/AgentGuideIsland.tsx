import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { isAgentByokExplicitlyDisabled } from "../agent/agentContext.ts";
import { returnFromAgentGuide } from "../agent/agentGuide.ts";
import { agentGuideStore, setAgentFollowing, setMcpFollowing } from "../agent/agentGuideStore.ts";
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { traySettingsStore } from "../tray/traySettingsStore.ts";
import { useHudStore } from "./useHudStore.ts";

/** The same controls stay reachable when navigation closes Chat or opens a document. */
export function AgentGuideIsland() {
  const snap = useHudStore(s => s.snapshot);
  useHudStore(s => s.lang);
  useStore(traySettingsStore, s => s.revision);
  const { following, origin, restoring, turn, owner } = useStore(agentGuideStore);
  const host = document.getElementById("agent-guide-controls");
  if (!host || !snap?.active_project_id || snap.has_active_project === false) return null;
  const builtin = !isAgentByokExplicitlyDisabled(snap);
  const mcp = wb.autoFollowExternalAgent;
  const mcpVisit = owner === "mcp";
  const mcpLabel = t(!mcp ? "mcp.paused" : mcpVisit ? "mcp.pause" : "mcp.follow");
  const label = following ? t(turn ? "agent.guidePause" : "agent.guideFollow") : t("agent.guideReferences");
  const hint = t(following ? "agent.guideFollowTip" : "agent.guideReferencesTip");
  const back = t(restoring ? "agent.guideReturning" : "agent.guideReturn");
  return createPortal(
    <>
      {origin && (
        <button type="button" id="agent-guide-return" className="ks-btn" disabled={restoring}
          aria-label={back} title={t(mcpVisit ? "mcp.returnTip" : "agent.guideReturnTip")} aria-keyshortcuts="Alt+ArrowLeft"
          onClick={() => void returnFromAgentGuide()}>
          <Icon name="undo" /><span className="ks-guide-label">{back}</span>
        </button>
      )}
      {builtin && (
        <button type="button" id="agent-guide-toggle" className="ks-btn" disabled={restoring}
          aria-pressed={following} aria-label={t("agent.guideFollow")} title={hint}
          onClick={() => setAgentFollowing(!following)}>
          <Icon name={following ? "eye" : "eyeOff"} />
          <span className="ks-guide-label" aria-live="polite">{label}</span>
        </button>
      )}
      <button type="button" id="mcp-guide-toggle" className="ks-btn" disabled={restoring}
        aria-pressed={mcp} aria-label={t("mcp.follow")} title={t(mcp ? "mcp.followTip" : "mcp.pausedTip")}
        onClick={() => setMcpFollowing(!mcp)}>
        <Icon name={mcp ? "plug" : "eyeOff"} />
        <span className="ks-guide-label" aria-live="polite">{mcpLabel}</span>
      </button>
    </>, host,
  );
}
