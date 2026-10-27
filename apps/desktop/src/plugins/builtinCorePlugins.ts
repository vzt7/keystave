import { type KeystonePluginDefinition, defineKeystonePlugin } from "./pluginContracts.ts";

export const BUILTIN_STATIC_SLOT_IDS = new Set([
  "docs",
  "entities",
  "mutations",
  "timeline",
  "what-if",
  "doc",
  "agent",
]);

export function createBuiltinCorePlugins(): KeystonePluginDefinition[] {
  return [
    defineKeystonePlugin({
      manifest: {
        id: "builtin.docs",
        name: { zh: "库文件资源树", en: "Vault Documents Tree" },
        version: "1.0.0",
        description: {
          zh: "提供左侧卷宗 (cases)、随写 (sources) 与原则 (principles) 三级目录树管理。",
          en: "Provides the 3-tier cases, sources, and principles file tree in the left sidebar.",
        },
        author: "Keystave Core",
        trustTier: "builtin",
        slots: ["sidebar.tab", "sidebar.headerAction"],
        defaultEnabled: true,
      },
      activate(ctx) {
        ctx.registerSidebarTab({
          id: "docs",
          title: { zh: "库文件", en: "Vault Files" },
          icon: "folder",
          order: 10,
          isStaticDom: true,
        });
      },
    }),

    defineKeystonePlugin({
      manifest: {
        id: "builtin.entities",
        name: { zh: "跨案实体轨迹", en: "Entity Trajectory" },
        version: "1.0.0",
        description: {
          zh: "汇总跨卷宗 @entity 实体引用，支持一键在画布上高亮实体演进轨迹。",
          en: "Aggregates cross-case @entity references with 1-click canvas thread highlighting.",
        },
        author: "Keystave Core",
        trustTier: "builtin",
        slots: ["sidebar.tab"],
        defaultEnabled: true,
      },
      activate(ctx) {
        ctx.registerSidebarTab({
          id: "entities",
          title: { zh: "跨案实体", en: "Entities" },
          icon: "users",
          order: 20,
          isStaticDom: true,
        });
      },
    }),

    defineKeystonePlugin({
      manifest: {
        id: "builtin.mutations",
        name: { zh: "变更历史与无损回滚", en: "Mutation History & Diff" },
        version: "1.0.0",
        description: {
          zh: "记录每一次 Markdown AST 与平行分支变更快照，提供行级 Diff 对比与字节级精确 Undo。",
          en: "Tracks every Markdown AST & branch mutation with line-by-line Diff and byte-exact Undo.",
        },
        author: "Keystave Core",
        trustTier: "builtin",
        slots: ["sidebar.tab"],
        defaultEnabled: true,
      },
      activate(ctx) {
        ctx.registerSidebarTab({
          id: "mutations",
          title: { zh: "变更历史", en: "Mutation History" },
          icon: "history",
          order: 30,
          isStaticDom: true,
        });
      },
    }),

    defineKeystonePlugin({
      manifest: {
        id: "builtin.timeline",
        name: { zh: "双时态时间轴回溯", en: "Bi-Temporal Scrubber" },
        version: "1.0.0",
        description: {
          zh: "底部双时态时间轴控制器，支持按事件时间回放因果演化并还原历史有效状态。",
          en: "Bottom dock bi-temporal scrubber for replaying causal evolution across time slices.",
        },
        author: "Keystave Core",
        trustTier: "builtin",
        slots: ["bottomDock.tab"],
        defaultEnabled: true,
      },
      activate(ctx) {
        ctx.registerBottomDockTab({
          id: "timeline",
          title: { zh: "时间轴", en: "Timeline" },
          icon: "clock",
          order: 10,
          isStaticDom: true,
        });
      },
    }),

    defineKeystonePlugin({
      manifest: {
        id: "builtin.what-if",
        name: { zh: "平行推演沙盒 (What-If)", en: "Counterfactual What-If Sandbox" },
        version: "1.0.0",
        description: {
          zh: "底部反事实平行推演分支管理与画布泳道对比，支持独立试算、一键合入主线或无损放弃。",
          en: "Counterfactual branch manager and parallel swimlane comparator in the bottom dock.",
        },
        author: "Keystave Core",
        trustTier: "builtin",
        slots: ["bottomDock.tab", "canvas.cardChip"],
        defaultEnabled: true,
      },
      activate(ctx) {
        ctx.registerBottomDockTab({
          id: "what-if",
          title: { zh: "平行推演", en: "What-If" },
          icon: "gitBranch",
          order: 20,
          isStaticDom: true,
        });
      },
    }),

    defineKeystonePlugin({
      manifest: {
        id: "builtin.doc-editor",
        name: { zh: "双时态文档编辑器", en: "Bi-Temporal Markdown Editor" },
        version: "1.0.0",
        description: {
          zh: "右侧 CodeMirror 6 实时预览编辑器，支持 Frontmatter 属性表与内联因果语法胶囊渲染。",
          en: "Right drawer CodeMirror 6 Live-Preview editor with Frontmatter properties and AST pills.",
        },
        author: "Keystave Core",
        trustTier: "builtin",
        slots: ["rightDrawer.tab"],
        defaultEnabled: true,
      },
      activate(ctx) {
        ctx.registerRightDrawerTab({
          id: "doc",
          title: { zh: "文档内容", en: "Document" },
          icon: "fileText",
          order: 10,
          isStaticDom: true,
        });
      },
    }),

    defineKeystonePlugin({
      manifest: {
        id: "builtin.agent-copilot",
        name: { zh: "AI 助手与 MCP 枢纽", en: "AI Copilot & MCP Hub" },
        version: "1.0.0",
        description: {
          zh: "右侧 AI 织网助手与外部 Agent (Claude Code / Cursor / Codex) MCP 实时协同面板。",
          en: "Right drawer AI Copilot and external Agent MCP collaboration hub.",
        },
        author: "Keystave Core",
        trustTier: "builtin",
        slots: ["rightDrawer.tab"],
        defaultEnabled: true,
      },
      activate(ctx) {
        ctx.registerRightDrawerTab({
          id: "agent",
          title: { zh: "AI 助手", en: "AI Copilot" },
          icon: "bot",
          order: 20,
          isStaticDom: true,
        });
      },
    }),
  ];
}
