import { Icons } from "../icons.ts";
import type { WorkbenchSnapshot } from "../types.ts";
import {
  type KeystonePluginDefinition,
  type NodeRiskAssessment,
  type RiskEvaluationThresholds,
  type SidebarListItemSpec,
  defineKeystonePlugin,
  escapePluginHtml,
} from "./pluginContracts.ts";
import {
  clearRiskAssessmentMemoCache,
  evaluateSceneNodeDegrees,
  evaluateSceneRiskAssessments,
} from "./vaultGraphIndex.ts";

export {
  clearRiskAssessmentMemoCache,
  evaluateSceneNodeDegrees,
  evaluateSceneRiskAssessments,
  type NodeRiskAssessment,
  type RiskEvaluationThresholds,
};

export function createRiskRadarExtensionPlugin(): KeystonePluginDefinition {
  type RiskFilterMode = "all" | "stale" | "falsified" | "unverified" | "hubs";
  let activeRiskFilter: RiskFilterMode = "all";
  let showOnlyHighRiskInSidebar = false;
  let radarSpotlightActive = false;
  let expandedAuditNodeId: string | null = null;
  let auditKpiFilter: "all" | "critical" | "warning" = "all";

  return defineKeystonePlugin({
    manifest: {
      id: "ext.risk-radar",
      name: { zh: "因果风险雷达 (Risk Radar)", en: "Causal Risk Radar" },
      version: "1.3.0",
      description: {
        zh: "全功能插件架构示范：自动扫描受牵连 (Stale)、已证伪 (Falsified)、无证据关键决策与单点脆弱枢纽，提供左侧风险列表、底部聚光灯控制台、右侧深度审计面板及画布徽章联动。",
        en: "Full-featured plugin showcase: scans Stale cascades, Falsified roots, unverified decisions, and bottleneck hubs across Left Sidebar, Bottom Dock, Right Drawer, and 2D/3D Canvas.",
      },
      author: "Keystave Official",
      trustTier: "official",
      slots: [
        "sidebar.tab",
        "sidebar.headerAction",
        "bottomDock.tab",
        "rightDrawer.tab",
        "editor.headerAction",
        "canvas.decorator",
        "canvas.cardChip",
        "canvas.toolbar",
        "overview.kpi",
        "editor.tokenRule",
        "agent.slashCommand",
        "agent.tool",
        "command",
      ],
      settingsSchema: [
        {
          key: "criticalThreshold",
          label: { zh: "高危风险阈值", en: "Critical Risk Threshold" },
          type: "number",
          default: 60,
          min: 40,
          max: 95,
          step: 5,
        },
        {
          key: "hubMinDownstream",
          label: { zh: "枢纽最小下游数", en: "Hub Min Downstream" },
          type: "number",
          default: 2,
          min: 1,
          max: 10,
          step: 1,
        },
      ],
      defaultEnabled: true,
    },

    activate(ctx) {
      activeRiskFilter = "all";
      showOnlyHighRiskInSidebar = false;
      radarSpotlightActive = false;
      expandedAuditNodeId = null;
      auditKpiFilter = "all";

      const getCurrentThresholds = (): RiskEvaluationThresholds => ({
        criticalThreshold: ctx.settings.get<number>("criticalThreshold", 60),
        hubMinDownstream: ctx.settings.get<number>("hubMinDownstream", 2),
      });

      const evalRisks = (snap: WorkbenchSnapshot, lang: "zh" | "en") =>
        evaluateSceneRiskAssessments(snap, lang, getCurrentThresholds());

      const isRadarSpotlightCurrentlyActive = (): boolean => {
        if (!radarSpotlightActive) return false;
        if (ctx.canvas.isSpotlightOwner && !ctx.canvas.isSpotlightOwner()) {
          radarSpotlightActive = false;
          activeRiskFilter = "all";
          return false;
        }
        const currentSpot = ctx.canvas.getSpotlight();
        if (!currentSpot) {
          radarSpotlightActive = false;
          activeRiskFilter = "all";
          return false;
        }
        return true;
      };

      const computeFilterMatches = (
        mode: RiskFilterMode,
        assessments: Map<string, NodeRiskAssessment>,
        hubMin: number,
      ): {
        matchedAssessments: NodeRiskAssessment[];
        spotlightIds: string[];
        accentHex: string;
        pillTone: "active" | "warning" | "danger" | "info" | "neutral";
        titleZh: string;
        titleEn: string;
      } => {
        const allItems = Array.from(assessments.values()).sort(
          (a, b) => b.riskScore - a.riskScore,
        );
        if (mode === "all") {
          const riskItems = allItems.filter((a) => a.level !== "healthy");
          return {
            matchedAssessments: riskItems.length > 0 ? riskItems : allItems,
            spotlightIds: [],
            accentHex: "#10B981",
            pillTone: riskItems.some((a) => a.level === "critical") ? "warning" : "active",
            titleZh: "全景扫描中",
            titleEn: "Scanning All",
          };
        }
        if (mode === "stale") {
          const matched = allItems.filter((a) => a.node.status === "stale");
          return {
            matchedAssessments: matched,
            spotlightIds: matched.map((a) => a.cleanId),
            accentHex: "#F59E0B",
            pillTone: "warning",
            titleZh: "聚光 · Stale 受牵连链",
            titleEn: "Spotlight · Stale Cascade",
          };
        }
        if (mode === "falsified") {
          const roots = allItems.filter((a) => a.node.status === "falsified");
          const spotSet = new Set<string>();
          for (const r of roots) {
            spotSet.add(r.cleanId);
            for (const d of r.downstreamIds) spotSet.add(d);
          }
          const matched = allItems.filter((a) => spotSet.has(a.cleanId));
          return {
            matchedAssessments: matched,
            spotlightIds: Array.from(spotSet),
            accentHex: "#F43F5E",
            pillTone: "danger",
            titleZh: "聚光 · 已证伪及冲击域",
            titleEn: "Spotlight · Falsified & Blast",
          };
        }
        if (mode === "unverified") {
          const matched = allItems.filter((a) => !a.hasSourceCitation && a.riskScore >= 38);
          return {
            matchedAssessments: matched,
            spotlightIds: matched.map((a) => a.cleanId),
            accentHex: "#38BDF8",
            pillTone: "info",
            titleZh: "聚光 · 缺 @source 决策",
            titleEn: "Spotlight · Unverified Decisions",
          };
        }
        // mode === "hubs"
        const matched = allItems.filter((a) => a.downstreamIds.length >= hubMin);
        return {
          matchedAssessments: matched,
          spotlightIds: matched.map((a) => a.cleanId),
          accentHex: "#A855F7",
          pillTone: "warning",
          titleZh: "聚光 · 核心高扇出枢纽",
          titleEn: "Spotlight · Bottleneck Hubs",
        };
      };

      const applyRiskFilterSpotlight = (mode: RiskFilterMode, announceToast = false) => {
        activeRiskFilter = mode;
        const snap = ctx.getSnapshot();
        const lang = ctx.getLang();
        const assessments = evalRisks(snap, lang);
        const hubMin = getCurrentThresholds().hubMinDownstream ?? 2;
        const resolved = computeFilterMatches(mode, assessments, hubMin);

        if (mode === "all") {
          radarSpotlightActive = false;
          ctx.canvas.setSpotlight(null);
          ctx.ui.refreshPanels();
          if (announceToast) {
            ctx.ui.showToast(
              lang === "zh" ? "已恢复全图节点显示 (重置聚光)" : "Cleared spotlight filter (showing all nodes)",
              "RADAR",
            );
          }
          return;
        }

        radarSpotlightActive = true;
        ctx.canvas.setSpotlight(resolved.spotlightIds);
        if (resolved.spotlightIds.length > 0) {
          ctx.canvas.pulseNodes(resolved.spotlightIds, resolved.accentHex);
        }
        ctx.ui.refreshPanels();
        if (announceToast) {
          const count = resolved.spotlightIds.length;
          ctx.ui.showToast(
            lang === "zh"
              ? `${resolved.titleZh}：匹配 ${count} 个节点`
              : `${resolved.titleEn}: ${count} nodes matched`,
            "RADAR",
          );
        }
      };

      // 1. Left Sidebar Tab (`risk-radar`)
      ctx.registerSidebarTab({
        id: "risk-radar",
        title: { zh: "风险雷达", en: "Risk Radar" },
        icon: "alertTriangle",
        order: 40,
        searchable: true,
        searchPlaceholder: { zh: "搜索风险节点或原因...", en: "Filter risk nodes..." },
        headerActions: [
          {
            id: "toggle-high-risk-only",
            label: { zh: "仅高危", en: "Critical" },
            icon: "zap",
            active: () => showOnlyHighRiskInSidebar,
            onClick: () => {
              showOnlyHighRiskInSidebar = !showOnlyHighRiskInSidebar;
              ctx.ui.showToast(
                showOnlyHighRiskInSidebar
                  ? ctx.getLang() === "zh"
                    ? "仅显示高危节点 (Critical)"
                    : "Showing critical risks only"
                  : ctx.getLang() === "zh"
                    ? "显示全部风险与枢纽节点"
                    : "Showing all risk & hub nodes",
                "RADAR",
              );
              ctx.canvas.setSpotlight(null);
              ctx.ui.refreshPanels();
            },
          },
        ],
        render: ({ snapshot, lang, renderGroupedList }) => {
          const assessments = Array.from(evalRisks(snapshot, lang).values());
          const criticalItems: SidebarListItemSpec[] = [];
          const warningItems: SidebarListItemSpec[] = [];

          for (const item of assessments.sort((a, b) => b.riskScore - a.riskScore)) {
            if (item.level === "healthy") continue;
            if (showOnlyHighRiskInSidebar && item.level !== "critical") continue;

            const primaryReason =
              item.reasons[0] ??
              (lang === "zh" ? "存在潜在因果脆弱性" : "Potential causal fragility");
            const metaSuffix =
              lang === "zh"
                ? `波及 ${item.downstreamIds.length} · ${item.hasSourceCitation ? "已引证" : "缺 @source"}`
                : `Blast ${item.downstreamIds.length} · ${item.hasSourceCitation ? "Cited" : "No @source"}`;

            const spec: SidebarListItemSpec = {
              id: item.cleanId,
              title: `#${item.cleanId} · ${item.node.content}`,
              subtitle: `${primaryReason} · ${metaSuffix}`,
              badgeText: `RISK ${item.riskScore}`,
              statusDot:
                item.level === "critical"
                  ? "falsified"
                  : item.node.status === "stale"
                    ? "stale"
                    : "info",
              canvasLink: {
                nodeId: item.cleanId,
                highlightNodesOnHover: [item.cleanId, ...item.downstreamIds],
              },
              onClick: () => {
                expandedAuditNodeId = item.cleanId;
                ctx.canvas.focusNode(item.cleanId, { select: true, pinDetailCard: true });
                ctx.canvas.setSpotlight([item.cleanId, ...item.downstreamIds]);
                radarSpotlightActive = true;
                ctx.ui.activateRightDrawerTab("risk-radar", "temporary");
                ctx.ui.refreshPanels();
              },
            };

            if (item.level === "critical") {
              criticalItems.push(spec);
            } else {
              warningItems.push(spec);
            }
          }

          renderGroupedList(
            [
              {
                id: "critical",
                title: lang === "zh" ? "高危阻断与受牵连节点" : "Critical & Stale Nodes",
                items: criticalItems,
              },
              {
                id: "warning",
                title: lang === "zh" ? "待补强证据与高扇出枢纽" : "Unverified & Hub Bottlenecks",
                items: warningItems,
              },
            ],
            lang === "zh"
              ? "当前图谱无高危或受牵连节点"
              : "No critical or stale risk nodes detected",
          );
        },
      });

      // 2. Bottom Dock Tab (`risk-radar`)
      ctx.registerBottomDockTab({
        id: "risk-radar",
        title: { zh: "风险聚光灯", en: "Risk Spotlight" },
        icon: "alertTriangle",
        order: 30,
        badgeCount: (snap) => {
          const assessments = evalRisks(snap, "zh");
          let count = 0;
          for (const a of assessments.values()) {
            if (a.level === "critical") count++;
          }
          return count > 0 ? count : null;
        },
        resolveSummary: (snap, lang) => {
          const assessmentsMap = evalRisks(snap, lang);
          const assessments = Array.from(assessmentsMap.values());
          const critCount = assessments.filter((a) => a.level === "critical").length;
          const warnCount = assessments.filter((a) => a.level === "warning").length;
          const hubMin = getCurrentThresholds().hubMinDownstream ?? 2;
          const currentFilterInfo = computeFilterMatches(activeRiskFilter, assessmentsMap, hubMin);

          if (activeRiskFilter === "all") {
            return {
              pillText: lang === "zh" ? "全景扫描中" : "Scanning All",
              pillTone: critCount > 0 ? "warning" : "active",
              summaryText:
                lang === "zh"
                  ? `发现 ${critCount} 个高危节点，${warnCount} 个潜在脆弱点`
                  : `${critCount} critical nodes, ${warnCount} fragility warnings`,
              metrics: [
                lang === "zh" ? `高危 ${critCount}` : `Critical ${critCount}`,
                lang === "zh" ? `关注 ${warnCount}` : `Warning ${warnCount}`,
              ],
            };
          }

          const matchedCount = currentFilterInfo.spotlightIds.length;
          const topIdsPreview = currentFilterInfo.spotlightIds
            .slice(0, 3)
            .map((id) => `#${id}`)
            .join(", ");
          return {
            pillText: lang === "zh" ? currentFilterInfo.titleZh : currentFilterInfo.titleEn,
            pillTone: currentFilterInfo.pillTone,
            summaryText:
              matchedCount > 0
                ? lang === "zh"
                  ? `已聚光高亮 ${matchedCount} 个目标节点 (${topIdsPreview}${matchedCount > 3 ? " …" : ""})，其余节点已暗化`
                  : `Spotlighted ${matchedCount} target nodes (${topIdsPreview}${matchedCount > 3 ? " …" : ""}); non-matching dimmed`
                : lang === "zh"
                  ? `当前项目在此过滤条件下无匹配节点 (0 项)`
                  : `0 nodes match this spotlight filter in active project`,
            metrics: [
              lang === "zh" ? `匹配 ${matchedCount}` : `Matched ${matchedCount}`,
              lang === "zh" ? `高危 ${critCount}` : `Critical ${critCount}`,
            ],
          };
        },
        renderPanel: (container, snap, lang) => {
          const assessmentsMap = evalRisks(snap, lang);
          const hubMin = getCurrentThresholds().hubMinDownstream ?? 2;
          const staleCount = computeFilterMatches("stale", assessmentsMap, hubMin).spotlightIds.length;
          const falsifiedCount = computeFilterMatches("falsified", assessmentsMap, hubMin).spotlightIds.length;
          const unverifiedCount = computeFilterMatches("unverified", assessmentsMap, hubMin).spotlightIds.length;
          const hubsCount = computeFilterMatches("hubs", assessmentsMap, hubMin).spotlightIds.length;
          const allRiskCount = Array.from(assessmentsMap.values()).filter(
            (a) => a.level !== "healthy",
          ).length;

          const filters: Array<{
            id: RiskFilterMode;
            zh: string;
            en: string;
            count: number;
          }> = [
            { id: "all", zh: "全部节点", en: "All Nodes", count: allRiskCount },
            { id: "stale", zh: "Stale 牵连链", en: "Stale Cascade", count: staleCount },
            { id: "falsified", zh: "已证伪冲击域", en: "Falsified Blast", count: falsifiedCount },
            { id: "unverified", zh: "缺 @source 决策", en: "Unverified", count: unverifiedCount },
            { id: "hubs", zh: "高扇出枢纽", en: "Bottleneck Hubs", count: hubsCount },
          ];

          const activeFilterInfo = computeFilterMatches(activeRiskFilter, assessmentsMap, hubMin);
          const wellItems = activeFilterInfo.matchedAssessments.slice(0, 12);

          const wellHtml =
            wellItems.length > 0
              ? wellItems
                  .map((item) => {
                    const dotTone =
                      item.level === "critical"
                        ? "critical"
                        : item.level === "warning"
                          ? "warning"
                          : "healthy";
                    const tagText =
                      activeRiskFilter === "hubs"
                        ? `HUB · ${item.downstreamIds.length}E`
                        : activeRiskFilter === "unverified"
                          ? `NO @SRC · ${item.riskScore}`
                          : `RISK ${item.riskScore}`;
                    const reasonText =
                      item.reasons[0] ??
                      (lang === "zh"
                        ? `下游波及 ${item.downstreamIds.length} 项`
                        : `Blast radius ${item.downstreamIds.length}`);
                    return `
                      <div class="ks-risk-dock-node-card" data-risk-dock-node="${escapePluginHtml(item.cleanId)}" data-level="${dotTone}">
                        <div class="ks-risk-dock-node-top">
                          <span class="ks-risk-dock-node-id">
                            <span class="ks-plugin-status-dot" data-slot="badge-dot" data-level="${dotTone}"></span>
                            #${escapePluginHtml(item.cleanId)}
                          </span>
                          <span class="ks-risk-dock-node-badge" data-level="${dotTone}">${escapePluginHtml(tagText)}</span>
                        </div>
                        <div class="ks-risk-dock-node-desc">${escapePluginHtml(item.node.content)}</div>
                        <div class="ks-risk-dock-node-reason">${escapePluginHtml(reasonText)}</div>
                      </div>
                    `;
                  })
                  .join("")
              : `
                <div class="ks-risk-dock-empty">
                  <span class="ks-plugin-status-dot" data-slot="badge-dot" data-level="healthy"></span>
                  <span>${
                    lang === "zh"
                      ? `当前项目无「${activeFilterInfo.titleZh}」匹配节点 (0 项) — 点击左侧「全部节点」恢复全景显示`
                      : `No nodes match "${activeFilterInfo.titleEn}" in this project — click "All Nodes" to restore view`
                  }</span>
                </div>
              `;

          container.innerHTML = `
            <div class="ks-plugin-dock-bar">
              <div class="ks-plugin-dock-filter-group">
                ${filters
                  .map(
                    (f) => `
                  <button type="button" class="ks-btn ks-risk-filter-btn ${activeRiskFilter === f.id ? "active" : ""}" data-risk-dock-filter="${f.id}" data-tone="${f.id}">
                    <span class="ks-plugin-status-dot" data-slot="badge-dot" data-tone="${f.id}"></span>
                    <span>${lang === "zh" ? f.zh : f.en}</span>
                    <span class="ks-risk-filter-count">${f.count}</span>
                  </button>
                `,
                  )
                  .join("")}
              </div>
              <div class="ks-risk-dock-well" role="region" aria-label="Spotlight Matched Nodes">
                <div class="ks-risk-dock-track">
                  ${wellHtml}
                </div>
              </div>
              <div class="ks-plugin-dock-actions">
                <button type="button" class="ks-btn" id="risk-dock-open-drawer-btn">
                  <span class="ks-icon">${Icons.fileText}</span>
                  <span>${lang === "zh" ? "打开审计报告" : "Audit Report"}</span>
                </button>
              </div>
            </div>
          `;

          container
            .querySelectorAll<HTMLButtonElement>("[data-risk-dock-filter]")
            .forEach((btn) => {
              btn.addEventListener("click", (e) => {
                e.stopPropagation();
                const mode = btn.dataset.riskDockFilter as RiskFilterMode;
                applyRiskFilterSpotlight(mode, true);
              });
            });

          container
            .querySelectorAll<HTMLElement>("[data-risk-dock-node]")
            .forEach((cardEl) => {
              const nodeId = cardEl.dataset.riskDockNode;
              if (!nodeId) return;
              cardEl.addEventListener("mouseenter", () => {
                const item = assessmentsMap.get(nodeId);
                if (item) {
                  ctx.canvas.pulseNodes(
                    [item.cleanId, ...item.downstreamIds],
                    activeFilterInfo.accentHex,
                  );
                }
              });
              cardEl.addEventListener("click", (e) => {
                e.stopPropagation();
                expandedAuditNodeId = nodeId;
                ctx.canvas.focusNode(nodeId, { select: true, pinDetailCard: true });
                ctx.ui.activateRightDrawerTab("risk-radar", "temporary");
                ctx.ui.refreshPanels();
              });
            });

          container
            .querySelector<HTMLButtonElement>("#risk-dock-open-drawer-btn")
            ?.addEventListener("click", (e) => {
              e.stopPropagation();
              ctx.ui.activateRightDrawerTab("risk-radar", "temporary");
            });
        },
      });

      // 3. Right Drawer Tab (`risk-radar` — Inline Accordion Expansion)
      const renderRiskDrawerBody = (
        container: HTMLElement,
        snap: WorkbenchSnapshot,
        lang: "zh" | "en",
      ) => {
        const assessments = evalRisks(snap, lang);
        const allSorted = Array.from(assessments.values()).sort(
          (a, b) => b.riskScore - a.riskScore,
        );
        const critCount = allSorted.filter((a) => a.level === "critical").length;
        const warnCount = allSorted.filter((a) => a.level === "warning").length;

        // If no item is explicitly expanded yet, default-expand the currently selected canvas node or #1 top risk node
        const selectedIds = ctx.canvas.getSelectedNodeIds();
        const selectedCleanId = selectedIds[0]?.replace(/^#/, "") ?? null;
        if (expandedAuditNodeId === null) {
          if (selectedCleanId && assessments.has(selectedCleanId)) {
            expandedAuditNodeId = selectedCleanId;
          } else if (allSorted.length > 0) {
            expandedAuditNodeId = allSorted[0].cleanId;
          }
        } else if (expandedAuditNodeId && !assessments.has(expandedAuditNodeId)) {
          expandedAuditNodeId = allSorted[0]?.cleanId ?? null;
        }

        const filteredList = allSorted.filter((item) => {
          if (auditKpiFilter === "critical") return item.level === "critical";
          if (auditKpiFilter === "warning") return item.level === "warning";
          return true;
        });

        container.innerHTML = `
          <div class="ks-plugin-drawer-wrap">
            <div class="ks-plugin-kpi-row">
              <button type="button" class="ks-plugin-kpi-box ${auditKpiFilter === "critical" ? "active" : ""}" data-audit-kpi-filter="critical">
                <span class="ks-plugin-kpi-label">${lang === "zh" ? "高危节点 (Critical)" : "Critical Nodes"}</span>
                <span class="ks-plugin-kpi-val" data-tone="danger">${critCount}</span>
              </button>
              <button type="button" class="ks-plugin-kpi-box ${auditKpiFilter === "warning" ? "active" : ""}" data-audit-kpi-filter="warning">
                <span class="ks-plugin-kpi-label">${lang === "zh" ? "脆弱/待补强 (Warning)" : "Warnings"}</span>
                <span class="ks-plugin-kpi-val" data-tone="warning">${warnCount}</span>
              </button>
              <button type="button" class="ks-plugin-kpi-box ${auditKpiFilter === "all" ? "active" : ""}" data-audit-kpi-filter="all">
                <span class="ks-plugin-kpi-label">${lang === "zh" ? "总扫描节点 (全部)" : "Total Scanned"}</span>
                <span class="ks-plugin-kpi-val">${allSorted.length}</span>
              </button>
            </div>

            <div class="ks-plugin-section-head-row">
              <span class="ks-plugin-section-title">${
                lang === "zh"
                  ? "全图高风险因果链路排行 · 点击条目就地展开详情"
                  : "Causal Risk Ranking · Click item to expand details inline"
              }</span>
              <span class="ks-plugin-section-count">${filteredList.length}</span>
            </div>

            <div class="ks-plugin-ranking-list">
              ${
                filteredList.length > 0
                  ? filteredList
                      .map((item) => {
                        const isExpanded = expandedAuditNodeId === item.cleanId;
                        const statusLabel =
                          item.node.status === "falsified"
                            ? "FALSIFIED"
                            : item.node.status === "stale"
                              ? "STALE"
                              : `L${item.node.layer}`;
                        const reasonsHtml =
                          item.reasons.length > 0
                            ? item.reasons
                                .map(
                                  (r) =>
                                    `<div class="ks-plugin-reason-row"><span class="ks-plugin-status-dot" data-slot="badge-dot" data-level="${item.level}"></span><span>${escapePluginHtml(r)}</span></div>`,
                                )
                                .join("")
                            : `<div class="ks-plugin-reason-row"><span class="ks-plugin-status-dot" data-slot="badge-dot" data-level="healthy"></span><span>${
                                lang === "zh"
                                  ? "该节点结构健康，证据链完整。"
                                  : "Node is structurally healthy."
                              }</span></div>`;

                        const downstreamPillsHtml =
                          item.downstreamIds.length > 0
                            ? `<div class="ks-plugin-downstream-row">
                                <span class="ks-plugin-downstream-label">${
                                  lang === "zh" ? "波及下游:" : "Downstream:"
                                }</span>
                                ${item.downstreamIds
                                  .slice(0, 8)
                                  .map(
                                    (dId) =>
                                      `<button type="button" class="ks-plugin-downstream-chip" data-audit-downstream-jump="${escapePluginHtml(dId)}">#${escapePluginHtml(dId)}</button>`,
                                  )
                                  .join("")}
                              </div>`
                            : "";

                        const inlineDetailHtml = isExpanded
                          ? `
                            <div class="ks-plugin-rank-detail ks-plugin-audit-card" data-slot="card" data-expanded-audit-for="${escapePluginHtml(item.cleanId)}">
                              <div class="ks-plugin-audit-reasons">
                                ${reasonsHtml}
                              </div>
                              <div class="ks-plugin-audit-metrics">
                                <span class="ks-plugin-metric-pill">${
                                  lang === "zh" ? "上游依赖" : "Upstream"
                                }: ${item.upstreamIds.length}</span>
                                <span class="ks-plugin-metric-pill">${
                                  lang === "zh" ? "下游波及半径" : "Blast Radius"
                                }: ${item.downstreamIds.length}</span>
                                <span class="ks-plugin-metric-pill" data-cite-ok="${item.hasSourceCitation ? "true" : "false"}">${
                                  lang === "zh" ? "证据引用" : "Citations"
                                }: ${
                                  item.hasSourceCitation
                                    ? lang === "zh"
                                      ? "已关联 @source"
                                      : "OK"
                                    : lang === "zh"
                                      ? "缺失 @source"
                                      : "Missing"
                                }</span>
                                <span class="ks-plugin-metric-pill">${escapePluginHtml(item.node.case_id)} · L${item.node.line_number}</span>
                              </div>
                              ${downstreamPillsHtml}
                              <div class="ks-plugin-audit-cta-row">
                                <button type="button" class="ks-btn" data-audit-spotlight-node="${escapePluginHtml(item.cleanId)}">
                                  <span class="ks-icon">${Icons.target}</span>
                                  <span>${lang === "zh" ? "聚光下游影响链" : "Spotlight Blast Radius"}</span>
                                </button>
                                <button type="button" class="ks-btn" data-audit-jump-doc="${escapePluginHtml(item.cleanId)}">
                                  <span class="ks-icon">${Icons.fileText}</span>
                                  <span>${lang === "zh" ? "跳转原文行" : "Jump to Markdown"}</span>
                                </button>
                                <button type="button" class="ks-btn" data-audit-ask-ai="${escapePluginHtml(item.cleanId)}">
                                  <span class="ks-icon">${Icons.sparkles}</span>
                                  <span>${lang === "zh" ? "AI 修复建议" : "Ask AI Copilot"}</span>
                                </button>
                              </div>
                            </div>
                          `
                          : "";

                        return `
                          <div class="ks-plugin-rank-item ${isExpanded ? "expanded" : ""}" data-rank-node="${escapePluginHtml(item.cleanId)}" data-level="${item.level}" aria-expanded="${isExpanded ? "true" : "false"}">
                            <div class="ks-plugin-rank-top">
                              <span class="ks-plugin-rank-id">
                                <span class="ks-plugin-rank-chevron"><svg class="ks-svg-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg></span>
                                <span class="ks-plugin-status-dot" data-slot="badge-dot" data-level="${item.level}"></span>
                                <span>#${escapePluginHtml(item.cleanId)}</span>
                                <span class="ks-plugin-rank-layer-tag" data-status="${escapePluginHtml(item.node.status)}">${escapePluginHtml(statusLabel)}</span>
                              </span>
                              <span class="ks-plugin-rank-badge" data-level="${item.level}">RISK ${item.riskScore} · ${item.downstreamIds.length}E</span>
                            </div>
                            <div class="ks-plugin-rank-desc">${escapePluginHtml(item.node.content)}</div>
                            ${
                              !isExpanded && item.reasons[0]
                                ? `<div class="ks-plugin-rank-reason">${escapePluginHtml(item.reasons[0])}</div>`
                                : ""
                            }
                            ${inlineDetailHtml}
                          </div>
                        `;
                      })
                      .join("")
                  : `<div class="ks-plugin-audit-empty">${
                      lang === "zh"
                        ? "当前筛选条件下暂无风险节点，点击「总扫描节点」查看全部。"
                        : "No nodes match the current filter. Click 'Total Scanned' to view all."
                    }</div>`
              }
            </div>
          </div>
        `;

        container
          .querySelectorAll<HTMLButtonElement>("[data-audit-kpi-filter]")
          .forEach((kpiBtn) => {
            kpiBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              const nextFilter = kpiBtn.dataset.auditKpiFilter as typeof auditKpiFilter;
              auditKpiFilter =
                auditKpiFilter === nextFilter && nextFilter !== "all" ? "all" : nextFilter;
              renderRiskDrawerBody(container, snap, lang);
            });
          });

        container
          .querySelectorAll<HTMLButtonElement>("[data-audit-spotlight-node]")
          .forEach((btn) => {
            btn.addEventListener("click", (e) => {
              e.stopPropagation();
              const targetId = btn.dataset.auditSpotlightNode;
              const targetAssessment = targetId ? assessments.get(targetId) : null;
              if (!targetAssessment) return;
              const ids = [targetAssessment.cleanId, ...targetAssessment.downstreamIds];
              radarSpotlightActive = true;
              ctx.canvas.setSpotlight(ids);
              ctx.canvas.pulseNodes(ids, "#F59E0B");
              ctx.ui.showToast(
                lang === "zh"
                  ? `已聚光 #${targetAssessment.cleanId} 及其 ${targetAssessment.downstreamIds.length} 个下游受波及节点`
                  : `Spotlighted #${targetAssessment.cleanId} and ${targetAssessment.downstreamIds.length} downstream nodes`,
                "RADAR",
              );
            });
          });

        container
          .querySelectorAll<HTMLButtonElement>("[data-audit-jump-doc]")
          .forEach((btn) => {
            btn.addEventListener("click", (e) => {
              e.stopPropagation();
              const targetId = btn.dataset.auditJumpDoc;
              if (!targetId) return;
              ctx.ui.activateRightDrawerTab("doc", "temporary");
              ctx.editor.scrollToNode(targetId);
            });
          });

        container
          .querySelectorAll<HTMLButtonElement>("[data-audit-ask-ai]")
          .forEach((btn) => {
            btn.addEventListener("click", (e) => {
              e.stopPropagation();
              const targetId = btn.dataset.auditAskAi;
              if (!targetId) return;
              ctx.agent.openCopilotWithPrompt(`/risk #${targetId}`);
            });
          });

        container
          .querySelectorAll<HTMLButtonElement>("[data-audit-downstream-jump]")
          .forEach((btn) => {
            btn.addEventListener("click", (e) => {
              e.stopPropagation();
              const downId = btn.dataset.auditDownstreamJump;
              if (!downId) return;
              expandedAuditNodeId = downId;
              auditKpiFilter = "all";
              ctx.canvas.focusNode(downId, { select: true, pinDetailCard: true });
              renderRiskDrawerBody(container, snap, lang);
            });
          });

        container.querySelectorAll<HTMLElement>("[data-rank-node]").forEach((row) => {
          row.addEventListener("click", (e) => {
            const targetEl = e.target as HTMLElement | null;
            if (
              targetEl?.closest(".ks-plugin-audit-cta-row") ||
              targetEl?.closest("[data-audit-downstream-jump]")
            ) {
              return;
            }
            const nodeId = row.dataset.rankNode;
            if (!nodeId) return;
            if (expandedAuditNodeId === nodeId) {
              expandedAuditNodeId = "";
              renderRiskDrawerBody(container, snap, lang);
            } else {
              expandedAuditNodeId = nodeId;
              renderRiskDrawerBody(container, snap, lang);
              ctx.canvas.focusNode(nodeId, { select: true, pinDetailCard: true });
            }
          });
        });
      };

      ctx.registerRightDrawerTab({
        id: "risk-radar",
        title: { zh: "风险审计", en: "Risk Audit" },
        icon: "alertTriangle",
        order: 30,
        renderHeaderActions: (container, _snap, lang) => {
          container.innerHTML = `
            <button type="button" class="ks-btn" id="risk-drawer-clear-spotlight-btn">
              <span>${lang === "zh" ? "清除聚光" : "Clear Spotlight"}</span>
            </button>
          `;
          container
            .querySelector("#risk-drawer-clear-spotlight-btn")
            ?.addEventListener("click", () => {
              radarSpotlightActive = false;
              activeRiskFilter = "all";
              ctx.canvas.setSpotlight(null);
              ctx.ui.refreshPanels();
            });
        },
        renderView: (container, snap, lang) => {
          renderRiskDrawerBody(container, snap, lang);
        },
      });

      // Re-render right drawer risk view whenever canvas node selection changes
      ctx.canvas.onNodeSelect((sel) => {
        const focusedId = sel.focusedNode?.node_id ?? sel.selectedNodeIds[0];
        if (focusedId) {
          expandedAuditNodeId = focusedId.replace(/^#/, "");
        }
        const viewEl = document.querySelector<HTMLElement>(
          '.drawer-view[data-drawer-view="risk-radar"]',
        );
        if (viewEl) {
          renderRiskDrawerBody(viewEl, ctx.getSnapshot(), ctx.getLang());
        }
      });

      // 4. Canvas Node Decorator (`ext.risk-radar.decorator`)
      ctx.registerCanvasDecorator({
        id: "ext.risk-radar.decorator",
        evaluate: (node, snap, lang) => {
          const cleanId = node.node_id.replace(/^#/, "");
          const assessments = evalRisks(snap, lang);
          const item = assessments.get(cleanId);
          if (!item) return null;
          const hubMin = getCurrentThresholds().hubMinDownstream ?? 2;

          // Filter-specific spotlight badges when a Bottom Dock Risk Spotlight filter is active
          if (activeRiskFilter === "stale") {
            if (item.node.status === "stale") {
              return {
                badgeText: `STALE · ${item.riskScore}`,
                colorHex: "#F59E0B",
                ringPulse: true,
                tooltip: item.reasons[0],
              };
            }
            return null;
          }
          if (activeRiskFilter === "falsified") {
            if (item.node.status === "falsified") {
              return {
                badgeText: `FALSIFIED · ${item.riskScore}`,
                colorHex: "#F43F5E",
                ringPulse: true,
                tooltip: item.reasons[0],
              };
            }
            if (item.node.status === "stale" || item.level === "critical") {
              return {
                badgeText: `IMPACT · ${item.riskScore}`,
                colorHex: "#F59E0B",
                ringPulse: true,
                tooltip: item.reasons[0],
              };
            }
            return null;
          }
          if (activeRiskFilter === "unverified") {
            if (!item.hasSourceCitation && item.riskScore >= 38) {
              return {
                badgeText: `NO @SRC · ${item.riskScore}`,
                colorHex: "#38BDF8",
                ringPulse: true,
                tooltip: item.reasons[0],
              };
            }
            return null;
          }
          if (activeRiskFilter === "hubs") {
            if (item.downstreamIds.length >= hubMin) {
              return {
                badgeText: `HUB · ${item.downstreamIds.length}E`,
                colorHex: "#A855F7",
                ringPulse: true,
                tooltip: item.reasons[0],
              };
            }
            return null;
          }

          if (item.level === "healthy") return null;
          if (item.level === "critical") {
            return {
              badgeText: `RISK ${item.riskScore}`,
              colorHex: "#F43F5E",
              ringPulse: true,
              tooltip: item.reasons[0],
            };
          }
          if (item.downstreamIds.length >= hubMin) {
            return {
              badgeText: `HUB · ${item.downstreamIds.length}E`,
              colorHex: "#F59E0B",
              ringPulse: false,
              tooltip: item.reasons[0],
            };
          }
          return null;
        },
      });

      // 5. Expanded Node Card Action Chip (`ext.risk-radar.card-chip`)
      ctx.registerCardActionChip({
        id: "ext.risk-radar.card-chip",
        evaluate: (node, snap, lang) => {
          const cleanId = node.node_id.replace(/^#/, "");
          const assessments = evalRisks(snap, lang);
          const item = assessments.get(cleanId);
          if (!item) return null;
          return {
            key: `risk-chip::${cleanId}`,
            tag: `RISK ${item.riskScore}`,
            label:
              item.reasons[0] ??
              (lang === "zh"
                ? `下游影响半径 ${item.downstreamIds.length} 项`
                : `Blast radius: ${item.downstreamIds.length} nodes`),
            ctaText: lang === "zh" ? "风险审计 ↗" : "Audit ↗",
            accentHex:
              item.level === "critical"
                ? "#F43F5E"
                : item.level === "warning"
                  ? "#F59E0B"
                  : "#38BDF8",
            onClick: () => {
              expandedAuditNodeId = cleanId;
              ctx.canvas.setSpotlight([cleanId, ...item.downstreamIds]);
              radarSpotlightActive = true;
              ctx.ui.activateRightDrawerTab("risk-radar", "temporary");
            },
          };
        },
      });

      // 6. Canvas Top Toolbar Quick Spotlight Button (`ext.risk-radar.toolbar`)
      ctx.registerCanvasToolbarItem({
        id: "ext.risk-radar.toolbar",
        label: { zh: "风险聚光", en: "Risk Radar" },
        icon: "alertTriangle",
        active: () => isRadarSpotlightCurrentlyActive(),
        onClick: () => {
          if (isRadarSpotlightCurrentlyActive()) {
            radarSpotlightActive = false;
            activeRiskFilter = "all";
            ctx.canvas.setSpotlight(null);
            ctx.ui.refreshPanels();
            ctx.ui.showToast(
              ctx.getLang() === "zh" ? "已关闭风险雷达聚光" : "Risk Radar spotlight cleared",
              "RADAR",
            );
          } else {
            const snap = ctx.getSnapshot();
            const assessments = evalRisks(snap, ctx.getLang());
            const highRiskIds = Array.from(assessments.values())
              .filter((a) => a.level !== "healthy")
              .map((a) => a.cleanId);
            radarSpotlightActive = true;
            ctx.canvas.setSpotlight(highRiskIds);
            ctx.canvas.pulseNodes(highRiskIds, "#F43F5E");
            ctx.ui.refreshPanels();
            ctx.ui.showToast(
              ctx.getLang() === "zh"
                ? `已聚光高亮 ${highRiskIds.length} 个风险与脆弱枢纽节点`
                : `Spotlighted ${highRiskIds.length} risk & hub nodes`,
              "RADAR",
            );
          }
        },
      });

      // 7. Project Overview KPI Card (`ext.risk-radar.kpi`)
      ctx.registerOverviewKpi({
        id: "ext.risk-radar.kpi",
        label: { zh: "图谱健康度", en: "Causal Health" },
        evaluate: (snap, lang) => {
          const assessments = Array.from(evalRisks(snap, lang).values());
          const crit = assessments.filter((a) => a.level === "critical").length;
          const healthPct =
            assessments.length > 0
              ? Math.max(0, Math.round(100 - (crit / assessments.length) * 100))
              : 100;
          return {
            value: `${healthPct}%`,
            subtext:
              crit > 0
                ? lang === "zh"
                  ? `${crit} 项高危待复核`
                  : `${crit} critical`
                : lang === "zh"
                  ? "因果链稳健"
                  : "Healthy",
            tone: crit > 0 ? "warning" : "active",
            onClick: () => {
              ctx.ui.activateRightDrawerTab("risk-radar", "temporary");
            },
          };
        },
      });

      // 8. Editor Inline Token Rule (`@risk(high|medium|low)`)
      ctx.registerEditorTokenRule({
        id: "ext.risk-radar.token",
        regex: /@risk\((high|medium|low|critical)\)/gi,
        kind: "status_stale",
        colorHex: "#F59E0B",
        formatLabel: (m) => `RISK · ${m[1].toUpperCase()}`,
      });

      // 9. Document Header Action (`ext.risk-radar.doc-action`)
      ctx.registerDocHeaderAction({
        id: "ext.risk-radar.doc-action",
        label: { zh: "审计当前卷宗", en: "Audit Doc" },
        icon: "alertTriangle",
        onClick: () => {
          ctx.ui.activateRightDrawerTab("risk-radar", "temporary");
        },
      });

      // 10. Sidebar Header Action (`ext.risk-radar.sidebar-action`)
      ctx.registerSidebarHeaderAction({
        id: "ext.risk-radar.sidebar-action",
        targetTabId: "docs",
        label: { zh: "风险扫描", en: "Risk Scan" },
        icon: "alertTriangle",
        onClick: () => {
          ctx.ui.activateSidebarTab("risk-radar");
        },
      });

      // 11. AI Copilot `/risk` Slash Command, `audit_causal_risk` Tool & Global Command
      const runRiskAuditReport = (args: string, snap: WorkbenchSnapshot): string => {
        const lang = ctx.getLang();
        const assessments = evalRisks(snap, lang);
        const targetId = args.trim().replace(/^#/, "");
        if (targetId && assessments.has(targetId)) {
          const a = assessments.get(targetId)!;
          ctx.canvas.focusNode(targetId, { select: true, pinDetailCard: true });
          ctx.canvas.setSpotlight([targetId, ...a.downstreamIds]);
          return lang === "zh"
            ? `### 节点 #${targetId} 因果风险审计报告\n- **风险评分**: ${a.riskScore}/100 (${a.level.toUpperCase()})\n- **诊断原因**: ${a.reasons.join("；") || "无异常"}\n- **下游波及半径**: ${a.downstreamIds.length > 0 ? a.downstreamIds.map((id) => `#${id}`).join(", ") : "无下游依赖"}`
            : `### Node #${targetId} Causal Risk Audit\n- **Risk Score**: ${a.riskScore}/100 (${a.level.toUpperCase()})\n- **Diagnostics**: ${a.reasons.join("; ") || "Healthy"}\n- **Downstream Blast Radius**: ${a.downstreamIds.length}`;
        }
        const topRisks = Array.from(assessments.values())
          .filter((a) => a.level !== "healthy")
          .sort((a, b) => b.riskScore - a.riskScore)
          .slice(0, 5);
        if (topRisks.length === 0) {
          return lang === "zh"
            ? "当前项目所有因果节点状态健康，未检测到高危或 Stale 受牵连链路。"
            : "All causal nodes in the active project are healthy.";
        }
        return (
          (lang === "zh"
            ? "### 全图高风险因果节点扫描结果\n"
            : "### Project Causal Risk Scan\n") +
          topRisks
            .map(
              (a) =>
                `- **#${a.cleanId}** (\`RISK ${a.riskScore}\`): ${a.reasons.join(" / ")} (波及下游 ${a.downstreamIds.length} 项)`,
            )
            .join("\n")
        );
      };

      ctx.registerSlashCommand({
        command: "/risk",
        description: {
          zh: "扫描当前项目因果脆弱度、受牵连 (Stale) 链路与缺证据决策",
          en: "Audit causal fragility, stale cascades, and unverified decisions",
        },
        execute: (args, snap) => runRiskAuditReport(args, snap),
      });

      ctx.registerAgentTool({
        name: "audit_causal_risk",
        description: {
          zh: "扫描并返回当前活跃项目或指定节点的因果脆弱度、受牵连 (Stale) 节点与下游冲击域。",
          en: "Audits causal fragility, stale cascades, and downstream blast radius for the active project or a specific node.",
        },
        execute: (params, snap) => {
          const nodeId = typeof params.node_id === "string" ? params.node_id : "";
          return runRiskAuditReport(nodeId, snap);
        },
      });

      ctx.registerCommand({
        id: "ext.risk-radar.toggle-spotlight",
        title: { zh: "切换因果风险雷达聚光灯", en: "Toggle Causal Risk Radar Spotlight" },
        shortcut: "Alt+Shift+R",
        run: () => {
          if (isRadarSpotlightCurrentlyActive()) {
            applyRiskFilterSpotlight("all");
          } else {
            applyRiskFilterSpotlight("falsified");
          }
        },
      });
    },

    deactivate() {
      radarSpotlightActive = false;
      showOnlyHighRiskInSidebar = false;
      activeRiskFilter = "all";
      expandedAuditNodeId = null;
      auditKpiFilter = "all";
    },
  });
}
