import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { activeProjectDisplayLabel, vaultPathLabel } from "../editor/createDocModel.ts";
import {
  applyProjectOverviewState,
  projectOverviewStore,
  syncOverviewGridLayoutAndSlotPlacements,
} from "../overview/projectOverview.ts";
import { useHudStore } from "./useHudStore.ts";

function resolveProjectModeLabel(rawProjMode: string): string {
  switch (rawProjMode) {
    case "universal_core":
      return t("mode.universalCore");
    case "venture_decision":
      return t("mode.ventureDecision");
    case "research_inquiry":
      return t("mode.researchInquiry");
    case "knowledge_inquiry":
      return t("mode.knowledgeInquiry");
    case "narrative_engine":
      return t("mode.narrativeEngine");
    case "adr_architect":
      return t("mode.adrArchitect");
    default:
      return t("mode.decisionOs");
  }
}

export function ProjectOverviewIsland({ container }: { container?: HTMLElement | null }) {
  const storeSnap = useHudStore((s) => s.snapshot);
  const lang = useHudStore((s) => s.lang);
  const openState = useStore(projectOverviewStore, (s) => s.openState);
  const canvasScope = useStore(projectOverviewStore, (s) => s.canvasScope);
  const revision = useStore(projectOverviewStore, (s) => s.revision);
  const snap = storeSnap ?? wb.SNAP;

  const targetEl =
    container ??
    (typeof document !== "undefined" ? document.getElementById("project-overview-drawer") : null);

  const gridRef = useRef<HTMLDivElement>(null);
  const singleRowHoverLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (singleRowHoverLeaveTimerRef.current) {
        clearTimeout(singleRowHoverLeaveTimerRef.current);
        singleRowHoverLeaveTimerRef.current = null;
      }
    };
  }, []);

  const derived = useMemo(() => {
    if (!snap) return null;
    const activeProj =
      snap.projects.find((p) => p.project_id === snap.active_project_id) ?? snap.projects[0];

    const nodeCaseMap = new Map<string, string>();
    for (const n of snap.scene.nodes) {
      nodeCaseMap.set(n.node_id, n.case_id);
    }
    let crossDocEdges = 0;
    for (const e of snap.scene.edges) {
      const sc = nodeCaseMap.get(e.source_id);
      const tc = nodeCaseMap.get(e.target_id);
      if (sc && tc && sc !== tc) {
        crossDocEdges++;
      }
    }

    const orderedVaultFiles = [...snap.vault_files].sort((a, b) => {
      const rank = (k: string) => (k === "case" ? 0 : k === "principle" ? 1 : 2);
      return rank(a.kind) - rank(b.kind);
    });

    const projectLabel = activeProjectDisplayLabel(snap);
    const cards = orderedVaultFiles.map((vf) => {
      const isSource = vf.kind === "source";
      const docNodes = isSource
        ? []
        : snap.scene.nodes.filter(
            (n) =>
              n.branch_id === "main" &&
              (n.case_id === vf.id || (vf.kind === "principle" && n.tier === "principle")),
          );
      const citedNodes = isSource
        ? snap.scene.nodes.filter(
            (n) =>
              n.branch_id === "main" &&
              (n.sources ?? []).some((s) => s.includes(vf.rel_path) || s.includes(vf.id)),
          )
        : [];
      const citedCount = citedNodes.length;
      const activeCount = docNodes.filter((n) => n.status === "active").length;
      const staleCount = docNodes.filter((n) => n.status === "stale").length;
      const falsifiedCount = docNodes.filter((n) => n.status === "falsified").length;
      const isCurrent = vf.rel_path === snap.active_file_path;
      const isDimmedDoc = canvasScope === "file" && !isCurrent;

      const badgeLabel =
        vf.kind === "principle"
          ? lang === "zh"
            ? "复盘原则"
            : "PRINCIPLES"
          : vf.kind === "source"
            ? lang === "zh"
              ? "项目文档"
              : "DOCUMENT"
            : lang === "zh"
              ? "脉络卷宗"
              : "CASE";

      const totalLabel = isSource
        ? lang === "zh"
          ? `${citedCount} 引用`
          : `${citedCount} Refs`
        : lang === "zh"
          ? `${docNodes.length} 节点`
          : `${docNodes.length} Nodes`;

      const previewNodes = isSource ? citedNodes.slice(0, 2) : docNodes.slice(0, 2);
      const moreCount = isSource
        ? Math.max(0, citedCount - previewNodes.length)
        : Math.max(0, docNodes.length - previewNodes.length);

      const footerLeftText =
        moreCount > 0
          ? lang === "zh"
            ? `另有 +${moreCount} 个节点`
            : `+${moreCount} more nodes`
          : isSource
            ? lang === "zh"
              ? "项目文档"
              : "DOCUMENT"
            : vf.kind === "principle"
              ? lang === "zh"
                ? "经验与原则沉淀"
                : "PRINCIPLE"
              : lang === "zh"
                ? "脉络卷宗分组"
                : "CASE";

      const footerCtaText = isSource
        ? lang === "zh"
          ? "打开文档 →"
          : "Open Document →"
        : lang === "zh"
          ? "定位至画布 →"
          : "Locate →";

      return {
        vf,
        isSource,
        citedCount,
        activeCount,
        staleCount,
        falsifiedCount,
        isCurrent,
        isDimmedDoc,
        badgeLabel,
        totalLabel,
        previewNodes,
        footerLeftText,
        footerCtaText,
        scopedRelPath: vaultPathLabel(projectLabel, vf.rel_path),
      };
    });

    const pluginKpis = wb.pluginHost ? wb.pluginHost.evaluateOverviewKpis() : [];

    return {
      projModeLabel: resolveProjectModeLabel(activeProj?.mode ?? "decision_os"),
      projTitle: activeProj?.name ?? "Project Panorama",
      projDesc: activeProj?.description ?? "",
      crossDocEdges,
      cards,
      pluginKpis,
    };
  }, [snap, lang, canvasScope, revision]);

  useLayoutEffect(() => {
    if (!targetEl || !derived) return;
    syncOverviewGridLayoutAndSlotPlacements(targetEl);
    const gridEl = gridRef.current;
    if (!gridEl || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      syncOverviewGridLayoutAndSlotPlacements(targetEl);
    });
    ro.observe(gridEl);
    return () => ro.disconnect();
  }, [targetEl, derived, openState.isOpen]);

  if (!targetEl || !snap || !derived) return null;

  const handleActivateCard = (relPath: string, caseId: string, docKind: string) => {
    if (wb.overviewHoverCloseTimer) {
      clearTimeout(wb.overviewHoverCloseTimer);
      wb.overviewHoverCloseTimer = null;
    }
    applyProjectOverviewState("dismiss");
    if (relPath) {
      wb.sourceReturnBreadcrumb = null;
      void callIpc("open_markdown_file", { rel_path: relPath });
      expandRightDrawer(docKind === "source" ? { view: "doc" } : {});
      if (caseId && docKind !== "source") {
        revealOnCanvas({ kind: "territory", caseId });
      }
      showToast(
        vaultPathLabel(activeProjectDisplayLabel(snap) || "project", relPath),
        docKind === "source" ? "SOURCE" : "DOCUMENT",
      );
    } else if (caseId && docKind !== "source") {
      revealOnCanvas({ kind: "territory", caseId });
    }
  };

  return createPortal(
    <>
      <div className="proj-overview-header">
        <div className="proj-overview-meta min-w-0">
          <div className="proj-overview-title-row">
            <span className="proj-mode-tag">{derived.projModeLabel}</span>
            <h3 title={derived.projTitle}>{derived.projTitle}</h3>
          </div>
          <p className="proj-overview-desc" title={derived.projDesc}>
            {derived.projDesc}
          </p>
        </div>

        <div className="proj-kpi-strip">
          <div className="proj-kpi-box">
            <span className="kpi-val">{snap.vault_files.length}</span>
            <span className="kpi-lbl">{t("ov.docs")}</span>
          </div>
          <div className="proj-kpi-box emerald">
            <span className="kpi-val">{snap.overview.active_nodes}</span>
            <span className="kpi-lbl">{t("ov.active")}</span>
          </div>
          <div className="proj-kpi-box amber">
            <span className="kpi-val">{snap.overview.stale_nodes}</span>
            <span className="kpi-lbl">{t("ov.stale")}</span>
          </div>
          <div className="proj-kpi-box rose">
            <span className="kpi-val">{snap.overview.falsified_nodes}</span>
            <span className="kpi-lbl">{t("ov.falsified")}</span>
          </div>
          <div className="proj-kpi-box indigo">
            <span className="kpi-val">{derived.crossDocEdges}</span>
            <span className="kpi-lbl">{t("ov.crossLinks")}</span>
          </div>
          {derived.pluginKpis.map((item) => {
            const toneCls =
              item.tone === "active"
                ? "emerald"
                : item.tone === "warning"
                  ? "amber"
                  : item.tone === "danger"
                    ? "rose"
                    : "indigo";
            return (
              <div
                key={item.id}
                className={`proj-kpi-box ${toneCls}`}
                data-plugin-kpi-id={item.id}
                style={item.onClick ? { cursor: "pointer" } : undefined}
                title={item.subtext ?? item.label}
                onClick={
                  item.onClick
                    ? (ev) => {
                        ev.stopPropagation();
                        applyProjectOverviewState("dismiss");
                        item.onClick?.();
                      }
                    : undefined
                }
              >
                <span className="kpi-val">{item.value}</span>
                <span className="kpi-lbl">{item.label}</span>
              </div>
            );
          })}
        </div>
      </div>

      <div
        ref={gridRef}
        className="proj-doc-grid"
        onScroll={() => syncOverviewGridLayoutAndSlotPlacements(targetEl)}
      >
        {derived.cards.map((card) => (
          <div
            key={card.vf.rel_path}
            className="proj-doc-card-slot"
            onMouseEnter={(ev) => {
              if (singleRowHoverLeaveTimerRef.current) {
                clearTimeout(singleRowHoverLeaveTimerRef.current);
                singleRowHoverLeaveTimerRef.current = null;
              }
              syncOverviewGridLayoutAndSlotPlacements(targetEl);
              const gridEl = gridRef.current;
              const slotEl = ev.currentTarget;
              if (gridEl && gridEl.getAttribute("data-single-row") === "true") {
                const reservePx = Number(slotEl.dataset.singleRowReserve || "92") || 92;
                gridEl.style.setProperty("--single-row-hover-pad", `${reservePx}px`);
                gridEl.setAttribute("data-single-row-hover", "true");
              }
            }}
            onMouseLeave={() => {
              const gridEl = gridRef.current;
              if (!gridEl) return;
              if (singleRowHoverLeaveTimerRef.current) {
                clearTimeout(singleRowHoverLeaveTimerRef.current);
              }
              singleRowHoverLeaveTimerRef.current = setTimeout(() => {
                singleRowHoverLeaveTimerRef.current = null;
                if (!gridEl.querySelector(".proj-doc-card-slot:hover")) {
                  gridEl.setAttribute("data-single-row-hover", "false");
                }
              }, 80);
            }}
            onClick={() => handleActivateCard(card.vf.rel_path, card.vf.id, card.vf.kind)}
          >
            <div
              className={`proj-doc-card${card.isCurrent ? " active" : ""}${
                card.isDimmedDoc ? " is-dimmed-doc" : ""
              }`}
              data-rel-path={card.vf.rel_path}
              data-case-id={card.vf.id}
              data-doc-kind={card.vf.kind}
            >
              <div className="proj-doc-card-top">
                <span className={`proj-doc-kind-badge ${card.vf.kind}`}>
                  {card.badgeLabel}
                </span>
                <span className="proj-doc-path" title={card.scopedRelPath}>
                  {card.scopedRelPath}
                </span>
              </div>
              <div className="proj-doc-title" title={card.vf.title}>
                {card.vf.title}
              </div>
              <div className="proj-doc-stats">
                <span className="proj-doc-stats-pills">
                  {card.isSource ? (
                    <span className="stat-pill indigo">
                      <i />
                      {card.citedCount} Refs
                    </span>
                  ) : (
                    <>
                      <span className="stat-pill emerald">
                        <i />
                        {card.activeCount}
                      </span>
                      {card.staleCount > 0 ? (
                        <span className="stat-pill amber">
                          <i />
                          {card.staleCount}
                        </span>
                      ) : null}
                      {card.falsifiedCount > 0 ? (
                        <span className="stat-pill rose">
                          <i />
                          {card.falsifiedCount}
                        </span>
                      ) : null}
                    </>
                  )}
                </span>
                <span className="proj-doc-total-tag">{card.totalLabel}</span>
              </div>
              <div className="proj-doc-expand-drawer" aria-hidden="true">
                <div className="proj-doc-expand-inner">
                  {card.previewNodes.length > 0 ? (
                    card.previewNodes.map((pn) => {
                      const cleanPid = pn.node_id.replace(/^#/, "");
                      const dotCls = card.isSource
                        ? "source"
                        : pn.status === "falsified"
                          ? "falsified"
                          : pn.status === "stale"
                            ? "stale"
                            : "active";
                      return (
                        <div key={pn.node_id} className="proj-doc-node-preview">
                          <i className={`proj-doc-node-dot ${dotCls}`} />
                          <span className="proj-doc-node-id" title={`#${cleanPid}`}>
                            #{cleanPid}
                          </span>
                          <span className="proj-doc-node-text" title={pn.content}>
                            {pn.content}
                          </span>
                        </div>
                      );
                    })
                  ) : (
                    <div className="proj-doc-node-preview">
                      <i
                        className={`proj-doc-node-dot ${card.isSource ? "source" : "active"}`}
                      />
                      <span className="proj-doc-node-text">
                        {card.isSource
                          ? lang === "zh"
                            ? "Markdown 文档 · 可随时提炼为画布节点"
                            : "Markdown document · Extractable to canvas"
                          : lang === "zh"
                            ? "暂无节点"
                            : "No nodes yet"}
                      </span>
                    </div>
                  )}
                  <div className="proj-doc-expand-footer">
                    <span className="proj-doc-expand-left">{card.footerLeftText}</span>
                    <span className="proj-doc-expand-cta">{card.footerCtaText}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </>,
    targetEl,
  );
}
