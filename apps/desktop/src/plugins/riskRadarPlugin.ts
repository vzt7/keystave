import { Icons } from "../icons.ts";
import {
  type KeystonePluginDefinition,
  type SidebarListItemSpec,
  computeSnapshotCacheSignature,
  defineKeystonePlugin,
  escapePluginHtml,
} from "../pluginSystem.ts";
import type { NodeSpatialLayout, WorkbenchSnapshot } from "../types.ts";

export interface NodeRiskAssessment {
  node: NodeSpatialLayout;
  cleanId: string;
  riskScore: number; // 0..100
  level: "critical" | "warning" | "healthy";
  reasons: string[];
  downstreamIds: string[];
  upstreamIds: string[];
  hasSourceCitation: boolean;
}

export interface RiskEvaluationThresholds {
  warningThreshold?: number;
  criticalThreshold?: number;
  hubMinDownstream?: number;
}

let memoizedRiskSignature = "";
let memoizedRiskLang: "zh" | "en" | null = null;
let memoizedRiskMap: Map<string, NodeRiskAssessment> | null = null;

let memoizedDegreeSignature = "";
let memoizedDegreeMap: Map<string, number> | null = null;

export function clearRiskAssessmentMemoCache(): void {
  memoizedRiskSignature = "";
  memoizedRiskMap = null;
  memoizedDegreeSignature = "";
  memoizedDegreeMap = null;
}

export function evaluateSceneNodeDegrees(snap: WorkbenchSnapshot): Map<string, number> {
  const sig = computeSnapshotCacheSignature(snap);
  if (memoizedDegreeMap && memoizedDegreeSignature === sig) {
    return memoizedDegreeMap;
  }
  const degMap = new Map<string, number>();
  for (const e of snap.scene?.edges ?? []) {
    const u = e.source_id.replace(/^#/, "");
    const v = e.target_id.replace(/^#/, "");
    degMap.set(u, (degMap.get(u) ?? 0) + 1);
    degMap.set(v, (degMap.get(v) ?? 0) + 1);
  }
  memoizedDegreeSignature = sig;
  memoizedDegreeMap = degMap;
  return degMap;
}

export function evaluateSceneRiskAssessments(
  snap: WorkbenchSnapshot,
  lang: "zh" | "en",
  thresholds?: RiskEvaluationThresholds,
): Map<string, NodeRiskAssessment> {
  const warnThresh = thresholds?.warningThreshold ?? 38;
  const critThresh = thresholds?.criticalThreshold ?? 60;
  const hubMin = thresholds?.hubMinDownstream ?? 2;
  const sig = `${computeSnapshotCacheSignature(snap, lang)}|w:${warnThresh}|c:${critThresh}|h:${hubMin}`;
  if (memoizedRiskMap && memoizedRiskSignature === sig && memoizedRiskLang === lang) {
    return memoizedRiskMap;
  }

  const result = new Map<string, NodeRiskAssessment>();
  const nodes = snap.scene?.nodes ?? [];
  const edges = snap.scene?.edges ?? [];

  const outMap = new Map<string, string[]>();
  const inMap = new Map<string, string[]>();
  for (const e of edges) {
    const u = e.source_id.replace(/^#/, "");
    const v = e.target_id.replace(/^#/, "");
    if (!outMap.has(u)) outMap.set(u, []);
    if (!inMap.has(v)) inMap.set(v, []);
    outMap.get(u)!.push(v);
    inMap.get(v)!.push(u);
  }

  // Compute transitive downstream impact set for each node
  const computeDownstream = (startId: string): string[] => {
    const visited = new Set<string>();
    const queue = [...(outMap.get(startId) ?? [])];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      if (curr === startId || visited.has(curr)) continue;
      visited.add(curr);
      for (const next of outMap.get(curr) ?? []) {
        if (!visited.has(next)) queue.push(next);
      }
    }
    return Array.from(visited);
  };

  for (const n of nodes) {
    const cleanId = n.node_id.replace(/^#/, "");
    const downstreamIds = computeDownstream(cleanId);
    const upstreamIds = inMap.get(cleanId) ?? [];
    const hasSourceCitation =
      (Array.isArray(n.sources) && n.sources.length > 0) ||
      Boolean(n.content && n.content.includes("@source:"));

    let score = 15;
    const reasons: string[] = [];

    if (n.status === "falsified") {
      score += 55;
      reasons.push(
        lang === "zh"
          ? "已证伪节点 (Falsified)，需核查下游依赖"
          : "Falsified node; verify downstream dependencies",
      );
    } else if (n.status === "stale") {
      score += 50;
      reasons.push(
        lang === "zh"
          ? "受上游证伪波及 (Stale 待复核)"
          : "Impacted by upstream falsification (Stale)",
      );
    }

    if (
      (n.node_type === "decision" || n.node_type === "principle" || n.node_type === "hypothesis") &&
      !hasSourceCitation
    ) {
      score += 24;
      reasons.push(
        lang === "zh"
          ? `关键${n.node_type === "decision" ? "决策" : "结论"}缺少 @source 原始证据引用`
          : `Key ${n.node_type} lacks @source citation`,
      );
    }

    if (downstreamIds.length >= hubMin) {
      score += Math.min(28, downstreamIds.length * 8);
      reasons.push(
        lang === "zh"
          ? `高扇出因果枢纽 (牵连下游 ${downstreamIds.length} 个节点)`
          : `High fan-out hub (${downstreamIds.length} downstream nodes)`,
      );
    }

    const clampedScore = Math.max(0, Math.min(100, score));
    const level: NodeRiskAssessment["level"] =
      clampedScore >= critThresh ? "critical" : clampedScore >= warnThresh ? "warning" : "healthy";

    result.set(cleanId, {
      node: n,
      cleanId,
      riskScore: clampedScore,
      level,
      reasons,
      downstreamIds,
      upstreamIds,
      hasSourceCitation,
    });
  }

  memoizedRiskSignature = sig;
  memoizedRiskLang = lang;
  memoizedRiskMap = result;
  return result;
}

export function createRiskRadarExtensionPlugin(): KeystonePluginDefinition {
  let activeRiskFilter: "all" | "stale" | "falsified" | "unverified" | "hubs" = "all";
  let showOnlyHighRiskInSidebar = false;
  let radarSpotlightActive = false;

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
          return false;
        }
        const currentSpot = ctx.canvas.getSpotlight();
        if (!currentSpot || currentSpot.size === 0) {
          radarSpotlightActive = false;
          return false;
        }
        return true;
      };

      const applyRiskFilterSpotlight = (
        mode: "all" | "stale" | "falsified" | "unverified" | "hubs",
      ) => {
        activeRiskFilter = mode;
        const snap = ctx.getSnapshot();
        const lang = ctx.getLang();
        const assessments = evalRisks(snap, lang);
        const hubMin = getCurrentThresholds().hubMinDownstream ?? 2;

        if (mode === "all") {
          radarSpotlightActive = false;
          ctx.canvas.setSpotlight(null);
          return;
        }

        const matchedIds: string[] = [];
        for (const item of assessments.values()) {
          if (mode === "stale" && item.node.status === "stale") {
            matchedIds.push(item.cleanId);
          } else if (mode === "falsified" && item.node.status === "falsified") {
            matchedIds.push(item.cleanId, ...item.downstreamIds);
          } else if (mode === "unverified" && !item.hasSourceCitation && item.riskScore >= 38) {
            matchedIds.push(item.cleanId);
          } else if (mode === "hubs" && item.downstreamIds.length >= hubMin) {
            matchedIds.push(item.cleanId);
          }
        }

        radarSpotlightActive = true;
        ctx.canvas.setSpotlight(matchedIds);
        if (matchedIds.length > 0) {
          ctx.canvas.pulseNodes(matchedIds, "#F59E0B");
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
            label: { zh: "高危", en: "Critical" },
            icon: "zap",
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

            const spec: SidebarListItemSpec = {
              id: item.cleanId,
              title: `#${item.cleanId} · ${item.node.content.slice(0, 28)}`,
              subtitle:
                item.reasons[0] ??
                (lang === "zh" ? "存在潜在因果脆弱性" : "Potential causal fragility"),
              badgeText: `RISK ${item.riskScore}`,
              statusDot:
                item.node.status === "falsified"
                  ? "falsified"
                  : item.node.status === "stale"
                    ? "stale"
                    : "info",
              canvasLink: {
                nodeId: item.cleanId,
                highlightNodesOnHover: [item.cleanId, ...item.downstreamIds],
              },
              onClick: () => {
                ctx.canvas.focusNode(item.cleanId, { select: true, pinDetailCard: true });
                ctx.canvas.setSpotlight([item.cleanId, ...item.downstreamIds]);
                radarSpotlightActive = true;
                ctx.ui.activateRightDrawerTab("risk-radar", "temporary");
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
          const assessments = Array.from(evalRisks(snap, lang).values());
          const critCount = assessments.filter((a) => a.level === "critical").length;
          const warnCount = assessments.filter((a) => a.level === "warning").length;
          return {
            pillText:
              activeRiskFilter === "all"
                ? lang === "zh"
                  ? "全景扫描中"
                  : "Scanning All"
                : lang === "zh"
                  ? `聚光过滤 · ${activeRiskFilter.toUpperCase()}`
                  : `Spotlight · ${activeRiskFilter.toUpperCase()}`,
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
        },
        renderPanel: (container, _snap, lang) => {
          const filters: Array<{
            id: typeof activeRiskFilter;
            zh: string;
            en: string;
          }> = [
            { id: "all", zh: "全部节点 (重置聚光)", en: "All Nodes (Clear)" },
            { id: "stale", zh: "聚光 Stale 受牵连链", en: "Spotlight Stale" },
            { id: "falsified", zh: "聚光已证伪及冲击域", en: "Falsified & Blast Radius" },
            { id: "unverified", zh: "聚光缺 @source 决策", en: "Unverified Decisions" },
            { id: "hubs", zh: "聚光核心高扇出枢纽", en: "Bottleneck Hubs" },
          ];

          container.innerHTML = `
            <div class="ks-plugin-dock-bar">
              <div class="ks-plugin-dock-filter-group">
                ${filters
                  .map(
                    (f) => `
                  <button type="button" class="ks-btn ${activeRiskFilter === f.id ? "active" : ""}" data-risk-dock-filter="${f.id}">
                    <span class="ks-plugin-status-dot" data-slot="badge-dot"></span>
                    <span>${lang === "zh" ? f.zh : f.en}</span>
                  </button>
                `,
                  )
                  .join("")}
              </div>
              <div class="ks-plugin-dock-actions">
                <button type="button" class="ks-btn" id="risk-dock-open-drawer-btn">
                  <span class="ks-icon">${Icons.fileText}</span>
                  <span>${lang === "zh" ? "打开审计报告" : "Open Audit Report"}</span>
                </button>
              </div>
            </div>
          `;

          container
            .querySelectorAll<HTMLButtonElement>("[data-risk-dock-filter]")
            .forEach((btn) => {
              btn.addEventListener("click", (e) => {
                e.stopPropagation();
                const mode = btn.dataset.riskDockFilter as typeof activeRiskFilter;
                applyRiskFilterSpotlight(mode);
                container
                  .querySelectorAll<HTMLButtonElement>("[data-risk-dock-filter]")
                  .forEach((b) =>
                    b.classList.toggle("active", b.dataset.riskDockFilter === activeRiskFilter),
                  );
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

      // 3. Right Drawer Tab (`risk-radar`)
      const renderRiskDrawerBody = (
        container: HTMLElement,
        snap: WorkbenchSnapshot,
        lang: "zh" | "en",
      ) => {
        const assessments = evalRisks(snap, lang);
        const selectedIds = ctx.canvas.getSelectedNodeIds();
        const focusedCleanId = selectedIds[0]?.replace(/^#/, "") ?? null;
        const focusedAssessment = focusedCleanId ? assessments.get(focusedCleanId) : null;

        const allSorted = Array.from(assessments.values()).sort(
          (a, b) => b.riskScore - a.riskScore,
        );
        const critCount = allSorted.filter((a) => a.level === "critical").length;
        const warnCount = allSorted.filter((a) => a.level === "warning").length;

        const focusedHtml = focusedAssessment
          ? `
            <div class="ks-plugin-audit-card" data-slot="card">
              <div class="ks-plugin-audit-head">
                <span class="ks-plugin-audit-node-id">#${escapePluginHtml(focusedAssessment.cleanId)}</span>
                <span class="ks-plugin-audit-score" data-level="${focusedAssessment.level}">
                  <span class="ks-plugin-status-dot" data-slot="badge-dot"></span>
                  RISK ${focusedAssessment.riskScore}/100
                </span>
              </div>
              <div class="ks-plugin-audit-content">${escapePluginHtml(focusedAssessment.node.content)}</div>
              <div class="ks-plugin-audit-reasons">
                ${
                  focusedAssessment.reasons.length > 0
                    ? focusedAssessment.reasons
                        .map(
                          (r) =>
                            `<div class="ks-plugin-reason-row"><span class="ks-plugin-status-dot" data-slot="badge-dot"></span><span>${escapePluginHtml(r)}</span></div>`,
                        )
                        .join("")
                    : `<div class="ks-plugin-reason-row"><span>${lang === "zh" ? "该节点结构健康，证据链完整。" : "Node is structurally healthy."}</span></div>`
                }
              </div>
              <div class="ks-plugin-audit-metrics">
                <span>${lang === "zh" ? "上游依赖" : "Upstream"}: ${focusedAssessment.upstreamIds.length}</span>
                <span>·</span>
                <span>${lang === "zh" ? "下游波及半径" : "Downstream Blast Radius"}: ${focusedAssessment.downstreamIds.length}</span>
                <span>·</span>
                <span>${lang === "zh" ? "证据引用" : "Citations"}: ${focusedAssessment.hasSourceCitation ? "OK" : "Missing"}</span>
              </div>
              <div class="ks-plugin-audit-cta-row">
                <button type="button" class="ks-btn" data-audit-spotlight-node="${escapePluginHtml(focusedAssessment.cleanId)}">
                  <span class="ks-icon">${Icons.target}</span>
                  <span>${lang === "zh" ? "聚光下游影响链" : "Spotlight Blast Radius"}</span>
                </button>
                <button type="button" class="ks-btn" data-audit-jump-doc="${escapePluginHtml(focusedAssessment.cleanId)}">
                  <span class="ks-icon">${Icons.fileText}</span>
                  <span>${lang === "zh" ? "跳转原文行" : "Jump to Markdown"}</span>
                </button>
                <button type="button" class="ks-btn" data-audit-ask-ai="${escapePluginHtml(focusedAssessment.cleanId)}">
                  <span class="ks-icon">${Icons.sparkles}</span>
                  <span>${lang === "zh" ? "AI 修复建议" : "Ask AI Copilot"}</span>
                </button>
              </div>
            </div>
          `
          : `
            <div class="ks-plugin-audit-empty">
              ${lang === "zh" ? "在画布上点击任意节点，即可在此实时检视其因果脆弱度与下游波及半径。" : "Click any node on the canvas to inspect its causal fragility and blast radius in real time."}
            </div>
          `;

        container.innerHTML = `
          <div class="ks-plugin-drawer-wrap">
            <div class="ks-plugin-kpi-row">
              <div class="ks-plugin-kpi-box">
                <span class="ks-plugin-kpi-label">${lang === "zh" ? "高危节点 (Critical)" : "Critical Nodes"}</span>
                <span class="ks-plugin-kpi-val" data-tone="danger">${critCount}</span>
              </div>
              <div class="ks-plugin-kpi-box">
                <span class="ks-plugin-kpi-label">${lang === "zh" ? "脆弱/待补强 (Warning)" : "Warnings"}</span>
                <span class="ks-plugin-kpi-val" data-tone="warning">${warnCount}</span>
              </div>
              <div class="ks-plugin-kpi-box">
                <span class="ks-plugin-kpi-label">${lang === "zh" ? "总扫描节点" : "Total Scanned"}</span>
                <span class="ks-plugin-kpi-val">${allSorted.length}</span>
              </div>
            </div>

            <div class="ks-plugin-section-title">${lang === "zh" ? "当前选中节点深度审计" : "Selected Node Risk Audit"}</div>
            ${focusedHtml}

            <div class="ks-plugin-section-title">${lang === "zh" ? "全图高风险因果链路排行" : "Top Causal Risk Ranking"}</div>
            <div class="ks-plugin-ranking-list">
              ${allSorted
                .slice(0, 12)
                .map(
                  (item) => `
                <div class="ks-plugin-rank-item" data-rank-node="${escapePluginHtml(item.cleanId)}">
                  <div class="ks-plugin-rank-top">
                    <span class="ks-plugin-rank-id">
                      <span class="ks-plugin-status-dot" data-slot="badge-dot" data-level="${item.level}"></span>
                      #${escapePluginHtml(item.cleanId)}
                    </span>
                    <span class="ks-plugin-rank-badge" data-level="${item.level}">RISK ${item.riskScore} · ${item.downstreamIds.length}E</span>
                  </div>
                  <div class="ks-plugin-rank-desc">${escapePluginHtml(item.node.content)}</div>
                  ${item.reasons[0] ? `<div class="ks-plugin-rank-reason">${escapePluginHtml(item.reasons[0])}</div>` : ""}
                </div>
              `,
                )
                .join("")}
            </div>
          </div>
        `;

        container
          .querySelector<HTMLButtonElement>("[data-audit-spotlight-node]")
          ?.addEventListener("click", () => {
            if (!focusedAssessment) return;
            const ids = [focusedAssessment.cleanId, ...focusedAssessment.downstreamIds];
            ctx.canvas.setSpotlight(ids);
            ctx.canvas.pulseNodes(ids, "#F59E0B");
          });

        container
          .querySelector<HTMLButtonElement>("[data-audit-jump-doc]")
          ?.addEventListener("click", () => {
            if (!focusedAssessment) return;
            ctx.ui.activateRightDrawerTab("doc", "temporary");
            ctx.editor.scrollToNode(focusedAssessment.cleanId);
          });

        container
          .querySelector<HTMLButtonElement>("[data-audit-ask-ai]")
          ?.addEventListener("click", () => {
            if (!focusedAssessment) return;
            ctx.agent.openCopilotWithPrompt(`/risk #${focusedAssessment.cleanId}`);
          });

        container.querySelectorAll<HTMLElement>("[data-rank-node]").forEach((row) => {
          row.addEventListener("click", () => {
            const nodeId = row.dataset.rankNode;
            if (!nodeId) return;
            ctx.canvas.focusNode(nodeId, { select: true, pinDetailCard: true });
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
            });
        },
        renderView: (container, snap, lang) => {
          renderRiskDrawerBody(container, snap, lang);
        },
      });

      // Re-render right drawer risk view whenever canvas node selection changes
      ctx.canvas.onNodeSelect(() => {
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
          if (!item || item.level === "healthy") return null;
          if (item.level === "critical") {
            return {
              badgeText: `RISK ${item.riskScore}`,
              colorHex: "#F43F5E",
              ringPulse: true,
              tooltip: item.reasons[0],
            };
          }
          const hubMin = getCurrentThresholds().hubMinDownstream ?? 2;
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
    },
  });
}
