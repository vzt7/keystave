// Project overview drawer.
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { escapeHtml, showToast } from "../core/dom.ts";
import {
  type ProjectOverviewOpenState,
  resolveOverviewCardHoverPlacement,
  stepProjectOverviewOpenState,
} from "../core/hudModels.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { activeProjectDisplayLabel, vaultPathLabel } from "../editor/createDocModel.ts";

let lastOverviewRenderSignature = "";
let overviewGridResizeObserver: ResizeObserver | null = null;
let singleRowHoverLeaveTimer: ReturnType<typeof setTimeout> | null = null;

let projectOverviewState: ProjectOverviewOpenState = {
  hoverOpen: false,
  pinnedByClick: false,
  isOpen: false,
};

function estimateOverviewCardExpandedHeight(slot: HTMLElement): number {
  const slotHeight = slot.offsetHeight || 94;
  const titleEl = slot.querySelector<HTMLElement>(".proj-doc-title");
  const expandInnerEl = slot.querySelector<HTMLElement>(".proj-doc-expand-inner");
  const previewCount = slot.querySelectorAll(".proj-doc-node-preview").length;
  const fallbackExpandInnerH = previewCount >= 2 ? 58 : 38;
  const measuredExpandInnerH = Math.max(fallbackExpandInnerH, expandInnerEl?.scrollHeight ?? 0);
  const titleWrapsOnHover =
    titleEl && titleEl.clientWidth > 0 && titleEl.scrollWidth > titleEl.clientWidth + 1;
  const extraTitleHeight = titleWrapsOnHover ? 18 : 0;
  return Math.min(256, slotHeight + extraTitleHeight + 15 + measuredExpandInnerH);
}

export function syncOverviewGridLayoutAndSlotPlacements(drawerEl: HTMLElement | null): void {
  const gridEl = drawerEl?.querySelector<HTMLElement>(".proj-doc-grid");
  if (!gridEl) return;

  const slots = Array.from(gridEl.querySelectorAll<HTMLElement>(".proj-doc-card-slot"));
  if (slots.length === 0) {
    gridEl.setAttribute("data-single-row", "true");
    return;
  }

  let minOffsetTop = Number.POSITIVE_INFINITY;
  let maxOffsetTop = Number.NEGATIVE_INFINITY;
  for (const slot of slots) {
    const top = slot.offsetTop;
    if (top < minOffsetTop) minOffsetTop = top;
    if (top > maxOffsetTop) maxOffsetTop = top;
  }
  const isSingleRow = slots.length <= 1 || maxOffsetTop - minOffsetTop < 24;
  gridEl.setAttribute("data-single-row", isSingleRow ? "true" : "false");

  const gridScrollTop = gridEl.scrollTop;
  const gridClientHeight =
    gridEl.clientHeight || Math.max(94, maxOffsetTop - minOffsetTop + 94 + 30);

  for (const slot of slots) {
    const expandedHeight = estimateOverviewCardExpandedHeight(slot);
    const placement = resolveOverviewCardHoverPlacement({
      slotTop: slot.offsetTop,
      slotHeight: slot.offsetHeight || 94,
      expandedHeight,
      gridScrollTop,
      gridClientHeight,
      isSingleRow,
      bottomInset: 14,
    });
    slot.style.setProperty("--card-hover-lift-y", `${placement.liftY}px`);
    slot.setAttribute("data-expand-dir", placement.expandDirection);
    slot.dataset.singleRowReserve = String(placement.singleRowBottomReservePx);
  }
}

export function applyProjectOverviewState(
  action: "hover_enter" | "hover_leave_timeout" | "click_toggle" | "dismiss",
) {
  projectOverviewState = stepProjectOverviewOpenState(projectOverviewState, action);
  wb.showProjectOverviewDrawer = projectOverviewState.isOpen;
  const overviewBtn = document.getElementById("toggle-project-overview-btn");
  if (overviewBtn) {
    overviewBtn.classList.toggle("active", wb.showProjectOverviewDrawer);
    overviewBtn.setAttribute("data-overview-open", wb.showProjectOverviewDrawer ? "true" : "false");
    overviewBtn.setAttribute(
      "data-overview-pinned",
      projectOverviewState.pinnedByClick ? "true" : "false",
    );
  }
  renderProjectOverviewDrawer();
  if (wb.showProjectOverviewDrawer) {
    syncOverviewGridLayoutAndSlotPlacements(document.getElementById("project-overview-drawer"));
  }
}

export function renderProjectOverviewDrawer(forceRebuild = false) {
  const drawerEl = document.getElementById("project-overview-drawer");
  if (!drawerEl || !wb.SNAP) return;

  drawerEl.classList.toggle("open", wb.showProjectOverviewDrawer);
  drawerEl.setAttribute("data-overview-open", wb.showProjectOverviewDrawer ? "true" : "false");
  drawerEl.setAttribute(
    "data-open-source",
    projectOverviewState.pinnedByClick
      ? "pinned"
      : projectOverviewState.hoverOpen
        ? "hover"
        : "closed",
  );

  const overviewSig = [
    wb.SNAP.active_project_id,
    wb.SNAP.active_file_path,
    wb.canvasScope,
    wb.currentLang,
    wb.SNAP.vault_files.map((f) => `${f.id}:${f.rel_path}:${f.title}`).join("|"),
    wb.SNAP.overview.active_nodes,
    wb.SNAP.overview.stale_nodes,
    wb.SNAP.overview.falsified_nodes,
    wb.SNAP.scene.nodes.length,
    wb.SNAP.scene.edges.length,
    wb.pluginHost?.slots.map("overview.kpi").size ?? 0,
    wb.pluginHost?.getRegistryVersion() ?? 0,
  ].join("::");

  if (!forceRebuild && overviewSig === lastOverviewRenderSignature && drawerEl.childElementCount > 0) {
    return;
  }
  lastOverviewRenderSignature = overviewSig;

  const activeProj =
    wb.SNAP.projects.find((p) => p.project_id === wb.SNAP?.active_project_id) ?? wb.SNAP.projects[0];

  const nodeCaseMap = new Map<string, string>();
  for (const n of wb.SNAP.scene.nodes) {
    nodeCaseMap.set(n.node_id, n.case_id);
  }
  let crossDocEdges = 0;
  for (const e of wb.SNAP.scene.edges) {
    const sc = nodeCaseMap.get(e.source_id);
    const tc = nodeCaseMap.get(e.target_id);
    if (sc && tc && sc !== tc) {
      crossDocEdges++;
    }
  }

  const orderedVaultFiles = [...wb.SNAP.vault_files].sort((a, b) => {
    const rank = (k: string) => (k === "case" ? 0 : k === "principle" ? 1 : 2);
    return rank(a.kind) - rank(b.kind);
  });

  const docCardsHtml = orderedVaultFiles
    .map((vf) => {
      const isSource = vf.kind === "source";
      const docNodes = isSource
        ? []
        : wb.SNAP!.scene.nodes.filter(
            (n) =>
              n.branch_id === "main" &&
              (n.case_id === vf.id || (vf.kind === "principle" && n.layer === 5)),
          );
      const citedNodes = isSource
        ? wb.SNAP!.scene.nodes.filter(
            (n) =>
              n.branch_id === "main" &&
              (n.sources ?? []).some((s) => s.includes(vf.rel_path) || s.includes(vf.id)),
          )
        : [];
      const citedCount = citedNodes.length;
      const activeCount = docNodes.filter((n) => n.status === "active").length;
      const staleCount = docNodes.filter((n) => n.status === "stale").length;
      const falsifiedCount = docNodes.filter((n) => n.status === "falsified").length;
      const isCurrent = vf.rel_path === wb.SNAP!.active_file_path;
      const isDimmedDoc = wb.canvasScope === "file" && !isCurrent;
      const badgeLabel =
        vf.kind === "principle"
          ? wb.currentLang === "zh"
            ? "复盘原则"
            : "PRINCIPLES"
          : vf.kind === "source"
            ? wb.currentLang === "zh"
              ? "项目文档"
              : "DOCUMENT"
            : wb.currentLang === "zh"
              ? "脉络卷宗"
              : "CASE";
      const totalLabel = isSource
        ? wb.currentLang === "zh"
          ? `${citedCount} 引用`
          : `${citedCount} Refs`
        : wb.currentLang === "zh"
          ? `${docNodes.length} 节点`
          : `${docNodes.length} Nodes`;

      const previewNodes = isSource ? citedNodes.slice(0, 2) : docNodes.slice(0, 2);
      const previewRowsHtml =
        previewNodes.length > 0
          ? previewNodes
              .map((pn) => {
                const cleanPid = pn.node_id.replace(/^#/, "");
                const dotCls = isSource
                  ? "source"
                  : pn.status === "falsified"
                    ? "falsified"
                    : pn.status === "stale"
                      ? "stale"
                      : "active";
                return `<div class="proj-doc-node-preview">
                  <i class="proj-doc-node-dot ${dotCls}"></i>
                  <span class="proj-doc-node-id" title="#${escapeHtml(cleanPid)}">#${escapeHtml(cleanPid)}</span>
                  <span class="proj-doc-node-text" title="${escapeHtml(pn.content)}">${escapeHtml(pn.content)}</span>
                </div>`;
              })
              .join("")
          : `<div class="proj-doc-node-preview">
              <i class="proj-doc-node-dot ${isSource ? "source" : "active"}"></i>
              <span class="proj-doc-node-text">${
                isSource
                  ? wb.currentLang === "zh"
                    ? "Markdown 文档 · 可随时提炼为画布节点"
                    : "Markdown document · Extractable to canvas"
                  : wb.currentLang === "zh"
                    ? "暂无节点"
                    : "No nodes yet"
              }</span>
            </div>`;

      const moreCount = isSource
        ? Math.max(0, citedCount - previewNodes.length)
        : Math.max(0, docNodes.length - previewNodes.length);
      const footerLeftText =
        moreCount > 0
          ? wb.currentLang === "zh"
            ? `另有 +${moreCount} 个节点`
            : `+${moreCount} more nodes`
          : isSource
            ? wb.currentLang === "zh"
              ? "项目文档"
              : "DOCUMENT"
            : vf.kind === "principle"
              ? wb.currentLang === "zh"
                ? "经验与原则沉淀"
                : "PRINCIPLE"
              : wb.currentLang === "zh"
                ? "脉络卷宗分组"
                : "CASE";
      const footerCtaText = isSource
        ? wb.currentLang === "zh"
          ? "打开文档 →"
          : "Open Document →"
        : wb.currentLang === "zh"
          ? "定位至画布 →"
          : "Locate →";

      const scopedRelPath = vaultPathLabel(activeProjectDisplayLabel(wb.SNAP), vf.rel_path);
      return `<div class="proj-doc-card-slot">
        <div class="proj-doc-card ${isCurrent ? "active" : ""} ${isDimmedDoc ? "is-dimmed-doc" : ""}" data-rel-path="${escapeHtml(vf.rel_path)}" data-case-id="${escapeHtml(vf.id)}" data-doc-kind="${escapeHtml(vf.kind)}">
          <div class="proj-doc-card-top">
            <span class="proj-doc-kind-badge ${vf.kind}">${badgeLabel}</span>
            <span class="proj-doc-path" title="${escapeHtml(scopedRelPath)}">${escapeHtml(scopedRelPath)}</span>
          </div>
          <div class="proj-doc-title" title="${escapeHtml(vf.title)}">${escapeHtml(vf.title)}</div>
          <div class="proj-doc-stats">
            <span class="proj-doc-stats-pills">
              ${
                isSource
                  ? `<span class="stat-pill indigo"><i></i>${citedCount} Refs</span>`
                  : `<span class="stat-pill emerald"><i></i>${activeCount}</span>
                     ${staleCount > 0 ? `<span class="stat-pill amber"><i></i>${staleCount}</span>` : ""}
                     ${falsifiedCount > 0 ? `<span class="stat-pill rose"><i></i>${falsifiedCount}</span>` : ""}`
              }
            </span>
            <span class="proj-doc-total-tag">${totalLabel}</span>
          </div>
          <div class="proj-doc-expand-drawer" aria-hidden="true">
            <div class="proj-doc-expand-inner">
              ${previewRowsHtml}
              <div class="proj-doc-expand-footer">
                <span class="proj-doc-expand-left">${escapeHtml(footerLeftText)}</span>
                <span class="proj-doc-expand-cta">${escapeHtml(footerCtaText)}</span>
              </div>
            </div>
          </div>
        </div>
      </div>`;
    })
    .join("");

  const rawProjMode = activeProj?.mode ?? "decision_os";
  const projModeLabel =
    rawProjMode === "universal_core"
      ? t("mode.universalCore")
      : rawProjMode === "relationship_bond"
        ? t("mode.relationshipBond")
        : rawProjMode === "kinship_chronicle"
          ? t("mode.kinshipChronicle")
          : rawProjMode === "venture_decision"
            ? t("mode.ventureDecision")
            : rawProjMode === "research_inquiry"
              ? t("mode.researchInquiry")
              : rawProjMode === "knowledge_inquiry"
                ? t("mode.knowledgeInquiry")
                : rawProjMode === "narrative_engine"
                  ? t("mode.narrativeEngine")
                  : rawProjMode === "adr_architect"
                    ? t("mode.adrArchitect")
                    : t("mode.decisionOs");

  const pluginKpis = wb.pluginHost ? wb.pluginHost.evaluateOverviewKpis() : [];
  const pluginKpisHtml = pluginKpis
    .map((item) => {
      const toneCls =
        item.tone === "active"
          ? "emerald"
          : item.tone === "warning"
            ? "amber"
            : item.tone === "danger"
              ? "rose"
              : "indigo";
      return `<div class="proj-kpi-box ${toneCls}" data-plugin-kpi-id="${escapeHtml(item.id)}" style="${item.onClick ? "cursor:pointer;" : ""}" title="${escapeHtml(item.subtext ?? item.label)}">
          <span class="kpi-val">${escapeHtml(item.value)}</span>
          <span class="kpi-lbl">${escapeHtml(item.label)}</span>
        </div>`;
    })
    .join("");

  const projTitle = activeProj?.name ?? "Project Panorama";
  const projDesc = activeProj?.description ?? "";

  drawerEl.innerHTML = `
    <div class="proj-overview-header">
      <div class="proj-overview-meta" style="min-width:0">
        <div class="proj-overview-title-row">
          <span class="proj-mode-tag">${escapeHtml(projModeLabel)}</span>
          <h3 title="${escapeHtml(projTitle)}">${escapeHtml(projTitle)}</h3>
        </div>
        <p class="proj-overview-desc" title="${escapeHtml(projDesc)}">${escapeHtml(projDesc)}</p>
      </div>
      <div class="proj-kpi-strip">
        <div class="proj-kpi-box">
          <span class="kpi-val">${wb.SNAP.vault_files.length}</span>
          <span class="kpi-lbl">${escapeHtml(t("ov.docs"))}</span>
        </div>
        <div class="proj-kpi-box emerald">
          <span class="kpi-val">${wb.SNAP.overview.active_nodes}</span>
          <span class="kpi-lbl">${escapeHtml(t("ov.active"))}</span>
        </div>
        <div class="proj-kpi-box amber">
          <span class="kpi-val">${wb.SNAP.overview.stale_nodes}</span>
          <span class="kpi-lbl">${escapeHtml(t("ov.stale"))}</span>
        </div>
        <div class="proj-kpi-box rose">
          <span class="kpi-val">${wb.SNAP.overview.falsified_nodes}</span>
          <span class="kpi-lbl">${escapeHtml(t("ov.falsified"))}</span>
        </div>
        <div class="proj-kpi-box indigo">
          <span class="kpi-val">${crossDocEdges}</span>
          <span class="kpi-lbl">${escapeHtml(t("ov.crossLinks"))}</span>
        </div>
        ${pluginKpisHtml}
      </div>
    </div>
    <div class="proj-doc-grid">${docCardsHtml}</div>
  `;

  drawerEl.querySelectorAll<HTMLElement>("[data-plugin-kpi-id]").forEach((kpiBox) => {
    const kpiId = kpiBox.dataset.pluginKpiId;
    const matched = pluginKpis.find((item) => item.id === kpiId);
    if (matched?.onClick) {
      kpiBox.onclick = (ev) => {
        ev.stopPropagation();
        applyProjectOverviewState("dismiss");
        matched.onClick?.();
      };
    }
  });

  const gridEl = drawerEl.querySelector<HTMLElement>(".proj-doc-grid");
  if (gridEl) {
    gridEl.addEventListener(
      "scroll",
      () => {
        syncOverviewGridLayoutAndSlotPlacements(drawerEl);
      },
      { passive: true },
    );
    if (typeof ResizeObserver !== "undefined") {
      overviewGridResizeObserver?.disconnect();
      overviewGridResizeObserver = new ResizeObserver(() => {
        syncOverviewGridLayoutAndSlotPlacements(drawerEl);
      });
      overviewGridResizeObserver.observe(gridEl);
    }
  }

  drawerEl.querySelectorAll<HTMLElement>(".proj-doc-card-slot").forEach((slot) => {
    const card = slot.querySelector<HTMLElement>(".proj-doc-card");
    if (!card) return;
    slot.addEventListener("mouseenter", () => {
      if (singleRowHoverLeaveTimer) {
        clearTimeout(singleRowHoverLeaveTimer);
        singleRowHoverLeaveTimer = null;
      }
      syncOverviewGridLayoutAndSlotPlacements(drawerEl);
      if (gridEl && gridEl.getAttribute("data-single-row") === "true") {
        const reservePx = Number(slot.dataset.singleRowReserve || "92") || 92;
        gridEl.style.setProperty("--single-row-hover-pad", `${reservePx}px`);
        gridEl.setAttribute("data-single-row-hover", "true");
      }
    });
    slot.addEventListener("mouseleave", () => {
      if (!gridEl) return;
      if (singleRowHoverLeaveTimer) clearTimeout(singleRowHoverLeaveTimer);
      singleRowHoverLeaveTimer = setTimeout(() => {
        singleRowHoverLeaveTimer = null;
        if (!gridEl.querySelector(".proj-doc-card-slot:hover")) {
          gridEl.setAttribute("data-single-row-hover", "false");
        }
      }, 80);
    });
    const handleActivate = () => {
      const relPath = card.dataset.relPath;
      const caseId = card.dataset.caseId;
      const docKind = card.dataset.docKind;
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
          vaultPathLabel(activeProjectDisplayLabel(wb.SNAP) || "project", relPath),
          docKind === "source" ? "SOURCE" : "DOCUMENT",
        );
      } else if (caseId && docKind !== "source") {
        revealOnCanvas({ kind: "territory", caseId });
      }
    };
    slot.onclick = handleActivate;
    card.onclick = handleActivate;
  });

  syncOverviewGridLayoutAndSlotPlacements(drawerEl);
}
