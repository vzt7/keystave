import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { Popover, PopoverContent, PopoverTrigger } from "#components/ui/popover";
import { Switch } from "#components/ui/switch";
import { isAgentByokExplicitlyDisabled } from "../agent/agentContext.ts";
import { returnFromAgentGuide } from "../agent/agentGuide.ts";
import { agentGuideStore, setAgentFollowing, setMcpFollowing } from "../agent/agentGuideStore.ts";
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { traySettingsStore } from "../tray/traySettingsStore.ts";
import { useHudStore } from "./useHudStore.ts";

function FollowOption({ external = false, checked, disabled }: {
  external?: boolean;
  checked: boolean;
  disabled: boolean;
}) {
  const id = external ? "mcp-follow" : "agent-follow";
  const label = t(external ? "mcp.follow" : "agent.guideFollow");
  return (
    <div className="flex items-center gap-3 rounded-(--radius-item) px-2 py-2 hover:bg-(--bg-hover)">
      <label htmlFor={id} className="flex flex-1 cursor-pointer items-start gap-2">
        <Icon name={external ? "plug" : "robot"} className="mt-0.5" />
        <span className="flex flex-col gap-0.5 text-xs font-medium text-foreground">
          {label}
          <span id={id + "-detail"} className="font-normal text-muted-foreground">
            {t(external ? "agent.guideMcpDetail" : "agent.guideBuiltinDetail")}
          </span>
        </span>
      </label>
      <Switch nativeButton render={<button type="button" />} id={id} checked={checked} disabled={disabled}
        aria-label={label} aria-describedby={id + "-detail"}
        onCheckedChange={external ? setMcpFollowing : setAgentFollowing} />
    </div>
  );
}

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
  const back = t(restoring ? "agent.guideReturning" : "agent.guideReturn");

  // Keep pause one click away during a visit, even before the first tool arrives.
  // Without a configured assistant there is only one preference to change.
  const direct = !builtin ? "mcp" : turn ? "builtin" : owner;
  const summary = following === mcp
    ? t(following ? "agent.guideBoth" : "agent.guidePaused")
    : t(following ? "agent.guideFollow" : "mcp.follow");
  const settings = [
    t("agent.guideSettings"), t(following ? "agent.guideFollow" : "agent.guideReferences"),
    t(mcp ? "mcp.follow" : "mcp.paused"),
  ].join(wb.currentLang === "zh" ? "，" : ", ");

  return createPortal(
    <>
      {origin && (
        <button type="button" id="agent-guide-return" className="ks-btn" disabled={restoring}
          aria-label={back} title={t(mcpVisit ? "mcp.returnTip" : "agent.guideReturnTip")} aria-keyshortcuts="Alt+ArrowLeft"
          onClick={() => void returnFromAgentGuide()}>
          <Icon name="undo" /><span className="ks-guide-label">{back}</span>
        </button>
      )}
      {direct === "builtin" && (
        <button type="button" id="agent-guide-toggle" className="ks-btn" disabled={restoring}
          aria-pressed={following} aria-label={t("agent.guideFollow")}
          title={t(following ? "agent.guideFollowTip" : "agent.guideReferencesTip")}
          onClick={() => setAgentFollowing(!following)}>
          <Icon name={following ? "navigation" : "eyeOff"} />
          <span className="ks-guide-label" aria-live="polite">
            {t(following ? "agent.guidePause" : "agent.guideReferences")}
          </span>
        </button>
      )}
      {direct === "mcp" && (
        <button type="button" id="mcp-guide-toggle" className="ks-btn" disabled={restoring}
          aria-pressed={mcp} aria-label={t("mcp.follow")} title={t(mcp ? "mcp.followTip" : "mcp.pausedTip")}
          onClick={() => setMcpFollowing(!mcp)}>
          <Icon name={mcp ? "plug" : "eyeOff"} />
          <span className="ks-guide-label" aria-live="polite">
            {t(!mcp ? "mcp.paused" : mcpVisit ? "mcp.pause" : "mcp.follow")}
          </span>
        </button>
      )}
      {builtin && (
        <Popover>
          <PopoverTrigger id="agent-guide-settings" className="ks-btn" disabled={restoring}
            openOnHover delay={120} closeDelay={140} aria-label={settings} data-split={!!direct}>
            {!direct && (
              <>
                <Icon name={following || mcp ? "navigation" : "eyeOff"} />
                <span className="ks-guide-label">{summary}</span>
              </>
            )}
            <Icon name="chevronDown" />
          </PopoverTrigger>
          <PopoverContent align="end" aria-label={t("agent.guideSettings")} className="w-[272px] p-1">
            <FollowOption checked={following} disabled={restoring} />
            <FollowOption external checked={mcp} disabled={restoring} />
          </PopoverContent>
        </Popover>
      )}
    </>, host,
  );
}
