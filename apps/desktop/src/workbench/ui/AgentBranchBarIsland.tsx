// React Island for `#agent-branch-bar`: What-If scenario visibility & switching inside the Chat panel.
import { type CSSProperties, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#components/ui/select";
import { filterAndOverlayCounterfactualScene } from "../../diffAndWhatIf.ts";
import { openCanvasLensFromAgent } from "../agent/agentSkills.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "../dock/bottomDock.ts";
import { dockStore } from "../dock/dockStore.ts";
import {
  cloneWhatIfBranchAction,
  discardActiveSandboxBranch,
  promoteActiveSandboxBranch,
  renderWhatIfBottomDock,
  returnToMainlineFromSandboxBar,
} from "../dock/whatIfDock.ts";
import { openCreateWhatIfModal, openEditWhatIfMetaModal } from "../dock/whatIfModals.ts";
import {
  formatWhatIfFriendlyName,
  getResolvedWhatIfDetails,
  getWhatIfBranchVisualToken,
} from "../dock/whatIfModel.ts";
import { useHudStore } from "./useHudStore.ts";

export interface AgentBranchBarIslandProps {
  container?: HTMLElement | null;
}

export function AgentBranchBarIsland({ container }: AgentBranchBarIslandProps = {}) {
  const storeSnap = useHudStore((s) => s.snapshot);
  const hudLang = useHudStore((s) => s.lang);
  useStore(dockStore, (s) => s.whatIfRev);

  const snap = storeSnap ?? wb.SNAP;
  const lang = hudLang ?? wb.currentLang;
  const zh = lang === "zh";

  const details = snap ? getResolvedWhatIfDetails() : [];
  const activeBranch = snap?.active_branch_id || "main";
  const isOnWhatIf = activeBranch !== "main";
  const shouldShow = Boolean(snap) && (isOnWhatIf || details.length > 0);

  const target =
    container ??
    (typeof document !== "undefined" ? document.getElementById("agent-branch-bar") : null);

  useLayoutEffect(() => {
    if (!target) return;
    target.hidden = !shouldShow;
  }, [target, shouldShow]);

  if (!target || !shouldShow || !snap) return null;

  const activeDetail = details.find((d) => d.branch_id === activeBranch);
  const friendlyActiveName = isOnWhatIf
    ? formatWhatIfFriendlyName(activeBranch, activeDetail?.title)
    : t("whatif.mainBranch");
  const activeToken = isOnWhatIf ? getWhatIfBranchVisualToken(activeBranch) : null;
  const activeFiltered = isOnWhatIf
    ? filterAndOverlayCounterfactualScene(snap.scene.nodes, snap.scene.edges, activeBranch, false)
    : null;
  const baselineChanged = Boolean(activeDetail?.baseline_changed);
  const readOnlyBlocked = Boolean(snap.read_only_newer_format);

  const switchBranchInChat = async (branchId: string) => {
    wb.showAllWhatIfBranches = false;
    await callIpc("set_active_branch", {
      branch_id: branchId,
      compare_with_main: true,
    });
    renderWhatIfBottomDock(true);
    const matched = details.find((d) => d.branch_id === branchId);
    showToast(
      branchId === "main"
        ? t("whatif.switchedMainToast")
        : `${t("whatif.branchSummaryPrefix")}${formatWhatIfFriendlyName(branchId, matched?.title)}`,
      branchId === "main" ? "MAIN" : "WHAT-IF",
    );
  };

  const handleOpenCanvas = () => {
    openCanvasLensFromAgent();
    setActiveBottomDockTab("what-if");
    applyBottomDockOpenState("click_inside");
    revealOnCanvas({
      kind: "whatIf",
      focus: isOnWhatIf
        ? {
            kind: "branch",
            branchId: activeBranch,
            pivotNodeId: activeDetail?.pivot_node_id,
          }
        : { kind: "main" },
    });
  };

  if (!isOnWhatIf) {
    const inlineDetails = details.slice(0, 3);
    const overflowCount = Math.max(0, details.length - inlineDetails.length);

    return createPortal(
      <div className="ap-bb-row" data-branch-mode="main">
        <div className="ap-bb-left">
          <span className="ap-bb-label">
            <Icon name="gitBranch" />
            <span>{t("agent.branchBarTitle")}</span>
            <span className="ap-bb-count">{details.length}</span>
          </span>
          <div className="ap-bb-chips">
            {inlineDetails.map((d) => {
              const tok = getWhatIfBranchVisualToken(d.branch_id);
              const name = formatWhatIfFriendlyName(d.branch_id, d.title);
              return (
                <button
                  key={d.branch_id}
                  type="button"
                  className="ap-bb-chip"
                  data-ap-bb-switch={d.branch_id}
                  title={d.hypothesis || name}
                  onClick={() => {
                    void switchBranchInChat(d.branch_id);
                  }}
                >
                  <span className="ap-bb-dot" style={{ backgroundColor: tok.accentHex }} />
                  <span className="ap-bb-chip-text">{name}</span>
                </button>
              );
            })}
            {overflowCount > 0 ? (
              <Select
                value=""
                onValueChange={(next) => {
                  if (typeof next === "string" && next) {
                    void switchBranchInChat(next);
                  }
                }}
              >
                <SelectTrigger
                  aria-label={t("agent.branchBarSwitchLabel")}
                  className="ap-bb-select-trigger"
                >
                  <SelectValue>{() => `+${overflowCount}`}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {details.map((d) => (
                    <SelectItem key={d.branch_id} value={d.branch_id}>
                      {formatWhatIfFriendlyName(d.branch_id, d.title)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </div>
        </div>
        <div className="ap-bb-actions">
          <button
            type="button"
            className="ap-bb-btn"
            data-ap-bb-action="new-branch"
            disabled={readOnlyBlocked}
            onClick={() => openCreateWhatIfModal(wb.focusedNodeId ?? undefined)}
          >
            <span>{t("agent.branchBarNewBtn")}</span>
          </button>
        </div>
      </div>,
      target,
    );
  }

  const barStyle: CSSProperties | undefined = activeToken
    ? ({
        "--ap-bb-accent": activeToken.accentHex,
        "--ap-bb-text": activeToken.textHex,
        "--ap-bb-border": activeToken.badgeBorder,
        "--ap-bb-bg": activeToken.cardSurfaceTint,
      } as CSSProperties)
    : undefined;

  return createPortal(
    <div
      className="ap-bb-row is-sandbox"
      data-branch-mode="what-if"
      data-branch-id={activeBranch}
      style={barStyle}
    >
      <div className="ap-bb-left">
        <span
          className="ap-bb-dot"
          style={{ backgroundColor: activeToken?.accentHex ?? "#A855F7" }}
        />
        {details.length > 1 ? (
          <Select
            value={activeBranch}
            onValueChange={(next) => {
              if (typeof next === "string" && next && next !== activeBranch) {
                void switchBranchInChat(next);
              }
            }}
          >
            <SelectTrigger
              aria-label={t("agent.branchBarSwitchLabel")}
              className="ap-bb-select-trigger is-active-branch"
            >
              <SelectValue>{() => friendlyActiveName}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {details.map((d) => (
                <SelectItem key={d.branch_id} value={d.branch_id}>
                  {formatWhatIfFriendlyName(d.branch_id, d.title)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span className="ap-bb-name" title={activeBranch}>
            {friendlyActiveName}
          </span>
        )}
        <span className="ap-bb-pill">{t("agent.branchBarSandboxBadge")}</span>
        {baselineChanged ? (
          <span className="ap-bb-pill is-warning" data-baseline-changed="true">
            {zh ? "基线已变" : "Baseline Changed"}
          </span>
        ) : null}
        {activeFiltered && activeFiltered.simulatedFalsifiedCount > 0 ? (
          <span className="ap-bb-pill is-danger">
            {t("whatif.sandboxImpactFalsified")} {activeFiltered.simulatedFalsifiedCount}
          </span>
        ) : null}
        {activeFiltered && activeFiltered.simulatedStaleCount > 0 ? (
          <span className="ap-bb-pill is-warning">
            {t("whatif.sandboxImpactStale")} {activeFiltered.simulatedStaleCount}
          </span>
        ) : null}
      </div>

      <div className="ap-bb-actions">
        <button
          type="button"
          className="ap-bb-btn is-icon"
          data-ap-bb-action="edit-meta"
          disabled={readOnlyBlocked}
          title={t("whatif.editMetaBtn")}
          aria-label={t("whatif.editMetaBtn")}
          onClick={() => openEditWhatIfMetaModal(activeBranch)}
        >
          <Icon name="edit" />
        </button>
        <button
          type="button"
          className="ap-bb-btn is-icon"
          data-ap-bb-action="clone"
          disabled={readOnlyBlocked}
          title={t("whatif.cloneBtn")}
          aria-label={t("whatif.cloneBtn")}
          onClick={() => {
            void cloneWhatIfBranchAction(activeBranch);
          }}
        >
          <Icon name="copy" />
        </button>
        <button
          type="button"
          className="ap-bb-btn"
          data-ap-bb-action="open-canvas"
          onClick={handleOpenCanvas}
        >
          <Icon name="gitBranch" />
          <span>{t("agent.branchBarOpenCanvas")}</span>
        </button>
        <button
          type="button"
          className="ap-bb-btn is-promote"
          data-ap-bb-action="promote"
          disabled={baselineChanged || readOnlyBlocked}
          onClick={() =>
            promoteActiveSandboxBranch(activeBranch, friendlyActiveName, activeDetail?.case_id)
          }
        >
          <Icon name="check" />
          <span>{t("whatif.promoteBtn")}</span>
        </button>
        <button
          type="button"
          className="ap-bb-btn is-discard"
          data-ap-bb-action="discard"
          disabled={readOnlyBlocked}
          title={t("whatif.discardBtn")}
          aria-label={t("whatif.discardBtn")}
          onClick={() => discardActiveSandboxBranch(activeBranch)}
        >
          <Icon name="close" />
        </button>
        <button
          type="button"
          className="ap-bb-btn"
          data-ap-bb-action="return-main"
          onClick={() => {
            void returnToMainlineFromSandboxBar();
          }}
        >
          <Icon name="arrowLeft" />
          <span>{t("agent.branchBarReturnMain")}</span>
        </button>
      </div>
    </div>,
    target,
  );
}
