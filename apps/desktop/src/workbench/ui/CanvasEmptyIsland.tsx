import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { buildExternalMcpOnboardPrompt } from "../agent/agentOnboardingModel.ts";
import { closeAgentQuickConfirmPopover, requestAgentTurnWithPopover } from "../agent/agentSkills.ts";
import { agentStore } from "../agent/agentStore.ts";
import { hooks } from "../core/hooks.ts";
import { t, tf } from "../core/i18n.ts";
import { matchesScope, projectScope, type ProjectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { closeCanvasReview, drawerStore } from "../drawer/drawerStore.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { isByokReady } from "../settings/byokModel.ts";
import { openSettingsModalAtTab } from "../settings/settingsModal.ts";
import { collectPendingExtractSourcePaths } from "../sidebar/sidebarExplorer.ts";
import { useHudStore } from "./useHudStore.ts";
import { CopyFallback, CopyFeedback, useCopyFeedback } from "./CopyFeedback.tsx";
import { manualConsent } from "./manualConsent.ts";

// Animate the columns in CSS. No canvas frame requests or per-snapshot geometry updates.
const GuideWave = memo(function GuideWave() {
  return (
    <svg className="canvas-guide-wave" viewBox="0 0 224 90" aria-hidden="true">
      {Array.from({ length: 37 }, (_, x) => {
        const u = x / 36;
        const amplitude = Math.sin(Math.PI * u) ** 1.7;
        return (
          <g key={x} style={{ animationDelay: `${(-5.1 + u * 3.6).toFixed(2)}s` }}>
            {Array.from({ length: 9 }, (_, i) => {
              const row = i - 4;
              const wave = Math.sin(u * 9.1 + row * .29) * 11 + row * (4.55 + Math.sin(13 * u) * 1.4);
              const radius = (.46 + amplitude * 1.12) * (1 - .11 * Math.abs(row));
              return <circle key={row} cx={4 + x * 6} cy={45 + amplitude * wave + row * 1.4} r={Math.max(.28, radius)} />;
            })}
          </g>
        );
      })}
    </svg>
  );
});

function pendingNotes(snap: RuntimeSnapshot | null) {
  if (!snap?.active_project_id || snap.has_active_project === false || snap.read_only_newer_format ||
      !snap.scene || !snap.overview || snap.scene.nodes.length || snap.latest_frame?.node_count || snap.scrubber_timestamp ||
      snap.highlighted_entity || (snap.active_branch_id && snap.active_branch_id !== "main")) return [];
  const project = snap.projects?.find(p => p.project_id === snap.active_project_id);
  if (project?.node_count || project?.path_missing) return [];
  return collectPendingExtractSourcePaths(snap);
}

const reviewAction = "canvas:review";

function NoteReview({ paths, snap, scope }: { paths: string[]; snap: RuntimeSnapshot; scope: ProjectScope }) {
  const [checked, setChecked] = useState(() => new Set(paths));
  const selected = paths.filter(path => checked.has(path));
  const ready = !!snap.byok && isByokReady(snap.byok);
  const readOnly = ready && snap.agent_permission === "read_only";
  const selectionKey = JSON.stringify(selected);
  const { copy, copiedKind, manual } = useCopyFeedback(JSON.stringify([scope, ready, selectionKey, wb.currentLang]));
  const closeRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => { closeRef.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => () => {
    if (agentStore.getState().agentQuickConfirm.actionKey === reviewAction) closeAgentQuickConfirmPopover();
  }, [scope, selectionKey, ready, snap.agent_permission, snap.revisions?.config]);

  function preview(trigger: HTMLButtonElement) {
    if (!selected.length || readOnly || !matchesScope(scope, wb.SNAP)) return;
    if (!ready) {
      void copy("onboard", buildExternalMcpOnboardPrompt({
        projectId: scope.project_id,
        projectName: snap.projects.find(p => p.project_id === scope.project_id)?.name ?? "",
        unextractedCount: paths.length,
        selectedSources: selected,
        scopeKind: "pending_batch",
        lang: wb.currentLang,
      }));
      return;
    }
    requestAgentTurnWithPopover(trigger, reviewAction, {
      kind: "confirm_agent_turn",
      title: t("doc.extractBatchConfirmTitle"),
      badge: t("agent.confirmBadgeWrite"),
      tone: "write",
      targetCode: tf("agent.onboardConfirmScanSelectedTarget", { n: selected.length }),
      description: manualConsent(snap.agent_permission),
      submitLabel: t("doc.extractBatchConfirmSubmit"),
    }, () => {
      if (drawerStore.getState().canvasReview !== scope) return;
      const pending = new Set(pendingNotes(wb.SNAP));
      if (!selected.every(path => pending.has(path))) return;
      closeCanvasReview();
      return hooks.extractBatchSourcesViaAgent({ sourcePaths: selected });
    });
  }

  return (
    <>
      <div className="canvas-review-tools">
        <Icon name="checklist" />
        <button type="button" ref={closeRef} title={t("canvas.backToAgent")} aria-label={t("canvas.backToAgent")}
          onClick={closeCanvasReview}><Icon name="close" /></button>
      </div>
      <h2>{selected.length
        ? tf(selected.length === 1 ? "canvas.reviewOne" : "canvas.reviewTitle", { n: selected.length })
        : t("canvas.chooseNotes")}</h2>
      <p>{t(!ready ? "canvas.reviewExternal" : readOnly ? "organizer.readOnly" : "organizer.manualHint")}</p>
      <div className="canvas-review-files">
        {paths.map(path => {
          const name = path.replace(/^sources\//, "");
          const ext = name.match(/\.[^./]+$/)?.[0] ?? "";
          return (
            <label key={path} title={path}>
              <input type="checkbox" checked={checked.has(path)} onChange={ev => {
                const next = new Set(checked);
                if (ev.currentTarget.checked) next.add(path);
                else next.delete(path);
                setChecked(next);
              }} />
              <span>{name.substring(0, name.length - ext.length)}</span>
              <small>{ext}</small>
            </label>
          );
        })}
      </div>
      <button className="ks-modal-submit-btn" type="button" data-canvas-preview=""
        disabled={readOnly || !selected.length} onClick={ev => preview(ev.currentTarget)}>
        {ready ? t("canvas.previewPlan") :
          <CopyFeedback copied={copiedKind === "onboard"} label={t("doc.extractCopyMcpPrompt")} />}
      </button>
      {!ready && manual && <CopyFallback text={manual.text} />}
      {!ready && <button type="button" className="canvas-review-setup"
        onClick={() => openSettingsModalAtTab("byok")}>{t("canvas.setupModel")}</button>}
    </>
  );
}

export function CanvasEmptyIsland() {
  const snap = useHudStore(s => s.snapshot) ?? wb.SNAP;
  useHudStore(s => s.lang);
  const review = useStore(drawerStore, s => s.canvasReview);
  const paths = useMemo(() => pendingNotes(snap), [snap]);
  const reviewing = review && matchesScope(review, snap) && paths.length > 0;

  useLayoutEffect(() => {
    if (review && !reviewing) closeCanvasReview();
  }, [review, reviewing]);

  if (!snap || !paths.length || typeof document === "undefined") return null;
  const guide = document.getElementById("canvas-empty-guide");
  const menu = document.getElementById("scope-note-review");
  const drawer = document.getElementById("canvas-note-review");
  const title = tf(paths.length === 1 ? "canvas.onePending" : "canvas.pendingTitle", { n: paths.length });

  function openReview() {
    const scope = projectScope(snap);
    if (!matchesScope(scope, wb.SNAP)) return;
    if (reviewing) {
      drawer?.querySelector<HTMLInputElement>("input")?.focus();
      return;
    }
    expandRightDrawer({ view: "agent" });
    drawerStore.setState({ canvasReview: scope });
  }

  return (
    <>
      {guide && createPortal(
        <div className="canvas-guide-content">
          <GuideWave />
          <h2>{title}</h2>
          <p>{t("canvas.pendingDescription")}</p>
          <button type="button" className="ks-modal-submit-btn" onClick={openReview} aria-expanded={!!reviewing}
            aria-controls="canvas-note-review">
            {t("canvas.reviewNotes")} <Icon name="arrowRight" className="-rotate-45" />
          </button>
        </div>, guide)}
      {menu && createPortal(
        <button type="button" role="menuitem" className="ks-droplist-item" onClick={openReview}>
          {title} <Icon name="arrowRight" />
        </button>, menu)}
      {drawer && reviewing && createPortal(
        <NoteReview paths={paths} snap={snap} scope={review} />, drawer)}
    </>
  );
}
