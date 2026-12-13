import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { resolveKindFromModeSchema } from "../../modeCatalog.ts";
import {
  FLOW_CLASS_ORDER,
  resolveClassDisplayTitle,
  setPendingBoardViewIntent,
} from "../../plugins/boardViewModel.ts";
import type { NodeClass, NodeSpatialLayout } from "../../types.ts";
import { NODE_CLASS_COLORS } from "../canvas/drawPrimitives.ts";
import { setSingleCanvasNodeSelection } from "../canvas/selection.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { activateBuiltinCanvasView, activateCanvasView } from "../canvasView/viewHost.ts";
import { showToast } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { activeProjectDisplayLabel, vaultPathLabel } from "../editor/createDocModel.ts";
import { jumpToEditorLine } from "../editor/editorCore.ts";
import {
  applyProjectOverviewState,
  type OverviewKpiFilter,
  type OverviewTierFilter,
  pinProjectOverviewIfHoverOpen,
  projectOverviewStore,
  syncOverviewGridLayoutAndSlotPlacements,
} from "../overview/projectOverview.ts";
import { useHudStore } from "./useHudStore.ts";

const TIER_ORDER: readonly OverviewTierFilter[] = [
  "all",
  "case",
  "principle",
  "source",
  "attention",
];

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

function previewUrgencyRank(node: NodeSpatialLayout): number {
  if (node.status === "stale") return 0;
  if (node.status === "falsified") return 1;
  if (node.class === "decision" || node.class === "goal") return 2;
  return 3;
}

function sortPreviewNodes(nodes: readonly NodeSpatialLayout[]): NodeSpatialLayout[] {
  return [...nodes].sort((a, b) => {
    const rankDiff = previewUrgencyRank(a) - previewUrgencyRank(b);
    if (rankDiff !== 0) return rankDiff;
    return (a.line_number ?? 0) - (b.line_number ?? 0);
  });
}

export function ProjectOverviewIsland({ container }: { container?: HTMLElement | null }) {
  const storeSnap = useHudStore((s) => s.snapshot);
  const lang = useHudStore((s) => s.lang);
  const openState = useStore(projectOverviewStore, (s) => s.openState);
  const canvasScope = useStore(projectOverviewStore, (s) => s.canvasScope);
  const activeCanvasViewId = useStore(projectOverviewStore, (s) => s.activeCanvasViewId);
  const tierFilter = useStore(projectOverviewStore, (s) => s.tierFilter);
  const kpiFilter = useStore(projectOverviewStore, (s) => s.kpiFilter);
  const searchQuery = useStore(projectOverviewStore, (s) => s.searchQuery);
  const revision = useStore(projectOverviewStore, (s) => s.revision);
  const snap = storeSnap ?? wb.SNAP;

  const targetEl =
    container ??
    (typeof document !== "undefined" ? document.getElementById("project-overview-drawer") : null);

  const gridRef = useRef<HTMLDivElement>(null);
  const tierTabsRef = useRef<HTMLDivElement>(null);
  const singleRowHoverLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gridTransitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevTierFilterRef = useRef<OverviewTierFilter>(tierFilter);
  const prevKpiFilterRef = useRef<OverviewKpiFilter>(kpiFilter);
  const [gridTransition, setGridTransition] = useState<"from-right" | "from-left" | "fade" | null>(
    null,
  );

  const syncTierTabSlider = useCallback(() => {
    const tabsEl = tierTabsRef.current;
    if (!tabsEl) return;
    const activeBtn = tabsEl.querySelector<HTMLElement>(".proj-filter-tab.active");
    if (!activeBtn || activeBtn.offsetWidth <= 0) return;
    tabsEl.style.setProperty("--ov-tab-w", `${activeBtn.offsetWidth}px`);
    tabsEl.style.setProperty("--ov-tab-x", `${activeBtn.offsetLeft}px`);
    tabsEl.setAttribute("data-slider-ready", "true");
  }, []);

  useEffect(() => {
    return () => {
      if (singleRowHoverLeaveTimerRef.current) {
        clearTimeout(singleRowHoverLeaveTimerRef.current);
        singleRowHoverLeaveTimerRef.current = null;
      }
      if (gridTransitionTimerRef.current) {
        clearTimeout(gridTransitionTimerRef.current);
        gridTransitionTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const prevTier = prevTierFilterRef.current;
    const prevKpi = prevKpiFilterRef.current;
    prevTierFilterRef.current = tierFilter;
    prevKpiFilterRef.current = kpiFilter;
    if (!openState.isOpen) return;

    let nextTransition: "from-right" | "from-left" | "fade" | null = null;
    if (tierFilter !== prevTier) {
      const prevIdx = TIER_ORDER.indexOf(prevTier);
      const nextIdx = TIER_ORDER.indexOf(tierFilter);
      nextTransition = nextIdx >= prevIdx ? "from-right" : "from-left";
    } else if (kpiFilter !== prevKpi) {
      nextTransition = "fade";
    }

    if (!nextTransition) return;
    setGridTransition(nextTransition);
    if (gridTransitionTimerRef.current) {
      clearTimeout(gridTransitionTimerRef.current);
    }
    gridTransitionTimerRef.current = setTimeout(() => {
      gridTransitionTimerRef.current = null;
      setGridTransition(null);
    }, 210);
  }, [tierFilter, kpiFilter, openState.isOpen]);

  const derived = useMemo(() => {
    if (!snap) return null;
    const activeProj =
      snap.projects.find((p) => p.project_id === snap.active_project_id) ?? snap.projects[0];
    const modeSchemaOrId = snap.active_mode_schema ?? activeProj?.mode ?? null;

    const nodeCaseMap = new Map<string, string>();
    const classCounts = new Map<NodeClass, number>();
    for (const n of snap.scene.nodes) {
      nodeCaseMap.set(n.node_id, n.case_id);
      if (n.branch_id === "main") {
        const cls = n.class || resolveKindFromModeSchema(n.kind, modeSchemaOrId).class;
        classCounts.set(cls, (classCounts.get(cls) ?? 0) + 1);
      }
    }

    let crossDocEdges = 0;
    const crossLinksByCase = new Map<string, number>();
    for (const e of snap.scene.edges) {
      const sc = nodeCaseMap.get(e.source_id);
      const tc = nodeCaseMap.get(e.target_id);
      if (sc && tc && sc !== tc) {
        crossDocEdges++;
        crossLinksByCase.set(sc, (crossLinksByCase.get(sc) ?? 0) + 1);
        crossLinksByCase.set(tc, (crossLinksByCase.get(tc) ?? 0) + 1);
      }
    }

    const orderedVaultFiles = [...snap.vault_files].sort((a, b) => {
      const rank = (k: string) => (k === "case" ? 0 : k === "principle" ? 1 : 2);
      return rank(a.kind) - rank(b.kind);
    });

    const projectLabel = activeProjectDisplayLabel(snap);
    const trimmedSearch = searchQuery.trim().toLowerCase();

    let caseCount = 0;
    let principleCount = 0;
    let sourceCount = 0;
    let unextractedCount = 0;
    let attentionCount = 0;

    const allCards = orderedVaultFiles.map((vf) => {
      const isSource = vf.kind === "source";
      if (vf.kind === "case") caseCount++;
      else if (vf.kind === "principle") principleCount++;
      else if (isSource) sourceCount++;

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
      if (isSource && citedCount === 0) unextractedCount++;

      const activeCount = docNodes.filter((n) => n.status === "active").length;
      const staleCount = docNodes.filter((n) => n.status === "stale").length;
      const falsifiedCount = docNodes.filter((n) => n.status === "falsified").length;
      const crossLinksCount = isSource ? 0 : (crossLinksByCase.get(vf.id) ?? 0);
      const needsAttention = staleCount > 0 || falsifiedCount > 0 || (isSource && citedCount === 0);
      if (needsAttention) attentionCount++;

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

      const rankedNodes = isSource ? sortPreviewNodes(citedNodes) : sortPreviewNodes(docNodes);
      const previewNodes = rankedNodes.slice(0, 3);
      const moreCount = isSource
        ? Math.max(0, citedCount - previewNodes.length)
        : Math.max(0, docNodes.length - previewNodes.length);

      const footerLeftText =
        moreCount > 0
          ? lang === "zh"
            ? `另有 +${moreCount} 个节点`
            : `+${moreCount} more nodes`
          : crossLinksCount > 0
            ? tf("ov.crossDocBadge", { count: crossLinksCount })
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

      const searchHaystack = [
        vf.title,
        vf.rel_path,
        vf.id,
        ...docNodes.map((n) => `${n.node_id} ${n.content}`),
        ...citedNodes.map((n) => `${n.node_id} ${n.content}`),
      ]
        .join("\n")
        .toLowerCase();

      return {
        vf,
        isSource,
        citedCount,
        activeCount,
        staleCount,
        falsifiedCount,
        crossLinksCount,
        needsAttention,
        isCurrent,
        isDimmedDoc,
        badgeLabel,
        totalLabel,
        previewNodes,
        footerLeftText,
        footerCtaText,
        scopedRelPath: vaultPathLabel(projectLabel, vf.rel_path),
        searchHaystack,
      };
    });

    const filteredCards = allCards.filter((card) => {
      if (tierFilter === "case" && card.vf.kind !== "case") return false;
      if (tierFilter === "principle" && card.vf.kind !== "principle") return false;
      if (tierFilter === "source" && !card.isSource) return false;
      if (tierFilter === "attention" && !card.needsAttention) return false;

      if (kpiFilter === "active" && (card.isSource || card.activeCount === 0)) return false;
      if (kpiFilter === "stale" && card.staleCount === 0) return false;
      if (kpiFilter === "falsified" && card.falsifiedCount === 0) return false;
      if (kpiFilter === "cross" && card.crossLinksCount === 0) return false;

      if (trimmedSearch && !card.searchHaystack.includes(trimmedSearch)) return false;
      return true;
    });

    const classBreakdown = FLOW_CLASS_ORDER.flatMap((cls) => {
      const count = classCounts.get(cls) ?? 0;
      if (count === 0) return [];
      return [
        {
          cls,
          count,
          color: NODE_CLASS_COLORS[cls],
          label: resolveClassDisplayTitle(cls, lang, modeSchemaOrId),
        },
      ];
    });

    const schemaModeName = snap.active_mode_schema?.name?.[lang]?.trim();
    const projModeLabel = schemaModeName || resolveProjectModeLabel(activeProj?.mode ?? "decision_os");
    const pluginKpis = wb.pluginHost ? wb.pluginHost.evaluateOverviewKpis() : [];

    return {
      projModeLabel,
      projTitle: activeProj?.name ?? "Project Panorama",
      projDesc: activeProj?.description ?? "",
      crossDocEdges,
      totalDocs: snap.vault_files.length,
      caseCount,
      principleCount,
      sourceCount,
      unextractedCount,
      attentionCount,
      cards: filteredCards,
      classBreakdown,
      pluginKpis,
    };
  }, [snap, lang, canvasScope, tierFilter, kpiFilter, searchQuery, revision]);

  useLayoutEffect(() => {
    syncTierTabSlider();
    if (!targetEl || !derived) return;
    syncOverviewGridLayoutAndSlotPlacements(targetEl);
    const gridEl = gridRef.current;
    const tabsEl = tierTabsRef.current;
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      syncOverviewGridLayoutAndSlotPlacements(targetEl);
      syncTierTabSlider();
    });
    if (gridEl) ro.observe(gridEl);
    if (tabsEl) ro.observe(tabsEl);
    return () => ro.disconnect();
  }, [targetEl, derived, openState.isOpen, tierFilter, lang, syncTierTabSlider]);

  if (!targetEl || !snap || !derived) return null;

  const dismissOverviewDrawer = () => {
    if (wb.overviewHoverCloseTimer) {
      clearTimeout(wb.overviewHoverCloseTimer);
      wb.overviewHoverCloseTimer = null;
    }
    applyProjectOverviewState("dismiss");
  };

  const handleActivateCard = (relPath: string, caseId: string, docKind: string) => {
    dismissOverviewDrawer();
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

  const handleActivatePreviewNode = (node: NodeSpatialLayout, fallbackRelPath: string) => {
    dismissOverviewDrawer();
    const cleanId = node.node_id.replace(/^#/, "");
    const targetRelPath =
      snap.vault_files.find((f) => f.id === node.case_id)?.rel_path ?? fallbackRelPath;
    wb.sourceReturnBreadcrumb = null;
    if (targetRelPath && snap.active_file_path !== targetRelPath) {
      void callIpc("open_markdown_file", { rel_path: targetRelPath });
    }
    setSingleCanvasNodeSelection(cleanId, true);
    if (node.line_number > 0) {
      jumpToEditorLine(node.line_number, cleanId, false);
    }
    revealOnCanvas({ kind: "node", nodeId: cleanId, branchId: node.branch_id });
  };

  const handleFocusOnlyDoc = (relPath: string, caseId: string) => {
    dismissOverviewDrawer();
    wb.canvasScope = "file";
    wb.hoveredNodeId = null;
    wb.hoveredTerritoryId = null;
    if (relPath && snap.active_file_path !== relPath) {
      void callIpc("open_markdown_file", { rel_path: relPath });
    }
    hooks.syncWorkspaceUi();
    if (caseId) {
      revealOnCanvas({ kind: "territory", caseId });
    } else {
      revealOnCanvas({ kind: "fit", resetOrbit: false });
    }
    showToast(t("canvas.currentDoc"), "SCOPE");
  };

  const handleOpenClassInBoard = (cls: NodeClass) => {
    dismissOverviewDrawer();
    setPendingBoardViewIntent({ groupBy: "flow", focusColumnId: cls });
    activateCanvasView("ext.board-view", { persist: true, announce: true });
  };

  const handleOpenStaleTriageInBoard = () => {
    dismissOverviewDrawer();
    setPendingBoardViewIntent({ groupBy: "triage", quickFilter: "stale" });
    activateCanvasView("ext.board-view", { persist: true, announce: true });
  };

  const handleToggleBoardVsCanvas = () => {
    dismissOverviewDrawer();
    if (activeCanvasViewId === "ext.board-view") {
      activateBuiltinCanvasView({ persist: true });
    } else {
      activateCanvasView("ext.board-view", { persist: true, announce: true });
    }
  };

  const handleKpiClick = (target: OverviewKpiFilter) => {
    pinProjectOverviewIfHoverOpen();
    if (target === "all") {
      projectOverviewStore.getState().resetFilters();
    } else {
      projectOverviewStore.getState().toggleKpiFilter(target);
    }
  };

  const tierTabs: Array<{ id: OverviewTierFilter; label: string; count: number; show: boolean }> = [
    { id: "all", label: t("ov.filterAll"), count: derived.totalDocs, show: true },
    { id: "case", label: t("ov.filterCase"), count: derived.caseCount, show: derived.caseCount > 0 },
    {
      id: "principle",
      label: t("ov.filterPrinciple"),
      count: derived.principleCount,
      show: derived.principleCount > 0,
    },
    {
      id: "source",
      label: t("ov.filterSource"),
      count: derived.sourceCount,
      show: derived.sourceCount > 0,
    },
    {
      id: "attention",
      label: t("ov.filterAttention"),
      count: derived.attentionCount,
      show: derived.attentionCount > 0,
    },
  ];

  const isBoardActive = activeCanvasViewId === "ext.board-view";
  const hasActiveFilter =
    tierFilter !== "all" || kpiFilter !== "all" || searchQuery.trim().length > 0;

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
          <div
            className="proj-kpi-box"
            role="button"
            tabIndex={0}
            data-kpi-filter="all"
            data-active={kpiFilter === "all" && tierFilter === "all" ? "true" : "false"}
            onClick={(ev) => {
              ev.stopPropagation();
              handleKpiClick("all");
            }}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" || ev.key === " ") {
                ev.preventDefault();
                handleKpiClick("all");
              }
            }}
          >
            <span className="kpi-val">{derived.totalDocs}</span>
            <span className="kpi-lbl">{t("ov.docs")}</span>
          </div>
          <div
            className="proj-kpi-box emerald"
            role="button"
            tabIndex={0}
            data-kpi-filter="active"
            data-active={kpiFilter === "active" ? "true" : "false"}
            onClick={(ev) => {
              ev.stopPropagation();
              handleKpiClick("active");
            }}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" || ev.key === " ") {
                ev.preventDefault();
                handleKpiClick("active");
              }
            }}
          >
            <span className="kpi-val">{snap.overview.active_nodes}</span>
            <span className="kpi-lbl">{t("ov.active")}</span>
          </div>
          <div
            className="proj-kpi-box amber"
            role="button"
            tabIndex={0}
            data-kpi-filter="stale"
            data-active={kpiFilter === "stale" ? "true" : "false"}
            onClick={(ev) => {
              ev.stopPropagation();
              handleKpiClick("stale");
            }}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" || ev.key === " ") {
                ev.preventDefault();
                handleKpiClick("stale");
              }
            }}
          >
            <span className="kpi-val">{snap.overview.stale_nodes}</span>
            <span className="kpi-lbl">{t("ov.stale")}</span>
          </div>
          <div
            className="proj-kpi-box rose"
            role="button"
            tabIndex={0}
            data-kpi-filter="falsified"
            data-active={kpiFilter === "falsified" ? "true" : "false"}
            onClick={(ev) => {
              ev.stopPropagation();
              handleKpiClick("falsified");
            }}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" || ev.key === " ") {
                ev.preventDefault();
                handleKpiClick("falsified");
              }
            }}
          >
            <span className="kpi-val">{snap.overview.falsified_nodes}</span>
            <span className="kpi-lbl">{t("ov.falsified")}</span>
          </div>
          <div
            className="proj-kpi-box indigo"
            role="button"
            tabIndex={0}
            data-kpi-filter="cross"
            data-active={kpiFilter === "cross" ? "true" : "false"}
            onClick={(ev) => {
              ev.stopPropagation();
              handleKpiClick("cross");
            }}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" || ev.key === " ") {
                ev.preventDefault();
                handleKpiClick("cross");
              }
            }}
          >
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
                        dismissOverviewDrawer();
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

      {derived.classBreakdown.length > 0 || derived.unextractedCount > 0 ? (
        <div className="proj-class-strip">
          <div className="proj-class-pills">
            {derived.classBreakdown.map((item) => (
              <button
                key={item.cls}
                type="button"
                className="proj-class-pill"
                data-overview-class={item.cls}
                title={
                  lang === "zh"
                    ? `在因果看板的「${item.label}」列查看`
                    : `Open ${item.label} column in Causal Board`
                }
                onClick={(ev) => {
                  ev.stopPropagation();
                  handleOpenClassInBoard(item.cls);
                }}
              >
                <i className="proj-class-dot" style={{ background: item.color }} />
                <span>{item.label}</span>
                <span className="proj-class-count">{item.count}</span>
              </button>
            ))}
          </div>
          {derived.unextractedCount > 0 ? (
            <button
              type="button"
              className="proj-class-pill"
              data-overview-unextracted="true"
              onClick={(ev) => {
                ev.stopPropagation();
                pinProjectOverviewIfHoverOpen();
                projectOverviewStore
                  .getState()
                  .setTierFilter(tierFilter === "source" ? "all" : "source");
              }}
            >
              <i className="proj-class-dot" style={{ background: "#818cf8" }} />
              <span>
                {lang === "zh"
                  ? `${derived.unextractedCount} 篇待提炼`
                  : `${derived.unextractedCount} unextracted`}
              </span>
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="proj-overview-controls">
        <div className="proj-filter-tabs" ref={tierTabsRef} role="tablist">
          <span className="proj-filter-tab-slider" aria-hidden="true" />
          {tierTabs
            .filter((tab) => tab.show)
            .map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={tierFilter === tab.id}
                className={`proj-filter-tab${tierFilter === tab.id ? " active" : ""}`}
                data-overview-tier={tab.id}
                onClick={(ev) => {
                  ev.stopPropagation();
                  pinProjectOverviewIfHoverOpen();
                  projectOverviewStore.getState().setTierFilter(tab.id);
                }}
              >
                <span>{tab.label}</span>
                <span className="proj-filter-tab-count">{tab.count}</span>
              </button>
            ))}
        </div>

        <div className="proj-overview-controls-right">
          <div className="proj-overview-search-wrap">
            <Icon name="search" />
            <input
              type="text"
              className="proj-overview-search-input"
              value={searchQuery}
              placeholder={t("ov.searchPlaceholder")}
              onFocus={() => pinProjectOverviewIfHoverOpen()}
              onChange={(ev) => {
                pinProjectOverviewIfHoverOpen();
                projectOverviewStore.getState().setSearchQuery(ev.target.value);
              }}
            />
            {searchQuery ? (
              <button
                type="button"
                className="proj-overview-search-clear"
                aria-label={t("ov.emptyResetBtn")}
                onClick={(ev) => {
                  ev.stopPropagation();
                  projectOverviewStore.getState().setSearchQuery("");
                }}
              >
                <Icon name="close" />
              </button>
            ) : null}
          </div>

          {(snap.overview.stale_nodes ?? 0) > 0 ? (
            <button
              type="button"
              className="proj-bridge-btn warning"
              data-overview-triage-btn="true"
              onClick={(ev) => {
                ev.stopPropagation();
                handleOpenStaleTriageInBoard();
              }}
            >
              <i className="proj-bridge-dot" />
              <span>{tf("ov.triageAction", { count: snap.overview.stale_nodes ?? 0 })}</span>
            </button>
          ) : null}

          <button
            type="button"
            className="proj-bridge-btn"
            data-overview-view-bridge="true"
            onClick={(ev) => {
              ev.stopPropagation();
              handleToggleBoardVsCanvas();
            }}
          >
            <Icon name={isBoardActive ? "layers" : "splitPane"} />
            <span>{isBoardActive ? t("ov.openCanvasBtn") : t("ov.openBoardBtn")}</span>
          </button>
        </div>
      </div>

      <div
        ref={gridRef}
        className="proj-doc-grid"
        data-grid-transition={gridTransition ?? undefined}
        onScroll={() => syncOverviewGridLayoutAndSlotPlacements(targetEl)}
      >
        {derived.cards.length === 0 ? (
          <div className="proj-overview-empty">
            <span>{t("ov.emptyFilteredTitle")}</span>
            {hasActiveFilter ? (
              <button
                type="button"
                className="proj-overview-reset-btn"
                onClick={(ev) => {
                  ev.stopPropagation();
                  projectOverviewStore.getState().resetFilters();
                }}
              >
                {t("ov.emptyResetBtn")}
              </button>
            ) : null}
          </div>
        ) : (
          derived.cards.map((card) => (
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
                      <>
                        <span className="stat-pill indigo">
                          <i />
                          {card.citedCount} {lang === "zh" ? "引用" : "Refs"}
                        </span>
                        {card.citedCount === 0 ? (
                          <span className="proj-doc-unextracted-tag">
                            {t("ov.unextractedTag")}
                          </span>
                        ) : null}
                      </>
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
                          <button
                            key={pn.node_id}
                            type="button"
                            className="proj-doc-node-preview clickable"
                            data-overview-preview-node={cleanPid}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              handleActivatePreviewNode(pn, card.vf.rel_path);
                            }}
                          >
                            <i className={`proj-doc-node-dot ${dotCls}`} />
                            <span className="proj-doc-node-id" title={`#${cleanPid}`}>
                              #{cleanPid}
                            </span>
                            <span className="proj-doc-node-text" title={pn.content}>
                              {pn.content}
                            </span>
                          </button>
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
                              ? "Markdown 文档，可随时提炼为画布节点"
                              : "Markdown document, extractable to canvas"
                            : lang === "zh"
                              ? "暂无节点"
                              : "No nodes yet"}
                        </span>
                      </div>
                    )}
                    <div className="proj-doc-expand-footer">
                      <span className="proj-doc-expand-left">{card.footerLeftText}</span>
                      <span className="proj-doc-expand-actions">
                        {!card.isSource ? (
                          <button
                            type="button"
                            className="proj-doc-focus-btn"
                            data-overview-focus-doc={card.vf.rel_path}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              handleFocusOnlyDoc(card.vf.rel_path, card.vf.id);
                            }}
                          >
                            {t("ov.focusDocBtn")}
                          </button>
                        ) : null}
                        <span className="proj-doc-expand-cta">{card.footerCtaText}</span>
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </>,
    targetEl,
  );
}
