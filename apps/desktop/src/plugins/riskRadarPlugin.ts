import {
  attachSlidingTabIndicator,
  type SlidingTabIndicatorHandle,
} from "#lib/slidingIndicator";
import { Icons } from "../icons.ts";
import type { NodeSpatialLayout, WorkbenchSnapshot } from "../types.ts";
import {
  type CanvasNodeDecoratorResult,
  type Disposable,
  type KeystavePluginDefinition,
  computeSnapshotStructuralHash,
  defineKeystavePlugin,
  escapePluginHtml,
} from "./pluginContracts.ts";
import {
  evaluateSceneNodeDegrees,
  getOrBuildVaultGraphIndex,
} from "./vaultGraphIndex.ts";

export { evaluateSceneNodeDegrees };

export interface NodeRiskAssessment {
  node: NodeSpatialLayout;
  cleanId: string;
  riskScore: number; // 0..100
  level: "critical" | "warning" | "healthy";
  reasons: string[];
  downstreamIds: string[];
  upstreamIds: string[];
  hasSourceCitation: boolean;
  isHub?: boolean;
}

export interface RiskEvaluationThresholds {
  warningThreshold?: number;
  criticalThreshold?: number;
  hubMinDownstream?: number;
}

export const RISK_RADAR_SERVICE_ID = "ext.risk-radar.service";

export interface RiskRadarService {
  getRiskAssessment(nodeId: string): NodeRiskAssessment | null;
  evaluateAll(): Map<string, NodeRiskAssessment>;
}

let memoizedRiskSignature = "";
const riskMaps = new Map<"zh" | "en", Map<string, NodeRiskAssessment>>();

export function clearRiskAssessmentMemoCache(): void {
  memoizedRiskSignature = "";
  riskMaps.clear();
}

export function evaluateSceneRiskAssessments(
  snap: WorkbenchSnapshot,
  lang: "zh" | "en",
  thresholds?: RiskEvaluationThresholds,
): Map<string, NodeRiskAssessment> {
  const warnThresh = thresholds?.warningThreshold ?? 38;
  const critThresh = thresholds?.criticalThreshold ?? 60;
  const hubMin = thresholds?.hubMinDownstream ?? 2;
  // Opening another document advances the file revision even if topology is unchanged.
  const sig = JSON.stringify([
    snap.active_project_id, snap.active_project_root, snap.active_branch_id,
    snap.show_what_if_overlay, snap.scrubber_timestamp,
    snap.revisions?.scene ?? computeSnapshotStructuralHash(snap), warnThresh, critThresh, hubMin,
  ]);
  if (memoizedRiskSignature !== sig) {
    riskMaps.clear();
    memoizedRiskSignature = sig;
  }
  const cached = riskMaps.get(lang);
  if (cached) return cached;

  // The fan-out contribution saturates at 28. Resolve the full closure only
  // when a caller requests an exact count, the reasons or the list of IDs.
  const scoreLimit = Math.max(hubMin, Math.ceil(28 / 8));
  const graphIndex = getOrBuildVaultGraphIndex(snap);
  const result = new Map<string, NodeRiskAssessment>();

  for (const n of graphIndex.nodeById.values()) {
    const cleanId = n.node_id.replace(/^#/, "");
    const downstream = graphIndex.getDownstreamIds(cleanId, scoreLimit);
    const upstreamIds = graphIndex.upstreamIdsByNode.get(cleanId) ?? [];
    const hasSourceCitation =
      (Array.isArray(n.sources) && n.sources.length > 0) ||
      Boolean(n.content && n.content.includes("@source:"));

    let score = 15;
    const reasons: string[] = [];

    if (n.status === "falsified") {
      score += 55;
      reasons.push(
        lang === "zh"
          ? "已证伪节点，需核查下游依赖"
          : "Falsified node; verify downstream dependencies",
      );
    } else if (n.status === "stale") {
      score += 50;
      reasons.push(
        lang === "zh"
          ? "受上游证伪波及（待复核）"
          : "Impacted by upstream falsification (Stale)",
      );
    }

    if (
      (n.class === "decision" || n.class === "principle" || n.class === "claim") &&
      !hasSourceCitation
    ) {
      score += 24;
      reasons.push(
        lang === "zh"
          ? `关键${n.class === "decision" ? "决策" : "结论"}缺少 @source 原始证据引用`
          : `Key ${n.kind || n.class} lacks @source citation`,
      );
    }

    const isHub = downstream.length >= hubMin;
    if (isHub) score += Math.min(28, downstream.length * 8);
    let hubReasonAdded = false;
    const clampedScore = Math.max(0, Math.min(100, score));
    const level: NodeRiskAssessment["level"] =
      clampedScore >= critThresh ? "critical" : clampedScore >= warnThresh ? "warning" : "healthy";

    result.set(cleanId, {
      node: n,
      cleanId,
      riskScore: clampedScore,
      level,
      isHub,
      get reasons() {
        if (isHub && !hubReasonAdded) {
          const count = this.downstreamIds.length;
          reasons.push(lang === "zh"
            ? `高扇出因果枢纽 (牵连下游 ${count} 个节点)`
            : `High fan-out hub (${count} downstream nodes)`);
          hubReasonAdded = true;
        }
        return reasons;
      },
      get downstreamIds() {
        return downstream.length < scoreLimit ? downstream : graphIndex.getDownstreamIds(cleanId);
      },
      upstreamIds,
      hasSourceCitation,
    });
  }

  riskMaps.set(lang, result);
  return result;
}

/** Matches a node risk assessment against the right-drawer Risk Audit search query. */
export function matchesRiskAuditQuery(item: NodeRiskAssessment, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (`#${item.cleanId}`.toLowerCase().includes(q)) return true;
  if ((item.node.content ?? "").toLowerCase().includes(q)) return true;
  if ((item.node.case_id ?? "").toLowerCase().includes(q)) return true;
  if ((item.node.status ?? "").toLowerCase().includes(q)) return true;
  if (item.level.toLowerCase().includes(q)) return true;
  if (`risk ${item.riskScore}`.includes(q)) return true;
  return item.reasons.some((r) => r.toLowerCase().includes(q));
}

/** Builds a context-aware natural-language prompt for the Ask Agent CTA (never starts with `/`). */
export function buildRiskAuditAgentPrompt(
  assessment: NodeRiskAssessment,
  lang: "zh" | "en",
): string {
  const id = assessment.cleanId;
  const rawSnippet = (assessment.node.content ?? "").replace(/\s+/g, " ").trim();
  const snippet = rawSnippet.length > 32 ? `${rawSnippet.slice(0, 32)}…` : rawSnippet;
  const snippetNote = snippet
    ? lang === "zh"
      ? `（${snippet}）`
      : ` (${snippet})`
    : "";

  const down = assessment.downstreamIds;
  const downstreamPreview = down
    .slice(0, 4)
    .map((d) => `#${d}`)
    .join(lang === "zh" ? "、" : ", ");
  const downstreamNote =
    down.length > 0
      ? lang === "zh"
        ? `（波及下游 ${downstreamPreview}${down.length > 4 ? ` 等 ${down.length} 个节点` : ""}）`
        : ` (affecting ${downstreamPreview}${down.length > 4 ? ` +${down.length - 4} more` : ""})`
      : "";

  const cls = assessment.node.class;
  const needsSourceCheck =
    !assessment.hasSourceCitation &&
    (cls === "decision" || cls === "principle" || cls === "claim");
  const missingCiteNote = needsSourceCheck
    ? lang === "zh"
      ? "（同时缺少 @source 引证）"
      : " (also missing @source citation)"
    : "";

  if (assessment.node.status === "falsified") {
    return lang === "zh"
      ? `请排查已证伪节点 #${id}${snippetNote}的下游影响${downstreamNote}${missingCiteNote}：逐一评估受波及节点哪些需要证伪、哪些可以修订或另建 what-if 推演分支。`
      : `Review the falsified node #${id}${snippetNote} and its downstream impact${downstreamNote}${missingCiteNote}: assess which affected nodes should be invalidated, revised, or explored in a what-if branch.`;
  }

  if (assessment.node.status === "stale") {
    return lang === "zh"
      ? `请结合上游变更与原文依据，复核待复核节点 #${id}${snippetNote}${downstreamNote}${missingCiteNote}：判断它是否依然成立，给出复核、修订或证伪建议。`
      : `Review the stale node #${id}${snippetNote} against upstream changes and source evidence${downstreamNote}${missingCiteNote}: determine whether it still holds and suggest revalidating, revising, or invalidating it.`;
  }

  if (needsSourceCheck) {
    return lang === "zh"
      ? `节点 #${id}${snippetNote}缺少 @source 原始依据${downstreamNote}，请检索项目中的 sources/ 文档帮我定位可引证出处，或指出仍需补充哪些证据。`
      : `Node #${id}${snippetNote} lacks an @source citation${downstreamNote}. Search sources/ for supporting passages to cite, or highlight what evidence is still missing.`;
  }

  if (assessment.level !== "healthy") {
    return lang === "zh"
      ? `节点 #${id}${snippetNote}是高扇出关键枢纽${downstreamNote}，请分析其前提假设是否稳固，并评估一旦失效可能引发的连锁风险。`
      : `Node #${id}${snippetNote} is a high fan-out hub${downstreamNote}. Stress-test its underlying assumptions and assess the cascading risk if it fails.`;
  }

  return lang === "zh"
    ? `请结合上下游因果链与原文依据，分析并评估节点 #${id}${snippetNote}的论证是否完整、是否存在潜在盲点。`
    : `Analyze node #${id}${snippetNote} with its causal links and source evidence for completeness and potential blind spots.`;
}

/** The fixed node status colors (`docs/standards/schemas-and-modes.md` §1 rule 4). */
const RISK_STATUS_HEX = { stale: "#F59E0B", falsified: "#F43F5E" } as const;
/** Marks that are not a node status (hubs, unverified nodes): the HUD's secondary zinc. */
const RISK_NEUTRAL_HEX = "#A1A1AA";
/** A critical node that is still active: a bright neutral, never a status hue. */
const RISK_CRITICAL_NEUTRAL_HEX = "#E4E4E7";

/** The node's own status color, else the bright neutral. */
function riskStatusTone(item: NodeRiskAssessment): string {
  if (item.node.status === "falsified") return RISK_STATUS_HEX.falsified;
  if (item.node.status === "stale") return RISK_STATUS_HEX.stale;
  return RISK_CRITICAL_NEUTRAL_HEX;
}

/** A badge with a solid ring: on the canvas, dashes mean negative relations and what-if branches. */
function riskRing(badgeText: string, colorHex: string, item: NodeRiskAssessment): CanvasNodeDecoratorResult {
  return { badgeText, colorHex, ringPulse: true, ring: { dashed: false }, tooltip: item.reasons[0] };
}

/**
 * The canvas mark for a node while no risk filter is active (`docs/standards/frontend-and-canvas.md` §4):
 * critical risk takes the node's own status color, so the radar never paints an active node in the
 * stale amber or the falsified rose; hubs get a neutral badge without a ring.
 */
export function resolveRiskRadarNodeDecoration(
  item: NodeRiskAssessment,
  hubMinDownstream: number,
): CanvasNodeDecoratorResult | null {
  if (item.level === "healthy") return null;
  if (item.level === "critical") {
    return riskRing(`RISK ${item.riskScore}`, riskStatusTone(item), item);
  }
  if (item.downstreamIds.length >= hubMinDownstream) {
    return {
      badgeText: `HUB ${item.downstreamIds.length}E`,
      colorHex: RISK_NEUTRAL_HEX,
      ringPulse: false,
      tooltip: item.reasons[0],
    };
  }
  return null;
}

export function createRiskRadarExtensionPlugin(): KeystavePluginDefinition {
  type RiskFilterMode = "all" | "stale" | "falsified" | "unverified" | "hubs";
  let activeRiskFilter: RiskFilterMode = "all";
  let radarSpotlightActive = false;
  let expandedAuditNodeId: string | null = null;
  let auditKpiFilter: "all" | "critical" | "warning" = "all";
  let auditSearchQuery = "";
  let mountedRightDrawerContainer: HTMLElement | null = null;
  let riskFilterIndicator: SlidingTabIndicatorHandle | null = null;
  let riskFilterGroupElement: HTMLElement | null = null;

  return defineKeystavePlugin({
    manifest: {
      id: "ext.risk-radar",
      name: { zh: "因果风险雷达", en: "Causal Risk Radar" },
      version: "1.3.0",
      description: {
        zh: "自动扫描待复核、已证伪、缺乏依据的节点与脆弱枢纽，联动右侧审计抽屉、底栏与画布标记。",
        en: "Scans stale cascades, falsified roots, ungrounded decisions, and bottleneck hubs across the audit drawer, dock, and canvas.",
      },
      author: "Keystave Official",
      trustTier: "official",
      slots: [
        "bottomDock.tab",
        "rightDrawer.tab",
        "editor.headerAction",
        "canvas.decorator",
        "canvas.cardChip",
        "editor.tokenRule",
        "agent.slashCommand",
        "agent.tool",
        "command",
        "lint.rule",
        "vault.exporter",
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
      radarSpotlightActive = false;
      expandedAuditNodeId = null;
      auditKpiFilter = "all";
      auditSearchQuery = "";
      riskFilterIndicator?.disconnect();
      riskFilterIndicator = null;
      riskFilterGroupElement = null;

      const getCurrentThresholds = (): RiskEvaluationThresholds => ({
        criticalThreshold: ctx.settings.get<number>("criticalThreshold", 60),
        hubMinDownstream: ctx.settings.get<number>("hubMinDownstream", 2),
      });

      const evalRisks = (snap: WorkbenchSnapshot, lang: "zh" | "en") =>
        evaluateSceneRiskAssessments(snap, lang, getCurrentThresholds());

      ctx.settings.onChange(() => {
        clearRiskAssessmentMemoCache();
      });

      ctx.registerService<RiskRadarService>(RISK_RADAR_SERVICE_ID, {
        getRiskAssessment: (nodeId: string) =>
          evalRisks(ctx.getSnapshot(), ctx.getLang()).get(nodeId.replace(/^#/, "")) ?? null,
        evaluateAll: () => evalRisks(ctx.getSnapshot(), ctx.getLang()),
      });

      let dockFilterHold: Disposable | null = null;
      const releaseDockFilterHold = () => {
        if (dockFilterHold) {
          dockFilterHold.dispose();
          dockFilterHold = null;
        }
      };

      const isRadarSpotlightCurrentlyActive = (): boolean => {
        if (!radarSpotlightActive) return false;
        if (ctx.canvas.isSpotlightOwner && !ctx.canvas.isSpotlightOwner()) {
          radarSpotlightActive = false;
          activeRiskFilter = "all";
          releaseDockFilterHold();
          return false;
        }
        const currentSpot = ctx.canvas.getSpotlight();
        if (!currentSpot) {
          radarSpotlightActive = false;
          activeRiskFilter = "all";
          releaseDockFilterHold();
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
          const spotSet = new Set<string>();
          for (const item of matched) {
            spotSet.add(item.cleanId);
            for (const uId of item.upstreamIds) {
              const upItem = assessments.get(uId);
              if (
                upItem &&
                (upItem.node.status === "falsified" || upItem.node.status === "stale")
              ) {
                spotSet.add(uId);
              }
            }
          }
          return {
            matchedAssessments: matched,
            spotlightIds: Array.from(spotSet),
            accentHex: "#F59E0B",
            pillTone: "warning",
            titleZh: "聚光：待复核链路",
            titleEn: "Spotlight: Stale Cascade",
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
            titleZh: "聚光：已证伪及冲击域",
            titleEn: "Spotlight: Falsified & Blast",
          };
        }
        if (mode === "unverified") {
          const matched = allItems.filter((a) => !a.hasSourceCitation && a.riskScore >= 38);
          return {
            matchedAssessments: matched,
            spotlightIds: matched.map((a) => a.cleanId),
            accentHex: "#38BDF8",
            pillTone: "info",
            titleZh: "聚光：缺 @source 决策",
            titleEn: "Spotlight: Unverified Decisions",
          };
        }
        // mode === "hubs"
        const matched = allItems.filter((a) => a.downstreamIds.length >= hubMin);
        const hubSpotSet = new Set<string>();
        for (const h of matched) {
          hubSpotSet.add(h.cleanId);
          for (const d of h.downstreamIds) hubSpotSet.add(d);
        }
        return {
          matchedAssessments: matched,
          spotlightIds: Array.from(hubSpotSet),
          accentHex: "#A855F7",
          pillTone: "warning",
          titleZh: "聚光：核心高扇出枢纽",
          titleEn: "Spotlight: Bottleneck Hubs",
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
          releaseDockFilterHold();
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

        if (resolved.spotlightIds.length === 0) {
          radarSpotlightActive = false;
          releaseDockFilterHold();
          ctx.canvas.setSpotlight(null);
          ctx.ui.refreshPanels();
          if (announceToast) {
            ctx.ui.showToast(
              lang === "zh"
                ? `${resolved.titleZh}：当前项目无匹配节点 (0 项)`
                : `${resolved.titleEn}: 0 nodes matched in active project`,
              "RADAR",
            );
          }
          return;
        }

        radarSpotlightActive = true;
        ctx.canvas.setSpotlight(resolved.spotlightIds);
        ctx.canvas.pulseNodes(resolved.spotlightIds, resolved.accentHex);
        ctx.ui.refreshPanels();
        if (announceToast) {
          const count = resolved.matchedAssessments.length;
          ctx.ui.showToast(
            lang === "zh"
              ? `${resolved.titleZh}：匹配 ${count} 个核心风险节点`
              : `${resolved.titleEn}: ${count} risk nodes matched`,
            "RADAR",
          );
        }
      };

      const syncRiskFilterIndicator = (group: HTMLElement): void => {
        if (riskFilterGroupElement !== group) {
          riskFilterIndicator?.disconnect();
          riskFilterIndicator = null;
          riskFilterGroupElement = group;
        }
        if (!riskFilterIndicator) {
          riskFilterIndicator = attachSlidingTabIndicator(group, {
            activeSelector: ".ks-risk-filter-btn.active",
            axis: "both",
            scrollActiveIntoView: true,
            onSync: (activeEl, slider) => {
              slider.dataset.tone = activeEl?.dataset.tone ?? "all";
            },
          });
          return;
        }
        riskFilterIndicator.sync({ instant: false, scrollIntoView: false });
      };

      // 1. Bottom Dock Tab (`risk-radar`)
      ctx.registerBottomDockTab({
        id: "risk-radar",
        title: { zh: "风险聚光灯", en: "Risk Spotlight" },
        icon: "spotlight",
        order: 30,
        badgeCount: (snap) => {
          const assessments = evalRisks(snap, ctx.getLang());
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
              pillText: lang === "zh" ? "全景监控" : "All Risks",
              pillTone: critCount > 0 ? "danger" : warnCount > 0 ? "warning" : "active",
              summaryText: "",
              metrics: [
                lang === "zh" ? `高危 ${critCount} 项` : `Critical ${critCount}`,
                lang === "zh" ? `关注 ${warnCount} 项` : `Warning ${warnCount}`,
                lang === "zh" ? `共 ${assessments.length} 项` : `Total ${assessments.length}`,
              ],
            };
          }

          const matchedCount = currentFilterInfo.spotlightIds.length;
          return {
            pillText: lang === "zh" ? currentFilterInfo.titleZh : currentFilterInfo.titleEn,
            pillTone: currentFilterInfo.pillTone,
            summaryText: "",
            metrics: [
              lang === "zh" ? `匹配 ${matchedCount} 项` : `Matched ${matchedCount}`,
              lang === "zh" ? `高危 ${critCount} 项` : `Critical ${critCount}`,
              lang === "zh" ? `关注 ${warnCount} 项` : `Warning ${warnCount}`,
            ],
          };
        },
        renderPanel: (container, snap, lang) => {
          const assessmentsMap = evalRisks(snap, lang);
          const hubMin = getCurrentThresholds().hubMinDownstream ?? 2;
          const items = Array.from(assessmentsMap.values());
          const staleCount = items.filter(a => a.node.status === "stale").length;
          const falsifiedCount = computeFilterMatches("falsified", assessmentsMap, hubMin).matchedAssessments.length;
          const unverifiedCount = items.filter(a => !a.hasSourceCitation && a.riskScore >= 38).length;
          const hubsCount = items.filter(a => a.isHub).length;
          const allRiskCount = items.filter(
            (a) => a.level !== "healthy",
          ).length;

          const filters: Array<{
            id: RiskFilterMode;
            icon: string;
            zh: string;
            en: string;
            count: number;
          }> = [
            { id: "all", icon: Icons.radar, zh: "全部节点", en: "All Nodes", count: allRiskCount },
            { id: "stale", icon: Icons.chainBroken, zh: "待复核链路", en: "Stale Cascade", count: staleCount },
            { id: "falsified", icon: Icons.octagonAlert, zh: "已证伪冲击域", en: "Falsified Blast", count: falsifiedCount },
            { id: "unverified", icon: Icons.fileWarning, zh: "缺 @source 决策", en: "Unverified", count: unverifiedCount },
            { id: "hubs", icon: Icons.networkHub, zh: "高扇出枢纽", en: "Bottleneck Hubs", count: hubsCount },
          ];

          const existingGroup = container.querySelector<HTMLElement>(".ks-plugin-dock-filter-group");
          if (existingGroup) {
            for (const f of filters) {
              const btn = existingGroup.querySelector<HTMLButtonElement>(
                `[data-risk-dock-filter="${f.id}"]`,
              );
              if (!btn) continue;
              const isActive = activeRiskFilter === f.id;
              btn.classList.toggle("active", isActive);
              btn.setAttribute("aria-selected", isActive ? "true" : "false");
              const labelEl = btn.querySelector<HTMLElement>(".ks-risk-filter-label");
              if (labelEl) labelEl.textContent = lang === "zh" ? f.zh : f.en;
              const countEl = btn.querySelector<HTMLElement>(".ks-risk-filter-count");
              if (countEl) countEl.textContent = String(f.count);
            }
            // Reposition in the same call stack as the active-state batch. Waiting for the
            // MutationObserver would leave the old slider behind for one paint and flash.
            syncRiskFilterIndicator(existingGroup);
            const drawerBtnLabel = container.querySelector<HTMLElement>(
              "#risk-dock-open-drawer-btn .ks-risk-open-drawer-label",
            );
            if (drawerBtnLabel) {
              drawerBtnLabel.textContent = lang === "zh" ? "打开审计报告" : "Audit Report";
            }
            return;
          }

          container.innerHTML = `
            <div class="ks-plugin-dock-bar">
              <div class="ks-plugin-dock-filter-group" role="tablist" aria-label="${lang === "zh" ? "风险过滤" : "Risk Filters"}">
                <span class="ks-tab-slider ks-risk-filter-slider" data-slot="tab-slider" aria-hidden="true"></span>
                ${filters
                  .map(
                    (f) => `
                  <button type="button" role="tab" aria-selected="${activeRiskFilter === f.id ? "true" : "false"}" class="ks-btn ks-risk-filter-btn ${activeRiskFilter === f.id ? "active" : ""}" data-risk-dock-filter="${f.id}" data-tone="${f.id}">
                    <span class="ks-icon">${f.icon}</span>
                    <span class="ks-risk-filter-label">${lang === "zh" ? f.zh : f.en}</span>
                    <span class="ks-risk-filter-count">${f.count}</span>
                  </button>
                `,
                  )
                  .join("")}
              </div>
              <div class="ks-plugin-dock-actions">
                <button type="button" class="ks-btn" id="risk-dock-open-drawer-btn">
                  <span class="ks-icon">${Icons.shieldAlert}</span>
                  <span class="ks-risk-open-drawer-label">${lang === "zh" ? "打开审计报告" : "Audit Report"}</span>
                </button>
              </div>
            </div>
          `;

          const filterGroupEl = container.querySelector<HTMLElement>(".ks-plugin-dock-filter-group");
          if (filterGroupEl) {
            syncRiskFilterIndicator(filterGroupEl);
          }

          container
            .querySelectorAll<HTMLButtonElement>("[data-risk-dock-filter]")
            .forEach((btn) => {
              btn.addEventListener("click", (e) => {
                e.stopPropagation();
                const mode = btn.dataset.riskDockFilter as RiskFilterMode;
                applyRiskFilterSpotlight(mode, true);
                if (radarSpotlightActive) {
                  dockFilterHold ??= ctx.ui.holdBottomDockOpen();
                } else {
                  releaseDockFilterHold();
                }
              });
            });

          container
            .querySelector<HTMLButtonElement>("#risk-dock-open-drawer-btn")
            ?.addEventListener("click", (e) => {
              e.stopPropagation();
              ctx.ui.activateRightDrawerTab("risk-radar", "temporary");
            });
        },
        onClose: () => {
          releaseDockFilterHold();
        },
      });

      // 2. Right Drawer Tab (`risk-radar` — Consolidated Audit Panel with Search, Hover Highlight & Inline Accordion)
      // The host releases hidden rows. Remember only the last list position, independent of the open file.
      let auditProject = "";
      let renderedListScope = "";
      let detachedScrollTop = 0;
      const listScope = (snap: WorkbenchSnapshot) =>
        JSON.stringify([auditProject, snap.active_branch_id, auditKpiFilter, auditSearchQuery]);

      const syncExpandedAuditItemInPlace = (
        container: HTMLElement,
        targetExpandedId: string | null,
      ) => {
        if (!container.querySelectorAll) return;
        container.querySelectorAll<HTMLElement>("[data-rank-node]").forEach((row) => {
          const isExp = Boolean(targetExpandedId) && row.dataset.rankNode === targetExpandedId;
          const value = isExp ? "true" : "false";
          if (row.getAttribute?.("aria-expanded") !== value) {
            row.classList.toggle("expanded", isExp);
            row.setAttribute("aria-expanded", value);
          }
        });
      };

      const filterAssessments = (allSorted: NodeRiskAssessment[]) =>
        allSorted.filter((item) => {
          if (auditKpiFilter === "critical" && item.level !== "critical") return false;
          if (auditKpiFilter === "warning" && item.level !== "warning") return false;
          return matchesRiskAuditQuery(item, auditSearchQuery);
        });

      const buildRenderDataKey = (allSorted: NodeRiskAssessment[], lang: "zh" | "en") => {
        const th = getCurrentThresholds();
        return `${allSorted.map((a) => `${a.cleanId}:${a.riskScore}:${a.node.status}`).join(",")}|${lang}|${th.hubMinDownstream}|${th.criticalThreshold}`;
      };

      const renderRankingListHtml = (
        filteredList: NodeRiskAssessment[],
        assessments: Map<string, NodeRiskAssessment>,
        lang: "zh" | "en",
      ): string => {
        if (filteredList.length === 0) {
          const trimmedQuery = auditSearchQuery.trim();
          const emptyMsg = trimmedQuery
            ? lang === "zh"
              ? `没有匹配「${escapePluginHtml(trimmedQuery)}」的风险节点，点击清除搜索查看全部。`
              : `No risk nodes match "${escapePluginHtml(trimmedQuery)}". Clear the search to view all.`
            : auditKpiFilter !== "all"
              ? lang === "zh"
                ? "当前筛选条件下暂无风险节点，点击「全部节点」查看全部。"
                : "No nodes match the current filter. Click 'All Nodes' to view all."
              : lang === "zh"
                ? "当前分支暂无可扫描的因果节点。"
                : "No causal nodes available to scan on this branch.";
          return `<div class="ks-plugin-audit-empty">${emptyMsg}</div>`;
        }

        return filteredList
          .map((item) => {
            const isExpanded = expandedAuditNodeId === item.cleanId;
            const statusLabel =
              item.node.status === "falsified"
                ? "FALSIFIED"
                : item.node.status === "stale"
                  ? "STALE"
                  : (item.node.class ?? "evidence").toUpperCase();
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
                      .map((dId) => {
                        const downItem = assessments.get(dId);
                        const downStatus = downItem?.node.status ?? "active";
                        const downContent = (downItem?.node.content ?? "")
                          .replace(/\s+/g, " ")
                          .trim();
                        const fallbackTip = downContent ? `#${dId} — ${downContent}` : `#${dId}`;
                        const dotTone =
                          downStatus === "falsified"
                            ? "falsified"
                            : downStatus === "stale"
                              ? "stale"
                              : "all";
                        return `<button type="button" class="ks-plugin-downstream-chip" data-audit-downstream-jump="${escapePluginHtml(dId)}" data-ref-node="${escapePluginHtml(dId)}" data-status="${escapePluginHtml(downStatus)}" data-ks-tooltip="${escapePluginHtml(fallbackTip)}" data-ks-tooltip-mode="always"><span class="ks-plugin-status-dot" data-slot="badge-dot" data-tone="${dotTone}"></span><span>#${escapePluginHtml(dId)}</span></button>`;
                      })
                      .join("")}
                  </div>`
                : "";

            const inlineDetailHtml = `
              <div class="ks-plugin-rank-detail-collapse" data-expanded-audit-for="${escapePluginHtml(item.cleanId)}">
                <div class="ks-plugin-rank-detail-inner">
                  <div class="ks-plugin-rank-detail ks-plugin-audit-card" data-slot="card">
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
                      <span class="ks-plugin-metric-pill">${escapePluginHtml(item.node.case_id)}:L${item.node.line_number}</span>
                    </div>
                    ${downstreamPillsHtml}
                    <div class="ks-plugin-audit-cta-row">
                      <button type="button" class="ks-btn" data-audit-spotlight-node="${escapePluginHtml(item.cleanId)}">
                        <span class="ks-icon">${Icons.spotlight}</span>
                        <span>${lang === "zh" ? "聚光下游影响链" : "Spotlight Blast Radius"}</span>
                      </button>
                      <button type="button" class="ks-btn" data-audit-jump-doc="${escapePluginHtml(item.cleanId)}">
                        <span class="ks-icon">${Icons.fileText}</span>
                        <span>${lang === "zh" ? "跳转原文行" : "Jump to Markdown"}</span>
                      </button>
                      <button type="button" class="ks-btn" data-audit-ask-ai="${escapePluginHtml(item.cleanId)}">
                        <span class="ks-icon">${Icons.sparkles}</span>
                        <span>${lang === "zh" ? "问助理" : "Ask Agent"}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            `;

            return `
              <div class="ks-plugin-rank-item ${isExpanded ? "expanded" : ""}" data-rank-node="${escapePluginHtml(item.cleanId)}" data-level="${item.level}" aria-expanded="${isExpanded ? "true" : "false"}">
                <div class="ks-plugin-rank-top">
                  <span class="ks-plugin-rank-id">
                    <span class="ks-plugin-rank-chevron"><svg class="ks-svg-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg></span>
                    <span class="ks-plugin-status-dot" data-slot="badge-dot" data-level="${item.level}"></span>
                    <span>#${escapePluginHtml(item.cleanId)}</span>
                    <span class="ks-plugin-rank-layer-tag" data-status="${escapePluginHtml(item.node.status)}">${escapePluginHtml(statusLabel)}</span>
                  </span>
                  <span class="ks-plugin-rank-badge" data-level="${item.level}">RISK ${item.riskScore} / ${item.downstreamIds.length}E</span>
                </div>
                <div class="ks-plugin-rank-desc">${escapePluginHtml(item.node.content)}</div>
                ${
                  item.reasons[0]
                    ? `<div class="ks-plugin-rank-reason">${escapePluginHtml(item.reasons[0])}</div>`
                    : ""
                }
                ${inlineDetailHtml}
              </div>
            `;
          })
          .join("");
      };

      const wireRankingListHandlers = (
        root: HTMLElement,
        assessments: Map<string, NodeRiskAssessment>,
        container: HTMLElement,
        snap: WorkbenchSnapshot,
        lang: "zh" | "en",
      ) => {
        root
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

        root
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

        root
          .querySelectorAll<HTMLButtonElement>("[data-audit-ask-ai]")
          .forEach((btn) => {
            btn.addEventListener("click", (e) => {
              e.stopPropagation();
              const targetId = btn.dataset.auditAskAi;
              if (!targetId) return;
              const targetAssessment = assessments.get(targetId);
              ctx.canvas.selectNodes([targetId]);
              const prompt = targetAssessment
                ? buildRiskAuditAgentPrompt(targetAssessment, lang)
                : lang === "zh"
                  ? `请结合因果链与原文依据分析节点 #${targetId}。`
                  : `Analyze node #${targetId} with its causal links and source evidence.`;
              ctx.agent.openAgentWithPrompt(prompt);
            });
          });

        root
          .querySelectorAll<HTMLButtonElement>("[data-audit-downstream-jump]")
          .forEach((btn) => {
            btn.addEventListener("mouseenter", () => {
              const downId = btn.dataset.auditDownstreamJump;
              if (!downId) return;
              const targetItem = assessments.get(downId);
              const pulseColor =
                targetItem?.node.status === "falsified"
                  ? "#F43F5E"
                  : targetItem?.node.status === "stale"
                    ? "#F59E0B"
                    : "#10B981";
              ctx.canvas.pulseNodes([downId], pulseColor);
            });

            btn.addEventListener("click", (e) => {
              e.stopPropagation();
              const downId = btn.dataset.auditDownstreamJump;
              if (!downId) return;
              expandedAuditNodeId = downId;
              const targetItem = assessments.get(downId);
              const hiddenByKpi =
                auditKpiFilter !== "all" && targetItem?.level !== auditKpiFilter;
              const hiddenBySearch =
                Boolean(auditSearchQuery.trim()) &&
                (!targetItem || !matchesRiskAuditQuery(targetItem, auditSearchQuery));
              if (hiddenByKpi || hiddenBySearch) {
                auditKpiFilter = "all";
                auditSearchQuery = "";
                renderRiskDrawerBody(container, snap, lang, true);
              } else {
                syncExpandedAuditItemInPlace(container, expandedAuditNodeId);
              }
              ctx.canvas.focusNode(downId, { select: true, pinDetailCard: true });
            });
          });

        root.querySelectorAll<HTMLElement>("[data-rank-node]").forEach((row) => {
          row.addEventListener("mouseenter", () => {
            const nodeId = row.dataset.rankNode;
            const targetAssessment = nodeId ? assessments.get(nodeId) : null;
            if (!targetAssessment) return;
            const pulseColor =
              targetAssessment.level === "critical"
                ? "#F43F5E"
                : targetAssessment.node.status === "stale"
                  ? "#F59E0B"
                  : targetAssessment.level === "warning"
                    ? "#38BDF8"
                    : "#10B981";
            ctx.canvas.pulseNodes(
              [targetAssessment.cleanId, ...targetAssessment.downstreamIds],
              pulseColor,
            );
          });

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
              syncExpandedAuditItemInPlace(container, expandedAuditNodeId);
            } else {
              expandedAuditNodeId = nodeId;
              syncExpandedAuditItemInPlace(container, expandedAuditNodeId);
              ctx.canvas.focusNode(nodeId, { select: true, pinDetailCard: true });
            }
          });
        });
      };

      const renderRiskDrawerBody = (
        container: HTMLElement,
        snap: WorkbenchSnapshot,
        lang: "zh" | "en",
        forceRebuild = false,
      ) => {
        const currentProject = JSON.stringify([snap.active_project_id, snap.active_project_root]);
        if (currentProject !== auditProject) {
          auditProject = currentProject;
          auditSearchQuery = "";
          auditKpiFilter = "all";
        }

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

        const renderDataKey = buildRenderDataKey(allSorted, lang);
        const nextScope = listScope(snap);
        const sameList = renderedListScope === nextScope;
        const existingWrap = container.querySelector?.(".ks-plugin-drawer-wrap") as
          | HTMLElement
          | null
          | undefined;
        if (
          !forceRebuild &&
          sameList &&
          existingWrap &&
          container.dataset &&
          container.dataset.renderedRiskKey === renderDataKey
        ) {
          syncExpandedAuditItemInPlace(container, expandedAuditNodeId);
          return;
        }

        const prevScrollTop = sameList ? existingWrap?.scrollTop ?? detachedScrollTop : 0;
        renderedListScope = nextScope;
        if (container.dataset) {
          container.dataset.renderedRiskKey = renderDataKey;
        }

        const filteredList = filterAssessments(allSorted);

        container.innerHTML = `
          <div class="ks-plugin-drawer-wrap">
            <div class="ks-plugin-kpi-row">
              <button type="button" class="ks-plugin-kpi-box ${auditKpiFilter === "critical" ? "active" : ""}" data-audit-kpi-filter="critical">
                <span class="ks-plugin-kpi-label" data-ks-tooltip="${lang === "zh" ? "高危节点" : "Critical"}" data-ks-tooltip-mode="overflow"><span class="ks-icon" data-tone="danger">${Icons.octagonAlert}</span><span>${lang === "zh" ? "高危节点" : "Critical"}</span></span>
                <span class="ks-plugin-kpi-val" data-tone="danger">${critCount}</span>
              </button>
              <button type="button" class="ks-plugin-kpi-box ${auditKpiFilter === "warning" ? "active" : ""}" data-audit-kpi-filter="warning">
                <span class="ks-plugin-kpi-label" data-ks-tooltip="${lang === "zh" ? "待补强" : "Warnings"}" data-ks-tooltip-mode="overflow"><span class="ks-icon" data-tone="warning">${Icons.alertTriangle}</span><span>${lang === "zh" ? "待补强" : "Warnings"}</span></span>
                <span class="ks-plugin-kpi-val" data-tone="warning">${warnCount}</span>
              </button>
              <button type="button" class="ks-plugin-kpi-box ${auditKpiFilter === "all" ? "active" : ""}" data-audit-kpi-filter="all">
                <span class="ks-plugin-kpi-label" data-ks-tooltip="${lang === "zh" ? "全部节点" : "All Nodes"}" data-ks-tooltip-mode="overflow"><span class="ks-icon">${Icons.gauge}</span><span>${lang === "zh" ? "全部节点" : "All Nodes"}</span></span>
                <span class="ks-plugin-kpi-val">${allSorted.length}</span>
              </button>
            </div>

            <div class="ks-plugin-drawer-search-wrap">
              <span class="ks-icon">${Icons.search}</span>
              <input type="search" class="ks-plugin-drawer-search" data-audit-search value="${escapePluginHtml(auditSearchQuery)}" placeholder="${lang === "zh" ? "搜索风险节点、#id 或原因..." : "Filter risk nodes, #id, or reason..."}" autocomplete="off" spellcheck="false" />
              <button type="button" class="ks-plugin-drawer-search-clear" data-audit-search-clear aria-label="${lang === "zh" ? "清除搜索" : "Clear filter"}" ${auditSearchQuery ? "" : "hidden"}>${Icons.close}</button>
            </div>

            <div class="ks-plugin-section-head-row">
              <span class="ks-plugin-section-title">${
                lang === "zh" ? "风险排行" : "Risk Ranking"
              }</span>
              <span class="ks-plugin-section-count" data-audit-section-count>${filteredList.length}</span>
            </div>

            <div class="ks-plugin-ranking-list" data-audit-ranking-list>
              ${renderRankingListHtml(filteredList, assessments, lang)}
            </div>
          </div>
        `;

        const newWrap = container.querySelector?.(".ks-plugin-drawer-wrap") as
          | HTMLElement
          | null
          | undefined;
        if (newWrap && prevScrollTop > 0) {
          newWrap.scrollTop = prevScrollTop;
        }

        const updateRankingListInPlace = () => {
          const listEl = container.querySelector?.("[data-audit-ranking-list]") as
            | HTMLElement
            | null
            | undefined;
          if (!listEl) {
            renderRiskDrawerBody(container, snap, lang, true);
            return;
          }
          const latestAssessments = evalRisks(snap, lang);
          const latestSorted = Array.from(latestAssessments.values()).sort(
            (a, b) => b.riskScore - a.riskScore,
          );
          const nextFiltered = filterAssessments(latestSorted);
          renderedListScope = listScope(snap);
          if (container.dataset) {
            container.dataset.renderedRiskKey = buildRenderDataKey(latestSorted, lang);
          }
          const countEl = container.querySelector?.("[data-audit-section-count]") as
            | HTMLElement
            | null
            | undefined;
          if (countEl) {
            countEl.textContent = String(nextFiltered.length);
          }
          const clearBtnEl = container.querySelector?.("[data-audit-search-clear]") as
            | HTMLButtonElement
            | null
            | undefined;
          if (clearBtnEl) {
            clearBtnEl.hidden = !auditSearchQuery;
          }
          container.querySelectorAll?.<HTMLButtonElement>("[data-audit-kpi-filter]").forEach((btn) => {
            btn.classList?.toggle("active", btn.dataset.auditKpiFilter === auditKpiFilter);
          });
          listEl.innerHTML = renderRankingListHtml(nextFiltered, latestAssessments, lang);
          wireRankingListHandlers(listEl, latestAssessments, container, snap, lang);
        };

        container
          .querySelectorAll<HTMLButtonElement>("[data-audit-kpi-filter]")
          .forEach((kpiBtn) => {
            kpiBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              const nextFilter = kpiBtn.dataset.auditKpiFilter as typeof auditKpiFilter;
              auditKpiFilter =
                auditKpiFilter === nextFilter && nextFilter !== "all" ? "all" : nextFilter;
              updateRankingListInPlace();
            });
          });

        const searchInputEl = container.querySelector?.("[data-audit-search]") as
          | HTMLInputElement
          | null
          | undefined;
        const clearSearchBtn = container.querySelector?.("[data-audit-search-clear]") as
          | HTMLButtonElement
          | null
          | undefined;

        if (searchInputEl) {
          searchInputEl.addEventListener("input", () => {
            auditSearchQuery = searchInputEl.value;
            updateRankingListInPlace();
          });
          searchInputEl.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && auditSearchQuery.length > 0) {
              e.preventDefault();
              e.stopPropagation();
              auditSearchQuery = "";
              searchInputEl.value = "";
              updateRankingListInPlace();
            }
          });
        }

        if (clearSearchBtn) {
          clearSearchBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            auditSearchQuery = "";
            if (searchInputEl) {
              searchInputEl.value = "";
              searchInputEl.focus?.();
            }
            updateRankingListInPlace();
          });
        }

        const initialListRoot =
          (container.querySelector?.("[data-audit-ranking-list]") as HTMLElement | null | undefined) ??
          container;
        wireRankingListHandlers(initialListRoot, assessments, container, snap, lang);
      };

      ctx.registerRightDrawerTab({
        id: "risk-radar",
        title: { zh: "风险审计", en: "Risk Audit" },
        icon: "shieldAlert",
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
          mountedRightDrawerContainer = container;
          renderRiskDrawerBody(container, snap, lang);
          return () => {
            if (mountedRightDrawerContainer === container) {
              detachedScrollTop = container.querySelector<HTMLElement>(".ks-plugin-drawer-wrap")?.scrollTop ?? 0;
              mountedRightDrawerContainer = null;
            }
          };
        },
      });

      // Re-render right drawer risk view whenever canvas node selection changes
      ctx.canvas.onNodeSelect((sel) => {
        const focusedId = sel.focusedNode?.node_id ?? sel.selectedNodeIds[0];
        if (focusedId) {
          expandedAuditNodeId = focusedId.replace(/^#/, "");
        }
        if (mountedRightDrawerContainer && mountedRightDrawerContainer.isConnected !== false) {
          renderRiskDrawerBody(mountedRightDrawerContainer, ctx.getSnapshot(), ctx.getLang());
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
              return riskRing(`STALE ${item.riskScore}`, RISK_STATUS_HEX.stale, item);
            }
            return null;
          }
          if (activeRiskFilter === "falsified") {
            if (item.node.status === "falsified") {
              return riskRing(`FALSIFIED ${item.riskScore}`, RISK_STATUS_HEX.falsified, item);
            }
            if (item.node.status === "stale" || item.level === "critical") {
              return riskRing(`IMPACT ${item.riskScore}`, riskStatusTone(item), item);
            }
            return null;
          }
          if (activeRiskFilter === "unverified") {
            if (!item.hasSourceCitation && item.riskScore >= 38) {
              return riskRing(`NO @SRC ${item.riskScore}`, RISK_NEUTRAL_HEX, item);
            }
            return null;
          }
          if (activeRiskFilter === "hubs") {
            if (item.downstreamIds.length >= hubMin) {
              return riskRing(`HUB ${item.downstreamIds.length}E`, RISK_NEUTRAL_HEX, item);
            }
            return null;
          }

          return resolveRiskRadarNodeDecoration(item, hubMin);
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
            icon: "shieldAlert",
            accentHex:
              item.level === "critical"
                ? "#F43F5E"
                : item.level === "warning"
                  ? "#F59E0B"
                  : "#38BDF8",
            onClick: () => {
              expandedAuditNodeId = cleanId;
              if (auditKpiFilter !== "all" && item.level !== auditKpiFilter) {
                auditKpiFilter = "all";
              }
              if (auditSearchQuery.trim() && !matchesRiskAuditQuery(item, auditSearchQuery)) {
                auditSearchQuery = "";
              }
              ctx.canvas.setSpotlight([cleanId, ...item.downstreamIds]);
              radarSpotlightActive = true;
              ctx.ui.activateRightDrawerTab("risk-radar", "temporary");
            },
          };
        },
      });

      // 6. Editor Inline Token Rule (`@risk(high|medium|low)`)
      ctx.registerEditorTokenRule({
        id: "ext.risk-radar.token",
        regex: /@risk\((high|medium|low|critical)\)/gi,
        kind: "status_stale",
        colorHex: "#F59E0B",
        formatLabel: (m) => `RISK ${m[1].toUpperCase()}`,
      });

      // 8. Document Header Action (`ext.risk-radar.doc-action`)
      ctx.registerDocHeaderAction({
        id: "ext.risk-radar.doc-action",
        label: { zh: "审计当前卷宗", en: "Audit Doc" },
        icon: "shieldAlert",
        onClick: () => {
          ctx.ui.activateRightDrawerTab("risk-radar", "temporary");
        },
      });

      // 10. Agent `/risk` Slash Command, `audit_causal_risk` Tool & Global Command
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
            ? "当前项目所有因果节点状态健康，未检测到高危或待复核链路。"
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
          zh: "扫描当前项目因果脆弱度、待复核链路与缺证据决策",
          en: "Audit causal fragility, stale cascades, and unverified decisions",
        },
        execute: (args, snap) => runRiskAuditReport(args, snap),
      });

      ctx.registerAgentTool({
        name: "audit_causal_risk",
        description: {
          zh: "扫描并返回当前活跃项目或指定节点的因果脆弱度、待复核节点与下游冲击域。",
          en: "Audits causal fragility, stale cascades, and downstream blast radius for the active project or a specific node.",
        },
        risk: "view",
        parameters: {
          type: "object",
          properties: {
            node_id: {
              type: "string",
              description: "Optional target #node-id to inspect; omit to scan the active branch.",
            },
          },
          additionalProperties: false,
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

      // 11. Workflow `lint.rule` & `vault.exporter` slots reusing `evalRisks`
      ctx.registerLintRule({
        id: "ext.risk-radar.lint",
        title: { zh: "因果风险规则检查", en: "Causal Risk Lint Rules" },
        description: {
          zh: "检测已被推翻、待复核或缺乏来源依据的因果节点",
          en: "Flags falsified, stale, high-blast-radius, and ungrounded causal nodes",
        },
        evaluate: (snap, lang) => {
          const assessments = evalRisks(snap, lang);
          const findings: Array<{
            code: string;
            severity: "info" | "warn" | "error";
            nodeId: string;
            caseId: string;
            message: string;
          }> = [];
          for (const a of assessments.values()) {
            if (a.node.status === "falsified") {
              findings.push({
                code: "RISK_FALSIFIED",
                severity: "error",
                nodeId: a.cleanId,
                caseId: a.node.case_id,
                message:
                  a.reasons.join("; ") ||
                  (lang === "zh" ? "节点已被推翻" : "Node is marked falsified"),
              });
            } else if (a.node.status === "stale") {
              findings.push({
                code: "RISK_STALE",
                severity: "warn",
                nodeId: a.cleanId,
                caseId: a.node.case_id,
                message:
                  a.reasons.join("; ") ||
                  (lang === "zh" ? "节点受上游变更牵连" : "Node is downstream-stale"),
              });
            } else if (a.level !== "healthy") {
              findings.push({
                code: a.hasSourceCitation ? "RISK_BLAST_RADIUS" : "RISK_UNGROUNDED",
                severity: a.level === "critical" ? "error" : "warn",
                nodeId: a.cleanId,
                caseId: a.node.case_id,
                message:
                  a.reasons.join("; ") ||
                  (lang === "zh" ? "因果节点存在风险" : "Node carries causal risk"),
              });
            }
          }
          return findings;
        },
      });

      ctx.registerVaultExporter({
        id: "ext.risk-radar.audit-markdown",
        label: { zh: "因果风险审计报告 (.md)", en: "Causal Risk Audit (.md)" },
        description: {
          zh: "导出当前分支的高危、待复核与待核实节点 Markdown 审计报告",
          en: "Export a Markdown audit of critical, stale, and ungrounded nodes",
        },
        format: "markdown",
        exportVault: (snap, lang) => {
          const assessments = Array.from(evalRisks(snap, lang).values()).sort(
            (a, b) => b.riskScore - a.riskScore,
          );
          const projectId = snap.active_project_id || "keystave";
          const branchId = snap.active_branch_id || "main";
          const flagged = assessments.filter((a) => a.level !== "healthy");
          const criticalCount = flagged.filter((a) => a.level === "critical").length;
          const warningCount = flagged.filter((a) => a.level === "warning").length;
          const header =
            lang === "zh"
              ? [
                  `# 因果风险审计报告 — ${projectId}`,
                  `- 分支: \`${branchId}\``,
                  `- 评估节点: ${assessments.length}（高危 ${criticalCount} / 警示 ${warningCount}）`,
                  "",
                ]
              : [
                  `# Causal Risk Audit — ${projectId}`,
                  `- Branch: \`${branchId}\``,
                  `- Assessed nodes: ${assessments.length} (critical ${criticalCount} / warning ${warningCount})`,
                  "",
                ];
          const body =
            flagged.length === 0
              ? [
                  lang === "zh"
                    ? "当前分支未发现高危或待复核节点。"
                    : "No critical or warning risk nodes found on this branch.",
                ]
              : flagged.map(
                  (a) =>
                    `- **#${a.cleanId}** (\`${a.level.toUpperCase()} ${a.riskScore}\`, case \`${a.node.case_id}\`): ${a.reasons.join("; ") || "-"} (${a.downstreamIds.length} downstream)`,
                );
          return {
            filename: `${projectId}-risk-audit.md`,
            mimeType: "text/markdown;charset=utf-8",
            content: `${[...header, ...body].join("\n")}\n`,
          };
        },
      });
    },

    deactivate() {
      radarSpotlightActive = false;
      activeRiskFilter = "all";
      expandedAuditNodeId = null;
      auditKpiFilter = "all";
      auditSearchQuery = "";
      mountedRightDrawerContainer = null;
      riskFilterIndicator?.disconnect();
      riskFilterIndicator = null;
      riskFilterGroupElement = null;
      clearRiskAssessmentMemoCache();
    },
  });
}
