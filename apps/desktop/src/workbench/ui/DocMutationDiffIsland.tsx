import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { formatMutationDateTime } from "../../lib/localDate.ts";
import { formatDocHumanTitle, formatMutationHumanSummary } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { matchesScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import { drawerStore } from "../drawer/drawerStore.ts";
import { closeMutationDiffInDrawer, revertActiveMutationDiff } from "../drawer/mutationDiff.ts";
import { activeProjectDisplayLabel, vaultPathLabel } from "../editor/createDocModel.ts";
import { useHudStore } from "./useHudStore.ts";

export interface DocMutationDiffIslandProps {
  container?: HTMLElement | null;
}

export function DocMutationDiffIsland({ container }: DocMutationDiffIslandProps = {}) {
  const storeSnap = useHudStore((s) => s.snapshot);
  const hudLang = useHudStore((s) => s.lang);
  const diffView = useStore(drawerStore, (s) => s.mutationDiff);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const snap = storeSnap ?? wb.SNAP;
  const lang = hudLang ?? wb.currentLang;

  useEffect(() => {
    if (diffView && !matchesScope(diffView.scope, snap) && drawerStore.getState().mutationDiff === diffView) {
      closeMutationDiffInDrawer();
    }
  }, [diffView, snap]);

  useEffect(() => {
    if (!diffView) return;
    const raf = requestAnimationFrame(() => {
      const firstChanged = bodyRef.current?.querySelector<HTMLElement>(
        ".diff-line-add, .diff-line-del",
      );
      if (firstChanged && typeof firstChanged.scrollIntoView === "function") {
        firstChanged.scrollIntoView({ block: "center" });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [diffView]);

  const targetEl =
    container ??
    (typeof document !== "undefined" ? document.getElementById("doc-mutation-diff-panel") : null);
  if (!targetEl) return null;

  const summaryText = diffView ? formatMutationHumanSummary(diffView.rawSummary, lang) : "";
  const metaText = (() => {
    if (!diffView) return "";
    const docTitle = formatDocHumanTitle(diffView.filePath);
    const pathLabel = vaultPathLabel(
      snap ? activeProjectDisplayLabel(snap) : "",
      diffView.filePath,
    );
    const fileLabel =
      docTitle && docTitle !== diffView.filePath ? `${docTitle} (${pathLabel})` : pathLabel;
    const formattedTime = formatMutationDateTime(diffView.createdAt);
    return formattedTime
      ? `${fileLabel} / ${diffView.channel} (${formattedTime})`
      : `${fileLabel} / ${diffView.channel}`;
  })();

  return createPortal(
    <>
      <div className="doc-diff-header">
        <div className="doc-diff-title-col">
          <div className="doc-diff-badge-row">
            <span className="doc-diff-mode-pill">
              <i className="doc-diff-dot" />
              <span>{t("diff.badge")}</span>
            </span>
            <span className="doc-diff-channel-pill" id="diff-mut-channel">
              {diffView?.channel || "mcp-cc"}
            </span>
            <span className="doc-diff-stats-pill" id="diff-mut-stats">
              {diffView ? `+${diffView.addedCount} / -${diffView.removedCount}` : ""}
            </span>
          </div>
          <div className="doc-diff-summary" id="diff-mut-title" title={diffView?.rawSummary || ""}>
            {summaryText}
          </div>
          <div className="doc-diff-meta" id="diff-mut-meta">
            {metaText}
          </div>
        </div>
        <div className="doc-diff-actions">
          <button
            type="button"
            className="ks-btn doc-diff-revert-btn"
            id="diff-revert-mutation-btn"
            data-ipc="undo_last_mutation"
            onClick={(ev) => {
              ev.stopPropagation();
              revertActiveMutationDiff();
            }}
          >
            <Icon name="undo" />
            <span>{t("diff.revertBtn")}</span>
          </button>
          <button
            type="button"
            className="ks-btn doc-diff-close-btn"
            id="diff-close-btn"
            onClick={(ev) => {
              ev.stopPropagation();
              closeMutationDiffInDrawer();
            }}
          >
            <span>{t("diff.exitBtn")}</span>
          </button>
        </div>
      </div>
      <div className="doc-diff-body" id="doc-mutation-diff-body" ref={bodyRef}>
        {diffView?.lines.map((ln, idx) => {
          const cls =
            ln.kind === "add"
              ? "diff-line-add"
              : ln.kind === "del"
                ? "diff-line-del"
                : "diff-line-ctx";
          const sign = ln.kind === "add" ? "+" : ln.kind === "del" ? "-" : " ";
          return (
            <div key={`${diffView.mutationId}:${idx}`} className={`diff-line ${cls}`}>
              <span className="diff-line-num">{ln.oldLine ?? ""}</span>
              <span className="diff-line-num">{ln.newLine ?? ""}</span>
              <span className="diff-line-sign">{sign}</span>
              <span className="diff-line-text">{ln.text || " "}</span>
            </div>
          );
        })}
      </div>
    </>,
    targetEl,
  );
}
