import type { NodeSpatialLayout } from "../types.ts";
import {
  type KeystavePluginDefinition,
  type SidebarListItemSpec,
  defineKeystavePlugin,
  escapePluginHtml,
} from "./pluginContracts.ts";
import { evaluateSceneNodeDegrees } from "./vaultGraphIndex.ts";

export function createDemoUrlCausalHeatmapPlugin(sourceUrl: string): KeystavePluginDefinition {
  let heatmapEnabled = true;

  return defineKeystavePlugin({
    manifest: {
      id: "thirdparty.causal-heatmap",
      name: { zh: "因果密度热力叠层 (URL 插件)", en: "Causal Density Heatmap (URL Plugin)" },
      version: "1.0.4",
      description: {
        zh: "通过远程 URL 动态加载的第三方插件示例：在 2D/3D 画布底层绘制高中心度枢纽节点的能量光晕，并在右侧新增「热力分布」分析面板。",
        en: "Third-party URL plugin: renders a world-space causal density aura on the 2D/3D canvas and adds a Heatmap tab to the right drawer.",
      },
      author: "Community Labs (@keystave-contrib)",
      sourceUrl,
      trustTier: "third-party",
      slots: ["rightDrawer.tab", "canvas.overlay", "canvas.toolbar"],
      settingsSchema: [
        {
          key: "minDegree",
          label: { zh: "最小显示连接度", en: "Min Node Degree" },
          type: "number",
          default: 2,
          min: 1,
          max: 8,
          step: 1,
        },
      ],
      defaultEnabled: true,
    },
    activate(ctx) {
      heatmapEnabled = true;
      ctx.registerCanvasOverlay({
        id: "thirdparty.causal-heatmap.overlay",
        layer: "under-nodes",
        draw: ({ ctx: c, nodePositions, projectPoint, mode, snapshot }) => {
          if (!heatmapEnabled) return;
          const degMap = evaluateSceneNodeDegrees(snapshot);
          const minDeg = ctx.settings.get<number>("minDegree", 2);

          for (const [cleanId, pos] of nodePositions.entries()) {
            const deg = degMap.get(cleanId) ?? 0;
            if (deg < minDeg) continue;
            const pt =
              mode === "3d"
                ? projectPoint(pos.wx, pos.wy, pos.wz)
                : projectPoint(pos.wx + 114, pos.wy + 41, 0);
            const radius = Math.min(140, 48 + deg * 18);
            c.beginPath();
            c.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
            c.strokeStyle =
              deg >= 4 ? "rgba(245, 158, 11, 0.24)" : "rgba(56, 189, 248, 0.18)";
            c.lineWidth = 1.4;
            c.setLineDash([4, 4]);
            c.stroke();
            c.setLineDash([]);
          }
        },
      });

      ctx.registerCanvasToolbarItem({
        id: "thirdparty.causal-heatmap.toggle",
        label: { zh: "热力圈", en: "Heatmap" },
        icon: "sparkles",
        active: () => heatmapEnabled,
        onClick: () => {
          heatmapEnabled = !heatmapEnabled;
          ctx.ui.showToast(
            heatmapEnabled
              ? ctx.getLang() === "zh"
                ? "已开启画布因果密度热力圈"
                : "Causal density rings enabled"
              : ctx.getLang() === "zh"
                ? "已隐藏画布因果密度热力圈"
                : "Causal density rings hidden",
            "PLUGIN",
          );
        },
      });

      ctx.registerRightDrawerTab({
        id: "causal-heatmap",
        title: { zh: "热力分布", en: "Heatmap" },
        icon: "sparkles",
        order: 60,
        renderView: (container, snap, lang) => {
          const degMap = evaluateSceneNodeDegrees(snap);
          const nodes = snap.scene?.nodes ?? [];
          const rows = nodes
            .map((n: NodeSpatialLayout) => ({
              node: n,
              cleanId: n.node_id.replace(/^#/, ""),
              deg: degMap.get(n.node_id.replace(/^#/, "")) ?? 0,
            }))
            .sort((a: { deg: number }, b: { deg: number }) => b.deg - a.deg);

          container.innerHTML = `
            <div class="ks-plugin-drawer-wrap">
              <div class="ks-plugin-section-title">${
                lang === "zh"
                  ? "第三方 URL 插件：节点连接密度排行"
                  : "Third-Party URL Plugin: Node Degree Density"
              }</div>
              <div class="ks-plugin-ranking-list">
                ${rows
                  .slice(0, 15)
                  .map(
                    (r: { cleanId: string; deg: number; node: NodeSpatialLayout }) => `
                  <div class="ks-plugin-rank-item" data-heatmap-node="${escapePluginHtml(r.cleanId)}">
                    <div class="ks-plugin-rank-top">
                      <span class="ks-plugin-rank-id">
                        <span class="ks-plugin-status-dot" data-slot="badge-dot" data-level="${r.deg >= 3 ? "warning" : "healthy"}"></span>
                        #${escapePluginHtml(r.cleanId)}
                      </span>
                      <span class="ks-plugin-rank-badge">${r.deg} CONNECTIONS</span>
                    </div>
                    <div class="ks-plugin-rank-desc">${escapePluginHtml(r.node.content)}</div>
                  </div>
                `,
                  )
                  .join("")}
              </div>
            </div>
          `;
          container.querySelectorAll<HTMLElement>("[data-heatmap-node]").forEach((el) => {
            el.addEventListener("click", () => {
              const id = el.dataset.heatmapNode;
              if (id) ctx.canvas.focusNode(id, { select: true, pinDetailCard: true });
            });
          });
        },
      });
    },
    deactivate() {
      heatmapEnabled = true;
    },
  });
}

export function createDemoUrlEvidenceMatrixPlugin(sourceUrl: string): KeystavePluginDefinition {
  return defineKeystavePlugin({
    manifest: {
      id: "thirdparty.evidence-matrix",
      name: { zh: "证据溯源矩阵 (URL 插件)", en: "Evidence Provenance Matrix (URL Plugin)" },
      version: "1.1.0",
      description: {
        zh: "通过远程 URL 加载的第三方插件：在左侧栏新增「证据矩阵」Tab，汇总全部 @source 引用与未绑定证据的孤立结论。",
        en: "Third-party URL plugin: adds an Evidence Matrix tab in the left sidebar linking @source citations to canvas nodes.",
      },
      author: "Open Epistemics (@epistemic-dev)",
      sourceUrl,
      trustTier: "third-party",
      slots: ["sidebar.tab"],
      defaultEnabled: true,
    },
    activate(ctx) {
      ctx.registerSidebarTab({
        id: "evidence-matrix",
        title: { zh: "证据矩阵", en: "Evidence Matrix" },
        icon: "link",
        order: 55,
        searchable: true,
        render: ({ snapshot, lang, renderGroupedList }) => {
          const grounded: SidebarListItemSpec[] = [];
          const ungrounded: SidebarListItemSpec[] = [];

          for (const n of snapshot.scene?.nodes ?? []) {
            const cleanId = n.node_id.replace(/^#/, "");
            const sources = n.sources ?? [];
            if (sources.length > 0 || n.content.includes("@source:")) {
              grounded.push({
                id: cleanId,
                title: `#${cleanId} · ${n.content.slice(0, 26)}`,
                subtitle: sources[0] ?? "@source cited",
                badgeText: `${Math.max(1, sources.length)} SRC`,
                statusDot: "active",
                canvasLink: { nodeId: cleanId },
              });
            } else {
              ungrounded.push({
                id: cleanId,
                title: `#${cleanId} · ${n.content.slice(0, 26)}`,
                subtitle: lang === "zh" ? "缺少 @source 原始笔记引用" : "No @source citation linked",
                badgeText: "UNGROUNDED",
                statusDot: "stale",
                canvasLink: { nodeId: cleanId },
              });
            }
          }

          renderGroupedList([
            {
              id: "grounded",
              title: lang === "zh" ? "已绑定 @source 原始证据" : "Grounded with @source",
              items: grounded,
            },
            {
              id: "ungrounded",
              title: lang === "zh" ? "待补充证据引用的节点" : "Nodes Missing Citations",
              items: ungrounded,
            },
          ]);
        },
      });
    },
  });
}

export function resolvePresetUrlPluginDefinition(trimmedUrl: string): KeystavePluginDefinition | null {
  const lower = trimmedUrl.toLowerCase();
  if (
    lower.includes("evidence-matrix") ||
    lower === "keystave://plugins/evidence-matrix.js" ||
    lower === "keystave://demo/evidence-matrix"
  ) {
    return createDemoUrlEvidenceMatrixPlugin(trimmedUrl);
  }
  if (
    lower.includes("causal-heatmap") ||
    lower === "keystave://plugins/causal-heatmap.js" ||
    lower === "keystave://demo/causal-heatmap"
  ) {
    return createDemoUrlCausalHeatmapPlugin(trimmedUrl);
  }
  return null;
}
