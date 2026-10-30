import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import {
  createKeystaveLivePreviewExtension,
  refreshDynamicTokensEffect,
  resolveChineseNodeTypeLabel,
  setActiveEditorDomainMode,
  setDynamicEditorTokenRules,
} from "./codemirrorKeystavePlugin.ts";
import {
  type CanvasCardActionChipResult,
  type PluginHostEnvironment,
  KeystavePluginHost,
  createBuiltinCorePlugins,
  createRiskRadarExtensionPlugin,
  formatPluginAgentMarkdownToHtml,
  resolveLocalizedText,
} from "./pluginSystem.ts";
import {
  reassembleMarkdownFrontmatterAndBody,
  splitMarkdownFrontmatterAndBody,
} from "./frontmatterParser.ts";
import { renderEntityGazeAvatarHtml } from "./entityAvatar.ts";
import { Icons } from "./icons.ts";
import type {
  AppRuntimeMode,
  SystemTrayStatusSnapshot,
  TrayIconStatusMode,
} from "./types.ts";
import { getCatalogModelsForProvider } from "./piAiBrowserShim.ts";
import { KeystavePiAgentRuntime, type PiProviderKind } from "./piAgentRuntime.ts";
import {
  registerPiWebUiCustomElements,
  renderPiThinkingBlockHtml,
  renderPiToolTraceBlockHtml,
} from "./piWebUiComponents.ts";
import { renderShadcnBadgeHtml } from "./shadcnPrimitives.ts";
import {
  KeystaveCameraRig3D,
  type ZoomDampingSpringState,
  applyWheelZoomImpulse,
  buildRoundedRectPerimeter3D,
  draw3DOrbitalRing,
  shadeHexColor,
  stepCriticallyDampedZoomSpring,
} from "./cameraRig3d.ts";
import {
  PREBUILT_3D_NODE_MESHES,
  renderPrebuilt3DMesh,
  resolveMeshMaterialPalette,
  resolveThemeNodeMesh,
  selectNodeMeshArchetype,
} from "./meshes3d.ts";
import {
  type SdfNodeSculptureInput,
  type SdfTerritorySlabInput,
  sharedSdfStudioRenderer,
} from "./sdfStudioRenderer.ts";
import {
  applySwimlaneDragDelta,
  type BranchFocusContext,
  computeMarkdownLineDiff,
  computeNodeBranchFocusProfile,
  computeWhatIfSwimlaneOffsets,
  type CounterfactualSceneEdgeProbe,
  type CounterfactualSceneNodeProbe,
  type CounterfactualStatusOverride,
  createInitialWhatIfConfirmPopoverState,
  filterAndOverlayCounterfactualScene,
  type FilteredCounterfactualSceneResult,
  type NodeBranchFocusProfile,
  resolveCounterfactualStepRelation,
  resolveMutationBeforeAfterMarkdown,
  resolveWhatIfBranchesByPivot,
  resolveWhatIfBranchVisualToken,
  shouldShowNodeInBranchView,
  stepWhatIfConfirmPopoverState,
  stepWhatIfViewState,
  type SwimlaneDragSnapshot,
  WHAT_IF_BRANCH_PALETTES,
  type WhatIfBranchPaletteSpec,
  type WhatIfBranchVisualToken,
  type WhatIfConfirmActionKind,
  type WhatIfConfirmPopoverAction,
  type WhatIfConfirmPopoverState,
  type WhatIfStepRelationKind,
  type WhatIfSwimlaneBandLayout,
  type WhatIfViewAction,
  type WhatIfViewState,
  type WhatIfViewStepResult,
} from "./diffAndWhatIf.ts";
export {
  applySwimlaneDragDelta,
  type BranchFocusContext,
  computeMarkdownLineDiff,
  computeNodeBranchFocusProfile,
  computeWhatIfSwimlaneOffsets,
  type CounterfactualSceneEdgeProbe,
  type CounterfactualSceneNodeProbe,
  type CounterfactualStatusOverride,
  createInitialWhatIfConfirmPopoverState,
  filterAndOverlayCounterfactualScene,
  type FilteredCounterfactualSceneResult,
  type NodeBranchFocusProfile,
  resolveCounterfactualStepRelation,
  resolveMutationBeforeAfterMarkdown,
  resolveWhatIfBranchesByPivot,
  resolveWhatIfBranchVisualToken,
  shouldShowNodeInBranchView,
  stepWhatIfConfirmPopoverState,
  stepWhatIfViewState,
  type SwimlaneDragSnapshot,
  WHAT_IF_BRANCH_PALETTES,
  type WhatIfBranchPaletteSpec,
  type WhatIfBranchVisualToken,
  type WhatIfConfirmActionKind,
  type WhatIfConfirmPopoverAction,
  type WhatIfConfirmPopoverState,
  type WhatIfStepRelationKind,
  type WhatIfSwimlaneBandLayout,
  type WhatIfViewAction,
  type WhatIfViewState,
  type WhatIfViewStepResult,
};
import type { WhatIfBranchDetail } from "./types.ts";


interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface NodeSpatialLayout {
  node_id: string;
  branch_id: string;
  case_id: string;
  track: string;
  layer: number;
  node_type: string;
  status: string;
  mesh_shape: string;
  event_time: string | null;
  recorded_at: string;
  invalidated_at: string | null;
  content: string;
  line_number: number;
  sources?: string[];
  pos_2d: Vec3;
  pos_2_5d: Vec3;
  pos_3d: Vec3;
}

interface EdgeCurveLayout {
  source_id: string;
  target_id: string;
  branch_id: string;
  polarity: string;
  relation: string;
}

interface VaultFileEntry {
  rel_path: string;
  id: string;
  title: string;
  kind: string;
}

interface ProjectSummary {
  project_id: string;
  name: string;
  mode: string;
  description: string;
  case_count: number;
  node_count: number;
  edge_count: number;
}

interface RouterSectionSnapshot {
  enabled?: boolean;
  provider: string;
  model: string;
  models?: string[];
  base_url: string;
  /** The host keeps the key; the HUD only sees whether one is stored and a masked hint. */
  api_key_set?: boolean;
  api_key_hint?: string;
  api_key_env: string;
  override_global?: boolean;
}

export interface RuntimeSnapshot {
  active_project_id: string;
  projects: ProjectSummary[];
  active_dimension: "2d" | "2.5d" | "3d";
  active_theme_id: string;
  active_branch_id: string;
  show_what_if_overlay: boolean;
  scrubber_timestamp: string | null;
  highlighted_entity: string | null;
  active_file_path: string;
  active_file_content: string;
  vault_files: VaultFileEntry[];
  entity_names: string[];
  system_tray?: SystemTrayStatusSnapshot;
  byok?: {
    byok_configured?: boolean;
    global_config: RouterSectionSnapshot;
    project_override_enabled: boolean;
    project_config: RouterSectionSnapshot;
    effective_config: RouterSectionSnapshot;
    api_key_env_present: boolean;
  };
  overview: {
    total_cases: number;
    active_nodes: number;
    falsified_nodes: number;
    stale_nodes: number;
    total_edges: number;
    total_principles: number;
    branches: string[];
    what_if_details?: WhatIfBranchDetail[];
    recent_mutations: Array<{
      mutation_id: string;
      case_id: string;
      file_path: string;
      source_channel: string;
      summary: string;
      previous_markdown?: string;
      undone: boolean;
      created_at: string;
    }>;
  };
  latest_frame: {
    frame_time_micros: number;
    node_count: number;
    edge_count: number;
    active_visible_nodes_at_scrubber: number;
    restored_falsified_nodes_at_scrubber: number;
  };
  scene: {
    nodes: NodeSpatialLayout[];
    edges: EdgeCurveLayout[];
  };
}

interface TimelineKeyframePoint {
  date: string | null;
  label: string;
  summary: string;
  factCount: number;
  noteCount: number;
  decisionCount: number;
  falsifiedCount: number;
  nodeIds: string[];
}

// ── Comprehensive Multi-Language (i18n) System (`zh` ⇄ `en`) ──
type LangCode = "zh" | "en";
let currentLang: LangCode = "zh";

export type LayoutAlgorithmId =
  | "dag_layered"
  | "chronological"
  | "radial_hub"
  | "compact_matrix"
  | (string & {});
export type ViewPresetId = "2d_workflow" | "3d_iso" | "3d_low" | "3d_west" | "3d_top";
export type EdgeIntensityMode = "focus_reactive" | "minimal" | "full";
export type TerritoryPaddingMode = "spacious" | "standard" | "compact";

export const I18N: Record<LangCode, Record<string, string>> = {
  zh: {
    "top.newProject": "+ 新建项目",
    "top.aiWeave": "AI 助理",
    "top.stageCanvas": "空间画布",
    "top.stagePreview": "文档编辑",
    "top.drawerClosed": "展开",
    "top.drawerTemp": "临时",
    "top.drawerPinned": "固定",
    "top.drawerTipClosed": "悬浮预览右侧面板 · 点击切换为临时展开",
    "top.drawerTipHover": "悬浮预览中（移出自动关闭 · 点击面板内部保持展开 · 点击按钮切换为临时展开）",
    "top.drawerTipTemp": "当前：临时展开（点击外部区域自动关闭 · 再次点击按钮切换为固定展开）",
    "top.drawerTipPinned": "当前：固定展开（需手动点击此按钮关闭）",
    "top.synced": "已同步",
    "top.editing": "编辑中...",
    "top.syncing": "同步中...",
    "top.exportBtn": "导出",
    "top.undo": "撤销",
    "theme.maquette": "宇宙星轨",
    "theme.glass": "天空浮岛",
    "theme.tabletop": "赛博夜城",
    "theme.terrain": "纪念碑绿洲",
    "layout.dag": "逻辑层级排列",
    "layout.chrono": "时间先后排列",
    "layout.radial": "核心主题聚合",
    "layout.matrix": "紧凑网格平铺",
    "layout.resetCustom": "重置自由拖拽位置",
    "layout.short.dag_layered": "分层",
    "layout.short.chronological": "时序",
    "layout.short.radial_hub": "聚合",
    "layout.short.compact_matrix": "网格",
    "view.menuHeader": "画布视图与视角",
    "view.opt2d": "2D 平面视图",
    "view.opt3dIso": "3D 视图 · 标准等轴视角",
    "view.opt3dLow": "3D 视图 · 低角度平视",
    "view.opt3dWest": "3D 视图 · 侧向纵深视角",
    "view.opt3dTop": "3D 视图 · 全局俯视",
    "cmdk.title": "AI 助理",
    "cmdk.placeholder":
      "输入自然语言（例如：2026-06-28 和 @老张 复盘后决定启动二期方案，由 #f-102 触发）...",
    "cmdk.submit": "发送 / 执行",
    "panel.doc": "文档",
    "panel.agent": "助理",
    "agent.chat": "对话",
    "agent.activity": "活动",
    "agent.newThread": "新对话",
    "agent.focusMode": "专注模式",
    "agent.collapse": "收起",
    "agent.ctxSlice": "截面",
    "agent.addContext": "添加上下文（@ 引用节点、对象或文档）",
    "agent.followCanvas": "跟随画布",
    "agent.followCanvasTip": "开启后，画布中选中的节点会自动成为对话上下文",
    "agent.composerPlaceholder": "问点什么，或直接描述发生的事…",
    "agent.hintWeave": "将写入",
    "agent.hintAsk": "仅讨论，不写入",
    "agent.hintSlash": "输入命令",
    "agent.hintToggle": "点击切换：讨论 / 写入",
    "agent.slashBtn": "命令",
    "agent.mentionBtn": "引用",
    "agent.modelLocal": "未开启内置模型",
    "agent.send": "发送",
    "agent.popSlash": "命令",
    "agent.popMention": "引用到上下文",
    "agent.mentionEntity": "关联对象",
    "agent.mentionEmpty": "无匹配项",
    "agent.emptyTitle": "想先了解这个项目的什么？",
    "agent.emptyTip": "输入 / 使用命令，@ 引用节点或文档；直接输入进展可自动记录到当前文档。",
    "agent.suggestStale": "{n} 个节点待复核，诊断原因",
    "agent.suggestSummary": "梳理当前项目的核心脉络",
    "agent.suggestWhatIf": "如果从 {id} 换一种方案会怎样？",
    "agent.suggestDistill": "从现有进展中提炼可复用的经验原则",
    "agent.suggestEntity": "梳理 @{e} 在各文档中的相关脉络",
    "agent.traceSummary": "召回 {n} 个节点 · {p} 条原则",
    "agent.traceWrite": "写入 {id}",
    "agent.cardWritten": "已写入",
    "agent.undo": "撤销",
    "agent.undone": "已撤销",
    "agent.cardBranch": "平行推演方案建议",
    "agent.createBranch": "创建并切换",
    "agent.created": "已创建",
    "agent.viewOnCanvas": "在画布查看",
    "agent.backToMain": "回到主线",
    "agent.mainUntouched": "独立试算推演，不会改动主线文档",
    "agent.cardDraft": "原则草案",
    "agent.draftTitle": "标题",
    "agent.draftContent": "原则正文与适用条件",
    "agent.draftSources": "关联节点",
    "agent.draftWrite": "保存到原则库",
    "agent.draftEmpty": "原则正文不能为空",
    "agent.unknownCommand": "没有这个命令，可以试试：",
    "agent.weaveNeedsText": "请在 /织入 后面写上要记录的内容。",
    "agent.activityEmpty": "暂无写入记录。外部 AI 工具通过 MCP 写入后会显示在这里。",
    "agent.activityFocus": "定位",
    "agent.activityDiscuss": "讨论",
    "agent.sourceLocal": "本地",
    "agent.followOn": "自动跟随：开",
    "agent.followOff": "自动跟随：关",
    "agent.copyCmd": "复制配置",
    "agent.copied": "已复制到剪贴板",
    "agent.testTrigger": "测试触发",
    "agent.cmd.summary.desc": "梳理当前项目的核心脉络",
    "agent.cmd.stale.desc": "排查待复核节点与受影响链路",
    "agent.cmd.entity.desc": "追踪指定对象在各文档中的脉络",
    "agent.cmd.whatif.desc": "新建平行推演方案",
    "agent.cmd.distill.desc": "提炼并保存经验原则",
    "agent.cmd.weave.desc": "将一段内容整理写入当前文档",
    "agent.cmd.extract.desc": "从随写素材中提炼节点并加入文档",
    "agent.saveToSource": "保存为随写素材",
    "source.savedToast": "已保存到随写文档",
    "settings.mcpSection": "连接你正在使用的 AI 工具（推荐）",
    "settings.mcpDesc": "无需在应用内重复填写 API Key，复制下方命令或配置即可让外部 AI 助手直接读写当前项目文档。",
    "settings.mcpHintClaude": "在终端运行以下命令完成连接",
    "settings.mcpHintCursor": "粘贴到 Cursor 或 Windsurf 的 mcp.json 配置文件中",
    "settings.mcpHintCodex": "在终端启动 Codex CLI 时附加此参数",
    "settings.followLabel": "画布视角自动跟随",
    "settings.followDesc": "当外部 AI 工具新增或修改节点时，画布自动平滑聚焦到最新改动位置",
    "settings.followOn": "开启",
    "settings.followOff": "关闭",
    "sidebar.docs": "项目文档",
    "sidebar.newDoc": "+ 文档",
    "sidebar.newSource": "+ 随写",
    "sidebar.groupCases": "核心文档",
    "sidebar.groupSources": "随写与素材",
    "sidebar.groupPrinciples": "经验与原则",
    "doc.sourceBadge": "随写与素材 · 自由记录（不在画布中展开）",
    "doc.extractToCase": "提炼为节点",
    "doc.returnToCase": "返回文档",
    "doc.sourceCitations": "引用来源",
    "sidebar.entities": "关联对象",
    "sidebar.mutations": "变更历史",
    "sidebar.settings": "偏好设置",
    "sidebar.ready": "就绪",
    "canvas.scopeHeader": "显示范围",
    "canvas.allDocs": "全部文档",
    "canvas.currentDoc": "当前文档",
    "canvas.overview": "项目总览",
    "canvas.mode2d": "2D 视图",
    "canvas.mode3d": "3D 视图",
    "canvas.resetView": "重置视角",
    "legend.active": "有效",
    "legend.stale": "待复核",
    "legend.falsified": "已证伪",
    "legend.whatIf": "平行推演",
    "legend.hint": "· 拖拽节点自动保存布局 · 点击高亮关联链路 · Shift+拖拽旋转视角",
    "legend.hint3d": "· 拖拽节点自动保存布局 · 点击高亮关联链路 · Shift+拖拽旋转视角",
    "legend.hint2d": "· 拖拽节点自动保存布局 · 点击高亮关联链路并定位文档",
    "help.legendTitle": "节点状态与分支图例",
    "help.controlsTitle": "画布交互指南",
    "help.clickNode": "高亮关联链路并定位文档",
    "help.clickNodeKey": "点击节点",
    "help.dragNode": "微调节点位置并自动保存",
    "help.dragNodeKey": "拖拽节点",
    "help.rotate3d": "3D 视图自由旋转视角",
    "help.panZoom": "平移画布 / 缩放视图",
    "help.shortcutsTitle": "全局快捷键",
    "help.scAgent": "唤起 / 收起右侧 AI 助理",
    "help.scStage": "切换空间画布 / 文档编辑",
    "help.scDim": "切换 2D / 2.5D / 3D 视角",
    "help.scEsc": "关闭弹窗 / 收起临时面板",
    "help.clickAway": "点击画布空白处收起面板",
    "timeline.title": "演进时间轴",
    "timeline.tabTitle": "时间轴",
    "timeline.play": "播放",
    "timeline.pause": "暂停",
    "timeline.liveHead": "最新状态",
    "timeline.liveTick": "最新",
    "timeline.slicePrefix": "历史回看 · ",
    "timeline.liveSummary": "展示当前全部进展与结论",
    "timeline.tipLive": "当前处于最新状态",
    "timeline.tipHistorical": "正在查看历史状态 · 点击回到最新状态",
    "timeline.vis": "展示",
    "timeline.restored": "当时仍有效",
    "timeline.falsified": "已证伪",
    "timeline.unitItems": "项",
    "drawer.fullView": "全屏预览",
    "drawer.collapse": "收起",
    "modal.newProjTitle": "新建项目",
    "modal.newProjSubtitle": "创建独立的项目空间，统一管理文档、脉络图与推演方案",
    "modal.projId": "项目标识",
    "modal.projName": "项目名称",
    "modal.projMode": "适用场景（按主题分类选择思维脉络，通用场景支持混用全部标签与自由衍生）",
    "modal.projDesc": "项目简介",
    "mode.tabUniversal": "通用全景",
    "mode.tabHumanistic": "修身与识人",
    "mode.tabStrategy": "筹划与求真",
    "mode.tabCreative": "思想与叙事",
    "mode.universalCore": "全维通用 · 个人万象记录",
    "mode.universalDesc": "不设限的个人主库，记录自身遇到的所有事件、思考与决定；支持混用全部专项标签，或直接写 [自定义词] 衍生任意新场景",
    "mode.universalEntity": "@人物/地点/领域 · 支持自定义标签",
    "mode.decisionOs": "知行破局 · 习惯与心智重塑",
    "mode.decisionOsDesc": "攻克自身弱点、改掉坏习惯、刻意练习某项能力，走“抓痛点→找盲区→做小步实验→内化习惯”的破局闭环",
    "mode.decisionOsEntity": "@习惯/技能/触发点",
    "mode.relationshipBond": "观人于微 · 关系经营与识人",
    "mode.relationshipDesc": "通过长期的言行细节看清品性底色，在伴侣、挚友、重要合作者之间把控交往分寸与边界",
    "mode.relationshipEntity": "@人物/圈层/阶段",
    "mode.kinshipChronicle": "家族寻根 · 口述史与人物立传",
    "mode.kinshipDesc": "抢救式记录长辈口述历史、老照片史料、考证家族疑云、梳理几代人迁徙与命运脉络",
    "mode.kinshipEntity": "@家人/辈分/故地",
    "mode.ventureDecision": "筹划博弈 · 商业与财富操盘",
    "mode.ventureDesc": "专为创业立项、商业谈判、资产配置/投资交易与重大利益博弈设计，盯住局势筹码、变数与止损纪律",
    "mode.ventureEntity": "@项目/标的/对手方",
    "mode.researchInquiry": "抽丝剥茧 · 深度背调与求真",
    "mode.researchDesc": "如侦探般做深度调查与求真（寻医问药、买房移居背调、行业尽调、复杂事件查清真相），用新线索排雷证伪",
    "mode.researchEntity": "@主体/信源/维度",
    "mode.knowledgeInquiry": "格物致知 · 读书与思想碰撞",
    "mode.inquiryDesc": "经典精读、哲学/历史思辨、跨书观点交锋与个人通识思维模型构建",
    "mode.inquiryEntity": "@著作/命题/作者",
    "mode.narrativeEngine": "造物叙事 · 故事与世界观构建",
    "mode.narrativeDesc": "长篇小说、剧本大纲、多线人物命运交织与跨章节草蛇灰线伏笔回收",
    "mode.narrativeEntity": "@角色/阵营/地点",
    "mode.adrArchitect": "技术架构与方案演进",
    "modal.projImportMdLabel": "批量导入文件或目录（可选 · 支持多个 .md、文件夹及图片等附件兼容）",
    "modal.projImportMdBtn": "选择多个文件",
    "modal.projImportDirBtn": "选择目录导入",
    "modal.projImportMdEmpty": "支持拖拽或选择多个 .md 文件 / 整个目录导入，应用内将使用 AI 自动转化为结构化卷宗（并兼容图片等非 MD 附件）",
    "modal.projImportMdClear": "清除",
    "modal.projImportMdReady": "已选择 {n} 个文件（含源文件与附件）：{names}",
    "sidebar.aiConvert": "AI 转化",
    "modal.aiConvertTitle": "AI 自动转化源文件",
    "modal.aiConvertSubtitle": "将项目内的源文件 (sources/*.md) 与关联附件通过 AI 自动转化为结构化因果卷宗 (cases/*.md)",
    "modal.aiConvertOverwriteHint": "检测到部分目标结构化卷宗已存在。继续转化将覆盖已有同名卷宗（覆盖前会自动记入变更历史，可随时一键撤回）。",
    "modal.aiConvertAddFilesBtn": "+ 追加导入文件",
    "modal.aiConvertAddDirBtn": "+ 追加导入目录",
    "modal.aiConvertSkipBtn": "仅转化未生成文件",
    "modal.aiConvertOverwriteBtn": "覆盖并重新 AI 转化",
    "modal.aiConvertSuccessToast": "已完成 AI 自动转化并同步结构化卷宗",
    "modal.aiConvertNoSourcesToast": "当前没有待转化的新增源文件",
    "modal.exportTitle": "批量导出项目与源文件",
    "modal.exportSubtitle": "支持仅导出原始源文件 (sources/*.md)，或连同结构化卷宗、经验准则与非 MD 附件资源一并多文件导出",
    "modal.exportSourcesOnly": "仅导出源文件 (sources/*.md)",
    "modal.exportSourcesOnlyDesc": "仅导出原始 Markdown 源文件，不包含 AI 衍生卷宗与图谱元数据，保持纯粹的原始笔记目录",
    "modal.exportActiveDoc": "仅导出当前活动文档 (.md)",
    "modal.exportActiveDocDesc": "单独导出当前编辑器正在打开的文档",
    "modal.exportAllDocs": "整体导出项目包 (含源文件以外内容)",
    "modal.exportAllDocsDesc": "按目录结构批量导出源文件 (sources/)、结构化因果卷宗 (cases/)、经验准则 (principles/) 及非 MD 附件资源",
    "modal.exportOptSources": "包含源文件 (sources/*.md)",
    "modal.exportOptDerived": "包含源文件以外的结构化内容 (cases/*.md · principles/*.md)",
    "modal.exportOptAssets": "包含非 MD 附件与媒体资源 (assets/* · 图片/PDF等兼容)",
    "modal.exportCopyBtn": "复制清单与内容",
    "modal.exportConfirmBtn": "批量导出文件",
    "modal.exportCopiedToast": "已复制导出清单与内容到剪贴板",
    "modal.exportDownloadedToast": "已批量导出所选文件",
    "modal.createBtn": "创建并进入项目",
    "modal.cancelBtn": "取消",
    "modal.newDocTitle": "新建文档或随写",
    "modal.kindCaseTab": "结构化文档",
    "modal.kindSourceTab": "随写与素材",
    "modal.caseHint": "自动提取关键节点与关联，并在画布中生成可视化脉络图",
    "modal.sourceHint": "自由记录想法、纪要或原始素材，不直接显示在画布上，可随时提炼引用",
    "modal.docTitleLabel": "文档标题",
    "modal.docSlugLabel": "保存路径",
    "modal.docLinkedCaseLabel": "关联文档",
    "modal.docSourceBodyLabel": "初始内容（可选）",
    "modal.createCaseBtn": "创建文档",
    "modal.createSourceBtn": "创建随写",
    "settings.modalTitle": "偏好设置",
    "settings.modalSubtitle": "管理界面外观、画布视图、MCP 外部 AI 工具接入（推荐）与内置对话模型",
    "settings.tabWorkspace": "通用",
    "settings.tabMcp": "MCP 接入 (推荐)",
    "settings.tabByok": "内置模型 (BYOK)",
    "settings.tabPlugins": "插件扩展",
    "settings.pluginsThirdPartyTitle": "插件扩展架构与第三方插件加载",
    "settings.pluginsThirdPartyDesc": "基于微内核槽位架构，支持扩展左侧栏、底部栏、右侧抽屉、画布联动、编辑器语法及 AI 技能；开启开关后可从指定 URL 动态加载第三方插件",
    "settings.pluginsEnableThirdParty": "允许加载第三方插件",
    "settings.pluginsInstallFromUrl": "从链接加载并安装",
    "settings.pluginsQuickPresets": "官方示例链接：",
    "settings.groupGeneral": "外观与语言",
    "settings.groupGeneralDesc": "调整应用界面语言与画布整体主题",
    "settings.groupSandbox": "画布与视图偏好",
    "settings.groupSandboxDesc": "设置节点排布方式、连线高亮效果与分组间距",
    "settings.langLabel": "界面语言",
    "settings.langDesc": "切换应用菜单、时间轴与操作提示的显示语言",
    "settings.layoutLabel": "默认排布方式",
    "settings.layoutDesc": "选择画布中卡片与节点的自动排列方式",
    "settings.themeLabel": "画布主题风格",
    "settings.themeDesc": "切换画布与 3D 视图的整体配色和视觉风格",
    "settings.edgeIntensityLabel": "连线高亮方式",
    "settings.edgeIntensityDesc": "控制节点之间关联连线在日常浏览时的显示强度",
    "settings.edgeFocusReactive": "智能高亮关键连线",
    "settings.edgeMinimal": "仅显示当前选中连线",
    "settings.edgeFull": "始终显示全部连线",
    "settings.paddingLabel": "分组区域留白",
    "settings.paddingDesc": "调整不同文档分组在画布上的间距，避免卡片显得拥挤",
    "settings.padSpacious": "宽松",
    "settings.padStandard": "适中",
    "settings.padCompact": "紧凑",
    "agent.hijackBadge": "推荐使用 MCP 连接外部 AI · 内置模型尚未开启",
    "agent.hijackTitle": "连接你常用的 AI 工具，或开启内置对话模型",
    "agent.hijackDesc": "推荐将 Claude Code、Cursor 或 Codex CLI 通过 MCP 直接连接到当前项目，无需重复配置密钥；也可以开启内置模型在右侧直接对话。",
    "agent.hijackMcpHeader": "推荐方式 · 一键复制 MCP 连接配置",
    "agent.hijackOpenMcp": "查看 MCP 接入指南",
    "agent.hijackOpenMcpBtn": "查看 MCP 接入指南",
    "agent.hijackFallbackHint": "如果你没有使用外部 AI 工具，也可以配置内置模型在右侧直接对话。",
    "agent.hijackOpenByokBtn": "配置内置模型 (BYOK) →",
    "settings.byokSection": "内置对话模型 (BYOK)",
    "settings.byokDesc": "当你不使用外部 MCP 工具时，可配置自己的 API Key 或本地模型，在应用右侧「助理」面板中直接对话",
    "settings.byokEnableFallbackLabel": "启用内置 AI 对话助手",
    "settings.byokEnableFallbackDesc": "开启并保存后，可直接在右侧「助理」面板中使用你配置的模型进行对话与分析",
    "settings.byokEnabledOff": "开启内置模型",
    "settings.byokEnabledOn": "已开启",
    "settings.byokEffectiveCaption": "内置模型状态",
    "settings.byokScopeGlobal": "全局默认配置",
    "settings.byokScopeGlobalTag": "所有项目通用",
    "settings.byokScopeProject": "当前项目配置",
    "settings.byokPolicyRowLabel": "当前项目模型设置",
    "settings.byokPolicyRowDesc": "选择沿用全局默认配置，或为当前项目单独指定服务商与模型",
    "settings.byokPolicyInherit": "使用全局默认",
    "settings.byokPolicyInheritSub": "直接沿用全局默认设置，无需重复配置",
    "settings.byokPolicyCustom": "为此项目单独设置",
    "settings.byokPolicyCustomSub": "为当前项目单独指定服务商、接口地址或模型",
    "settings.byokInheritedCardTitle": "当前项目正在使用全局默认配置",
    "settings.byokJumpGlobalBtn": "修改全局默认配置 →",
    "settings.byokCopyFromGlobal": "复制全局配置作为起点",
    "settings.byokTargetFile": "所有设置与密钥仅保存在本机，不会上传云端",
    "settings.byokOverrideLabel": "为当前项目单独设置模型",
    "settings.byokProvider": "模型服务商",
    "settings.providerCompatTitle": "OpenAI 兼容服务",
    "settings.providerCompatSub": "Ollama / DeepSeek / 硅基流动 / 第三方或本地接口",
    "settings.providerOpenaiTitle": "OpenAI",
    "settings.providerOpenaiSub": "GPT-4.1 / o3 / o4-mini 官方接口",
    "settings.providerAnthropicTitle": "Anthropic",
    "settings.providerAnthropicSub": "Claude Sonnet / Opus 官方接口",
    "settings.providerOpenaiCompat": "OpenAI 兼容服务",
    "settings.providerOpenai": "OpenAI",
    "settings.providerAnthropic": "Anthropic",
    "settings.byokModel": "可用模型（点击已添加的模型即可设为当前默认）",
    "settings.byokAddModelBtn": "+ 添加模型",
    "settings.byokBaseUrl": "接口地址 (Base URL)",
    "settings.byokApiKeyLabel": "API Key 密钥",
    "settings.byokDirectKeyLabel": "API Key 密钥",
    "settings.byokKeyEnv": "API Key",
    "settings.byokSessionKey": "API Key",
    "settings.byokSaveBtn": "保存设置",
    "settings.byokSaveProjectBtn": "保存当前项目设置",
    "settings.byokApplyInheritBtn": "恢复使用全局默认",
    "settings.byokSavedGlobal": "已保存全局模型设置",
    "settings.byokSavedProject": "已保存当前项目模型设置",
    "settings.byokSavedInherit": "当前项目已恢复使用全局默认设置",
    "ov.docs": "文档数",
    "ov.active": "有效节点",
    "ov.stale": "待复核",
    "ov.falsified": "已证伪",
    "ov.crossLinks": "跨文档关联",
    "whatif.tabTitle": "平行推演",
    "whatif.mainline": "主线",
    "whatif.mainBranch": "主线",
    "whatif.comparingAllBranch": "全方案对比中",
    "whatif.simulatingPrefix": "推演中 · ",
    "whatif.mainSummary": "当前处于主线视图，可随时对比或新建平行方案",
    "whatif.overlayAllSummary": "正在同屏对比主线与全部平行方案",
    "whatif.hypothesisPrefix": "假设：",
    "whatif.branchSummaryPrefix": "推演方案 · ",
    "whatif.branchesLabel": "推演方案",
    "whatif.noBranches": "暂无推演方案",
    "whatif.activeModeLabel": "状态",
    "whatif.modeMain": "主线内容 · 实时保存",
    "whatif.modeSandbox": "独立试算 · 不改动原文档",
    "whatif.modeOverlayAll": "同屏对比全部方案",
    "whatif.showAllBranches": "同屏对比全部方案",
    "whatif.showAllOnToast": "已在画布同屏对比全部假设推演方案",
    "whatif.showAllOffToast": "已恢复仅显示当前所选方案",
    "whatif.switchedMainToast": "已回到主线",
    "whatif.createdToast": "已创建假设推演方案",
    "whatif.newBranch": "+ 新建推演",
    "whatif.mainDesc": "主线内容（实时保存）",
    "whatif.promoteBtn": "合入主线",
    "whatif.discardBtn": "放弃方案",
    "whatif.promotedToast": "已将该推演方案合入主线",
    "whatif.discardedToast": "已放弃该推演方案",
    "whatif.canvasChipExisting": "平行推演",
    "whatif.canvasChipCreate": "平行推演",
    "whatif.canvasChipCtaSwitch": "切换推演 ↗",
    "whatif.canvasChipCtaCreate": "在此分叉 +",
    "whatif.canvasChipCtaMain": "回到主线 ↗",
    "whatif.canvasChipCtaStep": "+ 继续推演",
    "whatif.addStepBtn": "+ 继续推演",
    "whatif.sandboxBarBadge": "独立沙盒试算 · 原文档未改动",
    "whatif.sandboxImpactFalsified": "模拟证伪",
    "whatif.sandboxImpactStale": "连锁待复核",
    "whatif.stepEditBtn": "编辑",
    "whatif.stepDeleteBtn": "删除",
    "whatif.stepAddedToast": "已追加沙盒推演步骤",
    "whatif.stepUpdatedToast": "已更新沙盒推演步骤",
    "whatif.stepDeletedToast": "已移除沙盒推演步骤",
    "whatif.stepModalTitle": "继续推演下一步",
    "whatif.stepModalEditTitle": "编辑沙盒推演步骤",
    "whatif.stepModalSubtitle": "在沙盒分支中追加后续因果推演或试算假设证伪，全程不改动原 Markdown 文档",
    "whatif.stepTargetLabel": "关联上游或作用目标节点",
    "whatif.stepRelationLabel": "因果关系与极性（可选假设证伪以试算连锁冲击）",
    "whatif.stepTypeLabel": "推演步骤类型",
    "whatif.stepContentLabel": "推演内容描述",
    "whatif.stepSubmitBtn": "写入沙盒推演",
    "whatif.stepSaveEditBtn": "保存推演修改",
    "whatif.relCauses": "推导产生 (正向 · <- causes)",
    "whatif.relSupports": "佐证支撑 (正向 · <- supports)",
    "whatif.relDependsOn": "依赖前提 (正向 · -> depends_on)",
    "whatif.relFalsifies": "推翻证伪 (负向 · ! falsifies · 试算连锁待复核)",
    "whatif.relSupersedes": "替代原方案 (负向 · ~ supersedes)",
    "whatif.typeDecision": "行动决策 [decision]",
    "whatif.typeOutcome": "预期结果 [outcome]",
    "whatif.typeNote": "假设推论 [note]",
    "whatif.typeFact": "推演事件 [fact]",
    "whatif.modalTitle": "新建假设推演",
    "whatif.modalSubtitle": "从指定节点出发推演「如果当初换一种做法会怎样」，推演过程不会改动原文档，满意后可随时合入主线",
    "whatif.pivotLabel": "分叉起点节点",
    "whatif.slugLabel": "推演方案标识",
    "whatif.hypothesisLabel": "假设前提（如果当时…）",
    "whatif.decisionLabel": "推演行动或预期结论",
    "whatif.submitBtn": "创建并开始推演",
    "diff.badge": "变更对比",
    "diff.revertBtn": "还原到此变更前",
    "diff.closeBtn": "返回编辑",
    "diff.exitBtn": "返回编辑",
    "diff.revertedToast": "已还原到此变更前状态",
    "modal.whatifTitle": "新建假设推演",
    "modal.whatifHint": "自由推演「如果换一种决定会怎样」，不会改动主线文档；推演满意后可一键「合入主线」。",
    "modal.whatifPivotLabel": "分叉起点节点",
    "modal.whatifSlugLabel": "推演方案标识",
    "modal.whatifHypoLabel": "假设前提（如果当时…）",
    "modal.whatifDecisionLabel": "推演行动或预期结论",
    "modal.whatifCreateBtn": "创建并开始推演",
    "tray.modeWorkbench": "MCP 托盘",
    "tray.modeLightweight": "轻量 MCP",
    "tray.menuTitle": "系统托盘 · 内置 MCP 服务",
    "tray.daemonActive": "MCP 运行中",
    "tray.daemonLightweight": "后台纯 MCP",
    "tray.switchToLightweight": "切换为轻量后台模式 (释放桌面窗口)",
    "tray.switchToLightweightSub": "销毁并释放 Desktop 窗口与 WebView 资源，仅在系统托盘驻留后台 MCP 服务",
    "tray.wakeWorkbench": "唤起完整桌面工作台",
    "tray.wakeWorkbenchSub": "重新挂载 Desktop 空间画布与文档编辑器，同步后台最新变更",
    "tray.activeProjectLabel": "托管项目范围",
    "tray.scopeAll": "全部项目 (默认 · Agent 自选)",
    "tray.mcpCallsLabel": "MCP 调用",
    "tray.lastCallPrefix": "最近调用：",
    "tray.testMcpCall": "模拟外部 Agent 写入",
    "tray.copyMcpCmd": "复制 MCP 接入配置",
    "tray.undoLastWrite": "撤回最近一次 MCP 写入",
    "tray.openMcpSettings": "打开设置...",
    "tray.lwBadge": "轻量后台模式 · Desktop 窗口已释放至系统托盘",
    "tray.lwGpuSuspended": "Desktop 已释放 · 仅保留 MCP 内核",
    "tray.lwTitle": "桌面窗口与 WebView 已释放，系统托盘与内置 MCP 服务持续在线",
    "tray.lwDesc":
      "当前已释放完整桌面 GUI 资源，仅运行轻量级 Headless MCP 内核与系统托盘图标。你可随时通过右上角系统托盘图标切换托管项目范围，或一键重新挂载唤起完整桌面工作台。",
    "tray.lwStdioLabel": "内置 Headless MCP 命令",
    "tray.enteredLightweightToast": "已释放桌面窗口并转入系统托盘轻量后台模式（纯 MCP）",
    "tray.wokeWorkbenchToast": "已从系统托盘重新挂载并唤起完整桌面工作台",
    "tray.mcpTestedToast": "已通过内置 Headless MCP 写入新事实",
    "settings.mcpBuiltinTitle": "内置 Headless MCP 服务与系统托盘轻量模式",
    "settings.mcpBuiltinDesc":
      "桌面端常驻系统托盘图标并内置完整 Headless MCP 引擎；切换至轻量模式或关闭窗口时将彻底释放 Desktop 窗口与 WebView 资源，仅保留后台 MCP 服务。",
    "settings.trayGroupTitle": "系统托盘与 MCP 托管配置",
    "settings.mcpScopeLabel": "MCP 托管项目范围",
    "settings.mcpScopeDesc": "默认允许外部 Agent 自主选择任意项目，也可锁定仅托管单个指定项目",
    "settings.trayBadgeModeLabel": "托盘图标旁状态显示",
    "settings.trayBadgeModeDesc": "自定义系统托盘图标旁附加显示的状态文字（默认仅显示图标）",
    "settings.trayBadgeNone": "不显示状态 (仅图标)",
    "settings.trayBadgeMode": "显示运行模式 (桌面 / MCP)",
    "settings.trayBadgeCalls": "显示 MCP 调用计数",
    "settings.trayBadgeStale": "显示待复核 (Stale) 节点数",
    "settings.trayBadgeProject": "显示当前托管项目名",
    "settings.trayMenuStatusLabel": "托盘菜单内显示状态摘要",
    "settings.trayMenuStatusDesc": "开启后在托盘右键菜单顶部额外显示当前运行模式与法庭指标",
    "settings.trayMenuStatusOff": "关闭 (保持极简菜单)",
    "settings.trayMenuStatusOn": "开启 (在菜单顶部显示状态)",
  },
  en: {
    "top.newProject": "+ Project",
    "top.aiWeave": "AI Copilot",
    "top.stageCanvas": "Spatial Canvas",
    "top.stagePreview": "Doc Editor",
    "top.drawerClosed": "Open",
    "top.drawerTemp": "Temp",
    "top.drawerPinned": "Pinned",
    "top.drawerTipClosed": "Hover to preview right drawer · Click for Temporary Expand",
    "top.drawerTipHover": "Hover preview (leave to close · click inside to keep open · click button for Temporary Expand)",
    "top.drawerTipTemp": "Mode: Temporary Expand (click outside to auto-close · click button to Pin)",
    "top.drawerTipPinned": "Mode: Pinned Expand (click button manually to close)",
    "top.synced": "Synced",
    "top.editing": "Editing...",
    "top.syncing": "Syncing...",
    "top.exportBtn": "Export",
    "help.legendTitle": "Node & Branch Legend",
    "help.controlsTitle": "Canvas Controls",
    "help.clickNode": "Highlight chain & jump to doc",
    "help.clickNodeKey": "Click Node",
    "help.dragNode": "Fine-tune position (auto-saved)",
    "help.dragNodeKey": "Drag Node",
    "help.rotate3d": "Orbit 3D camera",
    "help.panZoom": "Pan canvas / Smooth zoom",
    "help.shortcutsTitle": "Keyboard Shortcuts",
    "help.scAgent": "Toggle right AI Copilot",
    "help.scStage": "Switch Canvas / Doc Editor",
    "help.scDim": "Switch 2D / 2.5D / 3D mode",
    "help.scEsc": "Close dialog / Dismiss panel",
    "help.clickAway": "Click empty canvas to dismiss panel",
    "top.undo": "Undo",
    "theme.maquette": "Deep Cosmos",
    "theme.glass": "Celestial Sky",
    "theme.tabletop": "Cyber Metropolis",
    "theme.terrain": "Monument Oasis",
    "layout.dag": "Logical Hierarchy",
    "layout.chrono": "Chronological Order",
    "layout.radial": "Topic Hub",
    "layout.matrix": "Compact Grid",
    "layout.resetCustom": "Reset Custom Drag Positions",
    "layout.short.dag_layered": "Hierarchy",
    "layout.short.chronological": "Timeline",
    "layout.short.radial_hub": "Hub",
    "layout.short.compact_matrix": "Grid",
    "view.menuHeader": "Canvas View & Angle",
    "view.opt2d": "2D Canvas View",
    "view.opt3dIso": "3D View · Isometric",
    "view.opt3dLow": "3D View · Low Angle",
    "view.opt3dWest": "3D View · Side Angle",
    "view.opt3dTop": "3D View · Top Overview",
    "cmdk.title": "AI Copilot",
    "cmdk.placeholder":
      "Describe an event or decision (e.g. 2026-06-28 Decided with @Zhang to launch phase-2 plan, triggered by #f-102)...",
    "cmdk.submit": "Send / Run",
    "panel.doc": "Doc",
    "panel.agent": "Copilot",
    "agent.chat": "Chat",
    "agent.activity": "Activity",
    "agent.newThread": "New chat",
    "agent.focusMode": "Focus mode",
    "agent.collapse": "Collapse",
    "agent.ctxSlice": "Slice",
    "agent.addContext": "Add context (@ node, entity, or doc)",
    "agent.followCanvas": "Follow canvas",
    "agent.followCanvasTip": "When on, the node selected on the canvas becomes chat context",
    "agent.composerPlaceholder": "Ask anything, or describe what happened…",
    "agent.hintWeave": "Will write to",
    "agent.hintAsk": "Discuss only",
    "agent.hintSlash": "Type a command",
    "agent.hintToggle": "Click to switch: discuss / write",
    "agent.slashBtn": "Commands",
    "agent.mentionBtn": "Mention",
    "agent.modelLocal": "Built-in Model Off",
    "agent.send": "Send",
    "agent.popSlash": "Commands",
    "agent.popMention": "Add to context",
    "agent.mentionEntity": "Entity",
    "agent.mentionEmpty": "No matches",
    "agent.emptyTitle": "What would you like to explore?",
    "agent.emptyTip": "Type / for commands, @ to mention. Describing new progress records it into the current doc.",
    "agent.suggestStale": "{n} nodes need review — diagnose why",
    "agent.suggestSummary": "Summarize the core storyline",
    "agent.suggestWhatIf": "What if we took a different path at {id}?",
    "agent.suggestDistill": "Distill reusable principles from current progress",
    "agent.suggestEntity": "Trace @{e} across documents",
    "agent.traceSummary": "Recalled {n} nodes · {p} principles",
    "agent.traceWrite": "Wrote {id}",
    "agent.cardWritten": "Written to",
    "agent.undo": "Undo",
    "agent.undone": "Undone",
    "agent.cardBranch": "What-If Scenario Proposal",
    "agent.createBranch": "Create & switch",
    "agent.created": "created",
    "agent.viewOnCanvas": "View on canvas",
    "agent.backToMain": "Back to Mainline",
    "agent.mainUntouched": "Simulated independently — mainline documents stay untouched",
    "agent.cardDraft": "Principle draft",
    "agent.draftTitle": "Title",
    "agent.draftContent": "Statement & applicable conditions",
    "agent.draftSources": "Related nodes",
    "agent.draftWrite": "Save principle",
    "agent.draftEmpty": "Statement cannot be empty",
    "agent.unknownCommand": "Unknown command. Try:",
    "agent.weaveNeedsText": "Add the text to record after /weave.",
    "agent.activityEmpty": "No writes yet. External AI updates via MCP will appear here.",
    "agent.activityFocus": "Locate",
    "agent.activityDiscuss": "Discuss",
    "agent.sourceLocal": "local",
    "agent.followOn": "Auto-follow: on",
    "agent.followOff": "Auto-follow: off",
    "agent.copyCmd": "Copy config",
    "agent.copied": "Copied to clipboard",
    "agent.testTrigger": "Test",
    "agent.cmd.summary.desc": "Summarize the core storyline",
    "agent.cmd.stale.desc": "Inspect nodes needing review",
    "agent.cmd.entity.desc": "Trace @entities across documents",
    "agent.cmd.whatif.desc": "Create a parallel What-If scenario",
    "agent.cmd.distill.desc": "Draft and save a principle",
    "agent.cmd.weave.desc": "Record a new item into the current doc",
    "agent.cmd.extract.desc": "Extract a structured node from a note",
    "agent.saveToSource": "Save as Note",
    "source.savedToast": "Saved to source note",
    "settings.mcpSection": "Connect Your Existing AI Tools (Recommended)",
    "settings.mcpDesc": "No in-app API key needed. Copy the command or config below so your external AI assistant can read and update project documents directly.",
    "settings.mcpHintClaude": "Run this command in your terminal to connect",
    "settings.mcpHintCursor": "Paste into your Cursor or Windsurf mcp.json file",
    "settings.mcpHintCodex": "Pass this flag when launching Codex CLI",
    "settings.followLabel": "Auto-Follow External AI Updates",
    "settings.followDesc": "Automatically pan the canvas camera to nodes added or updated by external AI tools",
    "settings.followOn": "On",
    "settings.followOff": "Off",
    "sidebar.docs": "Documents",
    "sidebar.newDoc": "+ Document",
    "sidebar.newSource": "+ Note",
    "sidebar.groupCases": "CORE DOCUMENTS",
    "sidebar.groupSources": "NOTES & SOURCES",
    "sidebar.groupPrinciples": "PRINCIPLES",
    "doc.sourceBadge": "Notes & Sources · Free-form writing (excluded from canvas)",
    "doc.extractToCase": "Extract to Document",
    "doc.returnToCase": "Back to Document",
    "doc.sourceCitations": "Cited Sources",
    "sidebar.entities": "Entities",
    "sidebar.mutations": "History",
    "sidebar.settings": "Settings",
    "sidebar.ready": "Ready",
    "canvas.scopeHeader": "Document Scope",
    "canvas.allDocs": "All Docs",
    "canvas.currentDoc": "Current Doc",
    "canvas.overview": "Overview",
    "canvas.mode2d": "2D View",
    "canvas.mode3d": "3D View",
    "canvas.resetView": "Reset View",
    "legend.active": "Active",
    "legend.stale": "Needs Review",
    "legend.falsified": "Falsified",
    "legend.whatIf": "What-If",
    "legend.hint": "· Drag nodes to save position · Click to highlight chain · Shift+Drag to orbit",
    "legend.hint3d": "· Drag nodes to save position · Click to highlight chain · Shift+Drag to orbit",
    "legend.hint2d": "· Drag nodes to save position · Click to highlight chain & open Doc",
    "timeline.title": "Timeline",
    "timeline.tabTitle": "Timeline",
    "timeline.play": "Play",
    "timeline.pause": "Pause",
    "timeline.liveHead": "Latest",
    "timeline.liveTick": "Latest",
    "timeline.slicePrefix": "Viewing · ",
    "timeline.liveSummary": "Showing all current progress & conclusions",
    "timeline.tipLive": "Viewing latest state",
    "timeline.tipHistorical": "Viewing historical state · Click to return to latest",
    "timeline.vis": "Showing",
    "timeline.restored": "Valid then",
    "timeline.falsified": "Falsified",
    "timeline.unitItems": "",
    "drawer.fullView": "Full View",
    "drawer.collapse": "Collapse",
    "modal.newProjTitle": "New Project",
    "modal.newProjSubtitle": "Create an isolated workspace for documents, graphs, and scenarios",
    "modal.projId": "Project ID",
    "modal.projName": "Project Name",
    "modal.projMode": "Scenario Mode",
    "modal.projDesc": "Project Summary",
    "mode.tabUniversal": "Universal",
    "mode.tabHumanistic": "Self & People",
    "mode.tabStrategy": "Strategy & Truth",
    "mode.tabCreative": "Ideas & Story",
    "mode.universalCore": "Universal Core · Life Panorama",
    "mode.universalDesc": "All-in-one personal vault for any life event, reflection, or decision; freely mix preset tags or invent custom [Tags]",
    "mode.universalEntity": "@Person/Place/Domain · Custom Tags",
    "mode.decisionOs": "Self Mastery · Habit & Mindset Breakthrough",
    "mode.decisionOsDesc": "Overcome blind spots and reshape habits via Pain Point → Blind Spot → Experiment → Validation → Internalization",
    "mode.decisionOsEntity": "@Habit/Skill/Trigger",
    "mode.relationshipBond": "Relationship & People Insight",
    "mode.relationshipDesc": "Observe words and deeds over time to discern character, navigate friction, and set healthy boundaries",
    "mode.relationshipEntity": "@Person/Circle/Stage",
    "mode.kinshipChronicle": "Family Chronicle & Oral History",
    "mode.kinshipDesc": "Preserve elders' oral histories, verify family lore, and trace multi-generation lineage and heritage",
    "mode.kinshipEntity": "@Family/Generation/Place",
    "mode.ventureDecision": "Venture & Wealth Strategy",
    "mode.ventureDesc": "Navigate business deals, capital allocation, and high-stakes negotiations with clear risk boundaries",
    "mode.ventureEntity": "@Project/Asset/Counterparty",
    "mode.researchInquiry": "Deep Investigation & Due Diligence",
    "mode.researchDesc": "Investigate complex cases, medical/city due diligence, or industry research by cross-checking hard clues",
    "mode.researchEntity": "@Subject/Source/Dimension",
    "mode.knowledgeInquiry": "Reading & Philosophical Inquiry",
    "mode.inquiryDesc": "Connect reading excerpts, falsify outdated beliefs, and distill cross-book mental models",
    "mode.inquiryEntity": "@Book/Thesis/Author",
    "mode.narrativeEngine": "Story & Worldbuilding Engine",
    "mode.narrativeDesc": "Weave multi-thread stories, character arcs, foreshadowing clues, and world lore",
    "mode.narrativeEntity": "@Character/Faction/Place",
    "mode.adrArchitect": "System Architecture & Engineering",
    "modal.projImportMdLabel": "Batch Import Files or Directory (Optional · Multi-.md, Folders & Non-MD Assets)",
    "modal.projImportMdBtn": "Select Files",
    "modal.projImportDirBtn": "Import Directory",
    "modal.projImportMdEmpty": "Drop or select multiple .md files / folders; in-app AI automatically converts source notes into structured cases (with non-MD asset compatibility)",
    "modal.projImportMdClear": "Clear",
    "modal.projImportMdReady": "Selected {n} file(s) (sources & assets): {names}",
    "sidebar.aiConvert": "AI Convert",
    "modal.aiConvertTitle": "AI Auto-Convert Source Files",
    "modal.aiConvertSubtitle": "Automatically convert raw Markdown sources (sources/*.md) and linked attachments into structured causal cases (cases/*.md)",
    "modal.aiConvertOverwriteHint": "Some target case files already exist. Continuing will overwrite existing cases (a snapshot is recorded in mutation history for 1-click Undo).",
    "modal.aiConvertAddFilesBtn": "+ Import More Files",
    "modal.aiConvertAddDirBtn": "+ Import Directory",
    "modal.aiConvertSkipBtn": "Convert New Only",
    "modal.aiConvertOverwriteBtn": "Overwrite & Re-Convert with AI",
    "modal.aiConvertSuccessToast": "AI conversion complete and synced to structured cases",
    "modal.aiConvertNoSourcesToast": "No new unconverted source files found",
    "modal.exportTitle": "Batch Export Project & Source Files",
    "modal.exportSubtitle": "Export raw source files only (sources/*.md), or export the full multi-file project package with structured cases, principles, and non-MD assets",
    "modal.exportSourcesOnly": "Export Source Files Only (sources/*.md)",
    "modal.exportSourcesOnlyDesc": "Export only raw Markdown source notes without AI-derived cases or graph metadata",
    "modal.exportActiveDoc": "Export Active Document Only (.md)",
    "modal.exportActiveDocDesc": "Export only the currently open Markdown document",
    "modal.exportAllDocs": "Export Full Project Package (Includes Derived Content)",
    "modal.exportAllDocsDesc": "Batch-export sources/, structured cases/, principles/, and non-MD asset attachments",
    "modal.exportOptSources": "Include Source Files (sources/*.md)",
    "modal.exportOptDerived": "Include Derived Structured Content (cases/*.md · principles/*.md)",
    "modal.exportOptAssets": "Include Non-MD Attachments & Media Assets (assets/* · images/PDFs)",
    "modal.exportCopyBtn": "Copy Manifest & Content",
    "modal.exportConfirmBtn": "Batch Export Files",
    "modal.exportCopiedToast": "Copied export manifest and content to clipboard",
    "modal.exportDownloadedToast": "Batch-exported selected files",
    "modal.createBtn": "Create & Open Project",
    "modal.cancelBtn": "Cancel",
    "modal.newDocTitle": "New Document or Note",
    "modal.kindCaseTab": "Structured Document",
    "modal.kindSourceTab": "Free-Form Note",
    "modal.caseHint": "Automatically maps key nodes and connections onto the interactive canvas",
    "modal.sourceHint": "Jot down raw notes, ideas, or excerpts freely without cluttering the canvas",
    "modal.docTitleLabel": "Document Title",
    "modal.docSlugLabel": "File Path",
    "modal.docLinkedCaseLabel": "Linked Document",
    "modal.docSourceBodyLabel": "Initial Notes (Optional)",
    "modal.createCaseBtn": "Create Document",
    "modal.createSourceBtn": "Create Note",
    "settings.modalTitle": "Preferences",
    "settings.modalSubtitle": "Customize appearance, canvas layout, MCP AI integrations (Recommended), and built-in models",
    "settings.tabWorkspace": "General",
    "settings.tabMcp": "MCP Integration (Recommended)",
    "settings.tabByok": "Built-in Model (BYOK)",
    "settings.tabPlugins": "Plugins",
    "settings.pluginsThirdPartyTitle": "Plugin-First Architecture & Third-Party Extensions",
    "settings.pluginsThirdPartyDesc": "Extend left sidebar, bottom dock, right drawer, canvas linkage, editor tokens, and AI tools; enable the toggle to dynamically load plugins from any URL",
    "settings.pluginsEnableThirdParty": "Allow Third-Party Plugins",
    "settings.pluginsInstallFromUrl": "Load & Install from URL",
    "settings.pluginsQuickPresets": "Sample URLs:",
    "settings.groupGeneral": "Appearance & Language",
    "settings.groupGeneralDesc": "Customize interface language and overall canvas theme",
    "settings.groupSandbox": "Canvas & View Defaults",
    "settings.groupSandboxDesc": "Configure default node arrangement, connection line visibility, and group spacing",
    "settings.langLabel": "Interface Language",
    "settings.langDesc": "Choose the display language for menus, timeline, and interface labels",
    "settings.layoutLabel": "Default Node Layout",
    "settings.layoutDesc": "Choose how cards and nodes are automatically arranged on the canvas",
    "settings.themeLabel": "Canvas Theme",
    "settings.themeDesc": "Choose the color palette and visual style for the canvas and 3D views",
    "settings.edgeIntensityLabel": "Connection Line Visibility",
    "settings.edgeIntensityDesc": "Control how prominently links are displayed while browsing the canvas",
    "settings.edgeFocusReactive": "Smart Highlight",
    "settings.edgeMinimal": "Selected Node Only",
    "settings.edgeFull": "Always Show All Lines",
    "settings.paddingLabel": "Document Group Spacing",
    "settings.paddingDesc": "Adjust the breathing room around document groups on the canvas",
    "settings.padSpacious": "Spacious",
    "settings.padStandard": "Standard",
    "settings.padCompact": "Compact",
    "agent.hijackBadge": "MCP Recommended · Built-in Model Not Enabled",
    "agent.hijackTitle": "Connect Your AI Tools via MCP, or Enable a Built-in Model",
    "agent.hijackDesc": "We recommend connecting Claude Code, Cursor, or Codex CLI directly to this project via MCP without managing extra API keys. You can also enable a built-in model for in-app chat.",
    "agent.hijackMcpHeader": "RECOMMENDED · 1-CLICK COPY MCP CONFIG",
    "agent.hijackOpenMcp": "View MCP Setup Guide",
    "agent.hijackOpenMcpBtn": "View MCP Setup Guide",
    "agent.hijackFallbackHint": "Not using an external AI tool? Configure a built-in model to chat directly in the right panel.",
    "agent.hijackOpenByokBtn": "Configure Built-in Model (BYOK) →",
    "settings.byokSection": "Built-in AI Model (BYOK)",
    "settings.byokDesc": "Use your own API key or local model for in-app chat when not using external MCP tools",
    "settings.byokEnableFallbackLabel": "Enable Built-in AI Chat",
    "settings.byokEnableFallbackDesc": "When enabled and saved, you can chat directly in the right Copilot panel using your configured model",
    "settings.byokEnabledOff": "Enable Built-in Model",
    "settings.byokEnabledOn": "Enabled",
    "settings.byokEffectiveCaption": "MODEL STATUS",
    "settings.byokScopeGlobal": "Global Default",
    "settings.byokScopeGlobalTag": "All Projects",
    "settings.byokScopeProject": "Current Project",
    "settings.byokPolicyRowLabel": "Project Model Preference",
    "settings.byokPolicyRowDesc": "Use the global default model or configure a dedicated model for this project",
    "settings.byokPolicyInherit": "Use Global Default",
    "settings.byokPolicyInheritSub": "Reuse app-wide default settings without extra setup",
    "settings.byokPolicyCustom": "Custom for This Project",
    "settings.byokPolicyCustomSub": "Set a dedicated provider, endpoint, or model for this project",
    "settings.byokInheritedCardTitle": "This Project Uses the Global Default Configuration",
    "settings.byokJumpGlobalBtn": "Edit Global Default →",
    "settings.byokCopyFromGlobal": "Copy from Global Default",
    "settings.byokTargetFile": "All settings and API keys are stored locally on your device",
    "settings.byokOverrideLabel": "Use custom model settings for this project",
    "settings.byokProvider": "Model Provider",
    "settings.providerCompatTitle": "OpenAI-Compatible",
    "settings.providerCompatSub": "Ollama, DeepSeek, OpenRouter, or custom endpoint",
    "settings.providerOpenaiTitle": "OpenAI",
    "settings.providerOpenaiSub": "Official GPT-4.1 / o3 / o4-mini API",
    "settings.providerAnthropicTitle": "Anthropic",
    "settings.providerAnthropicSub": "Official Claude Sonnet / Opus API",
    "settings.providerOpenaiCompat": "OpenAI-Compatible",
    "settings.providerOpenai": "OpenAI",
    "settings.providerAnthropic": "Anthropic",
    "settings.byokModel": "Available Models (Click an added model tag to set it as active)",
    "settings.byokAddModelBtn": "+ Add Model",
    "settings.byokBaseUrl": "API Base URL",
    "settings.byokApiKeyLabel": "API Key",
    "settings.byokDirectKeyLabel": "API Key",
    "settings.byokKeyEnv": "API Key",
    "settings.byokSessionKey": "API Key",
    "settings.byokSaveBtn": "Save Settings",
    "settings.byokSaveProjectBtn": "Save Project Settings",
    "settings.byokApplyInheritBtn": "Revert to Global Default",
    "settings.byokSavedGlobal": "Global model settings saved",
    "settings.byokSavedProject": "Project model settings saved",
    "settings.byokSavedInherit": "Project reverted to global default settings",
    "ov.docs": "Documents",
    "ov.active": "Active Nodes",
    "ov.stale": "Needs Review",
    "ov.falsified": "Falsified",
    "ov.crossLinks": "Cross-Doc Links",
    "whatif.tabTitle": "What-If",
    "whatif.mainline": "Mainline",
    "whatif.mainBranch": "Mainline",
    "whatif.comparingAllBranch": "Comparing All",
    "whatif.simulatingPrefix": "Simulating · ",
    "whatif.mainSummary": "Viewing mainline · Compare or create parallel scenarios anytime",
    "whatif.overlayAllSummary": "Comparing mainline with all parallel scenarios",
    "whatif.hypothesisPrefix": "Hypothesis: ",
    "whatif.branchSummaryPrefix": "Scenario · ",
    "whatif.branchesLabel": "Scenarios",
    "whatif.noBranches": "No scenarios yet",
    "whatif.activeModeLabel": "Status",
    "whatif.modeMain": "Mainline · Auto-saved",
    "whatif.modeSandbox": "Safe Trial · Docs Untouched",
    "whatif.modeOverlayAll": "Comparing All Scenarios",
    "whatif.showAllBranches": "Compare All Scenarios",
    "whatif.showAllOnToast": "Comparing all What-If scenarios on canvas",
    "whatif.showAllOffToast": "Showing only the selected scenario",
    "whatif.switchedMainToast": "Returned to mainline",
    "whatif.createdToast": "Created What-If scenario",
    "whatif.newBranch": "+ New What-If",
    "whatif.mainDesc": "Mainline (auto-saved)",
    "whatif.promoteBtn": "Merge into Mainline",
    "whatif.discardBtn": "Discard",
    "whatif.promotedToast": "Merged scenario into mainline",
    "whatif.discardedToast": "Discarded What-If scenario",
    "whatif.canvasChipExisting": "WHAT-IF",
    "whatif.canvasChipCreate": "WHAT-IF",
    "whatif.canvasChipCtaSwitch": "Switch ↗",
    "whatif.canvasChipCtaCreate": "Branch +",
    "whatif.canvasChipCtaMain": "Mainline ↗",
    "whatif.canvasChipCtaStep": "+ Add Step",
    "whatif.addStepBtn": "+ Add Step",
    "whatif.sandboxBarBadge": "Safe Sandbox · Docs Untouched",
    "whatif.sandboxImpactFalsified": "Simulated Falsified",
    "whatif.sandboxImpactStale": "Cascade Stale",
    "whatif.stepEditBtn": "Edit",
    "whatif.stepDeleteBtn": "Delete",
    "whatif.stepAddedToast": "Added counterfactual step",
    "whatif.stepUpdatedToast": "Updated counterfactual step",
    "whatif.stepDeletedToast": "Removed counterfactual step",
    "whatif.stepModalTitle": "Add Counterfactual Step",
    "whatif.stepModalEditTitle": "Edit Counterfactual Step",
    "whatif.stepModalSubtitle": "Append downstream causal steps or simulate counterfactual falsification without altering Markdown files",
    "whatif.stepTargetLabel": "Upstream or Target Node",
    "whatif.stepRelationLabel": "Causal Relation & Polarity",
    "whatif.stepTypeLabel": "Step Type",
    "whatif.stepContentLabel": "Counterfactual Step Content",
    "whatif.stepSubmitBtn": "Apply to Sandbox",
    "whatif.stepSaveEditBtn": "Save Step Changes",
    "whatif.relCauses": "Causes (Positive · <- causes)",
    "whatif.relSupports": "Supports (Positive · <- supports)",
    "whatif.relDependsOn": "Depends On (Positive · -> depends_on)",
    "whatif.relFalsifies": "Falsifies (Negative · ! falsifies · Simulates Stale Cascade)",
    "whatif.relSupersedes": "Supersedes (Negative · ~ supersedes)",
    "whatif.typeDecision": "Decision [decision]",
    "whatif.typeOutcome": "Expected Outcome [outcome]",
    "whatif.typeNote": "Hypothesis / Note [note]",
    "whatif.typeFact": "Simulated Event [fact]",
    "whatif.modalTitle": "New What-If Scenario",
    "whatif.modalSubtitle": "Explore 'what if we made a different decision' from any node without altering mainline documents until you merge it",
    "whatif.pivotLabel": "Starting Node",
    "whatif.slugLabel": "Scenario ID",
    "whatif.hypothesisLabel": "Hypothesis (What if…)",
    "whatif.decisionLabel": "Alternative Action or Outcome",
    "whatif.submitBtn": "Create & Simulate",
    "diff.badge": "Changes",
    "diff.revertBtn": "Revert to Before",
    "diff.closeBtn": "Back to Editor",
    "diff.exitBtn": "Back to Editor",
    "diff.revertedToast": "Reverted to state before this change",
    "modal.whatifTitle": "New What-If Scenario",
    "modal.whatifHint": "Explore counterfactual scenarios safely without touching mainline documents until you merge them.",
    "modal.whatifPivotLabel": "Starting Node",
    "modal.whatifSlugLabel": "Scenario ID",
    "modal.whatifHypoLabel": "Hypothesis (What if…)",
    "modal.whatifDecisionLabel": "Alternative Action or Outcome",
    "modal.whatifCreateBtn": "Create & Simulate",
    "tray.modeWorkbench": "MCP Tray",
    "tray.modeLightweight": "Headless MCP",
    "tray.menuTitle": "System Tray · Built-in MCP",
    "tray.daemonActive": "MCP Running",
    "tray.daemonLightweight": "Headless MCP",
    "tray.switchToLightweight": "Switch to Lightweight Mode (Release Desktop)",
    "tray.switchToLightweightSub":
      "Destroy & release Desktop Window and WebView resources, keeping OS System Tray & MCP active",
    "tray.wakeWorkbench": "Wake Full Desktop Workbench",
    "tray.wakeWorkbenchSub": "Remount spatial canvas & editor window with latest background updates",
    "tray.activeProjectLabel": "Hosted Project Scope",
    "tray.scopeAll": "All Projects (Default · Agent Chooses)",
    "tray.mcpCallsLabel": "MCP Calls",
    "tray.lastCallPrefix": "Last call: ",
    "tray.testMcpCall": "Test External Agent Write",
    "tray.copyMcpCmd": "Copy MCP Config",
    "tray.undoLastWrite": "Undo Last MCP Write",
    "tray.openMcpSettings": "Open Settings...",
    "tray.lwBadge": "Lightweight Background Mode · Desktop Released to System Tray",
    "tray.lwGpuSuspended": "Desktop Released · MCP Kernel Only",
    "tray.lwTitle": "Desktop Window & WebView Released · OS System Tray & MCP Online",
    "tray.lwDesc":
      "Desktop GUI resources are released, running only the lightweight Headless MCP kernel and OS System Tray icon. Use the system tray menu to switch hosted project scope or remount the full desktop workbench anytime.",
    "tray.lwStdioLabel": "Built-in Headless MCP Command",
    "tray.enteredLightweightToast": "Released Desktop Window and switched to System Tray Lightweight MCP Mode",
    "tray.wokeWorkbenchToast": "Remounted and woke Full Desktop Workbench from System Tray",
    "tray.mcpTestedToast": "Executed built-in Headless MCP write",
    "settings.mcpBuiltinTitle": "Built-in Headless MCP & System Tray Lightweight Mode",
    "settings.mcpBuiltinDesc":
      "Desktop app displays a persistent OS system tray icon and embeds a Headless MCP server; switching to lightweight mode releases the entire Desktop window & WebView.",
    "settings.trayGroupTitle": "System Tray & MCP Hosting",
    "settings.mcpScopeLabel": "MCP Hosted Project Scope",
    "settings.mcpScopeDesc":
      "Allow external Agents to choose any project by default, or lock to a single specified project",
    "settings.trayBadgeModeLabel": "Tray Icon Status Display",
    "settings.trayBadgeModeDesc":
      "Customize status text displayed next to the system tray icon (icon only by default)",
    "settings.trayBadgeNone": "Hidden (Icon Only)",
    "settings.trayBadgeMode": "Runtime Mode (Desktop / MCP)",
    "settings.trayBadgeCalls": "MCP Call Count",
    "settings.trayBadgeStale": "Stale Node Count",
    "settings.trayBadgeProject": "Hosted Project Name",
    "settings.trayMenuStatusLabel": "Show Status Summary in Tray Menu",
    "settings.trayMenuStatusDesc":
      "Show runtime mode and court metrics at the top of the tray menu when enabled",
    "settings.trayMenuStatusOff": "Off (Keep Minimal Menu)",
    "settings.trayMenuStatusOn": "On (Show Status in Menu Header)",
  },
};

function t(key: string): string {
  return I18N[currentLang][key] ?? I18N.zh[key] ?? key;
}

const TIMELINE_SUMMARIES_I18N: Record<LangCode, Record<string, string>> = {
  zh: {
    "2026-06-17": "初始背景与基线记录",
    "2026-06-18": "关键假设与方案提出",
    "2026-06-19": "核心决策与资源投入",
    "2026-06-20": "关联事项推进",
    "2026-06-25": "阶段性结果确认",
    "2026-06-26": "关键假设推翻与影响排查",
    "2026-06-27": "应对措施与调整方案",
    "2026-06-28": "方案优化与结果确认",
    "2026-06-30": "复盘总结与经验沉淀",
  },
  en: {
    "2026-06-17": "Initial Context & Baseline",
    "2026-06-18": "Core Hypothesis & Proposal",
    "2026-06-19": "Key Decision & Commitment",
    "2026-06-20": "Downstream Follow-Through",
    "2026-06-25": "Milestone Outcome",
    "2026-06-26": "Hypothesis Invalidated & Review",
    "2026-06-27": "Response & Adjustment Plan",
    "2026-06-28": "Solution Finalized",
    "2026-06-30": "Retrospective & Takeaways",
  },
};

export function applyLanguage(lang: LangCode) {
  currentLang = lang;
  if (typeof document === "undefined") {
    syncPluginAgentToolsToPiRuntime();
    return;
  }
  document.documentElement.lang = lang === "zh" ? "zh-CN" : "en-US";

  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    const key = el.getAttribute("data-i18n");
    if (key) {
      const resolved = I18N[currentLang][key] ?? I18N.zh[key];
      if (resolved !== undefined) {
        el.textContent = resolved;
      }
    }
  });

  document.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]").forEach((el) => {
    const key = el.getAttribute("data-i18n-placeholder");
    if (key) {
      const resolved = I18N[currentLang][key] ?? I18N.zh[key];
      if (resolved !== undefined) {
        el.placeholder = resolved;
      }
    }
  });

  document.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => {
    const key = el.getAttribute("data-i18n-title");
    if (key) {
      const resolved = I18N[currentLang][key] ?? I18N.zh[key];
      if (resolved !== undefined) {
        el.title = resolved;
      }
    }
  });

  const langSelect = document.getElementById("lang-select") as HTMLSelectElement | null;
  if (langSelect) {
    langSelect.value = lang;
  }

  updateLegendHintText();
  syncSettingsSummaryPill();
  syncUnifiedToolbarDropdownUi();
  syncRightDrawerToggleBtn();
  syncByokSettingsAndRuntimeUi(false);
  syncWorkspaceUi();
  pluginHost?.syncDynamicDomSlots();
  pluginHost?.refreshActiveDynamicPanels(true);
  syncPluginAgentToolsToPiRuntime();
  renderProjectOverviewDrawer(true);
  renderSettingsPluginsManager();
  refreshAllCustomSelects();
  syncDrawerViewSegSlider(false);
  syncBottomDockTabSlider(false);
}

function syncSettingsSummaryPill() {
  if (typeof document === "undefined") return;
  const pill = document.getElementById("sidebar-settings-summary-pill");
  if (!pill) return;
  const langLabel = currentLang === "zh" ? "中文" : "EN";
  const algoLabel = isBuiltinLayoutAlgo(activeLayoutAlgo)
    ? t(`layout.short.${activeLayoutAlgo}`)
    : getLayoutDisplayLabel(activeLayoutAlgo);
  pill.textContent = `${langLabel} · ${algoLabel}`;
}

function updateLegendHintText() {
  if (typeof document === "undefined") return;
  const hintEl = document.querySelector<HTMLElement>('[data-i18n^="legend.hint"]');
  if (hintEl) {
    const key = activeViewMode === "3d" ? "legend.hint3d" : "legend.hint2d";
    hintEl.setAttribute("data-i18n", key);
    hintEl.textContent = t(key);
  }
}

const setNewlyWovenLinesEffect = StateEffect.define<number[]>();
const newlyWovenLinesField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setNewlyWovenLinesEffect)) {
        const builder: ReturnType<typeof Decoration.line>[] = [];
        const lineRanges: Array<{ from: number }> = [];
        for (const lineNum of e.value) {
          if (lineNum >= 1 && lineNum <= tr.state.doc.lines) {
            const lineObj = tr.state.doc.line(lineNum);
            lineRanges.push({ from: lineObj.from });
            builder.push(Decoration.line({ attributes: { class: "cm-ks-ai-woven-line" } }));
          }
        }
        deco = Decoration.set(
          lineRanges.map((r, i) => builder[i].range(r.from)),
          true,
        );
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

let SNAP: RuntimeSnapshot | null = null;
let editorView: EditorView | null = null;
let isApplyingRemoteDoc = false;
let lastLoadedFilePath = "";
let lastLoadedFullContent = "";
let currentRawFrontmatterBlock = "";
let currentFrontmatterLineCount = 0;
let showRawYamlDrawer = false;
let saveDebounceTimer: ReturnType<typeof setTimeout> | null = null;

// ── Unified Stage Mode ("canvas" ⇄ "preview") & Real-Width Content Container Drawer ──
export type RightDrawerExpandMode = "temporary" | "pinned";

export interface RightDrawerOpenState {
  stageMode: "canvas" | "preview";
  drawerState: "closed" | "expanded";
  isOpen: boolean;
  expandMode: RightDrawerExpandMode;
  lastExpandMode: RightDrawerExpandMode;
  hoverOpen: boolean;
  hoverClickedInside: boolean;
}

export type RightDrawerOpenAction =
  | "hover_enter"
  | "hover_leave_timeout"
  | "click_inside"
  | "click_outside"
  | "click_toggle_btn"
  | "expand_from_other"
  | "set_temporary"
  | "set_pinned"
  | "close";

let activeStageMode: "canvas" | "preview" = "canvas";
let canvasDrawerState: "closed" | "peek" | "expanded" = "expanded";
let rightDrawerState: RightDrawerOpenState = {
  stageMode: "canvas",
  drawerState: "expanded",
  isOpen: true,
  expandMode: "temporary",
  lastExpandMode: "temporary",
  hoverOpen: false,
  hoverClickedInside: false,
};
let rightDrawerHoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
let suppressRightDrawerHoverUntilLeave = false;
const RIGHT_DRAWER_STORAGE_KEY = "keystave_right_drawer_state_v2";

// ── Right Document Container width drag (`--drawer-w`, mirrored by `data-drawer-resizable` in the
//    served markup). Pulling a rail past `DRAWER_EXPAND_AT` expands the drawer live; dragging an
//    expanded drawer below `DRAWER_MIN_WIDTH` collapses it live back to a rail. Widths live in a
//    CSS custom property on `#unified-main-stage`, so the rail offsets stay pixel-exact. ──
const DRAWER_DEFAULT_WIDTH = 560;
const DRAWER_MIN_WIDTH = 300;
const DRAWER_MAX_WIDTH = 920;
const DRAWER_MAX_STAGE_RATIO = 0.72;
const DRAWER_EXPAND_AT = 360;
const DRAWER_TUCK_AT = 48;
const DRAWER_GRIP_HIT_ZONE = 8;
const DRAWER_RAIL_PEEK_WIDTH = 76;
const DRAWER_RAIL_CLOSED_WIDTH = 18;
let canvasDrawerWidth = DRAWER_DEFAULT_WIDTH;
let isResizingDrawer = false;

// ── Resizable & Collapsible Left Document Sidebar (`#obsidian-sidebar` & `#obsidian-ribbon`) ──
export type SidebarTabId = "docs" | "entities" | "mutations" | (string & {});
let pluginHost: KeystavePluginHost | null = null;
let pluginSpotlightSet: Set<string> | null = null;
export function getKeystavePluginHost(): KeystavePluginHost | null {
  return pluginHost;
}
const SIDEBAR_STORAGE_KEY = "keystave_left_sidebar_state_v1";
const SIDEBAR_MIN_WIDTH = 180;
const SIDEBAR_MAX_WIDTH = 420;
const SIDEBAR_DEFAULT_WIDTH = 248;
let sidebarWidthPx = SIDEBAR_DEFAULT_WIDTH;
let sidebarPinnedOpen = true;
let sidebarHoverOpen = false;
let isResizingSidebar = false;
let activeSidebarTab: SidebarTabId = "docs";

// ── Authoritative Zero-Gradient Chronograph Timeline State & Smooth Temporal Morph ──
let timelinePoints: TimelineKeyframePoint[] = [];
let timelinePlaying = false;
let timelinePlaybackSpeed = 1.0;
let timelinePlayTimer: ReturnType<typeof setInterval> | null = null;
let lastFrameDt = 1 / 60;

export interface NodeTemporalTransitionState {
  presence: number;
  pulse: number;
  accentHex: string;
}

const nodeTemporalStateMap = new Map<string, NodeTemporalTransitionState>();

// ── 3D Isometric Low-Poly Sandbox vs. 2D Workflow UX + Unified View Presets & Stage Zoom-Through Transition ──
let activeViewMode: "2d" | "3d" = "3d";
let activeViewPreset: ViewPresetId = "3d_iso";
let modeMorph = 1.0; // Smooth 0.0 (2D Workflow UX) <-> 1.0 (3D Low-Poly Sandbox)

export interface ViewDimensionTransitionState {
  fromMode: "2d" | "3d";
  toMode: "2d" | "3d";
  /** Normalized transition progress in `[0.0 .. 1.0]` (`1.0` = settled) */
  progress: number;
  isTransitioning: boolean;
  /** Outgoing layer depth scale around viewport center (`2D->3D` recedes `1.0 -> 0.925`; `3D->2D` expands `1.0 -> 1.075`) */
  fromScale: number;
  /** Incoming layer depth scale around viewport center (`2D->3D` descends `1.075 -> 1.0`; `3D->2D` rises `0.925 -> 1.0`) */
  toScale: number;
  /** Outgoing layer opacity `[1.0 -> 0.0]` */
  fromAlpha: number;
  /** Incoming layer opacity `[0.0 -> 1.0]` */
  toAlpha: number;
  /** Mid-transition atmospheric cloud/depth sheen intensity `[0.0 -> 0.14 -> 0.0]` (`sin(π * p)`) */
  cloudVeilAlpha: number;
}

export function evaluateViewDimensionTransitionMetrics(
  fromMode: "2d" | "3d",
  toMode: "2d" | "3d",
  rawProgress: number,
): ViewDimensionTransitionState {
  const progress = Math.max(0, Math.min(1, Number.isFinite(rawProgress) ? rawProgress : 1));
  if (fromMode === toMode || progress >= 0.999) {
    return {
      fromMode: toMode,
      toMode,
      progress: 1.0,
      isTransitioning: false,
      fromScale: 1.0,
      toScale: 1.0,
      fromAlpha: 0.0,
      toAlpha: 1.0,
      cloudVeilAlpha: 0.0,
    };
  }
  const easeOut = 1 - Math.pow(1 - progress, 3);
  const smoothP = progress * progress * (3 - 2 * progress);
  const depthDelta = 0.075;
  // 2D -> 3D dives downward into the 3D diorama (`2D: 1.0 -> 0.925`, `3D: 1.075 -> 1.0`).
  // 3D -> 2D ascends upward to the 2D workflow blueprint (`3D: 1.0 -> 1.075`, `2D: 0.925 -> 1.0`).
  const fromScale =
    toMode === "3d" ? 1.0 - depthDelta * easeOut : 1.0 + depthDelta * easeOut;
  const toScale =
    toMode === "3d"
      ? 1.0 + depthDelta - depthDelta * easeOut
      : 1.0 - depthDelta + depthDelta * easeOut;
  const toAlpha = smoothP;
  const fromAlpha = 1.0 - toAlpha;
  const cloudVeilAlpha = Math.sin(progress * Math.PI) * 0.14;
  return {
    fromMode,
    toMode,
    progress,
    isTransitioning: true,
    fromScale,
    toScale,
    fromAlpha,
    toAlpha,
    cloudVeilAlpha,
  };
}

export function stepViewDimensionTransition(
  prev: ViewDimensionTransitionState,
  targetMode: "2d" | "3d",
  dt: number,
  durationSec = 0.3,
): ViewDimensionTransitionState {
  const safeDuration = Math.max(0.08, durationSec);
  const safeDt = Number.isFinite(dt) ? Math.min(1.0, Math.max(0.0, dt)) : 0;
  if (targetMode !== prev.toMode) {
    if (prev.isTransitioning && prev.fromMode === targetMode) {
      // Mid-flight reversal (`2D->3D` reversed to `3D->2D` mid-transition): mirror progress `1 - p`
      const reversedStart = Math.max(0, Math.min(1, 1.0 - prev.progress));
      const nextP = Math.min(1.0, reversedStart + safeDt / safeDuration);
      return evaluateViewDimensionTransitionMetrics(prev.toMode, targetMode, nextP);
    }
    const nextP = Math.min(1.0, safeDt / safeDuration);
    return evaluateViewDimensionTransitionMetrics(prev.toMode, targetMode, nextP);
  }
  if (!prev.isTransitioning || prev.progress >= 0.999) {
    return evaluateViewDimensionTransitionMetrics(targetMode, targetMode, 1.0);
  }
  const stepDt = safeDt > 0 ? safeDt : 1 / 60;
  const nextP = Math.min(1.0, prev.progress + stepDt / safeDuration);
  return evaluateViewDimensionTransitionMetrics(prev.fromMode, prev.toMode, nextP);
}

export function computeZoomThroughLayerTransform(
  basePanX: number,
  basePanY: number,
  baseZoom: number,
  anchorScreenX: number,
  anchorScreenY: number,
  layerScale: number,
): { panX: number; panY: number; zoom: number } {
  const s = Number.isFinite(layerScale) && layerScale > 0 ? layerScale : 1.0;
  return {
    panX: anchorScreenX - (anchorScreenX - basePanX) * s,
    panY: anchorScreenY - (anchorScreenY - basePanY) * s,
    zoom: baseZoom * s,
  };
}

let viewDimTransitionState: ViewDimensionTransitionState =
  evaluateViewDimensionTransitionMetrics("3d", "3d", 1.0);
let transitionOutgoingPanX = 54;
let transitionOutgoingPanY = 38;
let transitionOutgoingZoom = 0.92;
let transitionOutgoingRig: KeystaveCameraRig3D | null = null;
let offscreenTransitionCanvas: HTMLCanvasElement | null = null;
let offscreenTransitionCtx: CanvasRenderingContext2D | null = null;

export function getCurrentViewDimensionTransitionState(): ViewDimensionTransitionState {
  return { ...viewDimTransitionState };
}
export type CanvasDocScopeMode = "project" | "file";
let canvasScope: CanvasDocScopeMode = "project";
let showProjectOverviewDrawer = false;
let overviewHoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
let lastOverviewRenderSignature = "";

export interface ProjectOverviewOpenState {
  hoverOpen: boolean;
  pinnedByClick: boolean;
  isOpen: boolean;
}

let projectOverviewState: ProjectOverviewOpenState = {
  hoverOpen: false,
  pinnedByClick: false,
  isOpen: false,
};

export function stepProjectOverviewOpenState(
  prev: ProjectOverviewOpenState,
  action: "hover_enter" | "hover_leave_timeout" | "click_toggle" | "dismiss",
): ProjectOverviewOpenState {
  if (action === "hover_enter") {
    return {
      hoverOpen: true,
      pinnedByClick: prev.pinnedByClick,
      isOpen: true,
    };
  }
  if (action === "hover_leave_timeout") {
    const nextPinned = prev.pinnedByClick;
    return {
      hoverOpen: false,
      pinnedByClick: nextPinned,
      isOpen: nextPinned,
    };
  }
  if (action === "click_toggle") {
    if (prev.pinnedByClick) {
      return {
        hoverOpen: false,
        pinnedByClick: false,
        isOpen: false,
      };
    }
    return {
      hoverOpen: true,
      pinnedByClick: true,
      isOpen: true,
    };
  }
  return {
    hoverOpen: false,
    pinnedByClick: false,
    isOpen: false,
  };
}

function applyProjectOverviewState(
  action: "hover_enter" | "hover_leave_timeout" | "click_toggle" | "dismiss",
) {
  projectOverviewState = stepProjectOverviewOpenState(projectOverviewState, action);
  showProjectOverviewDrawer = projectOverviewState.isOpen;
  const overviewBtn = document.getElementById("toggle-project-overview-btn");
  if (overviewBtn) {
    overviewBtn.classList.toggle("active", showProjectOverviewDrawer);
    overviewBtn.setAttribute("data-overview-open", showProjectOverviewDrawer ? "true" : "false");
    overviewBtn.setAttribute(
      "data-overview-pinned",
      projectOverviewState.pinnedByClick ? "true" : "false",
    );
  }
  renderProjectOverviewDrawer();
}

export interface BottomDockOpenState {
  hoverOpen: boolean;
  pinnedByClick: boolean;
  isOpen: boolean;
}

export type BottomDockOpenAction =
  | "hover_enter"
  | "hover_leave_timeout"
  | "click_inside"
  | "click_outside"
  | "dismiss";

let bottomDockOpenState: BottomDockOpenState = {
  hoverOpen: false,
  pinnedByClick: false,
  isOpen: false,
};
let bottomDockHoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
let activeBottomDockTab = "timeline";

export function stepBottomDockOpenState(
  prev: BottomDockOpenState,
  action: BottomDockOpenAction,
): BottomDockOpenState {
  if (action === "hover_enter") {
    return {
      hoverOpen: true,
      pinnedByClick: prev.pinnedByClick,
      isOpen: true,
    };
  }
  if (action === "hover_leave_timeout") {
    const nextPinned = prev.pinnedByClick;
    return {
      hoverOpen: false,
      pinnedByClick: nextPinned,
      isOpen: nextPinned,
    };
  }
  if (action === "click_inside") {
    return {
      hoverOpen: prev.hoverOpen,
      pinnedByClick: true,
      isOpen: true,
    };
  }
  return {
    hoverOpen: false,
    pinnedByClick: false,
    isOpen: false,
  };
}

export function resolveBottomDockTabSummary(
  activeTabId: string,
  summaries: Record<string, string | null | undefined>,
): { hasSummary: boolean; summaryText: string } {
  const raw = summaries[activeTabId];
  const summaryText = typeof raw === "string" ? raw.trim() : "";
  return {
    hasSummary: summaryText.length > 0,
    summaryText,
  };
}

export function setActiveBottomDockTab(tabId: string) {
  const prevTab = activeBottomDockTab;
  const normalizedTab = (tabId || "timeline").trim() || "timeline";
  activeBottomDockTab = normalizedTab;
  const dockEl = document.getElementById("aeon-scrubber-dock");
  if (dockEl) {
    dockEl.setAttribute("data-active-dock-tab", normalizedTab);
  }
  document
    .querySelectorAll<HTMLElement>("#bottom-dock-tabs [data-bottom-dock-tab]")
    .forEach((btn) => {
      const isMatch = btn.getAttribute("data-bottom-dock-tab") === normalizedTab;
      btn.classList.toggle("active", isMatch);
      btn.setAttribute("aria-selected", isMatch ? "true" : "false");
    });
  syncBottomDockTabSlider(true);
  document
    .querySelectorAll<HTMLElement>("#bottom-dock-content-drawer [data-bottom-dock-panel]")
    .forEach((panel) => {
      const isMatch = panel.getAttribute("data-bottom-dock-panel") === normalizedTab;
      panel.classList.toggle("active", isMatch);
      panel.hidden = !isMatch;
    });
  if (normalizedTab !== "what-if" && whatIfConfirmPopoverState.isOpen) {
    closeWhatIfConfirmPopover("dismiss");
  }
  const summaryContainer = document.getElementById("bottom-dock-summary");
  if (summaryContainer) {
    let matchedHasContent = false;
    summaryContainer
      .querySelectorAll<HTMLElement>("[data-bottom-dock-summary-for]")
      .forEach((slot) => {
        const isMatch = slot.getAttribute("data-bottom-dock-summary-for") === normalizedTab;
        slot.hidden = !isMatch;
        if (isMatch && (slot.textContent || "").trim().length > 0) {
          matchedHasContent = true;
        }
      });
    summaryContainer.setAttribute("data-has-summary", matchedHasContent ? "true" : "false");
  }
  if (prevTab !== normalizedTab) {
    pluginHost?.notifyTabLifecycle("bottomDock.tab", prevTab, "close");
  }
  pluginHost?.notifyTabLifecycle("bottomDock.tab", normalizedTab, "open");
  pluginHost?.notifyTabLifecycle("bottomDock.tab", normalizedTab, "activate");
  pluginHost?.refreshActiveDynamicPanels();
}

function applyBottomDockOpenState(action: BottomDockOpenAction) {
  bottomDockOpenState = stepBottomDockOpenState(bottomDockOpenState, action);
  if (!bottomDockOpenState.isOpen && whatIfConfirmPopoverState.isOpen) {
    closeWhatIfConfirmPopover("dismiss");
  }
  const dockEl = document.getElementById("aeon-scrubber-dock");
  if (dockEl) {
    dockEl.setAttribute("data-dock-open", bottomDockOpenState.isOpen ? "true" : "false");
    dockEl.setAttribute(
      "data-dock-pinned",
      bottomDockOpenState.pinnedByClick ? "true" : "false",
    );
  }
  const graphPane = document.getElementById("obsidian-graph-pane");
  if (graphPane) {
    graphPane.setAttribute("data-bottom-dock-open", bottomDockOpenState.isOpen ? "true" : "false");
  }
  if (!bottomDockOpenState.isOpen) {
    document.getElementById("timeline-hover-popover")?.classList.remove("visible");
  }
}

export function toggleCanvasDocScope(current: CanvasDocScopeMode): CanvasDocScopeMode {
  return current === "project" ? "file" : "project";
}

export function resolveActiveCanvasDocMatch(
  activeFilePath: string,
  vaultFiles: Array<{ id: string; rel_path: string; kind?: string }>,
  fallbackCaseId?: string | null,
): { activeRelPath: string; activeCaseId: string } {
  const cleanPath = (activeFilePath || "").trim();
  const stem = cleanPath
    .replace(/^cases\//, "")
    .replace(/^principles\//, "")
    .replace(/^sources\//, "")
    .replace(/\.md$/, "");
  const directMatch = vaultFiles.find(
    (f) => f.kind !== "source" && (f.rel_path === cleanPath || f.id === stem),
  );
  if (directMatch) {
    return { activeRelPath: directMatch.rel_path, activeCaseId: directMatch.id };
  }
  if (fallbackCaseId) {
    const fb = vaultFiles.find(
      (f) => f.kind !== "source" && (f.id === fallbackCaseId || f.rel_path === fallbackCaseId),
    );
    if (fb) {
      return { activeRelPath: fb.rel_path, activeCaseId: fb.id };
    }
  }
  const firstCanvasDoc = vaultFiles.find((f) => f.kind !== "source");
  return {
    activeRelPath: firstCanvasDoc?.rel_path ?? cleanPath,
    activeCaseId: firstCanvasDoc?.id ?? stem,
  };
}

export function evaluateCanvasDocScopeItem(
  scope: CanvasDocScopeMode,
  itemCaseId: string,
  itemRelPath: string | undefined,
  activeFilePath: string,
  vaultFiles: Array<{ id: string; rel_path: string; kind?: string }>,
  fallbackCaseId?: string | null,
): {
  isActiveDoc: boolean;
  isDimmedOtherDoc: boolean;
  isSelectable: boolean;
} {
  const { activeRelPath, activeCaseId } = resolveActiveCanvasDocMatch(
    activeFilePath,
    vaultFiles,
    fallbackCaseId,
  );
  const isActiveDoc =
    (Boolean(itemRelPath) && itemRelPath === activeRelPath) || itemCaseId === activeCaseId;
  const isDimmedOtherDoc = scope === "file" && !isActiveDoc;
  const isSelectable = !isDimmedOtherDoc;
  return {
    isActiveDoc,
    isDimmedOtherDoc,
    isSelectable,
  };
}

// ── Multi-Layout Algorithm, Edge/Particle Anti-Fatigue Mode, & 3D Territory Padding ──
let activeLayoutAlgo: LayoutAlgorithmId = "dag_layered";
let activeEdgeIntensity: EdgeIntensityMode = "focus_reactive";
let activeTerritoryPadding: TerritoryPaddingMode = "spacious";
let sidebarMutationExpanded = false;

// Smoothly interpolated world-space positions for nodes and territories when switching layout algorithms
const animatedNodePosMap = new Map<string, { wx: number; wy: number }>();
const animatedTerritoryBoundsMap = new Map<
  string,
  { minX: number; minY: number; maxX: number; maxY: number }
>();

// ── Item 4: Free Node & Territory Dragging + Automatic Persistence of Custom Layout Positions ──
const CUSTOM_POS_STORAGE_KEY = "keystave_custom_node_positions_v1";
const CUSTOM_TERRITORY_OFFSET_STORAGE_KEY = "keystave_custom_territory_offsets_v1";
const customNodePosMap = new Map<string, { wx: number; wy: number }>();
const customTerritoryOffsetMap = new Map<string, { dx: number; dy: number }>();

function loadCustomNodePositionsFromStorage() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const raw = window.localStorage.getItem(CUSTOM_POS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, { wx: number; wy: number }>;
      for (const [k, v] of Object.entries(parsed)) {
        if (v && typeof v.wx === "number" && typeof v.wy === "number") {
          customNodePosMap.set(k, { wx: v.wx, wy: v.wy });
        }
      }
    }
    const rawTerr = window.localStorage.getItem(CUSTOM_TERRITORY_OFFSET_STORAGE_KEY);
    if (rawTerr) {
      const parsedTerr = JSON.parse(rawTerr) as Record<string, { dx: number; dy: number }>;
      for (const [k, v] of Object.entries(parsedTerr)) {
        if (v && typeof v.dx === "number" && typeof v.dy === "number") {
          customTerritoryOffsetMap.set(k, { dx: v.dx, dy: v.dy });
        }
      }
    }
  } catch {
    // Ignore storage access errors in headless/sandbox environments
  }
}

function saveCustomNodePositionsToStorage() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const obj: Record<string, { wx: number; wy: number }> = {};
    for (const [k, v] of customNodePosMap.entries()) {
      obj[k] = v;
    }
    window.localStorage.setItem(CUSTOM_POS_STORAGE_KEY, JSON.stringify(obj));

    const terrObj: Record<string, { dx: number; dy: number }> = {};
    for (const [k, v] of customTerritoryOffsetMap.entries()) {
      terrObj[k] = v;
    }
    window.localStorage.setItem(CUSTOM_TERRITORY_OFFSET_STORAGE_KEY, JSON.stringify(terrObj));
  } catch {
    // Ignore storage write errors
  }
}

export function getCustomNodePosKey(
  cleanNodeId: string,
  branchId: string,
  mode: "2d" | "3d",
): string {
  const projId = SNAP?.active_project_id ?? "default";
  return `${projId}::${activeLayoutAlgo}::${mode}::${cleanNodeId}::${branchId}`;
}

export function getCustomTerritoryOffsetKey(caseId: string, mode: "2d" | "3d"): string {
  const projId = SNAP?.active_project_id ?? "default";
  return `${projId}::${activeLayoutAlgo}::${mode}::${caseId}`;
}

export interface TerritoryDragSnapshot {
  caseId: string;
  mode: "2d" | "3d";
  startOffsetDx: number;
  startOffsetDy: number;
  startCustomNodes: Array<{
    customKey: string;
    startWx: number;
    startWy: number;
  }>;
}

/**
 * Applies a world-space drag delta `(dWx, dWy)` to a territory's origin offset (`customTerritoryOffsetMap`)
 * AND to any nodes inside that territory that already have custom dragged positions (`customNodePosMap`),
 * so dragging a territory's title bar moves the entire territory and every node inside it as a cohesive unit.
 */
export function applyTerritoryDragDelta(
  snapshot: TerritoryDragSnapshot,
  dWx: number,
  dWy: number,
  territoryOffsetMap: Map<string, { dx: number; dy: number }> = customTerritoryOffsetMap,
  nodePosMap: Map<string, { wx: number; wy: number }> = customNodePosMap,
): { nextOffsetDx: number; nextOffsetDy: number } {
  const roundedDx = Math.round(dWx);
  const roundedDy = Math.round(dWy);
  const nextOffsetDx = snapshot.startOffsetDx + roundedDx;
  const nextOffsetDy = snapshot.startOffsetDy + roundedDy;
  const territoryKey = getCustomTerritoryOffsetKey(snapshot.caseId, snapshot.mode);
  territoryOffsetMap.set(territoryKey, {
    dx: nextOffsetDx,
    dy: nextOffsetDy,
  });
  for (const item of snapshot.startCustomNodes) {
    nodePosMap.set(item.customKey, {
      wx: item.startWx + roundedDx,
      wy: item.startWy + roundedDy,
    });
  }
  return { nextOffsetDx, nextOffsetDy };
}

/**
 * Hit-tests whether a cursor position hits a territory's draggable title header bar:
 * - In `3D` mode: when the exact 2D affine frame of `drawMinimalTerritoryCaption3D` is present
 *   (`headerOriginX`, `headerOriginY`, `headerTx`, `headerTy`, `headerBx`, `headerBy`), inverts the
 *   2×2 affine transform on `(worldMouseX, worldMouseY)` so the hit zone matches the rendered title pill
 *   with 0.00px offset across all zoom levels, pan offsets, territory world positions, and 3D camera angles.
 *   Falls back to the unprojected ground-plane top strip (`groundMinX .. groundMaxX`, `groundMinY .. groundMinY + 56`)
 *   when affine frame fields are omitted.
 * - In `2D` mode: checks the top header strip (`headerWx .. headerWx + headerWw`, `headerWy .. headerWy + headerWh`).
 */
export function hitTestTerritoryHeaderBox(
  box: {
    isSelectable: boolean;
    wx: number;
    wy: number;
    ww: number;
    wh: number;
    headerWx?: number;
    headerWy?: number;
    headerWw?: number;
    headerWh?: number;
    headerOriginX?: number;
    headerOriginY?: number;
    headerTx?: number;
    headerTy?: number;
    headerBx?: number;
    headerBy?: number;
    headerLocalMinX?: number;
    headerLocalMaxX?: number;
    headerLocalMinY?: number;
    headerLocalMaxY?: number;
    groundMinX?: number;
    groundMinY?: number;
    groundMaxX?: number;
    groundMaxY?: number;
  },
  worldMouseX: number,
  worldMouseY: number,
  mode: "2d" | "3d" = "2d",
  groundPt?: { wx: number; wy: number } | null,
): boolean {
  if (!box.isSelectable) return false;
  if (
    mode === "3d" &&
    typeof box.headerOriginX === "number" &&
    typeof box.headerOriginY === "number" &&
    typeof box.headerTx === "number" &&
    typeof box.headerTy === "number" &&
    typeof box.headerBx === "number" &&
    typeof box.headerBy === "number"
  ) {
    const det = box.headerTx * box.headerBy - box.headerBx * box.headerTy;
    if (Math.abs(det) > 1e-6) {
      const dx = worldMouseX - box.headerOriginX;
      const dy = worldMouseY - box.headerOriginY;
      const localX = (dx * box.headerBy - box.headerBx * dy) / det;
      const localY = (box.headerTx * dy - box.headerTy * dx) / det;
      const minX = box.headerLocalMinX ?? -7;
      const maxX = box.headerLocalMaxX ?? 180;
      const minY = box.headerLocalMinY ?? -2;
      const maxY = box.headerLocalMaxY ?? 26.5;
      return localX >= minX && localX <= maxX && localY >= minY && localY <= maxY;
    }
  }
  if (
    mode === "3d" &&
    groundPt &&
    typeof box.groundMinX === "number" &&
    typeof box.groundMinY === "number" &&
    typeof box.groundMaxX === "number" &&
    typeof box.groundMaxY === "number"
  ) {
    const headerBandDepth = 56;
    return (
      groundPt.wx >= box.groundMinX - 8 &&
      groundPt.wx <= box.groundMaxX + 8 &&
      groundPt.wy >= box.groundMinY - 10 &&
      groundPt.wy <= Math.min(box.groundMaxY, box.groundMinY + headerBandDepth)
    );
  }
  const hx = box.headerWx ?? box.wx;
  const hy = box.headerWy ?? box.wy;
  const hw = box.headerWw ?? box.ww;
  const hh = box.headerWh ?? 46;
  return (
    worldMouseX >= hx &&
    worldMouseX <= hx + hw &&
    worldMouseY >= hy &&
    worldMouseY <= hy + hh
  );
}

/**
 * Hit-tests whether a cursor position hits a counterfactual What-If swimlane's draggable title header:
 * - In `3D` mode: when the exact 2D affine frame of `drawMinimalSwimlaneCaption3D` (`Z = 1.2`) is present,
 *   inverts `(headerTx, headerTy, headerBx, headerBy)` on `(worldMouseX, worldMouseY)` for 0.00px-drift hit-testing
 *   across all camera yaw/pitch angles, zoom levels, and swimlane positions.
 * - In `2D` mode: checks the top header strip `[wx .. wx + ww] × [wy .. wy + wh]`.
 */
export function hitTestSwimlaneHeaderBox(
  box: {
    isSelectable?: boolean;
    wx: number;
    wy: number;
    ww: number;
    wh: number;
    headerOriginX?: number;
    headerOriginY?: number;
    headerTx?: number;
    headerTy?: number;
    headerBx?: number;
    headerBy?: number;
    headerLocalMinX?: number;
    headerLocalMaxX?: number;
    headerLocalMinY?: number;
    headerLocalMaxY?: number;
  },
  worldMouseX: number,
  worldMouseY: number,
  mode: "2d" | "3d" = "2d",
): boolean {
  if (box.isSelectable === false) return false;
  if (
    mode === "3d" &&
    typeof box.headerOriginX === "number" &&
    typeof box.headerOriginY === "number" &&
    typeof box.headerTx === "number" &&
    typeof box.headerTy === "number" &&
    typeof box.headerBx === "number" &&
    typeof box.headerBy === "number"
  ) {
    const det = box.headerTx * box.headerBy - box.headerBx * box.headerTy;
    if (Math.abs(det) > 1e-6) {
      const dx = worldMouseX - box.headerOriginX;
      const dy = worldMouseY - box.headerOriginY;
      const localX = (dx * box.headerBy - box.headerBx * dy) / det;
      const localY = (box.headerTx * dy - box.headerTy * dx) / det;
      const minX = box.headerLocalMinX ?? -7;
      const maxX = box.headerLocalMaxX ?? 180;
      const minY = box.headerLocalMinY ?? -2;
      const maxY = box.headerLocalMaxY ?? 26.5;
      return localX >= minX && localX <= maxX && localY >= minY && localY <= maxY;
    }
  }
  return (
    worldMouseX >= box.wx &&
    worldMouseX <= box.wx + box.ww &&
    worldMouseY >= box.wy &&
    worldMouseY <= box.wy + box.wh
  );
}

export function resetCustomDraggedPositions(announce = true) {
  const projId = SNAP?.active_project_id ?? "default";
  const prefix = `${projId}::${activeLayoutAlgo}::`;
  for (const key of Array.from(customNodePosMap.keys())) {
    if (key.startsWith(prefix)) {
      customNodePosMap.delete(key);
    }
  }
  for (const key of Array.from(customTerritoryOffsetMap.keys())) {
    if (key.startsWith(prefix)) {
      customTerritoryOffsetMap.delete(key);
    }
  }
  saveCustomNodePositionsToStorage();
  cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.7);
  if (announce) {
    showToast(t("layout.resetCustom"), "LAYOUT");
  }
}

// Camera-motion energy [0.0 .. 1.0] for 3D camera-reactive edge & particle reveal/fade micro-animation
let cameraMotionEnergy = 0.0;

// ── Item 5: Single-Node Selection vs Shift+Click Multi-Selection & Detail Card Pinning ──
// - Hovering (`hoveredNodeId`) floats & previews that single node's expanded detail card; moving the pointer away
//   automatically closes the detail card unless the node was pinned via `Shift + Click`.
// - Normal Click (`!shiftKey`) selects ONLY that single node (`selectedNodeIds = {id}`) and its direct incident
//   edges/particles without permanently pinning the expanded detail card after hover leaves (`pinnedDetailNodeIds = {}`).
// - `Shift + Click` (`shiftKey`) performs Multi-Selection (`多选`): adds/toggles the clicked node in `selectedNodeIds`
//   AND pins all selected nodes' expanded detail cards open (`pinnedDetailNodeIds`), NEVER lighting up unselected nodes!
let focusedNodeId: string | null = null;
let focusedChainMode = false;
const selectedNodeIds = new Set<string>();
const pinnedDetailNodeIds = new Set<string>();
let hoveredNodeId: string | null = null;
let hoveredTerritoryId: string | null = null;
let hoveredTerritoryHeaderId: string | null = null;
let hoveredSwimlaneHeaderKey: string | null = null;
let activelyDraggedSwimlaneKey: string | null = null;
let hoveredSourceChipKey: string | null = null;
let hoveredWhatIfChipKey: string | null = null;
let hoveredPluginChipKey: string | null = null;

export interface CanvasNodeSelectionState {
  selectedNodeIds: string[];
  pinnedDetailNodeIds: string[];
  focusedNodeId: string | null;
}

/**
 * Pure state machine for Normal Click vs `Shift + Click` multi-selection on the spatial canvas:
 * - Normal Click (`isShiftClick = false`):
 *   - Replaces selection with ONLY the clicked node (`selectedNodeIds = [cleanId]`).
 *   - Clears `pinnedDetailNodeIds = []` so the detail card auto-closes when pointer hover leaves.
 * - `Shift + Click` (`isShiftClick = true` — Multi-Select & Pin Detail Card `常驻`):
 *   - If `cleanId` is already selected AND already pinned, toggles it off (removes from `selectedNodeIds` and `pinnedDetailNodeIds`).
 *   - Otherwise, adds `cleanId` to `selectedNodeIds` (preserving any already-selected nodes for multi-selection)
 *     and pins all currently selected nodes in `pinnedDetailNodeIds` so their expanded detail cards remain open (`常驻`).
 *   - Never runs whole-graph BFS (`computeConnectedSubgraph`) — only explicitly selected nodes in `selectedNodeIds` are highlighted.
 */
export function applyCanvasNodeSelection(
  prev: CanvasNodeSelectionState,
  clickedNodeId: string | null,
  isShiftClick: boolean,
): CanvasNodeSelectionState {
  if (!clickedNodeId) {
    return {
      selectedNodeIds: [],
      pinnedDetailNodeIds: [],
      focusedNodeId: null,
    };
  }
  const cleanId = clickedNodeId.replace(/^#/, "");
  if (!isShiftClick) {
    return {
      selectedNodeIds: [cleanId],
      pinnedDetailNodeIds: [],
      focusedNodeId: cleanId,
    };
  }

  const nextSelected = new Set(prev.selectedNodeIds.map((id) => id.replace(/^#/, "")));
  const nextPinned = new Set(prev.pinnedDetailNodeIds.map((id) => id.replace(/^#/, "")));

  if (nextSelected.has(cleanId) && nextPinned.has(cleanId)) {
    nextSelected.delete(cleanId);
    nextPinned.delete(cleanId);
    const remaining = Array.from(nextSelected);
    return {
      selectedNodeIds: remaining,
      pinnedDetailNodeIds: Array.from(nextPinned),
      focusedNodeId: remaining.length > 0 ? remaining[remaining.length - 1] : null,
    };
  }

  nextSelected.add(cleanId);
  for (const id of nextSelected) {
    nextPinned.add(id);
  }
  return {
    selectedNodeIds: Array.from(nextSelected),
    pinnedDetailNodeIds: Array.from(nextPinned),
    focusedNodeId: cleanId,
  };
}

function getCurrentCanvasSelectionState(): CanvasNodeSelectionState {
  return {
    selectedNodeIds: Array.from(selectedNodeIds),
    pinnedDetailNodeIds: Array.from(pinnedDetailNodeIds),
    focusedNodeId,
  };
}

function syncCanvasSelectionState(next: CanvasNodeSelectionState) {
  selectedNodeIds.clear();
  for (const id of next.selectedNodeIds) {
    selectedNodeIds.add(id.replace(/^#/, ""));
  }
  pinnedDetailNodeIds.clear();
  for (const id of next.pinnedDetailNodeIds) {
    pinnedDetailNodeIds.add(id.replace(/^#/, ""));
  }
  focusedNodeId = next.focusedNodeId ? next.focusedNodeId.replace(/^#/, "") : null;
  focusedChainMode = pinnedDetailNodeIds.size > 0;
  if (pluginHost) {
    const selNode = focusedNodeId
      ? (SNAP?.scene.nodes.find((n) => n.node_id.replace(/^#/, "") === focusedNodeId) ?? null)
      : null;
    pluginHost.emitNodeSelect(Array.from(selectedNodeIds), selNode);
    pluginHost.refreshActiveDynamicPanels();
  }
}

function setSingleCanvasNodeSelection(nodeId: string | null, pinDetail = false) {
  if (!nodeId) {
    syncCanvasSelectionState({ selectedNodeIds: [], pinnedDetailNodeIds: [], focusedNodeId: null });
    return;
  }
  const cleanId = nodeId.replace(/^#/, "");
  syncCanvasSelectionState({
    selectedNodeIds: [cleanId],
    pinnedDetailNodeIds: pinDetail ? [cleanId] : [],
    focusedNodeId: cleanId,
  });
}

export interface NodeStructuralWeightProfile {
  cleanId: string;
  inDeg: number;
  outDeg: number;
  totalDeg: number;
  twoHopNeighborScore: number;
  crossDocEdgeCount: number;
  rawScore: number;
  /** Log-damped normalized centrality weight in `[0.0 .. 1.0]` */
  weight: number;
  /** 2D workflow card scale factor in `[0.95 .. 1.10]` */
  scale2d: number;
  /** 3D SDF sculpture & pedestal scale factor in `[0.88 .. 1.35]` */
  scale3d: number;
}

export interface EdgeWeightSalienceProfile {
  /** Geometric mean of endpoint weights (`sqrt(wS * wT)`): high when connecting two large hubs (Arterial Backbone) */
  backboneWeight: number;
  /** Max of endpoint weights (`max(wS, wT)`): high when touching at least one large hub */
  hubTouchWeight: number;
  /** Idle highlight boost in `[0.0 .. 0.28]` for unselected backbone/hub edges */
  idleHighlightBoost: number;
  /** Additional stroke width in `2D` (`px`) */
  widthBoost2d: number;
  /** Additional core stroke width in `3D` (`px`) */
  widthBoost3d: number;
}

/**
 * Evaluates structural centrality & neighborhood weight (`W_i in [0.0 .. 1.0]`) for every node in the scene:
 * 1. **1-Hop Weighted Degree (65%)**: Active positive edges (`1.0`), negative/falsified edges (`0.45`), plus `+0.5` cross-document bridge bonus.
 * 2. **2-Hop Neighborhood Density (25%)**: Sum of incident degrees of direct 1-hop neighbors (`0.35 * sum(deg(j))`), rewarding nodes embedded in dense relational clusters or bridging hubs.
 * 3. **Epistemic & Provenance Bonus (10%)**: Semantic weight for `principle` / `decision` / `outcome` nodes, `@source` citations, and `what-if/*` pivot branches.
 * 4. **Logarithmic Sub-Linear Saturation (`ln(1 + S_i) / ln(1 + S_ref)`)**: Prevents power-law super-hubs from exploding in size or overlapping neighboring cards.
 */
export function computeSceneNodeWeights(
  nodes: Array<{
    node_id: string;
    case_id?: string;
    node_type?: string;
    content?: string;
    sources?: string[];
  }>,
  edges: Array<{
    source_id: string;
    target_id: string;
    polarity?: string;
  }>,
  pivotBranchCountByNode?: ReadonlyMap<string, number>,
): Map<string, NodeStructuralWeightProfile> {
  const nodeCaseMap = new Map<string, string>();
  const adjMap = new Map<string, Set<string>>();
  const inDegMap = new Map<string, number>();
  const outDegMap = new Map<string, number>();
  const weightedDegMap = new Map<string, number>();
  const crossDocMap = new Map<string, number>();

  for (const n of nodes) {
    const cleanId = n.node_id.replace(/^#/, "");
    if (n.case_id) {
      nodeCaseMap.set(cleanId, n.case_id);
    }
    if (!adjMap.has(cleanId)) {
      adjMap.set(cleanId, new Set<string>());
    }
  }

  for (const e of edges) {
    const u = e.source_id.replace(/^#/, "");
    const v = e.target_id.replace(/^#/, "");
    if (!u || !v || u === v) continue;

    outDegMap.set(u, (outDegMap.get(u) ?? 0) + 1);
    inDegMap.set(v, (inDegMap.get(v) ?? 0) + 1);

    if (!adjMap.has(u)) adjMap.set(u, new Set<string>());
    if (!adjMap.has(v)) adjMap.set(v, new Set<string>());
    adjMap.get(u)!.add(v);
    adjMap.get(v)!.add(u);

    const isNeg = e.polarity === "negative" || e.polarity === "-";
    const baseEdgeW = isNeg ? 0.45 : 1.0;
    const uCase = nodeCaseMap.get(u);
    const vCase = nodeCaseMap.get(v);
    const isCrossDoc = Boolean(uCase && vCase && uCase !== vCase);
    const crossBonus = isCrossDoc ? 0.5 : 0.0;
    if (isCrossDoc) {
      crossDocMap.set(u, (crossDocMap.get(u) ?? 0) + 1);
      crossDocMap.set(v, (crossDocMap.get(v) ?? 0) + 1);
    }

    weightedDegMap.set(u, (weightedDegMap.get(u) ?? 0) + baseEdgeW + crossBonus);
    weightedDegMap.set(v, (weightedDegMap.get(v) ?? 0) + baseEdgeW + crossBonus);
  }

  const rawEntries: Array<{
    cleanId: string;
    inDeg: number;
    outDeg: number;
    totalDeg: number;
    twoHopNeighborScore: number;
    crossDocEdgeCount: number;
    rawScore: number;
  }> = [];

  let maxRawScore = 3.2;

  for (const n of nodes) {
    const cleanId = n.node_id.replace(/^#/, "");
    const inDeg = inDegMap.get(cleanId) ?? 0;
    const outDeg = outDegMap.get(cleanId) ?? 0;
    const totalDeg = inDeg + outDeg;
    const degScore = weightedDegMap.get(cleanId) ?? 0;

    // 2-hop neighborhood relational density: sum of (neighbor degree - 1) across direct neighbors.
    // Damped when `totalDeg <= 1` so a degree-1 leaf hanging off a major hub stays leaf-sized instead of inflating.
    const neighbors = adjMap.get(cleanId);
    let neighborDegSum = 0;
    if (neighbors) {
      for (const nb of neighbors) {
        const nbDeg = (inDegMap.get(nb) ?? 0) + (outDegMap.get(nb) ?? 0);
        neighborDegSum += Math.max(0, nbDeg - 1);
      }
    }
    const twoHopDamping = totalDeg <= 1 ? 0.15 : 1.0;
    const twoHopNeighborScore = neighborDegSum * 0.35 * twoHopDamping;

    // Semantic & provenance bonus
    const nType = (n.node_type ?? "").toLowerCase();
    const typeBonus =
      nType === "principle"
        ? 0.85
        : nType === "decision" || nType === "outcome"
          ? 0.45
          : nType === "hypothesis"
            ? 0.25
            : 0.0;
    const sourceCount =
      (Array.isArray(n.sources) ? n.sources.length : 0) +
      (n.content && n.content.includes("@source:") ? 1 : 0);
    const sourceBonus = Math.min(0.7, sourceCount * 0.35);
    const pivotCount = pivotBranchCountByNode?.get(cleanId) ?? 0;
    const pivotBonus = pivotCount > 0 ? Math.min(0.6, 0.35 + pivotCount * 0.15) : 0.0;
    const semanticScore = typeBonus + sourceBonus + pivotBonus;

    const effectiveDegScore = Math.max(0, degScore - 0.45);
    const rawScore = 0.65 * effectiveDegScore + 0.25 * twoHopNeighborScore + 0.10 * semanticScore;
    if (rawScore > maxRawScore) {
      maxRawScore = rawScore;
    }

    rawEntries.push({
      cleanId,
      inDeg,
      outDeg,
      totalDeg,
      twoHopNeighborScore,
      crossDocEdgeCount: crossDocMap.get(cleanId) ?? 0,
      rawScore,
    });
  }

  const denom = Math.log(1 + maxRawScore);
  const result = new Map<string, NodeStructuralWeightProfile>();
  for (const item of rawEntries) {
    const weight =
      denom > 1e-6 ? Math.max(0, Math.min(1, Math.log(1 + item.rawScore) / denom)) : 0;
    result.set(item.cleanId, {
      ...item,
      weight,
      scale2d: Number((0.95 + 0.15 * weight).toFixed(4)),
      scale3d: Number((0.88 + 0.47 * weight).toFixed(4)),
    });
  }
  return result;
}

/**
 * Computes structural salience of an edge based on the weights (`[0.0 .. 1.0]`) of its two endpoints:
 * - **Hub-to-Hub Arterial Backbone (`backboneWeight = sqrt(wS * wT)`)**: Both endpoints are high-weight hubs;
 *   receives strong line-width and idle brightness reinforcement.
 * - **Hub-to-Leaf Branch (`hubTouchWeight = max(wS, wT)`)**: Only one endpoint is a large hub;
 *   receives a modest root boost while tapering toward the leaf in `computeEdgeEndpointFadeProfile`.
 */
export function computeEdgeWeightSalience(
  sourceWeight: number,
  targetWeight: number,
): EdgeWeightSalienceProfile {
  const wS = Math.max(0, Math.min(1, Number.isFinite(sourceWeight) ? sourceWeight : 0));
  const wT = Math.max(0, Math.min(1, Number.isFinite(targetWeight) ? targetWeight : 0));
  const backboneWeight = Math.sqrt(wS * wT);
  const hubTouchWeight = Math.max(wS, wT);
  const idleHighlightBoost = backboneWeight * 0.22 + (hubTouchWeight - backboneWeight) * 0.06;
  const widthBoost2d = backboneWeight * 0.80 + hubTouchWeight * 0.22;
  const widthBoost3d = backboneWeight * 0.90 + hubTouchWeight * 0.25;
  return {
    backboneWeight,
    hubTouchWeight,
    idleHighlightBoost,
    widthBoost2d,
    widthBoost3d,
  };
}

export interface EdgeEndpointFadeProfile {
  startAlpha: number;
  midAlpha: number;
  endAlpha: number;
  sourceParticleWeight: number;
  targetParticleWeight: number;
  fadesTowardSource: boolean;
  fadesTowardTarget: boolean;
}

/**
 * Computes endpoint-aware alpha & particle fade profile along an edge (`t = 0` source -> `t = 1` target).
 * - When an edge connects a highlighted node to an unhighlighted node, the highlight effect smoothly
 *   fades out (`淡出`) along the edge toward the unhighlighted endpoint (`unhighlightedAlpha`), and comet
 *   particles dissolve (`0.0`) before reaching the unhighlighted endpoint.
 * - When both endpoints are highlighted (e.g. `Shift + Click` multi-selection or hover on the second endpoint),
 *   both ends stay at full `peakAlpha`.
 * - When neither endpoint is interactively highlighted (`activeSpan <= 0.05`) and optional node weights
 *   (`sourceNodeWeight`, `targetNodeWeight`) are provided:
 *   - **Hub-to-Hub Backbone (`wS` & `wT` both high)**: stays bright end-to-end.
 *   - **Hub-to-Leaf Branch (`|wS - wT| > 0.15`)**: brightens at the large hub's root and gently tapers toward
 *     the low-weight leaf so large hubs radiate energy without creating a cluttered "spiderweb hairball".
 */
export function computeEdgeEndpointFadeProfile(params: {
  sourceEmphMix: number;
  targetEmphMix: number;
  peakAlpha: number;
  unhighlightedAlpha?: number;
  temporalPresence?: number;
  sourceNodeWeight?: number;
  targetNodeWeight?: number;
}): EdgeEndpointFadeProfile {
  const sW = Math.max(0, Math.min(1, params.sourceEmphMix));
  const tW = Math.max(0, Math.min(1, params.targetEmphMix));
  const presence = Math.max(0, Math.min(1, params.temporalPresence ?? 1.0));
  const peak = Math.max(0, Math.min(1, params.peakAlpha));
  const floor = Math.min(peak, Math.max(0, Math.min(1, params.unhighlightedAlpha ?? 0.14)));

  const hasStructuralWeights =
    params.sourceNodeWeight !== undefined || params.targetNodeWeight !== undefined;
  const nodeWS = Math.max(0, Math.min(1, params.sourceNodeWeight ?? 0));
  const nodeWT = Math.max(0, Math.min(1, params.targetNodeWeight ?? 0));

  const activeSpan = Math.max(sW, tW);
  if (activeSpan <= 0.05 && hasStructuralWeights) {
    const wMax = Math.max(nodeWS, nodeWT);
    const sTaper = 1.0 - 0.36 * Math.max(0, wMax - nodeWS);
    const tTaper = 1.0 - 0.36 * Math.max(0, wMax - nodeWT);
    const startAlpha = Math.max(floor, peak * sTaper) * presence;
    const endAlpha = Math.max(floor, peak * tTaper) * presence;
    const midAlpha = (startAlpha * 0.5 + endAlpha * 0.5) * (1 - 0.08 * Math.abs(nodeWS - nodeWT));
    return {
      startAlpha,
      midAlpha,
      endAlpha,
      sourceParticleWeight: 0.72 + 0.28 * sTaper,
      targetParticleWeight: 0.72 + 0.28 * tTaper,
      fadesTowardSource: nodeWT > nodeWS + 0.25,
      fadesTowardTarget: nodeWS > nodeWT + 0.25,
    };
  }

  const sFloor = hasStructuralWeights ? Math.min(peak, floor + nodeWS * 0.08) : floor;
  const tFloor = hasStructuralWeights ? Math.min(peak, floor + nodeWT * 0.08) : floor;

  const startRaw = peak - (peak - sFloor) * (activeSpan - sW);
  const endRaw = peak - (peak - tFloor) * (activeSpan - tW);
  const startAlpha = startRaw * presence;
  const endAlpha = endRaw * presence;
  const midAlpha = (startAlpha * 0.5 + endAlpha * 0.5) * (1 - 0.12 * Math.abs(sW - tW));

  const sourceParticleWeight = activeSpan > 0.05 ? sW / activeSpan : 1.0;
  const targetParticleWeight = activeSpan > 0.05 ? tW / activeSpan : 1.0;

  return {
    startAlpha,
    midAlpha,
    endAlpha,
    sourceParticleWeight,
    targetParticleWeight,
    fadesTowardSource: tW > sW + 0.2,
    fadesTowardTarget: sW > tW + 0.2,
  };
}

export interface CanvasEdgeHighlightProfileInput {
  mode: "2d" | "3d";
  isDimmedOtherDoc: boolean;
  bothOtherDoc?: boolean;
  hasSelection: boolean;
  selectedCount: number;
  isSourceSelected: boolean;
  isTargetSelected: boolean;
  isSourceHovered: boolean;
  isTargetHovered: boolean;
  hasActiveSpotlight: boolean;
  sourceInSpotlight: boolean;
  targetInSpotlight: boolean;
  sourceSpotMix: number;
  targetSpotMix: number;
  sourceEmphMix: number;
  targetEmphMix: number;
  sourceTemporalPresence: number;
  targetTemporalPresence: number;
  sourceTemporalPulse: number;
  targetTemporalPulse: number;
  edgeBranchAlpha: number;
  backboneWeight: number;
  idleHighlightBoost: number;
  isWhatIf: boolean;
  edgeIntensity: EdgeIntensityMode;
  sourceNodeWeight?: number;
  targetNodeWeight?: number;
  prevHighlight?: number;
  prevParticle?: number;
}

export interface CanvasEdgeHighlightProfileResult {
  isBothSelected: boolean;
  isDirectSelected: boolean;
  isDirectHovered: boolean;
  bothInSpotlight: boolean;
  anyInSpotlight: boolean;
  edgeIncidentSpotMix: number;
  edgeTemporalPresence: number;
  targetHighlight: number;
  smoothHighlight: number;
  targetParticle: number;
  smoothParticle: number;
  peakEdgeAlpha: number;
  unhighlightedEdgeAlpha: number;
  fadeProfile: EdgeEndpointFadeProfile;
  drawRank: number;
}

/**
 * Evaluates incident-aware 2D & 3D edge highlighting, comet particle intensity, z-layer rank,
 * and endpoint fade-out profile:
 * - Selecting a single node (`A -> B` or `U -> A`) highlights all direct incident edges (`targetHighlight = 1.0`,
 *   `targetParticle = 1.0`) and smoothly fades out from `peakEdgeAlpha` at the selected node toward
 *   `unhighlightedEdgeAlpha` at the unselected neighbor.
 * - Multi-selecting (`Shift + Click`) lights up edges whose endpoints are both selected end-to-end (`1.0`),
 *   while one-sided incident edges highlight (`0.90`) with endpoint fade-out.
 * - Unrelated edges touching zero selected/spotlighted/hovered nodes dim cleanly into background context.
 */
export function evaluateCanvasEdgeHighlightProfile(
  input: CanvasEdgeHighlightProfileInput,
): CanvasEdgeHighlightProfileResult {
  const is3d = input.mode === "3d";
  const isBothSelected =
    !input.isDimmedOtherDoc &&
    input.hasSelection &&
    input.isSourceSelected &&
    input.isTargetSelected;
  const isDirectSelected =
    !input.isDimmedOtherDoc &&
    input.hasSelection &&
    (input.isSourceSelected || input.isTargetSelected);
  const isDirectHovered =
    !input.isDimmedOtherDoc && (input.isSourceHovered || input.isTargetHovered);
  const bothInSpotlight = input.sourceInSpotlight && input.targetInSpotlight;
  const anyInSpotlight = input.sourceInSpotlight || input.targetInSpotlight;

  const sSpot = Math.max(0, Math.min(1, input.sourceSpotMix));
  const tSpot = Math.max(0, Math.min(1, input.targetSpotMix));
  const edgeIncidentSpotMix = input.isDimmedOtherDoc
    ? 0.0
    : Math.max(sSpot, tSpot, isDirectHovered ? 0.72 : 0.0);

  const edgeTemporalPresence =
    Math.min(input.sourceTemporalPresence, input.targetTemporalPresence) *
    input.edgeBranchAlpha *
    (0.36 + 0.64 * edgeIncidentSpotMix);
  const edgeSlicePulse =
    Math.max(input.sourceTemporalPulse, input.targetTemporalPulse) * edgeIncidentSpotMix;

  let baseTargetHighlight: number;
  if (input.isDimmedOtherDoc) {
    baseTargetHighlight = 0.0;
  } else if (input.hasSelection) {
    if (isDirectSelected) {
      baseTargetHighlight = isBothSelected || input.selectedCount <= 1 ? 1.0 : 0.90;
    } else if (isDirectHovered) {
      baseTargetHighlight = 0.58 + input.backboneWeight * 0.12;
    } else {
      baseTargetHighlight = 0.0;
    }
  } else if (input.hasActiveSpotlight) {
    if (bothInSpotlight) {
      baseTargetHighlight = (is3d ? 0.80 : 0.78) + input.backboneWeight * 0.14;
    } else if (anyInSpotlight) {
      baseTargetHighlight = (is3d ? 0.68 : 0.66) + input.backboneWeight * 0.12;
    } else if (isDirectHovered) {
      baseTargetHighlight = 0.58 + input.backboneWeight * 0.12;
    } else {
      baseTargetHighlight = 0.0;
    }
  } else if (isDirectHovered) {
    baseTargetHighlight = (is3d ? 0.72 : 0.70) + input.backboneWeight * 0.14;
  } else {
    baseTargetHighlight =
      (is3d ? 0.32 : 0.30) + input.idleHighlightBoost + (input.isWhatIf ? 0.12 : 0);
  }

  const targetHighlight = input.isDimmedOtherDoc
    ? 0.0
    : Math.max(baseTargetHighlight, edgeSlicePulse * (is3d ? 0.75 : 0.72)) * edgeIncidentSpotMix;
  const smoothHighlight =
    input.prevHighlight === undefined
      ? targetHighlight
      : input.prevHighlight + (targetHighlight - input.prevHighlight) * 0.20;

  let baseTargetParticle: number;
  if (input.isDimmedOtherDoc) {
    baseTargetParticle = 0.0;
  } else if (input.hasSelection) {
    if (isDirectSelected) {
      baseTargetParticle =
        isBothSelected || input.selectedCount <= 1
          ? 1.0
          : input.edgeIntensity !== "minimal"
            ? 0.90
            : 0.0;
    } else if (isDirectHovered) {
      baseTargetParticle = input.edgeIntensity === "minimal" ? 0.0 : 0.62;
    } else {
      baseTargetParticle = 0.0;
    }
  } else if (input.hasActiveSpotlight) {
    if (bothInSpotlight) {
      baseTargetParticle = input.edgeIntensity === "minimal" ? 0.0 : is3d ? 0.84 : 0.82;
    } else if (anyInSpotlight) {
      baseTargetParticle = input.edgeIntensity === "minimal" ? 0.0 : is3d ? 0.72 : 0.70;
    } else if (isDirectHovered) {
      baseTargetParticle = input.edgeIntensity === "minimal" ? 0.0 : 0.62;
    } else {
      baseTargetParticle = 0.0;
    }
  } else if (isDirectHovered) {
    baseTargetParticle = is3d ? 0.72 : 0.70;
  } else if (input.edgeIntensity === "full") {
    baseTargetParticle = (is3d ? 0.54 : 0.50) + input.backboneWeight * 0.14;
  } else if (input.edgeIntensity === "minimal") {
    baseTargetParticle = 0.0;
  } else {
    baseTargetParticle = (is3d ? 0.34 : 0.32) + input.backboneWeight * 0.16;
  }

  const targetParticle = input.isDimmedOtherDoc
    ? 0.0
    : Math.max(baseTargetParticle, edgeSlicePulse * (is3d ? 0.88 : 0.85)) * edgeIncidentSpotMix;
  const smoothParticle =
    input.prevParticle === undefined
      ? targetParticle
      : input.prevParticle + (targetParticle - input.prevParticle) * 0.18;

  const peakEdgeAlpha = input.isDimmedOtherDoc
    ? is3d || input.bothOtherDoc
      ? 0.14
      : 0.22
    : 0.26 + smoothHighlight * 0.70;
  const unhighlightedEdgeAlpha = input.isDimmedOtherDoc
    ? 0.12
    : input.hasSelection || input.hasActiveSpotlight
      ? 0.18
      : 0.22;

  const effectiveSourceEmph = input.isDimmedOtherDoc
    ? 0.0
    : input.sourceEmphMix * Math.max(sSpot, input.isSourceHovered ? 0.85 : 0.0);
  const effectiveTargetEmph = input.isDimmedOtherDoc
    ? 0.0
    : input.targetEmphMix * Math.max(tSpot, input.isTargetHovered ? 0.85 : 0.0);

  const fadeProfile = computeEdgeEndpointFadeProfile({
    sourceEmphMix: effectiveSourceEmph,
    targetEmphMix: effectiveTargetEmph,
    peakAlpha: peakEdgeAlpha,
    unhighlightedAlpha: unhighlightedEdgeAlpha,
    temporalPresence: edgeTemporalPresence,
    sourceNodeWeight: input.sourceNodeWeight,
    targetNodeWeight: input.targetNodeWeight,
  });

  const drawRank =
    (isBothSelected
      ? 300
      : isDirectSelected
        ? 220
        : isDirectHovered
          ? 150
          : bothInSpotlight
            ? 120
            : anyInSpotlight
              ? 90
              : input.isDimmedOtherDoc
                ? 0
                : 20) +
    smoothHighlight * 10;

  return {
    isBothSelected,
    isDirectSelected,
    isDirectHovered,
    bothInSpotlight,
    anyInSpotlight,
    edgeIncidentSpotMix,
    edgeTemporalPresence,
    targetHighlight,
    smoothHighlight,
    targetParticle,
    smoothParticle,
    peakEdgeAlpha,
    unhighlightedEdgeAlpha,
    fadeProfile,
    drawRank,
  };
}

export function sampleEdgeFadeAlphaAtT(profile: EdgeEndpointFadeProfile, t: number): number {
  const clampedT = Math.max(0, Math.min(1, t));
  if (clampedT <= 0.5) {
    const u = clampedT * 2;
    const smoothU = u * u * (3 - 2 * u);
    return profile.startAlpha + (profile.midAlpha - profile.startAlpha) * smoothU;
  }
  const u = (clampedT - 0.5) * 2;
  const smoothU = u * u * (3 - 2 * u);
  return profile.midAlpha + (profile.endAlpha - profile.midAlpha) * smoothU;
}

export function sampleEdgeParticleWeightAtT(profile: EdgeEndpointFadeProfile, t: number): number {
  const clampedT = Math.max(0, Math.min(1, t));
  const smoothT = clampedT * clampedT * (3 - 2 * clampedT);
  return (
    profile.sourceParticleWeight +
    (profile.targetParticleWeight - profile.sourceParticleWeight) * smoothT
  );
}

export function hexToRgba(hex: string, alpha: number): string {
  const clampedAlpha = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1));
  const clean = hex.replace("#", "").trim();
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `rgba(${r}, ${g}, ${b}, ${clampedAlpha.toFixed(3)})`;
    }
  }
  return hex;
}

export interface EdgeEndpointColorPair {
  startHex: string;
  midHex: string;
  endHex: string;
}

export interface ResolveEdgeEndpointColorsInput {
  theme: string;
  prevTheme?: string;
  themeMix?: number;
  isDimmed?: boolean;
  isNeg?: boolean;
  isWhatIf?: boolean;
  branchId?: string;
  sourceAccentHex?: string;
  targetAccentHex?: string;
}

/**
 * Resolves unified endpoint & midpoint colors for causal edges in both 2D and 3D modes so
 * edges and their connected nodes always share a coherent visual identity across all 4 themes:
 * - Dimmed (outside active file scope): `#52525B`
 * - Negative (`! falsifies` / `! supersedes`): `#F43F5E` (matches falsified node `#F43F5E`)
 * - Counterfactual (`what-if/*`): branch palette `accentHex` (matches what-if node `accentHex`)
 * - Positive mainline edges: smooth gradient from source node's live `smoothAccent` (`startHex`)
 *   to target node's live `smoothAccent` (`endHex`), defaulting to the active theme's node accent
 *   (`maquette` `#38BDF8`, `glass` `#10B981`, `tabletop` `#06B6D4`, `terrain` `#14B8A6`).
 */
export function resolveEdgeEndpointColors(
  input: ResolveEdgeEndpointColorsInput,
): EdgeEndpointColorPair {
  if (input.isDimmed) {
    return { startHex: "#52525B", midHex: "#52525B", endHex: "#52525B" };
  }
  if (input.isNeg) {
    return { startHex: "#F43F5E", midHex: "#F43F5E", endHex: "#F43F5E" };
  }
  if (input.isWhatIf) {
    const wiHex = getWhatIfBranchVisualToken(input.branchId ?? "what-if/default").accentHex;
    return { startHex: wiHex, midHex: wiHex, endHex: wiHex };
  }
  const mix = input.themeMix ?? 1.0;
  const fromTheme = input.prevTheme ?? input.theme;
  const themeDefaultHex =
    mix < 0.999 && fromTheme !== input.theme
      ? lerpHexColor(
          statusAccentColor("active", "main", fromTheme),
          statusAccentColor("active", "main", input.theme),
          mix,
        )
      : statusAccentColor("active", "main", input.theme);
  const startHex = input.sourceAccentHex || themeDefaultHex;
  const endHex = input.targetAccentHex || themeDefaultHex;
  const midHex = startHex === endHex ? startHex : lerpHexColor(startHex, endHex, 0.5);
  return { startHex, midHex, endHex };
}

function createEdgeGradientOrColor(
  ctx: CanvasRenderingContext2D,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  colors: string | EdgeEndpointColorPair,
  profile: EdgeEndpointFadeProfile,
  alphaScale = 1.0,
): string | CanvasGradient {
  const startHex = typeof colors === "string" ? colors : colors.startHex;
  const midHex = typeof colors === "string" ? colors : colors.midHex;
  const endHex = typeof colors === "string" ? colors : colors.endHex;
  const a0 = profile.startAlpha * alphaScale;
  const aMid = profile.midAlpha * alphaScale;
  const a1 = profile.endAlpha * alphaScale;
  if (
    typeof ctx.createLinearGradient !== "function" ||
    (Math.abs(a0 - a1) < 0.012 && startHex === endHex) ||
    Math.hypot(endX - startX, endY - startY) < 1
  ) {
    return hexToRgba(midHex, (a0 + a1) * 0.5);
  }
  const grad = ctx.createLinearGradient(startX, startY, endX, endY);
  grad.addColorStop(0.0, hexToRgba(startHex, a0));
  grad.addColorStop(0.5, hexToRgba(midHex, aMid));
  grad.addColorStop(1.0, hexToRgba(endHex, a1));
  return grad;
}
const nodeHoverLiftMap = new Map<string, number>();
const nodeSpotlightMixMap = new Map<string, number>();
const nodeEmphasisMixMap = new Map<string, number>();
const nodeInfoExpandMap = new Map<string, number>();
const edgeHighlightMixMap = new Map<string, number>();
const edgeParticleMixMap = new Map<string, number>();
const territoryFocusAlphaMap = new Map<string, number>();

// Memoized CJK text wrapping cache in logical world units -> 100% eliminates zoom text jitter!
const textWrapCache = new Map<string, string[]>();

// Critically damped spring camera state + 2.5D/3D Sandbox Orbit Yaw / Pitch
let panX = 54;
let panY = 38;
let targetPanX = 54;
let targetPanY = 38;
let panVelX = 0;
let panVelY = 0;
let zoom = 0.92;
let targetZoom = 0.92;
let logZoomVelocity = 0;
let zoomAnchorScreenX = 640;
let zoomAnchorScreenY = 400;
let zoomPivotAroundCursor = true;
let isCameraResettingOrbit = false;
let orbitPivotLock: {
  wx: number;
  wy: number;
  wz: number;
  anchorScreenX: number;
  anchorScreenY: number;
} | null = null;

let cameraYaw = -0.14;
let targetCameraYaw = -0.14;
let cameraPitch = 0.72;
let targetCameraPitch = 0.72;

// ── Canvas Camera Viewport Persistence (`panX`, `panY`, `zoom`, 3D Orbit, View Mode & Layout) ──
const CANVAS_VIEWPORT_STORAGE_KEY = "keystave_canvas_viewport_state_v1";

export interface CanvasViewportPersistedState {
  panX: number;
  panY: number;
  zoom: number;
  cameraYaw: number;
  cameraPitch: number;
  viewMode: "2d" | "3d";
  viewPreset: ViewPresetId;
  layoutAlgo: LayoutAlgorithmId;
}

const persistedProjectViewportMap = new Map<string, CanvasViewportPersistedState>();
let lastRestoredViewportProjectId: string | null = null;

/**
 * Computes the exact settled camera state `(panX, panY, zoom, cameraYaw, cameraPitch, viewMode, viewPreset, layoutAlgo)`.
 * When a cursor-anchored wheel/pinch zoom spring is in flight (`zoomPivotAroundCursor && zoom !== targetZoom`),
 * solves the exact telescoping limit `anchor - (anchor - targetPan) * (targetZoom / zoom)` so saving mid-scroll
 * persists the exact final destination at `targetZoom` with 0.00px drift.
 */
export function getCurrentSettledCanvasViewportState(): CanvasViewportPersistedState {
  const safeZoom = Math.max(0.1, Math.min(2.1, Number.isFinite(targetZoom) ? targetZoom : 0.92));
  let settledPanX = Number.isFinite(targetPanX) ? targetPanX : 54;
  let settledPanY = Number.isFinite(targetPanY) ? targetPanY : 38;
  if (
    zoomPivotAroundCursor &&
    Number.isFinite(zoom) &&
    zoom > 1e-4 &&
    Math.abs(safeZoom - zoom) > 1e-6
  ) {
    const ratio = safeZoom / zoom;
    settledPanX = zoomAnchorScreenX - (zoomAnchorScreenX - settledPanX) * ratio;
    settledPanY = zoomAnchorScreenY - (zoomAnchorScreenY - settledPanY) * ratio;
  }
  const safePitch = Math.max(
    0.38,
    Math.min(0.95, Number.isFinite(targetCameraPitch) ? targetCameraPitch : 0.72),
  );
  const safeYaw = Number.isFinite(targetCameraYaw) ? targetCameraYaw : -0.14;
  return {
    panX: Math.round(settledPanX * 100) / 100,
    panY: Math.round(settledPanY * 100) / 100,
    zoom: Math.round(safeZoom * 10000) / 10000,
    cameraYaw: Math.round(safeYaw * 10000) / 10000,
    cameraPitch: Math.round(safePitch * 10000) / 10000,
    viewMode: activeViewMode,
    viewPreset: activeViewPreset,
    layoutAlgo: activeLayoutAlgo,
  };
}

export let pendingPersistedPluginLayoutAlgo: string | null = null;

export function applyPersistedCanvasViewportState(
  state: Partial<CanvasViewportPersistedState>,
): CanvasViewportPersistedState {
  if (typeof state.panX === "number" && Number.isFinite(state.panX)) {
    panX = state.panX;
    targetPanX = state.panX;
    panVelX = 0;
  }
  if (typeof state.panY === "number" && Number.isFinite(state.panY)) {
    panY = state.panY;
    targetPanY = state.panY;
    panVelY = 0;
  }
  if (typeof state.zoom === "number" && Number.isFinite(state.zoom)) {
    const clampedZoom = Math.max(0.1, Math.min(2.1, state.zoom));
    zoom = clampedZoom;
    targetZoom = clampedZoom;
    logZoomVelocity = 0;
  }
  if (typeof state.cameraYaw === "number" && Number.isFinite(state.cameraYaw)) {
    cameraYaw = state.cameraYaw;
    targetCameraYaw = state.cameraYaw;
  }
  if (typeof state.cameraPitch === "number" && Number.isFinite(state.cameraPitch)) {
    const clampedPitch = Math.max(0.38, Math.min(0.95, state.cameraPitch));
    cameraPitch = clampedPitch;
    targetCameraPitch = clampedPitch;
  }
  if (state.viewMode === "2d" || state.viewMode === "3d") {
    activeViewMode = state.viewMode;
    modeMorph = activeViewMode === "3d" ? 1.0 : 0.0;
    viewDimTransitionState = evaluateViewDimensionTransitionMetrics(
      activeViewMode,
      activeViewMode,
      1.0,
    );
  }
  transitionOutgoingPanX = panX;
  transitionOutgoingPanY = panY;
  transitionOutgoingZoom = zoom;
  if (
    state.viewPreset === "2d_workflow" ||
    state.viewPreset === "3d_iso" ||
    state.viewPreset === "3d_low" ||
    state.viewPreset === "3d_west" ||
    state.viewPreset === "3d_top"
  ) {
    activeViewPreset = state.viewPreset;
  }
  if (state.layoutAlgo) {
    if (
      state.layoutAlgo === "dag_layered" ||
      state.layoutAlgo === "chronological" ||
      state.layoutAlgo === "radial_hub" ||
      state.layoutAlgo === "compact_matrix" ||
      Boolean(pluginHost?.layoutAlgorithms.has(state.layoutAlgo))
    ) {
      activeLayoutAlgo = state.layoutAlgo;
      pendingPersistedPluginLayoutAlgo = null;
    } else {
      pendingPersistedPluginLayoutAlgo = state.layoutAlgo;
    }
  }
  orbitPivotLock = null;
  isCameraResettingOrbit = false;
  activeSandboxCameraRig = new KeystaveCameraRig3D({
    yaw: cameraYaw,
    pitch: cameraPitch,
    lookAtX: activeSandboxLookAtX,
    lookAtY: activeSandboxLookAtY,
    orthoBlend: 0.42,
    aspectRatio: 16 / 9,
  });

  if (typeof document !== "undefined") {
    const zoomLabel = document.getElementById("canvas-zoom-label");
    if (zoomLabel) {
      zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    }
    const settingsLayoutSelect = document.getElementById(
      "settings-layout-select",
    ) as HTMLSelectElement | null;
    if (settingsLayoutSelect) {
      settingsLayoutSelect.value = activeLayoutAlgo;
    }
    syncUnifiedToolbarDropdownUi();
  }
  return getCurrentSettledCanvasViewportState();
}

export function saveCanvasViewportStateToStorage(projectId?: string): CanvasViewportPersistedState {
  const state = getCurrentSettledCanvasViewportState();
  const projId = projectId ?? SNAP?.active_project_id ?? lastRestoredViewportProjectId ?? "default";
  persistedProjectViewportMap.set(projId, state);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const byProjectObj: Record<string, CanvasViewportPersistedState> = {};
      for (const [k, v] of persistedProjectViewportMap.entries()) {
        byProjectObj[k] = v;
      }
      window.localStorage.setItem(
        CANVAS_VIEWPORT_STORAGE_KEY,
        JSON.stringify({
          lastActive: state,
          byProject: byProjectObj,
        }),
      );
    }
  } catch {
    // Ignore storage write errors in restricted/headless environments
  }
  return state;
}

export function loadCanvasViewportStateFromStorage(
  projectId?: string,
): CanvasViewportPersistedState | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(CANVAS_VIEWPORT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          lastActive?: Partial<CanvasViewportPersistedState>;
          byProject?: Record<string, Partial<CanvasViewportPersistedState>>;
        };
        if (parsed.byProject && typeof parsed.byProject === "object") {
          for (const [k, v] of Object.entries(parsed.byProject)) {
            if (v && typeof v.panX === "number" && typeof v.panY === "number" && typeof v.zoom === "number") {
              persistedProjectViewportMap.set(k, {
                panX: v.panX,
                panY: v.panY,
                zoom: v.zoom,
                cameraYaw: typeof v.cameraYaw === "number" ? v.cameraYaw : -0.14,
                cameraPitch: typeof v.cameraPitch === "number" ? v.cameraPitch : 0.72,
                viewMode: v.viewMode === "2d" ? "2d" : "3d",
                viewPreset: v.viewPreset ?? "3d_iso",
                layoutAlgo: v.layoutAlgo ?? "dag_layered",
              });
            }
          }
        }
        const targetId = projectId ?? SNAP?.active_project_id;
        if (targetId && persistedProjectViewportMap.has(targetId)) {
          lastRestoredViewportProjectId = targetId;
          return applyPersistedCanvasViewportState(persistedProjectViewportMap.get(targetId)!);
        }
        if (!targetId && parsed.lastActive && typeof parsed.lastActive.zoom === "number") {
          return applyPersistedCanvasViewportState(parsed.lastActive);
        }
      }
    }
  } catch {
    // Ignore storage read errors
  }
  const fallbackId = projectId ?? SNAP?.active_project_id;
  if (fallbackId && persistedProjectViewportMap.has(fallbackId)) {
    lastRestoredViewportProjectId = fallbackId;
    return applyPersistedCanvasViewportState(persistedProjectViewportMap.get(fallbackId)!);
  }
  return null;
}

export function restoreOrFitProjectCanvasViewport(
  projectId: string,
  overrideViewportW?: number,
  overrideViewportH?: number,
): CanvasViewportPersistedState {
  const existing =
    persistedProjectViewportMap.get(projectId) ?? loadCanvasViewportStateFromStorage(projectId);
  if (existing) {
    lastRestoredViewportProjectId = projectId;
    return applyPersistedCanvasViewportState(existing);
  }
  lastRestoredViewportProjectId = projectId;
  resetCameraViewAndFit(true, overrideViewportW, overrideViewportH);
  // Snap immediately on first project visit so saved state reflects the centered fit
  panX = targetPanX;
  panY = targetPanY;
  zoom = targetZoom;
  return saveCanvasViewportStateToStorage(projectId);
}

/**
 * Headless test harness hook for exercising deterministic camera framing (`resetCameraViewAndFit`,
 * `focusWhatIfScenarioOnCanvas`, `centerCameraOnNode`, `centerCameraOnTerritory`, and first-visit
 * project auto-fit) against synthetic multi-territory & `what-if` snapshots without DOM mocks.
 */
export function setHeadlessTestSnapshot(
  snap: RuntimeSnapshot | null,
  options?: {
    clearPersistedProjectId?: string;
    showAllWhatIf?: boolean;
    drawerExpanded?: boolean;
    drawerWidth?: number;
    bottomDockOpen?: boolean;
    canvasScopeMode?: CanvasDocScopeMode;
    viewMode?: "2d" | "3d";
  },
): {
  canvasScope: CanvasDocScopeMode;
  viewMode: "2d" | "3d";
  showAllWhatIf: boolean;
  drawerState: "closed" | "peek" | "expanded";
  bottomDockOpen: boolean;
} {
  SNAP = snap;
  if (options?.clearPersistedProjectId) {
    persistedProjectViewportMap.delete(options.clearPersistedProjectId);
    if (lastRestoredViewportProjectId === options.clearPersistedProjectId) {
      lastRestoredViewportProjectId = null;
    }
  }
  if (typeof options?.showAllWhatIf === "boolean") {
    showAllWhatIfBranches = options.showAllWhatIf;
  } else if (snap === null) {
    showAllWhatIfBranches = false;
  }
  if (typeof options?.drawerExpanded === "boolean") {
    activeStageMode = "canvas";
    canvasDrawerState = options.drawerExpanded ? "expanded" : "closed";
  } else if (snap === null) {
    canvasDrawerState = "closed";
  }
  if (typeof options?.drawerWidth === "number") {
    canvasDrawerWidth = options.drawerWidth;
  }
  if (typeof options?.bottomDockOpen === "boolean") {
    bottomDockOpenState = {
      hoverOpen: options.bottomDockOpen,
      pinnedByClick: options.bottomDockOpen,
      isOpen: options.bottomDockOpen,
    };
  } else if (snap === null) {
    bottomDockOpenState = { hoverOpen: false, pinnedByClick: false, isOpen: false };
  }
  if (options?.canvasScopeMode) {
    canvasScope = options.canvasScopeMode;
  } else if (snap === null) {
    canvasScope = "project";
  }
  if (options?.viewMode === "2d" || options?.viewMode === "3d") {
    activeViewMode = options.viewMode;
    activeViewPreset = options.viewMode === "2d" ? "2d_workflow" : "3d_iso";
  }
  return {
    canvasScope,
    viewMode: activeViewMode,
    showAllWhatIf: showAllWhatIfBranches,
    drawerState: canvasDrawerState,
    bottomDockOpen: bottomDockOpenState.isOpen,
  };
}

interface WorldNodeHitBox {
  node_id: string;
  branch_id: string;
  case_id: string;
  line_number: number;
  nodeWx: number;
  nodeWy: number;
  wx: number;
  wy: number;
  ww: number;
  wh: number;
  isActiveDoc: boolean;
  isSelectable: boolean;
}

export interface WorldSourceChipHitBox {
  key: string;
  node_id: string;
  case_id: string;
  raw_source: string;
  rel_path: string;
  label: string;
  wx: number;
  wy: number;
  ww: number;
  wh: number;
}

export interface WorldWhatIfChipHitBox {
  key: string;
  node_id: string;
  branch_id: string;
  action: "switch-branch" | "switch-main" | "create-branch" | "append-step";
  wx: number;
  wy: number;
  ww: number;
  wh: number;
}

export interface WorldPluginChipHitBox {
  key: string;
  chip_id: string;
  node_id: string;
  wx: number;
  wy: number;
  ww: number;
  wh: number;
  onActivate: () => void | Promise<void>;
}

export interface WorldSwimlaneHeaderHitBox {
  key: string;
  case_id: string;
  branch_id: string;
  pivot_node_id: string;
  wx: number;
  wy: number;
  ww: number;
  wh: number;
  isSelectable?: boolean;
  headerOriginX?: number;
  headerOriginY?: number;
  headerTx?: number;
  headerTy?: number;
  headerBx?: number;
  headerBy?: number;
  headerLocalMinX?: number;
  headerLocalMaxX?: number;
  headerLocalMinY?: number;
  headerLocalMaxY?: number;
}

interface WorldTerritoryHitBox {
  case_id: string;
  rel_path: string;
  title: string;
  wx: number;
  wy: number;
  ww: number;
  wh: number;
  headerWx: number;
  headerWy: number;
  headerWw: number;
  headerWh: number;
  headerOriginX?: number;
  headerOriginY?: number;
  headerTx?: number;
  headerTy?: number;
  headerBx?: number;
  headerBy?: number;
  headerLocalMinX?: number;
  headerLocalMaxX?: number;
  headerLocalMinY?: number;
  headerLocalMaxY?: number;
  groundMinX?: number;
  groundMinY?: number;
  groundMaxX?: number;
  groundMaxY?: number;
  isActiveDoc: boolean;
  isSelectable: boolean;
}

let renderedNodeHitBoxes: WorldNodeHitBox[] = [];
let renderedSourceChipHitBoxes: WorldSourceChipHitBox[] = [];
let renderedWhatIfChipHitBoxes: WorldWhatIfChipHitBox[] = [];
let renderedPluginChipHitBoxes: WorldPluginChipHitBox[] = [];
let renderedSwimlaneHeaderHitBoxes: WorldSwimlaneHeaderHitBox[] = [];
let renderedTerritoryHitBoxes: WorldTerritoryHitBox[] = [];
let gimbalHitRect = { x: 0, y: 0, r: 30 };

// ── Item 1: Instant Floating Sidebar Hover Tooltip for Full Titles ──
let sidebarScrollingUntil = 0;

export function markSidebarScrolling(durationMs = 140) {
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  sidebarScrollingUntil = Math.max(sidebarScrollingUntil, now + durationMs);
  hideSidebarHoverTooltip();
}

export function showSidebarHoverTooltip(
  anchorEl: HTMLElement,
  payload: { badge: string; rightMeta: string; title: string; subMeta: string },
) {
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (now < sidebarScrollingUntil) return;
  const tipEl = document.getElementById("ks-sidebar-tooltip");
  if (!tipEl) return;

  // Read layout rect BEFORE writing innerHTML to avoid forced synchronous reflow (Layout Thrashing)
  const rect = anchorEl.getBoundingClientRect();
  const topY = Math.max(44, Math.min(window.innerHeight - 96, rect.top - 4));
  const leftX = Math.max(56, rect.right + 10);

  const nextTipHtml = `
    <div class="ks-tip-badge-row">
      <span class="ks-tip-kind">${escapeHtml(payload.badge)}</span>
      <span>${escapeHtml(payload.rightMeta)}</span>
    </div>
    <div class="ks-tip-title">${escapeHtml(payload.title)}</div>
    <div class="ks-tip-meta"><span>${escapeHtml(payload.subMeta)}</span></div>
  `;
  if (tipEl.dataset.renderedHtml !== nextTipHtml) {
    tipEl.dataset.renderedHtml = nextTipHtml;
    tipEl.innerHTML = nextTipHtml;
  }

  tipEl.style.top = `${topY}px`;
  tipEl.style.left = `${leftX}px`;
  tipEl.classList.add("visible");
}

export function hideSidebarHoverTooltip() {
  if (typeof document === "undefined") return;
  const tipEl = document.getElementById("ks-sidebar-tooltip");
  if (tipEl) {
    tipEl.classList.remove("visible");
  }
}

export function showToast(message: string, badge = "KEYSTAVE") {
  if (typeof document === "undefined") return;
  const container = document.getElementById("ks-toast-container");
  if (!container) return;
  const toast = document.createElement("div");
  toast.className = "ks-toast-item";
  toast.innerHTML = `<span class="ks-toast-badge">${escapeHtml(badge)}</span><span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  requestAnimationFrame(() => {
    toast.classList.add("visible");
  });
  setTimeout(() => {
    toast.classList.remove("visible");
    setTimeout(() => toast.remove(), 240);
  }, 2400);
}

type TauriInvokeHook = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

function getTauriInvoke(): TauriInvokeHook | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    __TAURI__?: { core?: { invoke?: TauriInvokeHook } };
    __TAURI_INTERNALS__?: { invoke?: TauriInvokeHook };
  };
  return w.__TAURI__?.core?.invoke ?? w.__TAURI_INTERNALS__?.invoke ?? null;
}

export function isNativeTauriWindow(): boolean {
  return getTauriInvoke() !== null;
}

export interface SystemTrayRuntimeUiState {
  runtimeMode: AppRuntimeMode;
  trayMenuOpen: boolean;
  desktopShellReleased: boolean;
  closeToTrayEnabled: boolean;
  gpuRenderingSuspended: boolean;
  workbenchWindowVisible: boolean;
  activeProjectId: string;
  mcpProjectScope: string;
  trayIconStatusMode: TrayIconStatusMode;
  trayMenuShowStatus: boolean;
  mcpCallCount: number;
  lastMcpTool: string | null;
  lastMcpAgent: string | null;
}

export type SystemTrayRuntimeAction =
  | { type: "toggle_tray_menu" }
  | { type: "open_tray_menu" }
  | { type: "close_tray_menu" }
  | { type: "enter_lightweight_mcp" }
  | { type: "wake_workbench" }
  | { type: "set_close_to_tray"; enabled: boolean }
  | { type: "switch_project"; projectId: string }
  | { type: "set_mcp_project_scope"; scope: string }
  | {
      type: "configure_tray_display";
      iconStatusMode?: TrayIconStatusMode;
      menuShowStatus?: boolean;
    }
  | { type: "record_mcp_call"; tool: string; agent: string }
  | { type: "sync_from_snapshot"; tray: SystemTrayStatusSnapshot };

export function createInitialSystemTrayRuntimeState(
  runtimeMode: AppRuntimeMode = "workbench",
  activeProjectId = "proj-2025-venture",
): SystemTrayRuntimeUiState {
  const isLightweight = runtimeMode === "headless_mcp";
  return {
    runtimeMode,
    trayMenuOpen: false,
    desktopShellReleased: isLightweight,
    closeToTrayEnabled: true,
    gpuRenderingSuspended: isLightweight,
    workbenchWindowVisible: !isLightweight,
    activeProjectId,
    mcpProjectScope: "all",
    trayIconStatusMode: "none",
    trayMenuShowStatus: false,
    mcpCallCount: 1,
    lastMcpTool: "keystave_upsert",
    lastMcpAgent: "mcp-cc",
  };
}

export function stepSystemTrayRuntimeState(
  prev: SystemTrayRuntimeUiState,
  action: SystemTrayRuntimeAction,
): SystemTrayRuntimeUiState {
  switch (action.type) {
    case "toggle_tray_menu":
      return { ...prev, trayMenuOpen: !prev.trayMenuOpen };
    case "open_tray_menu":
      return { ...prev, trayMenuOpen: true };
    case "close_tray_menu":
      return { ...prev, trayMenuOpen: false };
    case "enter_lightweight_mcp":
      return {
        ...prev,
        runtimeMode: "headless_mcp",
        desktopShellReleased: true,
        gpuRenderingSuspended: true,
        workbenchWindowVisible: false,
        trayMenuOpen: false,
      };
    case "wake_workbench":
      return {
        ...prev,
        runtimeMode: "workbench",
        desktopShellReleased: false,
        gpuRenderingSuspended: false,
        workbenchWindowVisible: true,
        trayMenuOpen: false,
      };
    case "set_close_to_tray":
      return {
        ...prev,
        closeToTrayEnabled: action.enabled,
      };
    case "switch_project":
      return {
        ...prev,
        activeProjectId: action.projectId,
      };
    case "set_mcp_project_scope": {
      const cleanScope = (action.scope || "all").trim() || "all";
      return {
        ...prev,
        mcpProjectScope: cleanScope,
        activeProjectId: cleanScope === "all" ? prev.activeProjectId : cleanScope,
      };
    }
    case "configure_tray_display":
      return {
        ...prev,
        trayIconStatusMode: action.iconStatusMode ?? prev.trayIconStatusMode,
        trayMenuShowStatus:
          typeof action.menuShowStatus === "boolean"
            ? action.menuShowStatus
            : prev.trayMenuShowStatus,
      };
    case "record_mcp_call":
      return {
        ...prev,
        mcpCallCount: prev.mcpCallCount + 1,
        lastMcpTool: action.tool,
        lastMcpAgent: action.agent,
      };
    case "sync_from_snapshot": {
      const isLw = action.tray.runtime_mode === "headless_mcp";
      return {
        ...prev,
        runtimeMode: action.tray.runtime_mode,
        desktopShellReleased: action.tray.desktop_shell_released ?? isLw,
        closeToTrayEnabled: action.tray.close_to_tray_enabled ?? prev.closeToTrayEnabled,
        gpuRenderingSuspended: action.tray.gpu_rendering_suspended ?? isLw,
        workbenchWindowVisible: action.tray.window_visible ?? !isLw,
        mcpProjectScope: action.tray.mcp_project_scope ?? prev.mcpProjectScope,
        trayIconStatusMode: action.tray.tray_icon_status_mode ?? prev.trayIconStatusMode,
        trayMenuShowStatus:
          typeof action.tray.tray_menu_show_status === "boolean"
            ? action.tray.tray_menu_show_status
            : prev.trayMenuShowStatus,
        mcpCallCount: action.tray.mcp_call_count ?? prev.mcpCallCount,
        lastMcpTool: action.tray.last_mcp_tool ?? prev.lastMcpTool,
        lastMcpAgent: action.tray.last_mcp_agent ?? prev.lastMcpAgent,
      };
    }
  }
}

let systemTrayUiState: SystemTrayRuntimeUiState = createInitialSystemTrayRuntimeState();

let lastSyncedSnapshotDigest = "";

export function computeSnapshotUiDigest(snap: Partial<RuntimeSnapshot> | null | undefined): string {
  if (!snap) return "";
  const projSig = (snap.projects ?? [])
    .map((p) => `${p.project_id}:${p.name}:${p.case_count}:${p.mode}`)
    .join(",");
  const filesSig = (snap.vault_files ?? [])
    .map((f) => `${f.rel_path}:${f.kind}:${f.title}`)
    .join(",");
  const entitiesSig = (snap.entity_names ?? []).join(",");
  const mutsSig = (snap.overview?.recent_mutations ?? [])
    .map((m) => `${m.mutation_id}:${m.undone ? 1 : 0}`)
    .join(",");
  const wiSig = (snap.overview?.what_if_details ?? [])
    .map((w) => `${w.branch_id}:${w.node_count}:${w.title}`)
    .join(",");
  const nodes = snap.scene?.nodes ?? [];
  const edges = snap.scene?.edges ?? [];
  const nodesSig = `${nodes.length}:${nodes.map((n) => `${n.node_id}:${n.node_type ?? ""}:${n.status}:${n.branch_id}:${n.content ?? ""}`).join(",")}`;
  const edgesSig = `${edges.length}:${edges.map((e) => `${e.source_id}->${e.target_id}:${e.relation ?? ""}:${e.branch_id ?? ""}`).join(",")}`;
  const tray = snap.system_tray;
  const traySig = tray
    ? `${tray.runtime_mode}:${tray.window_visible ? 1 : 0}:${tray.mcp_call_count}:${tray.last_mcp_tool ?? ""}:${tray.mcp_project_scope ?? ""}:${tray.tray_icon_status_mode ?? ""}:${tray.tray_menu_show_status ? 1 : 0}`
    : "";
  const byok = snap.byok;
  const byokSig = byok
    ? `${byok.byok_configured ? 1 : 0}:${byok.project_override_enabled ? 1 : 0}:${byok.effective_config?.enabled ? 1 : 0}:${byok.effective_config?.provider ?? ""}:${byok.effective_config?.model ?? ""}:${(byok.effective_config?.models ?? []).join(",")}`
    : "";
  return [
    snap.active_project_id ?? "",
    projSig,
    snap.active_dimension ?? "",
    snap.active_theme_id ?? "",
    snap.active_branch_id ?? "",
    snap.show_what_if_overlay ? "1" : "0",
    snap.scrubber_timestamp ?? "LIVE",
    snap.highlighted_entity ?? "",
    snap.active_file_path ?? "",
    String((snap.active_file_content ?? "").length),
    snap.active_file_content ?? "",
    filesSig,
    entitiesSig,
    mutsSig,
    wiSig,
    nodesSig,
    edgesSig,
    traySig,
    byokSig,
  ].join("||");
}

async function callIpc(
  command: string,
  payload: Record<string, unknown> = {},
): Promise<RuntimeSnapshot> {
  if (typeof window === "undefined") {
    return SNAP as unknown as RuntimeSnapshot;
  }
  const isLightweightViewportOrThemeCmd =
    command === "set_visual_theme" ||
    command === "set_viewport_dimension" ||
    command === "set_camera_orbit";

  const unwrapSnapshot = (raw: unknown): RuntimeSnapshot => {
    if (
      raw &&
      typeof raw === "object" &&
      "snapshot" in raw &&
      (raw as { snapshot?: unknown }).snapshot
    ) {
      return (raw as { snapshot: RuntimeSnapshot }).snapshot;
    }
    return raw as RuntimeSnapshot;
  };

  const applyReceivedSnapshot = (data: RuntimeSnapshot): RuntimeSnapshot => {
    if (isLightweightViewportOrThemeCmd && SNAP) {
      if (data?.latest_frame) {
        SNAP.latest_frame = data.latest_frame;
      }
      return SNAP;
    }
    const nextDigest = computeSnapshotUiDigest(data);
    if (
      command === "snapshot_state" &&
      SNAP &&
      lastSyncedSnapshotDigest !== "" &&
      nextDigest === lastSyncedSnapshotDigest
    ) {
      if (data?.latest_frame) {
        SNAP.latest_frame = data.latest_frame;
      }
      return SNAP;
    }
    SNAP = data;
    lastSyncedSnapshotDigest = nextDigest;
    if (data.active_project_id && lastRestoredViewportProjectId !== data.active_project_id) {
      restoreOrFitProjectCanvasViewport(data.active_project_id);
    }
    syncWorkspaceUi();
    if (command === "set_scrubber_timestamp") {
      pluginHost?.emitTemporalChange(data.scrubber_timestamp ?? "LIVE");
    }
    pluginHost?.emitGraphChange(data);
    return data;
  };

  const tauriInvoke = getTauriInvoke();
  if (tauriInvoke) {
    const rawData = await tauriInvoke("dispatch_ipc", { command, payload });
    const data = unwrapSnapshot(rawData);
    return applyReceivedSnapshot(data);
  }

  const res = await fetch("/api/ipc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command, payload }),
  });
  const rawData = await res.json();
  const data = unwrapSnapshot(rawData);
  return applyReceivedSnapshot(data);
}

// ── Item 1 & Item 2: Stage Mode, Right Drawer State Memory, & Left Sidebar State Machine ──

function saveRightDrawerStateToStorage() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(
      RIGHT_DRAWER_STORAGE_KEY,
      JSON.stringify({
        stageMode: activeStageMode,
        drawerState: canvasDrawerState,
        expandMode: rightDrawerState.expandMode,
        lastExpandMode: rightDrawerState.lastExpandMode,
        rightView: rightPanelView,
        drawerWidth: canvasDrawerWidth,
      }),
    );
  } catch {
    // Ignore storage write errors
  }
}

/** Visible width of the content-area right drawer for the current state. */
function canvasDrawerVisibleWidth(state: "closed" | "peek" | "expanded" = canvasDrawerState): number {
  return state === "expanded" ? canvasDrawerWidth : 0;
}

/**
 * Pure state machine for the Right Drawer (`#obsidian-editor-pane`) & Top-Right Toggle (`#toggle-right-drawer-btn`):
 * 1. Hovering `#toggle-right-drawer-btn` when closed (`hover_enter`) opens the drawer in hover-preview (`hoverOpen = true, hoverClickedInside = false`).
 *    Leaving both the button and the drawer (`hover_leave_timeout`) auto-closes it unless the user clicked inside (`click_inside`).
 *    Clicking inside the drawer while hover-previewing (`click_inside`) keeps it open in `"temporary"` mode (unless `explicitMode === "pinned"` is declared) so mouse-leave no longer closes it.
 * 2. Clicking `#toggle-right-drawer-btn` (`click_toggle_btn`) cycles sequentially:
 *    `收起 (closed) → 临时展开 (temporary) → 固定展开 (pinned) → 收起 (closed)`.
 * 3. In `临时展开` (`temporary`), clicking outside (`click_outside`), pressing `Esc`, or clicking the left grip auto-closes the drawer.
 *    In `固定展开` (`pinned`), clicking outside does NOT close the drawer; the user must manually click `#toggle-right-drawer-btn` to close it.
 * 4. Expanding from any non-manual-toggle-button trigger (`expand_from_other` via unified `expandRightDrawer(options)`)
 *    defaults to `"temporary"` (`临时展开`) unless `explicitMode === "pinned"` (`{ mode: "pinned" }`) is explicitly declared.
 */
export function stepRightDrawerState(
  prev: RightDrawerOpenState,
  action: RightDrawerOpenAction,
  explicitMode?: RightDrawerExpandMode,
): RightDrawerOpenState {
  if (action === "hover_enter") {
    if (prev.stageMode === "preview" || prev.drawerState === "expanded") {
      return {
        ...prev,
        isOpen: true,
      };
    }
    return {
      ...prev,
      stageMode: "canvas",
      drawerState: "expanded",
      isOpen: true,
      expandMode: "temporary",
      hoverOpen: true,
      hoverClickedInside: false,
    };
  }

  if (action === "hover_leave_timeout") {
    if (prev.hoverOpen && !prev.hoverClickedInside) {
      return {
        ...prev,
        stageMode: "canvas",
        drawerState: "closed",
        isOpen: false,
        hoverOpen: false,
        hoverClickedInside: false,
      };
    }
    return {
      ...prev,
      hoverOpen: false,
    };
  }

  if (action === "click_inside") {
    if (prev.hoverOpen) {
      const nextMode: RightDrawerExpandMode = explicitMode ?? "temporary";
      return {
        ...prev,
        stageMode: "canvas",
        drawerState: "expanded",
        isOpen: true,
        expandMode: nextMode,
        lastExpandMode: nextMode,
        hoverOpen: false,
        hoverClickedInside: true,
      };
    }
    return prev;
  }

  if (action === "click_outside") {
    if (prev.stageMode === "preview" || prev.drawerState !== "expanded") {
      return prev;
    }
    if (prev.expandMode === "temporary" || prev.hoverOpen) {
      return {
        ...prev,
        stageMode: "canvas",
        drawerState: "closed",
        isOpen: false,
        hoverOpen: false,
        hoverClickedInside: false,
      };
    }
    return prev;
  }

  if (action === "expand_from_other") {
    const nextMode: RightDrawerExpandMode =
      explicitMode ??
      (prev.drawerState === "expanded" && !prev.hoverOpen ? prev.expandMode : "temporary");
    return {
      ...prev,
      stageMode: prev.stageMode === "preview" ? "preview" : "canvas",
      drawerState: "expanded",
      isOpen: true,
      expandMode: nextMode,
      lastExpandMode: nextMode,
      hoverOpen: false,
      hoverClickedInside: false,
    };
  }

  if (action === "set_temporary") {
    return {
      ...prev,
      stageMode: "canvas",
      drawerState: "expanded",
      isOpen: true,
      expandMode: "temporary",
      lastExpandMode: "temporary",
      hoverOpen: false,
      hoverClickedInside: false,
    };
  }

  if (action === "set_pinned") {
    return {
      ...prev,
      stageMode: "canvas",
      drawerState: "expanded",
      isOpen: true,
      expandMode: "pinned",
      lastExpandMode: "pinned",
      hoverOpen: false,
      hoverClickedInside: false,
    };
  }

  if (action === "close") {
    return {
      ...prev,
      stageMode: "canvas",
      drawerState: "closed",
      isOpen: false,
      hoverOpen: false,
      hoverClickedInside: false,
    };
  }

  // `click_toggle_btn`: cycle `closed (or unclicked hover preview) -> temporary -> pinned -> closed`
  if (prev.stageMode === "preview") {
    return {
      ...prev,
      stageMode: "canvas",
      drawerState: "closed",
      isOpen: false,
      hoverOpen: false,
      hoverClickedInside: false,
    };
  }

  const isClosedOrUnclickedHover =
    prev.drawerState !== "expanded" || (prev.hoverOpen && !prev.hoverClickedInside);
  if (isClosedOrUnclickedHover) {
    return {
      ...prev,
      stageMode: "canvas",
      drawerState: "expanded",
      isOpen: true,
      expandMode: "temporary",
      lastExpandMode: "temporary",
      hoverOpen: false,
      hoverClickedInside: false,
    };
  }

  if (prev.expandMode === "temporary") {
    return {
      ...prev,
      stageMode: "canvas",
      drawerState: "expanded",
      isOpen: true,
      expandMode: "pinned",
      lastExpandMode: "pinned",
      hoverOpen: false,
      hoverClickedInside: false,
    };
  }

  return {
    ...prev,
    stageMode: "canvas",
    drawerState: "closed",
    isOpen: false,
    hoverOpen: false,
    hoverClickedInside: false,
  };
}

export function stepRightDrawerToggleState(
  stageMode: "canvas" | "preview",
  drawerState: "closed" | "peek" | "expanded",
  expandMode: RightDrawerExpandMode = "pinned",
  hoverOpen = false,
  hoverClickedInside = false,
): {
  stageMode: "canvas" | "preview";
  drawerState: "closed" | "expanded";
  isOpen: boolean;
  expandMode: RightDrawerExpandMode;
  lastExpandMode: RightDrawerExpandMode;
} {
  const normalizedDrawerState: "closed" | "expanded" =
    drawerState === "expanded" ? "expanded" : "closed";
  const next = stepRightDrawerState(
    {
      stageMode,
      drawerState: normalizedDrawerState,
      isOpen: stageMode === "preview" || normalizedDrawerState === "expanded",
      expandMode,
      lastExpandMode: expandMode,
      hoverOpen,
      hoverClickedInside,
    },
    "click_toggle_btn",
  );
  return {
    stageMode: next.stageMode,
    drawerState: next.drawerState,
    isOpen: next.isOpen,
    expandMode: next.expandMode,
    lastExpandMode: next.lastExpandMode,
  };
}

function renderRightDrawerToggleTooltip() {
  if (typeof document === "undefined") return;
  const tipEl = document.getElementById("ks-right-drawer-tooltip");
  const btn = document.getElementById("toggle-right-drawer-btn");
  if (!tipEl || !btn) return;

  const isOpen = activeStageMode === "preview" || canvasDrawerState === "expanded";
  const isZh = currentLang === "zh";

  let tipMode: "closed" | "temporary" | "pinned" = "closed";
  let stateLabel = "";

  if (!isOpen) {
    tipMode = "closed";
    stateLabel = isZh ? "已收起" : "Closed";
  } else if (rightDrawerState.hoverOpen && !rightDrawerState.hoverClickedInside) {
    tipMode = "temporary";
    stateLabel = isZh ? "悬浮预览" : "Hover Preview";
  } else if (rightDrawerState.expandMode === "temporary") {
    tipMode = "temporary";
    stateLabel = isZh ? "临时展开" : "Temporary";
  } else {
    tipMode = "pinned";
    stateLabel = isZh ? "固定展开" : "Pinned";
  }

  tipEl.setAttribute("data-tip-mode", tipMode);
  tipEl.textContent = stateLabel;

  const rect = btn.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0 && typeof window !== "undefined") {
    tipEl.style.top = `${Math.round(rect.bottom + 6)}px`;
    tipEl.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`;
  }
}

export function showRightDrawerToggleTooltip() {
  if (typeof document === "undefined") return;
  const tipEl = document.getElementById("ks-right-drawer-tooltip");
  if (!tipEl) return;
  renderRightDrawerToggleTooltip();
  tipEl.classList.add("visible");
}

export function hideRightDrawerToggleTooltip() {
  if (typeof document === "undefined") return;
  const tipEl = document.getElementById("ks-right-drawer-tooltip");
  tipEl?.classList.remove("visible");
}

function syncRightDrawerToggleBtn() {
  if (typeof document === "undefined") return;
  const isOpen = activeStageMode === "preview" || canvasDrawerState === "expanded";
  const modeAttr = !isOpen
    ? "closed"
    : rightDrawerState.expandMode === "temporary"
      ? "temporary"
      : "pinned";
  const btn = document.getElementById("toggle-right-drawer-btn");
  if (btn) {
    btn.classList.toggle("active", isOpen);
    btn.setAttribute("data-drawer-open", isOpen ? "true" : "false");
    btn.setAttribute("data-drawer-mode", modeAttr);
    btn.setAttribute("data-drawer-hover", rightDrawerState.hoverOpen ? "true" : "false");
    btn.setAttribute("data-last-expand-mode", rightDrawerState.lastExpandMode);
    btn.setAttribute("aria-expanded", isOpen ? "true" : "false");

    const tipKey = !isOpen
      ? "top.drawerTipClosed"
      : rightDrawerState.hoverOpen
        ? "top.drawerTipHover"
        : rightDrawerState.expandMode === "temporary"
          ? "top.drawerTipTemp"
          : "top.drawerTipPinned";
    btn.setAttribute("aria-label", t(tipKey));
    btn.removeAttribute("title");
  }
  const tipEl = document.getElementById("ks-right-drawer-tooltip");
  if (tipEl?.classList.contains("visible")) {
    renderRightDrawerToggleTooltip();
  }
}

function applyRightDrawerState(
  action: RightDrawerOpenAction,
  persist = true,
  explicitMode?: RightDrawerExpandMode,
): RightDrawerOpenState {
  rightDrawerState = stepRightDrawerState(
    {
      ...rightDrawerState,
      stageMode: activeStageMode,
      drawerState: canvasDrawerState === "expanded" ? "expanded" : "closed",
      isOpen: activeStageMode === "preview" || canvasDrawerState === "expanded",
    },
    action,
    explicitMode,
  );
  if (activeStageMode !== rightDrawerState.stageMode) {
    activeStageMode = rightDrawerState.stageMode;
    if (typeof document !== "undefined") {
      const stageEl = document.getElementById("unified-main-stage");
      if (stageEl) {
        stageEl.setAttribute("data-stage-mode", activeStageMode);
      }
      syncStageToggleButtons();
    }
  }
  canvasDrawerState = rightDrawerState.drawerState;
  if (typeof document !== "undefined") {
    const editorPane = document.getElementById("obsidian-editor-pane");
    if (editorPane) {
      editorPane.setAttribute("data-drawer-state", canvasDrawerState);
      editorPane.setAttribute("data-drawer-expand-mode", rightDrawerState.expandMode);
      if (rightDrawerState.hoverOpen) {
        editorPane.setAttribute("data-drawer-hover", "true");
      } else {
        editorPane.removeAttribute("data-drawer-hover");
      }
    }
    const stageEl = document.getElementById("unified-main-stage");
    if (stageEl) {
      stageEl.setAttribute("data-drawer-state", canvasDrawerState);
      stageEl.setAttribute("data-drawer-expand-mode", rightDrawerState.expandMode);
    }
    syncRightDrawerToggleBtn();
  }
  if (persist) {
    saveRightDrawerStateToStorage();
  }
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      editorView?.requestMeasure();
    });
  }
  return rightDrawerState;
}

export interface RightDrawerExpandOptions {
  /**
   * Expand mode for the drawer.
   * Defaults to `"temporary"` for all non-manual-toggle-button expansions unless `"pinned"` is explicitly declared.
   */
  mode?: RightDrawerExpandMode;
  /** Optional right panel view (`"doc"` | `"agent"`) to switch to before expanding. */
  view?: RightPanelView;
  /** If true, exits full-bleed `"preview"` mode back to `"canvas"` mode before expanding the drawer. */
  exitPreviewToCanvas?: boolean;
  /** Whether to persist state to localStorage (default `true`). */
  persist?: boolean;
}

/**
 * Unified entry point for all non-manual-toggle-button right drawer expansions.
 * Defaults to `"temporary"` (`临时展开`) unless `{ mode: "pinned" }` is explicitly specified.
 */
export function expandRightDrawer(options: RightDrawerExpandOptions = {}): RightDrawerOpenState {
  if (rightDrawerHoverCloseTimer) {
    clearTimeout(rightDrawerHoverCloseTimer);
    rightDrawerHoverCloseTimer = null;
  }
  if (options.view) {
    setRightPanelView(options.view);
  }
  if (options.exitPreviewToCanvas && activeStageMode === "preview") {
    setStageMode("canvas");
  }
  if (activeStageMode === "canvas" || options.mode) {
    return applyRightDrawerState("expand_from_other", options.persist ?? true, options.mode);
  }
  return rightDrawerState;
}

export function closeRightDrawer(
  options: { exitPreviewToCanvas?: boolean; persist?: boolean } = {},
): RightDrawerOpenState {
  if (rightDrawerHoverCloseTimer) {
    clearTimeout(rightDrawerHoverCloseTimer);
    rightDrawerHoverCloseTimer = null;
  }
  if (options.exitPreviewToCanvas && activeStageMode === "preview") {
    setStageMode("canvas");
  }
  const prevOpen = rightDrawerState.isOpen;
  const nextState = applyRightDrawerState("close", options.persist ?? true);
  if (prevOpen && !nextState.isOpen) {
    pluginHost?.notifyTabLifecycle("rightDrawer.tab", rightPanelView, "close");
  }
  return nextState;
}

export function toggleRightDrawer() {
  if (rightDrawerHoverCloseTimer) {
    clearTimeout(rightDrawerHoverCloseTimer);
    rightDrawerHoverCloseTimer = null;
  }
  applyRightDrawerState("click_toggle_btn");
  suppressRightDrawerHoverUntilLeave = !rightDrawerState.isOpen;
}

/** Upper bound for a dragged width: never swallow more than 72% of the stage. */
function canvasDrawerMaxWidth(): number {
  const stage = document.getElementById("unified-main-stage");
  const stageWidth = stage?.getBoundingClientRect().width ?? window.innerWidth;
  return Math.max(DRAWER_MIN_WIDTH, Math.min(DRAWER_MAX_WIDTH, Math.round(stageWidth * DRAWER_MAX_STAGE_RATIO)));
}

/** Commit a drag-resizable document drawer width (clamped, written to `--drawer-w`). */
function applyCanvasDrawerWidth(width: number) {
  canvasDrawerWidth = Math.round(Math.min(canvasDrawerMaxWidth(), Math.max(DRAWER_MIN_WIDTH, width)));
  const host = document.getElementById("unified-main-stage") ?? document.documentElement;
  host.style.setProperty("--drawer-w", `${canvasDrawerWidth}px`);
}

function loadRightDrawerStateFromStorage() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const raw = window.localStorage.getItem(RIGHT_DRAWER_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as {
      stageMode?: "canvas" | "preview";
      drawerState?: "closed" | "peek" | "expanded";
      expandMode?: RightDrawerExpandMode;
      lastExpandMode?: RightDrawerExpandMode;
      rightView?: RightPanelView;
      drawerWidth?: number;
    };
    if (typeof parsed.drawerWidth === "number" && Number.isFinite(parsed.drawerWidth)) {
      applyCanvasDrawerWidth(parsed.drawerWidth);
    }
    if (parsed.lastExpandMode === "temporary" || parsed.lastExpandMode === "pinned") {
      rightDrawerState.lastExpandMode = parsed.lastExpandMode;
    }
    if (parsed.expandMode === "temporary" || parsed.expandMode === "pinned") {
      rightDrawerState.expandMode = parsed.expandMode;
      if (!parsed.lastExpandMode) {
        rightDrawerState.lastExpandMode = parsed.expandMode;
      }
    }
    if (parsed.drawerState === "closed" || parsed.drawerState === "peek") {
      closeRightDrawer({ persist: false });
    } else if (parsed.drawerState === "expanded") {
      expandRightDrawer({
        mode: parsed.expandMode === "pinned" ? "pinned" : "temporary",
        persist: false,
      });
    }
    if (parsed.rightView) {
      setRightPanelView(parsed.rightView);
    }
    if (parsed.stageMode === "canvas" || parsed.stageMode === "preview") {
      setStageMode(parsed.stageMode);
    }
  } catch {
    // Ignore storage read errors
  }
}

function saveSidebarStateToStorage() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(
      SIDEBAR_STORAGE_KEY,
      JSON.stringify({
        widthPx: sidebarWidthPx,
        pinnedOpen: sidebarPinnedOpen,
        activeTab: activeSidebarTab,
      }),
    );
  } catch {
    // Ignore storage write errors
  }
}

function loadSidebarStateFromStorage() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const raw = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as {
      widthPx?: number;
      pinnedOpen?: boolean;
      activeTab?: SidebarTabId;
    };
    if (typeof parsed.widthPx === "number" && Number.isFinite(parsed.widthPx)) {
      setSidebarWidth(parsed.widthPx, false);
    }
    if (parsed.activeTab) {
      setActiveSidebarTab(parsed.activeTab, false);
    }
    if (typeof parsed.pinnedOpen === "boolean") {
      setSidebarPinnedState(parsed.pinnedOpen, false);
    }
  } catch {
    // Ignore storage read errors
  }
}

export function setActiveSidebarTab(tab: SidebarTabId, persist = true) {
  const prevTab = activeSidebarTab;
  activeSidebarTab = tab;
  const sidebarEl = document.getElementById("obsidian-sidebar");
  if (sidebarEl) {
    sidebarEl.setAttribute("data-sidebar-tab", tab);
    sidebarEl.querySelectorAll<HTMLElement>(".sidebar-tab-panel[data-tab-panel]").forEach((panel) => {
      const isMatch = panel.dataset.tabPanel === tab;
      panel.hidden = !isMatch;
    });
  }
  if (prevTab !== tab) {
    pluginHost?.notifyTabLifecycle("sidebar.tab", prevTab, "close");
  }
  pluginHost?.notifyTabLifecycle("sidebar.tab", tab, "open");
  pluginHost?.notifyTabLifecycle("sidebar.tab", tab, "activate");
  pluginHost?.refreshActiveDynamicPanels();
  syncStageToggleButtons();
  if (persist) {
    saveSidebarStateToStorage();
  }
}

export function setSidebarWidth(widthPx: number, persist = true) {
  const clamped = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(widthPx)));
  sidebarWidthPx = clamped;
  const workspaceEl = document.getElementById("obsidian-workspace");
  if (workspaceEl) {
    workspaceEl.style.setProperty("--sidebar-width", `${clamped}px`);
  }
  if (persist) {
    saveSidebarStateToStorage();
  }
}

export function setSidebarPinnedState(pinned: boolean, persist = true) {
  sidebarPinnedOpen = pinned;
  const workspaceEl = document.getElementById("obsidian-workspace");
  if (workspaceEl) {
    workspaceEl.setAttribute("data-sidebar-state", pinned ? "pinned" : "collapsed");
    if (pinned) {
      sidebarHoverOpen = false;
      workspaceEl.setAttribute("data-sidebar-hover", "false");
    }
  }
  hideSidebarHoverTooltip();
  syncStageToggleButtons();
  if (persist) {
    saveSidebarStateToStorage();
  }
  requestAnimationFrame(() => {
    editorView?.requestMeasure();
  });
}

export function setSidebarHoverState(hovered: boolean) {
  if (sidebarPinnedOpen) {
    sidebarHoverOpen = false;
    return;
  }
  sidebarHoverOpen = hovered;
  const workspaceEl = document.getElementById("obsidian-workspace");
  if (workspaceEl) {
    workspaceEl.setAttribute("data-sidebar-hover", hovered ? "true" : "false");
  }
  if (!hovered) {
    hideSidebarHoverTooltip();
  }
}

export function setStageMode(mode: "canvas" | "preview") {
  activeStageMode = mode;
  const stageEl = document.getElementById("unified-main-stage");
  if (stageEl) {
    stageEl.setAttribute("data-stage-mode", mode);
  }
  syncStageToggleButtons();
  saveRightDrawerStateToStorage();

  if (mode === "preview") {
    requestAnimationFrame(() => {
      editorView?.requestMeasure();
      if (rightPanelView === "doc") {
        editorView?.focus();
      } else {
        getAgentComposerInput()?.focus();
      }
    });
  } else {
    requestAnimationFrame(() => {
      editorView?.requestMeasure();
    });
  }
}

export function setCanvasDrawerState(
  state: "closed" | "peek" | "expanded",
  expandAction?: RightDrawerOpenAction,
  explicitMode?: RightDrawerExpandMode,
) {
  if (expandAction) {
    if (rightDrawerHoverCloseTimer) {
      clearTimeout(rightDrawerHoverCloseTimer);
      rightDrawerHoverCloseTimer = null;
    }
    applyRightDrawerState(expandAction, true, explicitMode);
    return;
  }
  if (state === "expanded") {
    expandRightDrawer({ mode: explicitMode });
  } else {
    closeRightDrawer();
  }
}

let sourceReturnBreadcrumb: {
  caseRelPath: string;
  caseId: string;
  nodeId: string;
  lineNumber: number;
} | null = null;

export interface LinkedSourceChipSpec {
  raw: string;
  relPath: string;
  startLine: number | null;
  endLine: number | null;
  label: string;
}

export function parseSourceCitationSpec(raw: string): {
  relPath: string;
  startLine: number | null;
  endLine: number | null;
  label: string;
} {
  const cleaned = raw
    .trim()
    .replace(/^(?:-\s*)?@(?:source|引用|来源):\s*/i, "")
    .trim();
  const m = cleaned.match(
    /^(sources\/[^\s"#]+?\.md)(?:#L(\d+)(?:-L?(\d+))?)?(?:\s+"([^"]+)")?/i,
  );
  if (!m) {
    const fallbackPath =
      cleaned.split(/\s+/)[0]?.split("#")[0] || "sources/2026-06-17-w-meeting.md";
    return {
      relPath: fallbackPath,
      startLine: null,
      endLine: null,
      label: fileBaseName(fallbackPath),
    };
  }
  const relPath = m[1];
  const startLine = m[2] ? Number(m[2]) : null;
  const endLine = m[3] ? Number(m[3]) : startLine;
  const rangeSuffix = startLine
    ? endLine && endLine !== startLine
      ? ` · L${startLine}-${endLine}`
      : ` · L${startLine}`
    : "";
  const label = m[4] ? `${m[4]}${rangeSuffix}` : `${fileBaseName(relPath)}${rangeSuffix}`;
  return { relPath, startLine, endLine, label };
}

export function resolveNodeLinkedSources(node: {
  sources?: string[];
  content?: string;
}): LinkedSourceChipSpec[] {
  const rawList: string[] = [];
  if (Array.isArray(node.sources)) {
    for (const s of node.sources) {
      const trimmed = (s || "").trim();
      if (trimmed && !rawList.includes(trimmed)) {
        rawList.push(trimmed);
      }
    }
  }
  if (typeof node.content === "string" && node.content.includes("@source:")) {
    const inlineMatches = node.content.matchAll(
      /@source:\s*(sources\/[^\s,;)]+(?:\s+"[^"]+")?)/gi,
    );
    for (const m of inlineMatches) {
      const candidate = (m[1] || "").trim();
      if (candidate && !rawList.includes(candidate)) {
        rawList.push(candidate);
      }
    }
  }
  return rawList.map((raw) => ({
    raw,
    ...parseSourceCitationSpec(raw),
  }));
}

export async function openSourceCitation(rawSourceRef: string, originNodeId?: string) {
  const spec = parseSourceCitationSpec(rawSourceRef);
  expandRightDrawer({ view: "doc" });
  if (!SNAP) return;
  const currentNodeId = originNodeId ? cleanNodeIdOf(originNodeId) : focusedNodeId;
  const currentNode = currentNodeId ? findSnapNode(currentNodeId) : undefined;

  if (SNAP.active_file_path.startsWith("cases/")) {
    sourceReturnBreadcrumb = {
      caseRelPath: SNAP.active_file_path,
      caseId: SNAP.active_file_path.replace(/^cases\//, "").replace(/\.md$/, ""),
      nodeId: currentNodeId ?? "",
      lineNumber: currentNode?.line_number ?? 1,
    };
  } else if (currentNode) {
    sourceReturnBreadcrumb = {
      caseRelPath: `cases/${currentNode.case_id}.md`,
      caseId: currentNode.case_id,
      nodeId: cleanNodeIdOf(currentNode.node_id),
      lineNumber: currentNode.line_number,
    };
  }

  await callIpc("open_markdown_file", { rel_path: spec.relPath });
  expandRightDrawer({ view: "doc" });

  if (spec.startLine !== null && editorView) {
    const doc = editorView.state.doc;
    const bodyStart = Math.max(1, Math.min(doc.lines, spec.startLine - currentFrontmatterLineCount));
    const bodyEnd = Math.max(
      bodyStart,
      Math.min(doc.lines, (spec.endLine ?? spec.startLine) - currentFrontmatterLineCount),
    );
    const highlightLines: number[] = [];
    for (let l = bodyStart; l <= bodyEnd; l++) {
      highlightLines.push(l);
    }
    const startLineObj = doc.line(bodyStart);
    const endLineObj = doc.line(bodyEnd);
    editorView.dispatch({
      selection: { anchor: startLineObj.from, head: endLineObj.to },
      effects: [
        EditorView.scrollIntoView(startLineObj.from, { y: "center" }),
        setNewlyWovenLinesEffect.of(highlightLines),
      ],
    });
  }
  showToast(spec.label, "SOURCE");
}

export async function extractActiveSourceToCase(overrideCaseId?: string) {
  if (!SNAP) return;
  const isViewingSource = SNAP.active_file_path.startsWith("sources/");
  const sourcePath = isViewingSource
    ? SNAP.active_file_path
    : (SNAP.vault_files.find((f) => f.kind === "source")?.rel_path ??
        "sources/2026-06-17-w-meeting.md");

  const caseSelectEl = document.getElementById(
    "source-extract-case-select",
  ) as HTMLSelectElement | null;
  const targetCaseId =
    overrideCaseId ||
    caseSelectEl?.value ||
    sourceReturnBreadcrumb?.caseId ||
    SNAP.vault_files.find((f) => f.kind === "case")?.id ||
    "2025-w-partnership";

  let rawExcerpt: string | undefined;
  let lineRange: string | undefined;

  if (isViewingSource && editorView) {
    const state = editorView.state;
    const sel = state.selection.main;
    if (sel.from !== sel.to) {
      const selectedText = state.sliceDoc(sel.from, sel.to).trim().replace(/\s+/g, " ");
      if (selectedText.length > 0) {
        rawExcerpt = selectedText;
        const startLine = state.doc.lineAt(sel.from).number + currentFrontmatterLineCount;
        const endLine = state.doc.lineAt(sel.to).number + currentFrontmatterLineCount;
        lineRange = startLine === endLine ? `L${startLine}` : `L${startLine}-L${endLine}`;
      }
    } else {
      const curLineObj = state.doc.lineAt(sel.head);
      const curText = curLineObj.text.trim().replace(/^[-*>]\s*/, "").trim();
      if (curText.length >= 6 && !curText.startsWith("#")) {
        rawExcerpt = curText;
        const fileLine = curLineObj.number + currentFrontmatterLineCount;
        lineRange = `L${fileLine}`;
      }
    }
  }

  setSaveStatus(t("top.syncing"), "syncing");
  const snap = await callIpc("extract_from_source_to_case", {
    source_path: sourcePath,
    case_id: targetCaseId,
    raw_excerpt: rawExcerpt,
    line_range: lineRange,
  });
  setSaveStatus(t("top.synced"), "synced");

  const latestMut = snap.overview.recent_mutations[0];
  const nodeMatch = latestMut?.summary.match(/#([a-z0-9_-]+)/i);
  const newNodeId = nodeMatch ? nodeMatch[1] : null;
  if (newNodeId) {
    focusedNodeId = newNodeId;
    centerCameraOnNode(newNodeId);
    const nodeObj = findSnapNode(newNodeId);
    if (nodeObj) {
      jumpToEditorLine(nodeObj.line_number, newNodeId, false);
    }
  } else if (targetCaseId) {
    centerCameraOnTerritory(targetCaseId);
  }
  showToast(
    newNodeId
      ? `#${newNodeId} ← ${fileBaseName(sourcePath)} (${targetCaseId})`
      : `${fileBaseName(sourcePath)} → ${targetCaseId}`,
    "EXTRACT",
  );
}

function renderSourceAndProvenanceBar(parsedProps?: Record<string, string | string[]>) {
  const barEl = document.getElementById("source-manuscript-bar");
  if (!barEl || !SNAP) return;

  const isSourceDoc = SNAP.active_file_path.startsWith("sources/");
  if (isSourceDoc) {
    const caseFiles = SNAP.vault_files.filter((f) => f.kind === "case");
    const linkedCaseProp =
      typeof parsedProps?.linked_case === "string" ? parsedProps.linked_case : undefined;
    const defaultCaseId =
      linkedCaseProp || sourceReturnBreadcrumb?.caseId || caseFiles[0]?.id || "2025-w-partnership";

    const caseOptionsHtml = caseFiles
      .map(
        (cf) =>
          `<option value="${escapeHtml(cf.id)}" ${cf.id === defaultCaseId ? "selected" : ""}>${escapeHtml(cf.title)} (${escapeHtml(cf.id)})</option>`,
      )
      .join("");

    const returnBtnHtml = sourceReturnBreadcrumb
      ? `<button type="button" class="source-return-btn" id="source-return-case-btn" title="${escapeHtml(sourceReturnBreadcrumb.caseRelPath)}">
          ${Icons.arrowLeft}
          <span>${escapeHtml(t("doc.returnToCase"))} ${sourceReturnBreadcrumb.nodeId ? `#${escapeHtml(sourceReturnBreadcrumb.nodeId)}` : escapeHtml(fileBaseName(sourceReturnBreadcrumb.caseRelPath))}</span>
        </button>`
      : "";

    barEl.className = "source-manuscript-bar mode-source";
    barEl.style.display = "flex";
    barEl.innerHTML = `
      <div class="smb-left">
        ${returnBtnHtml}
        <span class="smb-badge">${Icons.sourceNote}<span>${escapeHtml(t("doc.sourceBadge"))}</span></span>
      </div>
      <div class="smb-right">
        <select class="ks-select smb-case-select" id="source-extract-case-select" title="Target Case for Extraction">${caseOptionsHtml}</select>
        <button type="button" class="ks-btn smb-extract-btn" id="extract-source-to-case-btn">
          ${Icons.sparkles}
          <span>${escapeHtml(t("doc.extractToCase"))}</span>
        </button>
      </div>
    `;

    upgradeSelectToCustomSelect(
      document.getElementById("source-extract-case-select") as HTMLSelectElement | null,
    );

    const retBtn = document.getElementById("source-return-case-btn");
    if (retBtn && sourceReturnBreadcrumb) {
      const crumb = sourceReturnBreadcrumb;
      retBtn.onclick = async (ev) => {
        ev.stopPropagation();
        await callIpc("open_markdown_file", { rel_path: crumb.caseRelPath });
        if (crumb.nodeId) {
          focusedNodeId = crumb.nodeId;
          centerCameraOnNode(crumb.nodeId);
          jumpToEditorLine(crumb.lineNumber, crumb.nodeId, false);
        } else if (crumb.caseId) {
          centerCameraOnTerritory(crumb.caseId);
        }
      };
    }

    const extractBtn = document.getElementById("extract-source-to-case-btn");
    if (extractBtn) {
      extractBtn.onclick = (ev) => {
        ev.stopPropagation();
        void extractActiveSourceToCase();
      };
    }
    return;
  }

  // Viewing a structured `cases/*.md` or `principles/*.md` document:
  // Show clickable `@source` provenance chips for the selected/focused node(s) (or all nodes in this case)
  const activeCaseStem = SNAP.active_file_path
    .replace(/^cases\//, "")
    .replace(/^principles\//, "")
    .replace(/\.md$/, "");
  const activeSelIds =
    selectedNodeIds.size > 0
      ? Array.from(selectedNodeIds)
      : focusedNodeId
        ? [cleanNodeIdOf(focusedNodeId)]
        : [];
  const citationEntries: Array<{ nodeId: string; raw: string }> = [];

  for (const selId of activeSelIds) {
    const selNode = findSnapNode(selId);
    if (selNode && (selNode.sources?.length ?? 0) > 0) {
      for (const src of selNode.sources ?? []) {
        citationEntries.push({ nodeId: cleanNodeIdOf(selNode.node_id), raw: src });
      }
    }
  }
  if (citationEntries.length === 0) {
    for (const n of SNAP.scene.nodes) {
      if (n.branch_id === "main" && n.case_id === activeCaseStem && (n.sources?.length ?? 0) > 0) {
        for (const src of n.sources ?? []) {
          citationEntries.push({ nodeId: cleanNodeIdOf(n.node_id), raw: src });
        }
      }
    }
  }

  if (citationEntries.length === 0) {
    barEl.style.display = "none";
    barEl.innerHTML = "";
    return;
  }

  const chipsHtml = citationEntries
    .slice(0, 4)
    .map((entry) => {
      const spec = parseSourceCitationSpec(entry.raw);
      return `<button type="button" class="smb-source-chip" data-source-raw="${escapeHtml(entry.raw)}" data-source-node="${escapeHtml(entry.nodeId)}" title="${escapeHtml(spec.relPath)}">
        ${Icons.paperclip}
        <span class="smb-chip-node">#${escapeHtml(entry.nodeId)}</span>
        <span class="smb-chip-label">${escapeHtml(spec.label)}</span>
      </button>`;
    })
    .join("");

  barEl.className = "source-manuscript-bar mode-provenance";
  barEl.style.display = "flex";
  barEl.innerHTML = `
    <span class="smb-prov-title">${Icons.sourceNote}<span>${escapeHtml(t("doc.sourceCitations"))}</span></span>
    <div class="smb-chip-list">${chipsHtml}</div>
  `;

  barEl.querySelectorAll<HTMLElement>(".smb-source-chip").forEach((chip) => {
    chip.onclick = (ev) => {
      ev.stopPropagation();
      const raw = chip.dataset.sourceRaw ?? "";
      const nid = chip.dataset.sourceNode;
      if (raw) {
        void openSourceCitation(raw, nid);
      }
    };
  });
}

function initCodeMirrorEditor(mountEl: HTMLElement, initialBodyDoc: string) {
  const startState = EditorState.create({
    doc: initialBodyDoc,
    extensions: [
      lineNumbers({
        formatNumber: (lineNo) => String(lineNo + currentFrontmatterLineCount),
      }),
      drawSelection({ cursorBlinkRate: 530 }),
      dropCursor(),
      highlightActiveLine(),
      history(),
      markdown(),
      newlyWovenLinesField,
      createKeystaveLivePreviewExtension({
        onCursorNodeChange: (nodeId) => {
          const cleanId = nodeId ? nodeId.replace(/^#/, "") : null;
          if (cleanId && focusedNodeId !== cleanId) {
            focusedNodeId = cleanId;
            const statusEl = document.getElementById("cursor-node-indicator");
            if (statusEl) {
              statusEl.textContent = `#${cleanId}`;
            }
            updateFloatingNodeInspector();
            renderSourceAndProvenanceBar();
          }
        },
      }),
      keymap.of([
        ...defaultKeymap,
        ...historyKeymap,
        {
          key: "Mod-k",
          run: () => {
            openAgentPanel();
            return true;
          },
        },
        {
          key: "Mod-j",
          run: () => {
            toggleAgentPanel();
            return true;
          },
        },
        {
          key: "Mod-s",
          run: (view) => {
            if (SNAP) {
              const fullMd = reassembleMarkdownFrontmatterAndBody(
                currentRawFrontmatterBlock,
                view.state.doc.toString(),
              );
              void saveMarkdownNow(SNAP.active_file_path, fullMd);
              showToast(`Saved ${SNAP.active_file_path}`, "SYNC");
            }
            return true;
          },
        },
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !isApplyingRemoteDoc && SNAP) {
          const fileToSave = SNAP.active_file_path;
          const fullMd = reassembleMarkdownFrontmatterAndBody(
            currentRawFrontmatterBlock,
            update.state.doc.toString(),
          );
          setSaveStatus(t("top.editing"), "editing");
          if (saveDebounceTimer) {
            clearTimeout(saveDebounceTimer);
          }
          saveDebounceTimer = setTimeout(() => {
            saveDebounceTimer = null;
            void saveMarkdownNow(fileToSave, fullMd);
          }, 380);
        }
      }),
    ],
  });

  editorView = new EditorView({
    state: startState,
    parent: mountEl,
  });

  mountEl.addEventListener("mousedown", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target || !editorView) return;
    // Clicking in empty padding/host space below `.cm-content` focuses the editor at document end
    if (target === mountEl || target.classList.contains("cm-scroller") || target.classList.contains("cm-editor")) {
      requestAnimationFrame(() => {
        if (!editorView) return;
        const endPos = editorView.state.doc.length;
        editorView.dispatch({ selection: { anchor: endPos, head: endPos } });
        editorView.focus();
      });
    }
  });

  mountEl.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target || !target.classList.contains("cm-ks-pill")) return;
    const kind = target.dataset.kind;
    const raw = target.dataset.raw ?? "";
    if (kind === "entity_tag") {
      const entityName = raw.replace(/^@/, "");
      const next = SNAP?.highlighted_entity === entityName ? null : entityName;
      void callIpc("highlight_entity_thread", { entity_name: next }).then(() => {
        if (next) {
          focusEntityThreadOnCanvas(next);
        }
      });
      showToast(next ? `@${entityName}` : "All Entities", "ENTITY");
    } else if (kind === "node_id") {
      focusedNodeId = raw.replace(/^#/, "");
      centerCameraOnNode(focusedNodeId);
      updateFloatingNodeInspector();
      renderSourceAndProvenanceBar();
    } else if (kind === "source_ref") {
      void openSourceCitation(raw, focusedNodeId ?? undefined);
    }
  });
}

async function saveMarkdownNow(relPath: string, fullMarkdownContent: string) {
  setSaveStatus(t("top.syncing"), "syncing");
  const t0 = performance.now();
  lastLoadedFullContent = fullMarkdownContent;
  await callIpc("save_markdown_file", { rel_path: relPath, content: fullMarkdownContent });
  const elapsed = (performance.now() - t0).toFixed(1);
  setSaveStatus(`${t("top.synced")} · ${elapsed}ms`, "synced");
}

let saveSpinStopTimer: ReturnType<typeof setTimeout> | null = null;

export function setSaveStatus(text: string, state?: "synced" | "syncing" | "editing") {
  const resolvedState: "synced" | "syncing" | "editing" =
    state ??
    (text === t("top.syncing") || text.toLowerCase().includes("syncing") || text.includes("同步中")
      ? "syncing"
      : text === t("top.editing") || text.toLowerCase().includes("editing") || text.includes("编辑中")
        ? "editing"
        : "synced");
  const badgeEl = document.getElementById("save-status-badge");
  if (badgeEl) {
    badgeEl.setAttribute("data-sync-state", resolvedState);
    if (resolvedState === "syncing" || resolvedState === "editing") {
      if (saveSpinStopTimer) {
        clearTimeout(saveSpinStopTimer);
        saveSpinStopTimer = null;
      }
      badgeEl.setAttribute("data-sync-spinning", "true");
    } else if (badgeEl.getAttribute("data-sync-spinning") === "true") {
      if (saveSpinStopTimer) {
        clearTimeout(saveSpinStopTimer);
      }
      saveSpinStopTimer = setTimeout(() => {
        badgeEl.removeAttribute("data-sync-spinning");
        saveSpinStopTimer = null;
      }, 650);
    }
  }
  const textEl = document.getElementById("save-status-text");
  if (textEl) {
    textEl.textContent = text;
  } else if (badgeEl) {
    badgeEl.textContent = text;
  }
}

function renderObsidianPropertiesPanel(fullMarkdown: string) {
  const parsed = splitMarkdownFrontmatterAndBody(fullMarkdown);
  currentRawFrontmatterBlock = parsed.rawFrontmatterBlock;
  currentFrontmatterLineCount = parsed.frontmatterLineCount;

  const titleEl = document.getElementById("obs-doc-title");
  if (titleEl) {
    titleEl.textContent = parsed.title;
  }

  const propsGridEl = document.getElementById("obs-properties-grid");
  if (propsGridEl) {
    const entries = Object.entries(parsed.properties).filter(([k]) => k !== "title");
    if (entries.length === 0) {
      propsGridEl.innerHTML = "";
    } else {
      propsGridEl.innerHTML = entries
        .map(([key, val]) => {
          if (key === "tags" && Array.isArray(val)) {
            const tagsHtml = val
              .map((tagVal) => `<span class="obs-tag-pill">${escapeHtml(tagVal)}</span>`)
              .join("");
            return `<div class="obs-prop-row">
              <span class="obs-prop-key">${Icons.tag}<span>tags</span></span>
              <div class="obs-prop-val">${tagsHtml}</div>
            </div>`;
          }
          if (key === "status") {
            const s = String(val);
            return `<div class="obs-prop-row">
              <span class="obs-prop-key">${Icons.activity}<span>status</span></span>
              <div class="obs-prop-val"><span class="obs-status-badge obs-status-${escapeHtml(s)}"><i class="obs-status-dot"></i>${escapeHtml(s)}</span></div>
            </div>`;
          }
          if (key === "summary") {
            return `<div class="obs-prop-row obs-prop-summary-row">
              <span class="obs-prop-key">${Icons.alignLeft}<span>summary</span></span>
              <div class="obs-prop-val obs-prop-summary" title="${escapeHtml(String(val))}">${escapeHtml(String(val))}</div>
            </div>`;
          }
          return `<div class="obs-prop-row">
            <span class="obs-prop-key">${Icons.hash}<span>${escapeHtml(key)}</span></span>
            <div class="obs-prop-val obs-prop-mono">${escapeHtml(Array.isArray(val) ? val.join(", ") : val)}</div>
          </div>`;
        })
        .join("");
    }
  }

  const rawYamlPre = document.getElementById("obs-raw-yaml-pre");
  if (rawYamlPre) {
    rawYamlPre.textContent = parsed.rawFrontmatterBlock.trim();
    rawYamlPre.style.display =
      showRawYamlDrawer && parsed.rawFrontmatterBlock ? "block" : "none";
  }

  renderSourceAndProvenanceBar(parsed.properties);

  return parsed.bodyMarkdown;
}

export async function selectNodeOnCanvas(
  caseId: string,
  fileLineNumber: number,
  nodeId: string,
  expandImmediately = false,
  chainMode = false,
  preserveMultiSelect = false,
) {
  closeMutationDiffInDrawer();
  const cleanId = nodeId.replace(/^#/, "");
  if (preserveMultiSelect) {
    focusedNodeId = cleanId;
    focusedChainMode = pinnedDetailNodeIds.size > 0;
  } else {
    setSingleCanvasNodeSelection(cleanId, chainMode);
  }

  if (SNAP) {
    const targetFile = findVaultFileForCaseId(caseId);
    if (targetFile && targetFile.rel_path !== SNAP.active_file_path) {
      await callIpc("open_markdown_file", { rel_path: targetFile.rel_path });
    }
  }

  jumpToEditorLine(fileLineNumber, nodeId, expandImmediately);
  renderSourceAndProvenanceBar();
  if (expandImmediately) {
    expandRightDrawer();
  }
  updateFloatingNodeInspector();
}

export async function jumpToNodeInProject(caseId: string, fileLineNumber: number, nodeId: string) {
  await selectNodeOnCanvas(caseId, fileLineNumber, nodeId, false);
}

export function jumpToEditorLine(fileLineNumber: number, nodeId?: string, focusEditor = false) {
  if (!editorView) return;
  const doc = editorView.state.doc;
  const bodyLine = Math.max(1, fileLineNumber - currentFrontmatterLineCount);
  const clampedLine = Math.max(1, Math.min(doc.lines, bodyLine));
  const lineObj = doc.line(clampedLine);

  editorView.dispatch({
    selection: { anchor: lineObj.from, head: lineObj.to },
    effects: [
      EditorView.scrollIntoView(lineObj.from, { y: "center" }),
      setNewlyWovenLinesEffect.of([clampedLine]),
    ],
  });
  if (focusEditor || activeStageMode === "preview" || canvasDrawerState === "expanded") {
    editorView.focus();
  }

  if (nodeId) {
    const cleanId = nodeId.replace(/^#/, "");
    focusedNodeId = cleanId;
    const statusEl = document.getElementById("cursor-node-indicator");
    if (statusEl) {
      statusEl.textContent = `#${cleanId} · L${fileLineNumber}`;
    }
  }
}

function findVaultFileForCaseId(caseId: string): VaultFileEntry | undefined {
  if (!SNAP) return undefined;
  return (
    SNAP.vault_files.find((f) => f.id === caseId) ??
    SNAP.vault_files.find((f) => caseId.includes(f.id) || f.id.includes(caseId))
  );
}

// ── Item 2: Authoritative Zero-Gradient Chronograph Bi-Temporal Timeline ──

export function formatTimelineItemSummary(rawContent: string, fallbackSummary: string): string {
  const cleaned = (rawContent || "")
    .replace(/^[-*]\s*\[[a-z_]+:#[a-z0-9_-]+\]\s*/i, "")
    .replace(/@(?:time|entity|source):[^\s,;]+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallbackSummary;
}

function computeDynamicTimelinePoints(): TimelineKeyframePoint[] {
  const dateMap = new Map<
    string,
    {
      factCount: number;
      noteCount: number;
      decisionCount: number;
      falsifiedCount: number;
      nodeIds: string[];
      firstContent: string;
    }
  >();

  for (const d of ["2026-06-17", "2026-06-18", "2026-06-19", "2026-06-20", "2026-06-26"]) {
    dateMap.set(d, {
      factCount: 0,
      noteCount: 0,
      decisionCount: 0,
      falsifiedCount: 0,
      nodeIds: [],
      firstContent: "",
    });
  }

  if (SNAP?.scene?.nodes) {
    for (const n of SNAP.scene.nodes) {
      const d = n.event_time || n.recorded_at;
      if (!d) continue;
      let entry = dateMap.get(d);
      if (!entry) {
        entry = {
          factCount: 0,
          noteCount: 0,
          decisionCount: 0,
          falsifiedCount: 0,
          nodeIds: [],
          firstContent: "",
        };
        dateMap.set(d, entry);
      }
      const cleanId = `#${n.node_id.replace(/^#/, "")}`;
      if (!entry.nodeIds.includes(cleanId)) {
        entry.nodeIds.push(cleanId);
      }
      if (!entry.firstContent && n.content) {
        entry.firstContent = n.content;
      }
      if (n.node_type === "fact") entry.factCount++;
      else if (n.node_type === "decision" || n.node_type === "outcome") entry.decisionCount++;
      else entry.noteCount++;

      if (n.invalidated_at) {
        let invEntry = dateMap.get(n.invalidated_at);
        if (!invEntry) {
          invEntry = {
            factCount: 0,
            noteCount: 0,
            decisionCount: 0,
            falsifiedCount: 0,
            nodeIds: [],
            firstContent: "",
          };
          dateMap.set(n.invalidated_at, invEntry);
        }
        invEntry.falsifiedCount++;
        if (!invEntry.nodeIds.includes(cleanId)) {
          invEntry.nodeIds.push(cleanId);
        }
      }
    }
  }

  const sortedDates = Array.from(dateMap.keys()).sort();
  const summaries = TIMELINE_SUMMARIES_I18N[currentLang];
  const points: TimelineKeyframePoint[] = sortedDates.map((d) => {
    const info = dateMap.get(d)!;
    const shortLabel = d.length >= 10 ? d.slice(5, 10) : d;
    const summary =
      summaries[d] ||
      formatTimelineItemSummary(info.firstContent, t("timeline.liveSummary"));
    return {
      date: d,
      label: shortLabel,
      summary,
      factCount: info.factCount,
      noteCount: info.noteCount,
      decisionCount: info.decisionCount,
      falsifiedCount: info.falsifiedCount,
      nodeIds: info.nodeIds,
    };
  });

  const totalNodes = SNAP?.scene?.nodes?.length ?? 0;
  points.push({
    date: null,
    label: t("timeline.liveTick"),
    summary: t("timeline.liveSummary"),
    factCount: Math.max(1, Math.round(totalNodes * 0.4)),
    noteCount: Math.max(1, Math.round(totalNodes * 0.3)),
    decisionCount: Math.max(1, Math.round(totalNodes * 0.3)),
    falsifiedCount: SNAP?.overview?.falsified_nodes ?? 1,
    nodeIds: ["ALL"],
  });

  return points;
}

export function stepNodeTemporalTransition(
  prev: NodeTemporalTransitionState | undefined,
  targetVisible: boolean,
  targetAccentHex: string,
  dt = 1 / 60,
): NodeTemporalTransitionState {
  const targetPresence = targetVisible ? 1.0 : 0.0;
  if (!prev) {
    return {
      presence: targetPresence,
      pulse: 0.0,
      accentHex: targetAccentHex,
    };
  }
  const safeDt = Math.max(0.001, Math.min(0.08, Number.isFinite(dt) ? dt : 1 / 60));
  const alpha = Math.min(1.0, 1.0 - Math.exp(-13.5 * safeDt));
  const nextPresence = prev.presence + (targetPresence - prev.presence) * alpha;
  const snappedPresence =
    Math.abs(targetPresence - nextPresence) < 0.003 ? targetPresence : nextPresence;
  const nextPulse = prev.pulse > 0.004 ? prev.pulse * Math.exp(-2.8 * safeDt) : 0.0;
  const nextAccentHex =
    prev.accentHex.toLowerCase() === targetAccentHex.toLowerCase()
      ? targetAccentHex
      : lerpHexColor(prev.accentHex, targetAccentHex, Math.min(1.0, alpha * 1.15));
  return {
    presence: snappedPresence,
    pulse: nextPulse,
    accentHex: nextAccentHex,
  };
}

function triggerSmoothTemporalSliceTransition(pt: TimelineKeyframePoint | undefined) {
  cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.45);
  if (!SNAP?.scene?.nodes) return;
  const sliceIds = new Set(
    (pt?.nodeIds ?? [])
      .filter((id) => id !== "ALL")
      .map((id) => id.replace(/^#/, "")),
  );
  const targetDate = pt?.date ?? null;
  for (const n of SNAP.scene.nodes) {
    const cleanId = n.node_id.replace(/^#/, "");
    const key = `${cleanId}::${n.branch_id}`;
    const isDirectSliceEvent =
      sliceIds.has(cleanId) ||
      (targetDate !== null &&
        (n.event_time === targetDate ||
          n.recorded_at.slice(0, 10) === targetDate ||
          (n.invalidated_at && n.invalidated_at.slice(0, 10) === targetDate)));
    const existing = nodeTemporalStateMap.get(key);
    if (existing) {
      if (isDirectSliceEvent) {
        existing.pulse = 1.0;
      } else if (targetDate === null && existing.presence < 0.95) {
        existing.pulse = 0.85;
      }
    } else if (isDirectSliceEvent) {
      nodeTemporalStateMap.set(key, {
        presence: 0.0,
        pulse: 1.0,
        accentHex: statusAccentColor(n.status, n.branch_id),
      });
    }
  }
}

function applyScrubberIndex(idx: number, announceToast = false) {
  if (timelinePoints.length === 0) return;
  const clampedIdx = Math.max(0, Math.min(timelinePoints.length - 1, idx));
  const pt = timelinePoints[clampedIdx];

  const slider = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
  if (slider) {
    slider.max = String(Math.max(1, timelinePoints.length - 1));
    slider.value = String(clampedIdx);
  }

  updateKineticTrackVisuals(clampedIdx, timelinePoints.length);
  triggerSmoothTemporalSliceTransition(pt);
  pluginHost?.emitTemporalChange(pt?.date ?? "LIVE");
  void callIpc("set_scrubber_timestamp", { timestamp: pt?.date ?? null });

  if (announceToast) {
    showToast(
      pt?.date ? `${t("timeline.slicePrefix")}${pt.date} · ${pt.summary}` : t("timeline.liveHead"),
      "TIMELINE",
    );
  }
}

let lastTimelineRulerSignature = "";

export function resolveTimelineTickIndexFromRatio(
  ratio: number,
  totalCount: number,
): number {
  if (totalCount <= 1) return 0;
  const clamped = Math.max(0, Math.min(0.999999, Number.isFinite(ratio) ? ratio : 0));
  return Math.max(0, Math.min(totalCount - 1, Math.floor(clamped * totalCount)));
}

export function computeTimelinePlayheadLeftPct(
  activeIdx: number,
  totalCount: number,
  tickOffsetLeft?: number,
  tickOffsetWidth?: number,
  trackClientWidth?: number,
): number {
  if (totalCount <= 0) return 100;
  const clampedIdx = Math.max(0, Math.min(totalCount - 1, activeIdx));
  if (
    typeof tickOffsetLeft === "number" &&
    typeof tickOffsetWidth === "number" &&
    typeof trackClientWidth === "number" &&
    tickOffsetWidth > 0 &&
    trackClientWidth > 0
  ) {
    const centerPx = tickOffsetLeft + tickOffsetWidth * 0.5;
    return Math.max(0, Math.min(100, (centerPx / trackClientWidth) * 100));
  }
  return ((clampedIdx + 0.5) / totalCount) * 100;
}

function updateKineticTrackVisuals(activeIdx: number, totalCount: number) {
  const fillEl = document.getElementById("kinetic-track-fill");
  const thumbEl = document.getElementById("kinetic-thumb-beacon");
  const wrapEl = document.getElementById("kinetic-track-wrap");
  const rulerEl = document.getElementById("aeon-timeline-ticks");
  const labelEl = document.getElementById("time-scrubber-label");
  const textEl = document.getElementById("time-scrubber-text");
  const summaryEl = document.getElementById("timeline-active-summary");

  let activeTickEl: HTMLElement | null = null;
  if (rulerEl) {
    rulerEl.querySelectorAll<HTMLElement>(".aeon-tick-item").forEach((tickEl) => {
      const idx = Number(tickEl.dataset.tickIdx ?? -1);
      const isSelected = idx === activeIdx;
      const isPassed = idx <= activeIdx;
      tickEl.classList.toggle("active", isSelected);
      tickEl.classList.toggle("passed", isPassed);
      if (isSelected) {
        activeTickEl = tickEl;
      }
    });
  }

  const cellCenterPct = computeTimelinePlayheadLeftPct(
    activeIdx,
    totalCount,
    (activeTickEl as HTMLElement | null)?.offsetLeft,
    (activeTickEl as HTMLElement | null)?.offsetWidth,
    wrapEl?.clientWidth,
  );

  const pt = timelinePoints[activeIdx];
  const isHistorical = Boolean(pt && pt.date !== null);

  if (fillEl) fillEl.style.width = `${cellCenterPct}%`;
  if (thumbEl) thumbEl.style.left = `${cellCenterPct}%`;
  if (wrapEl) wrapEl.classList.toggle("historical", isHistorical);
  if (labelEl) {
    labelEl.classList.toggle("historical", isHistorical);
    labelEl.title = isHistorical ? t("timeline.tipHistorical") : t("timeline.tipLive");
  }
  if (textEl) {
    textEl.textContent = pt?.date ? `${t("timeline.slicePrefix")}${pt.date}` : t("timeline.liveHead");
  }
  if (summaryEl && pt) {
    if (summaryEl.textContent !== pt.summary) {
      summaryEl.textContent = pt.summary;
    }
    summaryEl.title = pt.summary;
  }
}

function renderAeonTimelineRuler(activeScrubberDate: string | null) {
  timelinePoints = computeDynamicTimelinePoints();
  const rulerEl = document.getElementById("aeon-timeline-ticks");
  if (!rulerEl) return;

  let activeIdx = timelinePoints.findIndex(
    (pt) => (pt.date === null && activeScrubberDate === null) || pt.date === activeScrubberDate,
  );
  if (activeIdx < 0) {
    activeIdx = timelinePoints.length - 1;
  }

  const slider = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
  if (slider) {
    slider.max = String(Math.max(1, timelinePoints.length - 1));
    slider.value = String(activeIdx);
  }

  const metricsEl = document.getElementById("timeline-metrics-strip");
  if (metricsEl && SNAP) {
    const vis = SNAP.latest_frame.active_visible_nodes_at_scrubber;
    const res = SNAP.latest_frame.restored_falsified_nodes_at_scrubber;
    const fal = SNAP.overview.falsified_nodes;
    const unitSuffix = t("timeline.unitItems") ? ` ${escapeHtml(t("timeline.unitItems"))}` : "";
    const restoredPillHtml =
      res > 0
        ? `<span class="tl-metric-pill restored-active">${escapeHtml(t("timeline.restored"))} <strong>${res}</strong>${unitSuffix}</span>`
        : "";
    const falsifiedPillHtml =
      fal > 0
        ? `<span class="tl-metric-pill">${escapeHtml(t("timeline.falsified"))} <strong>${fal}</strong>${unitSuffix}</span>`
        : "";
    metricsEl.innerHTML = `
      <span class="tl-metric-pill">${escapeHtml(t("timeline.vis"))} <strong>${vis}</strong>${unitSuffix}</span>
      ${restoredPillHtml}
      ${falsifiedPillHtml}
    `;
  }

  const rulerSignature = timelinePoints
    .map(
      (pt) =>
        `${pt.date ?? "LIVE"}:${pt.label}:${pt.summary}:${pt.factCount}:${pt.noteCount}:${pt.decisionCount}:${pt.falsifiedCount}:${pt.nodeIds.join(",")}`,
    )
    .join("|");

  rulerEl.style.gridTemplateColumns = `repeat(${timelinePoints.length}, minmax(0, 1fr))`;

  if (lastTimelineRulerSignature !== rulerSignature) {
    lastTimelineRulerSignature = rulerSignature;
    rulerEl.innerHTML = timelinePoints
      .map((pt, idx) => {
        const isSelected = idx === activeIdx;
        const isPassed = idx <= activeIdx;
        const fH = Math.min(8, 2 + pt.factCount * 2);
        const nH = Math.min(8, 2 + pt.noteCount * 2);
        const dH = Math.min(8, 2 + pt.decisionCount * 2);
        const xH = pt.falsifiedCount > 0 ? Math.min(8, 3 + pt.falsifiedCount * 2) : 0;

        return `<div class="aeon-tick-item ${isSelected ? "active" : ""} ${isPassed ? "passed" : ""}" data-tick-idx="${idx}" title="${escapeHtml(pt.summary)}">
          <div class="aeon-vernier-subticks"><i></i><i></i><i></i><i></i><i></i></div>
          <div class="aeon-tick-top-row">
            <div class="aeon-tick-date-group">
              <div class="aeon-tick-pip"></div>
              <div class="aeon-tick-date">${escapeHtml(pt.label)}</div>
            </div>
            <div class="aeon-tick-density">
              <span class="density-bar fact" style="height:${fH}px"></span>
              <span class="density-bar note" style="height:${nH}px"></span>
              <span class="density-bar decision" style="height:${dH}px"></span>
              ${xH > 0 ? `<span class="density-bar falsified" style="height:${xH}px"></span>` : ""}
            </div>
          </div>
          <div class="aeon-tick-sub">${escapeHtml(pt.summary)}</div>
        </div>`;
      })
      .join("");

    const popoverEl = document.getElementById("timeline-hover-popover");

    rulerEl.querySelectorAll<HTMLElement>(".aeon-tick-item").forEach((el) => {
      const idx = Number(el.dataset.tickIdx ?? timelinePoints.length - 1);
      const pt = timelinePoints[idx];

      el.onclick = () => {
        stopTimelinePlayback();
        applyScrubberIndex(idx, true);
      };

      el.onmouseenter = () => {
        if (!popoverEl || !pt) return;
        const chips = pt.nodeIds
          .slice(0, 6)
          .map((id) => {
            const label =
              id === "ALL" ? (currentLang === "zh" ? "当前全部节点" : "All current nodes") : id;
            return `<span class="tl-pop-node-chip">${escapeHtml(label)}</span>`;
          })
          .join("");
        const countMeta =
          currentLang === "zh"
            ? `事实 ${pt.factCount} · 推演 ${pt.noteCount} · 决策 ${pt.decisionCount}${pt.falsifiedCount > 0 ? ` · 已失效 ${pt.falsifiedCount}` : ""}`
            : `${pt.factCount} Facts · ${pt.noteCount} Notes · ${pt.decisionCount} Decisions${pt.falsifiedCount > 0 ? ` · ${pt.falsifiedCount} Invalidated` : ""}`;
        popoverEl.innerHTML = `
          <div class="tl-pop-header">
            <strong>${escapeHtml(pt.date ?? t("timeline.liveHead"))}</strong>
            <span>${escapeHtml(countMeta)}</span>
          </div>
          <div class="tl-pop-summary">${escapeHtml(pt.summary)}</div>
          <div class="tl-pop-nodes">${chips}</div>
        `;
        const dockRect = document.getElementById("aeon-scrubber-dock")?.getBoundingClientRect();
        const itemRect = el.getBoundingClientRect();
        if (dockRect) {
          const centerX = itemRect.left - dockRect.left + itemRect.width * 0.5;
          const clampedX = Math.max(140, Math.min(dockRect.width - 140, centerX));
          popoverEl.style.left = `${clampedX}px`;
        }
        popoverEl.classList.add("visible");
      };

      el.onmouseleave = () => {
        popoverEl?.classList.remove("visible");
      };
    });
  }

  updateKineticTrackVisuals(activeIdx, timelinePoints.length);
}

function updatePlayButtonUi() {
  const playBtn = document.getElementById("timeline-play-btn");
  if (!playBtn) return;
  if (timelinePlaying) {
    playBtn.innerHTML = `<svg class="ks-svg-icon" width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg><span>${escapeHtml(t("timeline.pause"))}</span>`;
    playBtn.classList.add("playing");
  } else {
    playBtn.innerHTML = `<svg class="ks-svg-icon" width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg><span>${escapeHtml(t("timeline.play"))}</span>`;
    playBtn.classList.remove("playing");
  }
}

function toggleTimelinePlayback() {
  if (timelinePlaying) {
    stopTimelinePlayback();
    return;
  }
  timelinePlaying = true;
  updatePlayButtonUi();

  const slider = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
  let curIdx = slider ? Number(slider.value) : 0;
  if (curIdx >= timelinePoints.length - 1) {
    curIdx = 0;
    applyScrubberIndex(0, false);
  }

  const intervalMs = Math.round(1350 / timelinePlaybackSpeed);
  timelinePlayTimer = setInterval(() => {
    if (!timelinePlaying) return;
    curIdx++;
    if (curIdx >= timelinePoints.length) {
      stopTimelinePlayback();
      return;
    }
    applyScrubberIndex(curIdx, false);
  }, intervalMs);
}

function stopTimelinePlayback() {
  timelinePlaying = false;
  if (timelinePlayTimer) {
    clearInterval(timelinePlayTimer);
    timelinePlayTimer = null;
  }
  updatePlayButtonUi();
}

// ── Mutation History Diff View in Right Document Drawer & Bottom Dock What-If Sandbox ──

let activeDiffMutationId: string | null = null;
const fileContentByRelPathCache = new Map<string, string>();

export function closeMutationDiffInDrawer() {
  activeDiffMutationId = null;
  const docViewEl = document.querySelector<HTMLElement>(".drawer-view-doc");
  if (docViewEl) {
    docViewEl.setAttribute("data-diff-open", "false");
  }
  document
    .querySelectorAll<HTMLElement>("#sidebar-mutation-list .mutation-card")
    .forEach((card) => card.classList.remove("active-diff"));
}

export async function openMutationDiffInDrawer(mutationId: string) {
  if (!SNAP) return;
  let recentMuts = SNAP.overview.recent_mutations ?? [];
  let mut = recentMuts.find((m) => m.mutation_id === mutationId);
  if (!mut) return;

  if (mut.file_path && mut.file_path !== SNAP.active_file_path) {
    await callIpc("open_markdown_file", { rel_path: mut.file_path });
    recentMuts = SNAP.overview.recent_mutations ?? [];
    mut = recentMuts.find((m) => m.mutation_id === mutationId) ?? mut;
  }

  activeDiffMutationId = mutationId;
  const currentFileMarkdown =
    (mut.file_path ? fileContentByRelPathCache.get(mut.file_path) : undefined) ??
    SNAP.active_file_content ??
    "";
  const { beforeMarkdown, afterMarkdown } = resolveMutationBeforeAfterMarkdown(
    mutationId,
    recentMuts,
    mut.file_path || SNAP.active_file_path,
    currentFileMarkdown,
  );
  const diff = computeMarkdownLineDiff(beforeMarkdown, afterMarkdown);

  const docViewEl = document.querySelector<HTMLElement>(".drawer-view-doc");
  if (docViewEl) {
    docViewEl.setAttribute("data-diff-open", "true");
  }

  const titleEl = document.getElementById("diff-mut-title");
  if (titleEl) {
    titleEl.textContent = mut.summary;
    titleEl.title = mut.summary;
  }
  const metaEl = document.getElementById("diff-mut-meta");
  if (metaEl) {
    const projId = SNAP.active_project_id || "proj-2025-venture";
    metaEl.textContent = `${projId}/${mut.file_path} · ${mut.source_channel} · ${mut.created_at}`;
  }
  const statsEl = document.getElementById("diff-mut-stats");
  if (statsEl) {
    statsEl.textContent = `+${diff.addedCount} / -${diff.removedCount}`;
  }

  const bodyEl = document.getElementById("doc-mutation-diff-body");
  if (bodyEl) {
    bodyEl.innerHTML = diff.lines
      .map((ln) => {
        const cls =
          ln.kind === "add"
            ? "diff-line-add"
            : ln.kind === "del"
              ? "diff-line-del"
              : "diff-line-ctx";
        const sign = ln.kind === "add" ? "+" : ln.kind === "del" ? "-" : " ";
        return `<div class="diff-line ${cls}">
          <span class="diff-line-num">${ln.oldLine ?? ""}</span>
          <span class="diff-line-num">${ln.newLine ?? ""}</span>
          <span class="diff-line-sign">${sign}</span>
          <span class="diff-line-text">${escapeHtml(ln.text || " ")}</span>
        </div>`;
      })
      .join("");

    requestAnimationFrame(() => {
      const firstChanged = bodyEl.querySelector<HTMLElement>(".diff-line-add, .diff-line-del");
      if (firstChanged) {
        firstChanged.scrollIntoView({ block: "center" });
      }
    });
  }

  document
    .querySelectorAll<HTMLElement>("#sidebar-mutation-list .mutation-card")
    .forEach((card) => {
      card.classList.toggle("active-diff", card.dataset.mutId === mutationId);
    });

  expandRightDrawer({ view: "doc", exitPreviewToCanvas: activeStageMode === "preview" });

  // Focus the canvas camera on the mutated what-if branch, node, or territory
  const branchMatch = mut.summary.match(/(what-if\/[a-z0-9\u4e00-\u9fa5_-]+)/i);
  const nodeMatch = mut.summary.match(/#([a-z0-9_-]+)/i);
  if (
    branchMatch &&
    (SNAP?.active_branch_id === branchMatch[1] || showAllWhatIfBranches)
  ) {
    focusWhatIfScenarioOnCanvas({
      kind: "branch",
      branchId: branchMatch[1],
      pivotNodeId: nodeMatch ? nodeMatch[1] : undefined,
    });
    cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.72);
  } else if (nodeMatch) {
    const cleanId = nodeMatch[1].replace(/^#/, "");
    setSingleCanvasNodeSelection(cleanId, false);
    centerCameraOnNode(cleanId);
    cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.72);
  } else if (mut.case_id) {
    centerCameraOnTerritory(mut.case_id);
    cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.55);
  }
}

function getResolvedWhatIfDetails(): WhatIfBranchDetail[] {
  if (!SNAP) return [];
  return resolveWhatIfBranchesByPivot(
    SNAP.overview.branches ?? [],
    SNAP.overview.what_if_details,
    SNAP.scene.nodes,
  ).details;
}

let lastWhatIfDockSignature = "";
let showAllWhatIfBranches = false;
let hoveredWhatIfBranchId: string | null = null;
let whatIfConfirmPopoverState: WhatIfConfirmPopoverState = createInitialWhatIfConfirmPopoverState();

function closeWhatIfConfirmPopover(reason: "cancel" | "dismiss" = "dismiss") {
  whatIfConfirmPopoverState = stepWhatIfConfirmPopoverState(whatIfConfirmPopoverState, {
    type: reason,
  });
  syncWhatIfConfirmPopoverDom(null);
}

function syncWhatIfConfirmPopoverDom(anchorBtn?: HTMLElement | null) {
  const popEl = document.getElementById("whatif-confirm-popover");
  document
    .querySelectorAll<HTMLElement>("[data-whatif-promote], [data-whatif-discard]")
    .forEach((btn) => {
      const bid = btn.dataset.whatifPromote ?? btn.dataset.whatifDiscard ?? "";
      const kind: WhatIfConfirmActionKind = btn.dataset.whatifPromote ? "promote" : "discard";
      const isMatch =
        whatIfConfirmPopoverState.isOpen &&
        whatIfConfirmPopoverState.action === kind &&
        whatIfConfirmPopoverState.branchId === bid;
      btn.toggleAttribute("data-confirm-active", isMatch);
      btn.setAttribute("aria-expanded", isMatch ? "true" : "false");
    });

  if (!popEl) return;
  if (
    !whatIfConfirmPopoverState.isOpen ||
    !whatIfConfirmPopoverState.action ||
    !whatIfConfirmPopoverState.branchId
  ) {
    popEl.classList.remove("visible");
    popEl.setAttribute("data-confirm-action", "");
    popEl.hidden = true;
    popEl.innerHTML = "";
    return;
  }

  const branchId = whatIfConfirmPopoverState.branchId;
  const actionKind = whatIfConfirmPopoverState.action;
  const details = getResolvedWhatIfDetails();
  const detail = details.find((item) => item.branch_id === branchId);
  if (!detail) {
    whatIfConfirmPopoverState = createInitialWhatIfConfirmPopoverState();
    popEl.classList.remove("visible");
    popEl.setAttribute("data-confirm-action", "");
    popEl.hidden = true;
    popEl.innerHTML = "";
    return;
  }

  const token = getWhatIfBranchVisualToken(branchId);
  const friendlyTitle = formatWhatIfFriendlyName(branchId, detail.title);
  const isPromote = actionKind === "promote";
  const badgeText = isPromote
    ? currentLang === "zh"
      ? "合入主线确认"
      : "PROMOTE TO MAIN"
    : currentLang === "zh"
      ? "放弃分支确认"
      : "DISCARD SANDBOX";
  const titleText = isPromote
    ? currentLang === "zh"
      ? `确认将「${friendlyTitle}」合入主线？`
      : `Merge "${friendlyTitle}" into Mainline?`
    : currentLang === "zh"
      ? `确认放弃推演分支「${friendlyTitle}」？`
      : `Discard branch "${friendlyTitle}"?`;
  const descText = isPromote
    ? currentLang === "zh"
      ? `将把 ${detail.node_count} 个推演节点合入主线文档，后续可在左侧「变更历史」一键撤销并恢复该推演分支。`
      : `Merges ${detail.node_count} counterfactual nodes into mainline Markdown. Undoable anytime from Mutation History.`
    : currentLang === "zh"
      ? `将移除该沙盒推演分支（不修改主线文档），后续可在左侧「变更历史」一键撤销恢复。`
      : `Removes this sandbox branch without touching mainline docs. Undoable anytime from Mutation History.`;
  const cancelLabel = currentLang === "zh" ? "取消" : "Cancel";
  const confirmLabel = isPromote
    ? currentLang === "zh"
      ? "确认合入"
      : "Confirm Merge"
    : currentLang === "zh"
      ? "确认放弃"
      : "Confirm Discard";

  popEl.hidden = false;
  popEl.setAttribute("data-confirm-action", actionKind);
  popEl.setAttribute("data-confirm-branch", branchId);
  popEl.style.setProperty("--wi-pop-accent", isPromote ? "#10B981" : "#F43F5E");
  popEl.style.setProperty("--wi-branch-accent", token.accentHex);
  popEl.innerHTML = `
    <div class="whatif-confirm-top">
      <span class="whatif-confirm-badge ${isPromote ? "promote" : "discard"}">
        <i class="whatif-confirm-dot"></i>
        <span>${escapeHtml(badgeText)}</span>
      </span>
      <span class="whatif-confirm-branch-tag" style="color:${token.textHex};border-color:${token.badgeBorder};background:${token.badgeBg}">
        ${Icons.gitBranch}<span>${escapeHtml(friendlyTitle)}</span>
      </span>
    </div>
    <div class="whatif-confirm-title">${escapeHtml(titleText)}</div>
    <div class="whatif-confirm-desc">${escapeHtml(descText)}</div>
    <div class="whatif-confirm-actions">
      <button type="button" class="whatif-confirm-btn cancel" id="whatif-confirm-cancel-btn">${escapeHtml(cancelLabel)}</button>
      <button type="button" class="whatif-confirm-btn ${isPromote ? "promote" : "discard"}" id="whatif-confirm-submit-btn">
        ${isPromote ? Icons.check : Icons.close}<span>${escapeHtml(confirmLabel)}</span>
      </button>
    </div>
  `;

  const resolvedAnchor =
    anchorBtn ??
    document.querySelector<HTMLElement>(
      isPromote
        ? `[data-whatif-promote="${CSS.escape(branchId)}"]`
        : `[data-whatif-discard="${CSS.escape(branchId)}"]`,
    );
  const dockEl = document.getElementById("aeon-scrubber-dock");
  if (dockEl && resolvedAnchor) {
    const dockRect = dockEl.getBoundingClientRect();
    const btnRect = resolvedAnchor.getBoundingClientRect();
    if (dockRect.width > 0 && btnRect.width > 0) {
      const centerX = btnRect.left - dockRect.left + btnRect.width * 0.5;
      const clampedX = Math.max(158, Math.min(dockRect.width - 158, centerX));
      popEl.style.left = `${Math.round(clampedX)}px`;
    }
  }
  popEl.classList.add("visible");

  popEl.querySelector<HTMLButtonElement>("#whatif-confirm-cancel-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    closeWhatIfConfirmPopover("cancel");
  });

  popEl.querySelector<HTMLButtonElement>("#whatif-confirm-submit-btn")?.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    const targetBranch = whatIfConfirmPopoverState.branchId;
    const targetAction = whatIfConfirmPopoverState.action;
    whatIfConfirmPopoverState = stepWhatIfConfirmPopoverState(whatIfConfirmPopoverState, {
      type: "confirm",
    });
    syncWhatIfConfirmPopoverDom(null);
    if (!targetBranch || !targetAction) return;
    const branchDetail = getResolvedWhatIfDetails().find((d) => d.branch_id === targetBranch);
    if (targetAction === "promote") {
      hoveredWhatIfBranchId = null;
      showAllWhatIfBranches = false;
      await callIpc("promote_what_if_branch", { branch_id: targetBranch });
      renderWhatIfBottomDock(true);
      focusWhatIfScenarioOnCanvas({
        kind: "main",
        pivotNodeId: branchDetail?.pivot_node_id,
      });
      showToast(`${targetBranch} · ${t("whatif.promotedToast")}`, "PROMOTED");
    } else {
      if (hoveredWhatIfBranchId === targetBranch) hoveredWhatIfBranchId = null;
      await callIpc("discard_what_if_branch", { branch_id: targetBranch });
      if (getResolvedWhatIfDetails().length === 0) {
        showAllWhatIfBranches = false;
      }
      renderWhatIfBottomDock(true);
      if (showAllWhatIfBranches) {
        focusWhatIfScenarioOnCanvas({ kind: "compare-all" });
      } else if ((SNAP?.active_branch_id || "main") === "main") {
        focusWhatIfScenarioOnCanvas({
          kind: "main",
          pivotNodeId: branchDetail?.pivot_node_id,
        });
      }
      showToast(`${targetBranch} · ${t("whatif.discardedToast")}`, "DISCARDED");
    }
  });
}

function getOrderedWhatIfBranchIds(): string[] {
  if (!SNAP) return [];
  const raw = SNAP.overview?.branches ?? [];
  const list: string[] = [];
  for (const b of raw) {
    if (b && b !== "main" && !list.includes(b)) list.push(b);
  }
  for (const d of SNAP.overview?.what_if_details ?? []) {
    if (d?.branch_id && d.branch_id !== "main" && !list.includes(d.branch_id)) {
      list.push(d.branch_id);
    }
  }
  for (const n of SNAP.scene?.nodes ?? []) {
    if (n.branch_id && n.branch_id !== "main" && !list.includes(n.branch_id)) {
      list.push(n.branch_id);
    }
  }
  return list;
}

function getWhatIfBranchVisualToken(branchId: string | undefined): WhatIfBranchVisualToken {
  return resolveWhatIfBranchVisualToken(branchId, getOrderedWhatIfBranchIds());
}

function buildBranchFocusContext(): BranchFocusContext {
  const details = getResolvedWhatIfDetails();
  const pivotMap = new Map<string, string>();
  for (const d of details) {
    if (d.branch_id && d.pivot_node_id) {
      pivotMap.set(d.branch_id, d.pivot_node_id.replace(/^#/, ""));
    }
  }
  return {
    activeBranchId: SNAP?.active_branch_id || "main",
    showAllWhatIfBranches,
    hoveredBranchId: hoveredWhatIfBranchId,
    pivotNodeIdsByBranch: pivotMap,
  };
}

function formatWhatIfFriendlyName(branchId: string, title?: string): string {
  const raw = (title || branchId || "").trim();
  const stripped = raw
    .replace(/^what-if\//i, "")
    .replace(/^平行推演[：:\s·-]*/i, "")
    .trim();
  return stripped || branchId.replace(/^what-if\//i, "");
}

function renderWhatIfBottomDock(forceRebuild = false) {
  if (!SNAP) return;
  const details = getResolvedWhatIfDetails();
  const activeBranch = SNAP.active_branch_id || "main";
  const isOnWhatIf = activeBranch !== "main" && !showAllWhatIfBranches;
  const activeDetail = details.find((d) => d.branch_id === activeBranch);
  const friendlyActiveName = formatWhatIfFriendlyName(activeBranch, activeDetail?.title);

  const countPill = document.getElementById("whatif-tab-count-pill");
  if (countPill) {
    const nextCountText = String(details.length);
    if (countPill.textContent !== nextCountText) {
      countPill.textContent = nextCountText;
      syncBottomDockTabSlider(false);
    }
  }

  const branchPillEl = document.getElementById("whatif-active-branch-pill");
  const branchTextEl = document.getElementById("whatif-active-branch-text");
  const summaryEl = document.getElementById("whatif-active-summary");
  const metricsEl = document.getElementById("whatif-metrics-strip");

  if (branchPillEl) {
    branchPillEl.classList.toggle("is-whatif", isOnWhatIf || showAllWhatIfBranches);
    if (isOnWhatIf) {
      const activeToken = getWhatIfBranchVisualToken(activeBranch);
      branchPillEl.style.setProperty("--wi-active-accent", activeToken.accentHex);
      branchPillEl.style.setProperty("--wi-active-text", activeToken.textHex);
      branchPillEl.style.setProperty("--wi-active-border", activeToken.badgeBorder);
      branchPillEl.style.setProperty("--wi-active-bg", activeToken.badgeBg);
    } else {
      branchPillEl.style.removeProperty("--wi-active-accent");
      branchPillEl.style.removeProperty("--wi-active-text");
      branchPillEl.style.removeProperty("--wi-active-border");
      branchPillEl.style.removeProperty("--wi-active-bg");
    }
    branchPillEl.title =
      isOnWhatIf || showAllWhatIfBranches
        ? currentLang === "zh"
          ? "点击返回主线"
          : "Click to return to mainline"
        : t("whatif.mainSummary");
  }
  if (branchTextEl) {
    branchTextEl.textContent = isOnWhatIf
      ? `${t("whatif.simulatingPrefix")}${friendlyActiveName}`
      : showAllWhatIfBranches
        ? t("whatif.comparingAllBranch")
        : t("whatif.mainBranch");
  }
  if (summaryEl) {
    const sumText = isOnWhatIf
      ? activeDetail?.hypothesis
        ? `${t("whatif.hypothesisPrefix")}${activeDetail.hypothesis}`
        : `${t("whatif.branchSummaryPrefix")}${friendlyActiveName}`
      : showAllWhatIfBranches
        ? t("whatif.overlayAllSummary")
        : t("whatif.mainSummary");
    summaryEl.textContent = sumText;
    summaryEl.title = sumText;
  }
  if (metricsEl) {
    const branchCountHtml =
      details.length > 0
        ? currentLang === "zh"
          ? `<span class="tl-metric-pill">共 <strong>${details.length}</strong> 个${escapeHtml(t("whatif.branchesLabel"))}</span>`
          : `<span class="tl-metric-pill"><strong>${details.length}</strong> ${escapeHtml(t("whatif.branchesLabel"))}</span>`
        : `<span class="tl-metric-pill">${escapeHtml(t("whatif.noBranches"))}</span>`;
    const modeLabel = showAllWhatIfBranches
      ? t("whatif.modeOverlayAll")
      : isOnWhatIf
        ? t("whatif.modeSandbox")
        : t("whatif.modeMain");
    const activeFiltered = isOnWhatIf
      ? filterAndOverlayCounterfactualScene(
          SNAP.scene.nodes,
          SNAP.scene.edges,
          activeBranch,
          false,
        )
      : null;
    const impactHtml =
      activeFiltered &&
      (activeFiltered.simulatedFalsifiedCount > 0 || activeFiltered.simulatedStaleCount > 0)
        ? `<span class="tl-metric-pill restored-active">${escapeHtml(t("whatif.sandboxImpactFalsified"))} <strong>${activeFiltered.simulatedFalsifiedCount}</strong> · ${escapeHtml(t("whatif.sandboxImpactStale"))} <strong>${activeFiltered.simulatedStaleCount}</strong></span>`
        : "";
    metricsEl.innerHTML = `
      ${branchCountHtml}
      <span class="tl-metric-pill ${isOnWhatIf || showAllWhatIfBranches ? "restored-active" : ""}"><strong>${escapeHtml(modeLabel)}</strong></span>
      ${impactHtml}
    `;
  }

  renderWhatIfSandboxDrawerBar();

  if (activeBottomDockTab === "what-if") {
    document.getElementById("bottom-dock-summary")?.setAttribute("data-has-summary", "true");
  }

  const mainBtn = document.getElementById("whatif-main-branch-btn");
  const showAllBtn = document.getElementById("whatif-show-all-toggle-btn");
  const mainNodeCountEl = document.getElementById("whatif-main-node-count");
  const mainNodesCount = SNAP.scene.nodes.filter((n) => n.branch_id === "main").length;
  if (mainBtn) {
    mainBtn.classList.toggle("active", !isOnWhatIf && !showAllWhatIfBranches);
    if (!mainBtn.dataset.hoverBound) {
      mainBtn.dataset.hoverBound = "true";
      mainBtn.addEventListener("mouseenter", () => {
        if (showAllWhatIfBranches || SNAP?.active_branch_id !== "main") {
          hoveredWhatIfBranchId = "main";
          cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.25);
        }
      });
      mainBtn.addEventListener("mouseleave", () => {
        if (hoveredWhatIfBranchId === "main") {
          hoveredWhatIfBranchId = null;
          cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.25);
        }
      });
    }
  }
  if (showAllBtn) {
    showAllBtn.classList.toggle("active", showAllWhatIfBranches);
    showAllBtn.setAttribute("data-show-all", showAllWhatIfBranches ? "true" : "false");
    showAllBtn.setAttribute("aria-pressed", showAllWhatIfBranches ? "true" : "false");
  }
  if (mainNodeCountEl) {
    mainNodeCountEl.textContent = `${mainNodesCount}N`;
  }

  const trackEl = document.getElementById("whatif-branches-track");
  if (!trackEl) return;

  const sig = `${SNAP.active_project_id}|${activeBranch}|${showAllWhatIfBranches}|${currentLang}|${mainNodesCount}|${details
    .map((d) => `${d.branch_id}:${d.pivot_node_id}:${d.node_count}:${d.title}:${d.hypothesis}`)
    .join("||")}`;

  if (!forceRebuild && sig === lastWhatIfDockSignature) {
    return;
  }
  lastWhatIfDockSignature = sig;

  if (details.length === 0) {
    const safeTrialLabel = currentLang === "zh" ? "安全试算" : "SAFE TRIAL";
    trackEl.innerHTML = `
      <div class="whatif-branch-card" data-whatif-open-create="true">
        <div class="whatif-card-top">
          <div class="whatif-card-title-row">
            <span class="whatif-card-dot"></span>
            <span class="whatif-card-name">${escapeHtml(t("whatif.newBranch"))}</span>
          </div>
          <span class="whatif-card-pivot-tag">${escapeHtml(safeTrialLabel)}</span>
        </div>
        <div class="whatif-card-hypo">${escapeHtml(t("modal.whatifHint"))}</div>
      </div>
    `;
    trackEl
      .querySelector<HTMLElement>("[data-whatif-open-create]")
      ?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openCreateWhatIfModal(focusedNodeId ?? undefined);
      });
    syncWhatIfConfirmPopoverDom(null);
    return;
  }

  trackEl.innerHTML = details
    .map((d) => {
      const isActive = !showAllWhatIfBranches && d.branch_id === activeBranch;
      const token = getWhatIfBranchVisualToken(d.branch_id);
      const cleanPivot = `#${d.pivot_node_id.replace(/^#/, "")}`;
      const friendlyTitle = formatWhatIfFriendlyName(d.branch_id, d.title);
      const pivotMeta =
        currentLang === "zh"
          ? `自 ${cleanPivot} 分叉 · ${d.node_count} 项`
          : `From ${cleanPivot} · ${d.node_count}`;
      const bodyText = d.hypothesis || d.title || friendlyTitle;
      const cardStyle = `--wi-branch-accent:${token.accentHex};--wi-branch-text:${token.textHex};--wi-branch-bg:${token.badgeBg};--wi-branch-border:${token.badgeBorder};`;
      return `<div class="whatif-branch-card ${isActive ? "active" : ""}" style="${cardStyle}" data-whatif-branch="${escapeHtml(d.branch_id)}" data-whatif-pivot="${escapeHtml(cleanPivot)}">
        <div class="whatif-card-top">
          <div class="whatif-card-title-row">
            <span class="whatif-card-dot" style="background:${token.accentHex}"></span>
            <span class="whatif-card-name" style="color:${token.textHex}" title="${escapeHtml(d.branch_id)}">${escapeHtml(friendlyTitle)}</span>
          </div>
          <span class="whatif-card-pivot-tag" title="${escapeHtml(pivotMeta)}">${Icons.gitBranch}<span>${escapeHtml(pivotMeta)}</span></span>
        </div>
        <div class="whatif-card-hypo" title="${escapeHtml(bodyText)}">${escapeHtml(bodyText)}</div>
        <div class="whatif-card-footer">
          <button type="button" class="whatif-action-btn step" data-whatif-add-step="${escapeHtml(d.branch_id)}">
            ${Icons.plus}<span>${escapeHtml(t("whatif.addStepBtn"))}</span>
          </button>
          <button type="button" class="whatif-action-btn promote" data-whatif-promote="${escapeHtml(d.branch_id)}">
            ${Icons.check}<span>${escapeHtml(t("whatif.promoteBtn"))}</span>
          </button>
          <button type="button" class="whatif-action-btn discard" data-whatif-discard="${escapeHtml(d.branch_id)}">
            ${Icons.close}<span>${escapeHtml(t("whatif.discardBtn"))}</span>
          </button>
        </div>
      </div>`;
    })
    .join("");

  trackEl.querySelectorAll<HTMLElement>("[data-whatif-add-step]").forEach((btn) => {
    btn.onclick = async (ev) => {
      ev.stopPropagation();
      const bid = btn.dataset.whatifAddStep;
      if (!bid) return;
      if (SNAP?.active_branch_id !== bid || showAllWhatIfBranches) {
        showAllWhatIfBranches = false;
        await callIpc("set_active_branch", {
          branch_id: bid,
          compare_with_main: true,
        });
        renderWhatIfBottomDock(true);
      }
      openWhatIfStepModal({ branchId: bid });
    };
  });

  trackEl.querySelectorAll<HTMLElement>("[data-whatif-promote]").forEach((btn) => {
    btn.onclick = (ev) => {
      ev.stopPropagation();
      const bid = btn.dataset.whatifPromote;
      if (!bid) return;
      whatIfConfirmPopoverState = stepWhatIfConfirmPopoverState(whatIfConfirmPopoverState, {
        type: "open",
        action: "promote",
        branchId: bid,
      });
      syncWhatIfConfirmPopoverDom(btn);
    };
  });

  trackEl.querySelectorAll<HTMLElement>("[data-whatif-discard]").forEach((btn) => {
    btn.onclick = (ev) => {
      ev.stopPropagation();
      const bid = btn.dataset.whatifDiscard;
      if (!bid) return;
      whatIfConfirmPopoverState = stepWhatIfConfirmPopoverState(whatIfConfirmPopoverState, {
        type: "open",
        action: "discard",
        branchId: bid,
      });
      syncWhatIfConfirmPopoverDom(btn);
    };
  });

  syncWhatIfConfirmPopoverDom(null);

  trackEl.querySelectorAll<HTMLElement>(".whatif-branch-card[data-whatif-branch]").forEach((card) => {
    card.addEventListener("mouseenter", () => {
      const bid = card.dataset.whatifBranch;
      if (bid) {
        hoveredWhatIfBranchId = bid;
        cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.25);
      }
    });
    card.addEventListener("mouseleave", () => {
      const bid = card.dataset.whatifBranch;
      if (bid && hoveredWhatIfBranchId === bid) {
        hoveredWhatIfBranchId = null;
        cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.25);
      }
    });
    card.onclick = async (ev) => {
      ev.stopPropagation();
      const bid = card.dataset.whatifBranch;
      const pivotId = card.dataset.whatifPivot;
      if (!bid) return;
      const next = stepWhatIfViewState(
        { activeBranchId: SNAP?.active_branch_id || "main", showAllBranches: showAllWhatIfBranches },
        { type: "select_branch", branchId: bid },
      );
      showAllWhatIfBranches = next.showAllBranches;
      await callIpc("set_active_branch", {
        branch_id: next.activeBranchId,
        compare_with_main: true,
      });
      renderWhatIfBottomDock(true);
      focusWhatIfScenarioOnCanvas({
        kind: "branch",
        branchId: next.activeBranchId,
        pivotNodeId: pivotId,
      });
      cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.72);
      showToast(`${t("whatif.branchSummaryPrefix")}${bid}`, "WHAT-IF");
    };
  });
}

export function openCreateWhatIfModal(defaultPivotNodeId?: string) {
  const modal = document.getElementById("create-whatif-modal");
  if (!modal || !SNAP) return;
  closeActiveCustomSelect();

  const pivotSelect = document.getElementById("whatif-pivot-select") as HTMLSelectElement | null;
  const slugInput = document.getElementById("whatif-slug-input") as HTMLInputElement | null;
  const previewEl = document.getElementById("whatif-branch-preview");
  const hypoInput = document.getElementById("whatif-hypothesis-input") as HTMLInputElement | null;
  const decInput = document.getElementById("whatif-decision-input") as HTMLInputElement | null;

  const mainNodes = SNAP.scene.nodes.filter((n) => n.branch_id === "main");
  const targetCleanPivot = (defaultPivotNodeId || focusedNodeId || mainNodes[0]?.node_id || "f-101")
    .replace(/^#/, "");

  if (pivotSelect) {
    pivotSelect.innerHTML = mainNodes
      .map((n) => {
        const cid = n.node_id.replace(/^#/, "");
        const selected = cid === targetCleanPivot ? "selected" : "";
        const shortText = n.content.length > 42 ? `${n.content.slice(0, 42)}…` : n.content;
        return `<option value="#${escapeHtml(cid)}" ${selected}>#${escapeHtml(cid)} · ${escapeHtml(shortText)}</option>`;
      })
      .join("");
    upgradeSelectToCustomSelect(pivotSelect);
    refreshAllCustomSelects();
  }

  const nextIdx = (getResolvedWhatIfDetails().length || 0) + 1;
  const defaultSlug = `plan-${targetCleanPivot}-${nextIdx}`;
  if (slugInput) {
    slugInput.value = defaultSlug;
  }
  if (previewEl) {
    previewEl.textContent = `what-if/${defaultSlug}`;
  }
  if (hypoInput && !hypoInput.value.trim()) {
    hypoInput.value =
      currentLang === "zh"
        ? `假设在 #${targetCleanPivot} 节点采取保守验证与双轨备份方案`
        : `Assume a conservative dual-track validation at #${targetCleanPivot}`;
  }
  if (decInput && !decInput.value.trim()) {
    decInput.value =
      currentLang === "zh"
        ? "分阶段签署里程碑协议并保留退路条款"
        : "Sign staged milestone contract with fallback clause";
  }

  modal.classList.add("open");
  requestAnimationFrame(() => {
    hypoInput?.focus();
    hypoInput?.select();
  });
}

function renderWhatIfSandboxDrawerBar() {
  const barEl = document.getElementById("doc-whatif-sandbox-bar");
  if (!barEl) return;
  if (!SNAP) {
    barEl.hidden = true;
    return;
  }
  const activeBranch = SNAP.active_branch_id || "main";
  if (activeBranch === "main" || showAllWhatIfBranches) {
    barEl.hidden = true;
    return;
  }

  const token = getWhatIfBranchVisualToken(activeBranch);
  const details = getResolvedWhatIfDetails();
  const detail = details.find((d) => d.branch_id === activeBranch);
  const friendlyName = formatWhatIfFriendlyName(activeBranch, detail?.title);
  const filtered = filterAndOverlayCounterfactualScene(
    SNAP.scene.nodes,
    SNAP.scene.edges,
    activeBranch,
    false,
  );
  const branchSteps = filtered.renderableNodes.filter((n) => n.branch_id === activeBranch);

  barEl.hidden = false;
  barEl.style.setProperty("--wi-sandbox-accent", token.accentHex);
  barEl.style.setProperty("--wi-sandbox-text", token.textHex);
  barEl.style.setProperty("--wi-sandbox-border", token.badgeBorder);

  const impactBadgesHtml = [
    filtered.simulatedFalsifiedCount > 0
      ? `<span class="wi-sb-impact-pill">${escapeHtml(t("whatif.sandboxImpactFalsified"))} ${filtered.simulatedFalsifiedCount}</span>`
      : "",
    filtered.simulatedStaleCount > 0
      ? `<span class="wi-sb-impact-pill is-stale">${escapeHtml(t("whatif.sandboxImpactStale"))} ${filtered.simulatedStaleCount}</span>`
      : "",
  ]
    .filter(Boolean)
    .join("");

  const stepsHtml = branchSteps
    .map((step) => {
      const cid = step.node_id.replace(/^#/, "");
      const relInfo = resolveCounterfactualStepRelation(cid, activeBranch, SNAP?.scene.edges ?? []);
      const isNegative =
        relInfo.relation === "falsifies" || relInfo.relation === "supersedes";
      const relPrefix =
        relInfo.relation === "falsifies"
          ? `! #${relInfo.targetNodeId}`
          : relInfo.relation === "supersedes"
            ? `~ #${relInfo.targetNodeId}`
            : relInfo.relation === "depends_on"
              ? `-> #${relInfo.targetNodeId}`
              : relInfo.targetNodeId
                ? `<- #${relInfo.targetNodeId}`
                : "";
      return `<div class="wi-sb-step-item" data-wi-focus-node="${escapeHtml(cid)}">
        <div class="wi-sb-step-main">
          <span class="wi-sb-step-tag">[${escapeHtml(step.node_type)}] #${escapeHtml(cid)}</span>
          ${relPrefix ? `<span class="wi-sb-step-rel ${isNegative ? "is-negative" : ""}">${escapeHtml(relPrefix)}</span>` : ""}
          <span class="wi-sb-step-text" title="${escapeHtml(step.content)}">${escapeHtml(step.content)}</span>
        </div>
        <div class="wi-sb-step-btns">
          <button type="button" class="wi-sb-mini-btn" data-wi-edit-node="${escapeHtml(cid)}">${escapeHtml(t("whatif.stepEditBtn"))}</button>
          ${branchSteps.length > 1 ? `<button type="button" class="wi-sb-mini-btn danger" data-wi-delete-node="${escapeHtml(cid)}">${escapeHtml(t("whatif.stepDeleteBtn"))}</button>` : ""}
        </div>
      </div>`;
    })
    .join("");

  barEl.innerHTML = `
    <div class="wi-sb-head">
      <div class="wi-sb-title-row">
        <i class="wi-sb-dot" data-slot="badge-dot"></i>
        <span class="wi-sb-branch-name" title="${escapeHtml(activeBranch)}">${escapeHtml(friendlyName)}</span>
        <span class="wi-sb-safe-pill">${escapeHtml(t("whatif.sandboxBarBadge"))}</span>
        ${impactBadgesHtml}
      </div>
      <div class="wi-sb-actions">
        <button type="button" class="whatif-action-btn step" data-wi-sb-action="add-step">
          ${Icons.plus}<span>${escapeHtml(t("whatif.addStepBtn"))}</span>
        </button>
        <button type="button" class="whatif-action-btn promote" data-wi-sb-action="promote">
          ${Icons.check}<span>${escapeHtml(t("whatif.promoteBtn"))}</span>
        </button>
        <button type="button" class="whatif-action-btn" data-wi-sb-action="return-main">
          ${Icons.arrowLeft}<span>${escapeHtml(t("whatif.mainline"))}</span>
        </button>
      </div>
    </div>
    <div class="wi-sb-steps-list">${stepsHtml}</div>
  `;

  barEl.querySelector<HTMLElement>('[data-wi-sb-action="add-step"]')?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    openWhatIfStepModal({ branchId: activeBranch });
  });

  barEl.querySelector<HTMLElement>('[data-wi-sb-action="promote"]')?.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    await callIpc("promote_what_if_branch", {
      branch_id: activeBranch,
      case_id: detail?.case_id,
    });
    showAllWhatIfBranches = false;
    renderWhatIfBottomDock(true);
    showToast(`${activeBranch} · ${t("whatif.promotedToast")}`, "PROMOTED");
  });

  barEl.querySelector<HTMLElement>('[data-wi-sb-action="return-main"]')?.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    showAllWhatIfBranches = false;
    await callIpc("set_active_branch", {
      branch_id: "main",
      compare_with_main: true,
    });
    renderWhatIfBottomDock(true);
    showToast(t("whatif.switchedMainToast"), "MAIN");
  });

  barEl.querySelectorAll<HTMLElement>("[data-wi-focus-node]").forEach((row) => {
    row.addEventListener("click", () => {
      const cid = row.dataset.wiFocusNode;
      if (!cid) return;
      centerCameraOnNode(cid, { branchId: activeBranch });
      const nextSel = applyCanvasNodeSelection(getCurrentCanvasSelectionState(), cid, false);
      syncCanvasSelectionState(nextSel);
      cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.52);
    });
  });

  barEl.querySelectorAll<HTMLElement>("[data-wi-edit-node]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const cid = btn.dataset.wiEditNode;
      if (!cid) return;
      openWhatIfStepModal({ branchId: activeBranch, editNodeId: cid });
    });
  });

  barEl.querySelectorAll<HTMLElement>("[data-wi-delete-node]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const cid = btn.dataset.wiDeleteNode;
      if (!cid) return;
      await callIpc("delete_what_if_node", {
        branch_id: activeBranch,
        node_id: cid,
      });
      renderWhatIfBottomDock(true);
      showToast(`#${cid} · ${t("whatif.stepDeletedToast")}`, "WHAT-IF");
    });
  });
}

export function openWhatIfStepModal(options?: {
  branchId?: string;
  editNodeId?: string;
  defaultTargetNodeId?: string;
  defaultRelation?: WhatIfStepRelationKind;
}) {
  const modal = document.getElementById("whatif-step-modal");
  if (!modal || !SNAP) return;
  closeActiveCustomSelect();

  const details = getResolvedWhatIfDetails();
  const resolvedBranch =
    (options?.branchId && options.branchId !== "main" ? options.branchId : null) ||
    (SNAP.active_branch_id && SNAP.active_branch_id !== "main" ? SNAP.active_branch_id : null) ||
    details[0]?.branch_id;
  if (!resolvedBranch) {
    openCreateWhatIfModal(options?.defaultTargetNodeId);
    return;
  }

  const detail = details.find((d) => d.branch_id === resolvedBranch);
  const token = getWhatIfBranchVisualToken(resolvedBranch);
  const friendlyName = formatWhatIfFriendlyName(resolvedBranch, detail?.title);

  const titleEl = document.getElementById("whatif-step-modal-title");
  const submitLabelEl = document.getElementById("submit-whatif-step-label");
  const branchPillEl = document.getElementById("whatif-step-branch-pill");
  const branchInput = document.getElementById("whatif-step-branch-input") as HTMLInputElement | null;
  const nodeIdInput = document.getElementById("whatif-step-node-id-input") as HTMLInputElement | null;
  const targetSelect = document.getElementById("whatif-step-target-select") as HTMLSelectElement | null;
  const relationSelect = document.getElementById("whatif-step-relation-select") as HTMLSelectElement | null;
  const typeSelect = document.getElementById("whatif-step-type-select") as HTMLSelectElement | null;
  const contentInput = document.getElementById("whatif-step-content-input") as HTMLTextAreaElement | null;

  const filtered = filterAndOverlayCounterfactualScene(
    SNAP.scene.nodes,
    SNAP.scene.edges,
    resolvedBranch,
    false,
  );
  const branchSteps = filtered.renderableNodes.filter((n) => n.branch_id === resolvedBranch);
  const caseMainNodes = filtered.renderableNodes.filter(
    (n) => n.branch_id === "main" && (!detail?.case_id || n.case_id === detail.case_id),
  );
  const mainCandidates =
    caseMainNodes.length > 0
      ? caseMainNodes
      : filtered.renderableNodes.filter((n) => n.branch_id === "main");

  const cleanEditId = (options?.editNodeId ?? "").trim().replace(/^#/, "");
  const editingNode = cleanEditId
    ? branchSteps.find((n) => n.node_id.replace(/^#/, "") === cleanEditId)
    : undefined;

  if (titleEl) {
    titleEl.textContent = editingNode ? t("whatif.stepModalEditTitle") : t("whatif.stepModalTitle");
  }
  if (submitLabelEl) {
    submitLabelEl.textContent = editingNode ? t("whatif.stepSaveEditBtn") : t("whatif.stepSubmitBtn");
  }
  if (branchPillEl) {
    branchPillEl.innerHTML = `<span class="wi-sb-dot" style="background:${token.accentHex}"></span><span>${escapeHtml(friendlyName)}</span><span style="opacity:0.65">(${escapeHtml(resolvedBranch)})</span>`;
  }
  if (branchInput) {
    branchInput.value = resolvedBranch;
  }
  if (nodeIdInput) {
    nodeIdInput.value = editingNode ? cleanEditId : "";
  }

  const existingRel = editingNode
    ? resolveCounterfactualStepRelation(cleanEditId, resolvedBranch, SNAP.scene.edges)
    : null;
  const latestBranchStep = branchSteps[branchSteps.length - 1];
  const preferredTarget = (
    options?.defaultTargetNodeId ||
    existingRel?.targetNodeId ||
    (focusedNodeId && focusedNodeId !== cleanEditId ? focusedNodeId : "") ||
    latestBranchStep?.node_id ||
    detail?.pivot_node_id ||
    mainCandidates[0]?.node_id ||
    "f-101"
  ).replace(/^#/, "");

  if (targetSelect) {
    const stepOpts = branchSteps
      .filter((n) => n.node_id.replace(/^#/, "") !== cleanEditId)
      .map((n) => {
        const cid = n.node_id.replace(/^#/, "");
        const sel = cid === preferredTarget ? "selected" : "";
        const shortText = n.content.length > 40 ? `${n.content.slice(0, 40)}…` : n.content;
        const prefix = currentLang === "zh" ? "[沙盒]" : "[What-If]";
        return `<option value="#${escapeHtml(cid)}" ${sel}>${prefix} #${escapeHtml(cid)} · ${escapeHtml(shortText)}</option>`;
      });
    const mainOpts = mainCandidates.map((n) => {
      const cid = n.node_id.replace(/^#/, "");
      const sel = cid === preferredTarget ? "selected" : "";
      const shortText = n.content.length > 40 ? `${n.content.slice(0, 40)}…` : n.content;
      const prefix = currentLang === "zh" ? "[主线]" : "[Main]";
      return `<option value="#${escapeHtml(cid)}" ${sel}>${prefix} #${escapeHtml(cid)} · ${escapeHtml(shortText)}</option>`;
    });
    targetSelect.innerHTML = [...stepOpts, ...mainOpts].join("");
    upgradeSelectToCustomSelect(targetSelect);
  }

  if (relationSelect) {
    relationSelect.value = options?.defaultRelation ?? existingRel?.relation ?? "causes";
    upgradeSelectToCustomSelect(relationSelect);
  }
  if (typeSelect) {
    typeSelect.value = editingNode?.node_type ?? "outcome";
    upgradeSelectToCustomSelect(typeSelect);
  }
  refreshAllCustomSelects();

  if (contentInput) {
    contentInput.value = editingNode
      ? editingNode.content
      : currentLang === "zh"
        ? `基于 #${preferredTarget} 的后续推演：评估替代路径的收益与风险边界`
        : `Downstream counterfactual step from #${preferredTarget}`;
  }

  modal.classList.add("open");
  requestAnimationFrame(() => {
    contentInput?.focus();
    contentInput?.select();
  });
}

function renderProjectOverviewDrawer(forceRebuild = false) {
  const drawerEl = document.getElementById("project-overview-drawer");
  if (!drawerEl || !SNAP) return;

  drawerEl.classList.toggle("open", showProjectOverviewDrawer);
  drawerEl.setAttribute("data-overview-open", showProjectOverviewDrawer ? "true" : "false");
  drawerEl.setAttribute(
    "data-open-source",
    projectOverviewState.pinnedByClick
      ? "pinned"
      : projectOverviewState.hoverOpen
        ? "hover"
        : "closed",
  );

  const overviewSig = [
    SNAP.active_project_id,
    SNAP.active_file_path,
    canvasScope,
    currentLang,
    SNAP.vault_files.map((f) => `${f.id}:${f.rel_path}:${f.title}`).join("|"),
    SNAP.overview.active_nodes,
    SNAP.overview.stale_nodes,
    SNAP.overview.falsified_nodes,
    SNAP.scene.nodes.length,
    SNAP.scene.edges.length,
    pluginHost?.overviewKpis.size ?? 0,
    pluginHost?.getRegistryVersion() ?? 0,
  ].join("::");

  if (!forceRebuild && overviewSig === lastOverviewRenderSignature && drawerEl.childElementCount > 0) {
    return;
  }
  lastOverviewRenderSignature = overviewSig;

  const activeProj =
    SNAP.projects.find((p) => p.project_id === SNAP?.active_project_id) ?? SNAP.projects[0];

  const nodeCaseMap = new Map<string, string>();
  for (const n of SNAP.scene.nodes) {
    nodeCaseMap.set(n.node_id, n.case_id);
  }
  let crossDocEdges = 0;
  for (const e of SNAP.scene.edges) {
    const sc = nodeCaseMap.get(e.source_id);
    const tc = nodeCaseMap.get(e.target_id);
    if (sc && tc && sc !== tc) {
      crossDocEdges++;
    }
  }

  const orderedVaultFiles = [...SNAP.vault_files].sort((a, b) => {
    const rank = (k: string) => (k === "case" ? 0 : k === "principle" ? 1 : 2);
    return rank(a.kind) - rank(b.kind);
  });

  const docCardsHtml = orderedVaultFiles
    .map((vf) => {
      const isSource = vf.kind === "source";
      const docNodes = isSource
        ? []
        : SNAP!.scene.nodes.filter(
            (n) =>
              n.branch_id === "main" &&
              (n.case_id === vf.id || (vf.kind === "principle" && n.layer === 5)),
          );
      const citedNodes = isSource
        ? SNAP!.scene.nodes.filter(
            (n) =>
              n.branch_id === "main" &&
              (n.sources ?? []).some((s) => s.includes(vf.rel_path) || s.includes(vf.id)),
          )
        : [];
      const citedCount = citedNodes.length;
      const activeCount = docNodes.filter((n) => n.status === "active").length;
      const staleCount = docNodes.filter((n) => n.status === "stale").length;
      const falsifiedCount = docNodes.filter((n) => n.status === "falsified").length;
      const isCurrent = vf.rel_path === SNAP!.active_file_path;
      const isDimmedDoc = canvasScope === "file" && !isCurrent;
      const badgeLabel =
        vf.kind === "principle"
          ? currentLang === "zh"
            ? "复盘原则"
            : "PRINCIPLES"
          : vf.kind === "source"
            ? currentLang === "zh"
              ? "来源随写"
              : "SOURCE NOTE"
            : currentLang === "zh"
              ? "核心文档"
              : "DOCUMENT";
      const totalLabel = isSource
        ? currentLang === "zh"
          ? `${citedCount} 引用`
          : `${citedCount} Refs`
        : currentLang === "zh"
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
                  <span class="proj-doc-node-id">#${escapeHtml(cleanPid)}</span>
                  <span class="proj-doc-node-text">${escapeHtml(pn.content)}</span>
                </div>`;
              })
              .join("")
          : `<div class="proj-doc-node-preview">
              <i class="proj-doc-node-dot ${isSource ? "source" : "active"}"></i>
              <span class="proj-doc-node-text">${
                isSource
                  ? currentLang === "zh"
                    ? "自由随写手稿 · 可提炼为节点"
                    : "Free-writing source note"
                  : currentLang === "zh"
                    ? "暂无节点 · 点击进入编辑"
                    : "No nodes yet · Click to edit"
              }</span>
            </div>`;

      const moreCount = isSource
        ? Math.max(0, citedCount - previewNodes.length)
        : Math.max(0, docNodes.length - previewNodes.length);
      const footerLeftText =
        moreCount > 0
          ? currentLang === "zh"
            ? `另有 +${moreCount} 个节点`
            : `+${moreCount} more nodes`
          : isSource
            ? currentLang === "zh"
              ? "自由随写与参考资料"
              : "SOURCE NOTE"
            : vf.kind === "principle"
              ? currentLang === "zh"
                ? "经验与原则沉淀"
                : "PRINCIPLE"
              : currentLang === "zh"
                ? "文档节点分组"
                : "DOCUMENT";
      const footerCtaText = isSource
        ? currentLang === "zh"
          ? "打开随写 →"
          : "Open Note →"
        : currentLang === "zh"
          ? "定位至画布 →"
          : "Locate →";

      return `<div class="proj-doc-card-slot">
        <div class="proj-doc-card ${isCurrent ? "active" : ""} ${isDimmedDoc ? "is-dimmed-doc" : ""}" data-rel-path="${escapeHtml(vf.rel_path)}" data-case-id="${escapeHtml(vf.id)}" data-doc-kind="${escapeHtml(vf.kind)}">
          <div class="proj-doc-card-top">
            <span class="proj-doc-kind-badge ${vf.kind}">${badgeLabel}</span>
            <span class="proj-doc-path">${escapeHtml(`${SNAP!.active_project_id}/${vf.rel_path}`)}</span>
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
                <span>${escapeHtml(footerLeftText)}</span>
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

  const pluginKpis = pluginHost ? pluginHost.evaluateOverviewKpis() : [];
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

  drawerEl.innerHTML = `
    <div class="proj-overview-header">
      <div style="min-width:0">
        <div class="proj-overview-title-row">
          <span class="proj-mode-tag">${escapeHtml(projModeLabel)}</span>
          <h3>${escapeHtml(activeProj?.name ?? "Project Panorama")}</h3>
        </div>
        <p class="proj-overview-desc">${escapeHtml(activeProj?.description ?? "")}</p>
      </div>
      <div class="proj-kpi-strip">
        <div class="proj-kpi-box">
          <span class="kpi-val">${SNAP.vault_files.length}</span>
          <span class="kpi-lbl">${escapeHtml(t("ov.docs"))}</span>
        </div>
        <div class="proj-kpi-box emerald">
          <span class="kpi-val">${SNAP.overview.active_nodes}</span>
          <span class="kpi-lbl">${escapeHtml(t("ov.active"))}</span>
        </div>
        <div class="proj-kpi-box amber">
          <span class="kpi-val">${SNAP.overview.stale_nodes}</span>
          <span class="kpi-lbl">${escapeHtml(t("ov.stale"))}</span>
        </div>
        <div class="proj-kpi-box rose">
          <span class="kpi-val">${SNAP.overview.falsified_nodes}</span>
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

  drawerEl.querySelectorAll<HTMLElement>(".proj-doc-card-slot").forEach((slot) => {
    const card = slot.querySelector<HTMLElement>(".proj-doc-card");
    if (!card) return;
    const handleActivate = () => {
      const relPath = card.dataset.relPath;
      const caseId = card.dataset.caseId;
      const docKind = card.dataset.docKind;
      if (overviewHoverCloseTimer) {
        clearTimeout(overviewHoverCloseTimer);
        overviewHoverCloseTimer = null;
      }
      applyProjectOverviewState("dismiss");
      if (relPath) {
        sourceReturnBreadcrumb = null;
        void callIpc("open_markdown_file", { rel_path: relPath });
        expandRightDrawer(docKind === "source" ? { view: "doc" } : {});
        if (caseId && docKind !== "source") {
          centerCameraOnTerritory(caseId);
        }
        showToast(`${SNAP?.active_project_id ?? "project"}/${relPath}`, docKind === "source" ? "SOURCE" : "DOCUMENT");
      } else if (caseId && docKind !== "source") {
        centerCameraOnTerritory(caseId);
      }
    };
    slot.onclick = handleActivate;
    card.onclick = handleActivate;
  });
}

function updateFloatingNodeInspector() {
  // Bottom-left card preview removed per user optimization #2 (redundant with right-side Document Drawer)
}

function isBuiltinLayoutAlgo(algo: string): boolean {
  return (
    algo === "dag_layered" ||
    algo === "chronological" ||
    algo === "radial_hub" ||
    algo === "compact_matrix"
  );
}

function getLayoutI18nKey(algo: LayoutAlgorithmId): string {
  if (algo === "dag_layered") return "layout.dag";
  if (algo === "chronological") return "layout.chrono";
  if (algo === "radial_hub") return "layout.radial";
  return "layout.matrix";
}

export function getLayoutDisplayLabel(algo: LayoutAlgorithmId): string {
  if (isBuiltinLayoutAlgo(algo)) {
    return t(getLayoutI18nKey(algo));
  }
  const pluginExt = pluginHost?.layoutAlgorithms.get(algo)?.ext;
  if (pluginExt) {
    return resolveLocalizedText(pluginExt.label, currentLang);
  }
  return algo;
}

function getLayoutShortBadge(algo: LayoutAlgorithmId): string {
  if (isBuiltinLayoutAlgo(algo)) {
    return t(`layout.short.${algo}`).toUpperCase();
  }
  const pluginExt = pluginHost?.layoutAlgorithms.get(algo)?.ext;
  if (pluginExt) {
    return resolveLocalizedText(pluginExt.label, currentLang).toUpperCase();
  }
  return algo.toUpperCase();
}

function getThemeI18nKey(themeId: string): string {
  if (themeId === "glass") return "theme.glass";
  if (themeId === "tabletop") return "theme.tabletop";
  if (themeId === "terrain") return "theme.terrain";
  return "theme.maquette";
}

function syncUnifiedToolbarDropdownUi() {
  if (typeof document === "undefined") return;
  const syncMenuHoverPillIfIdle = (menuEl: HTMLElement | null) => {
    if (!menuEl) return;
    const isHovered = typeof menuEl.matches === "function" && menuEl.matches(":hover");
    if (!isHovered) {
      const activeItem = menuEl.querySelector<HTMLElement>(".ks-droplist-item.active");
      snapMenuHoverPillToItem(menuEl, activeItem);
    }
  };

  // 0. Sync Document Scope Toggle Button & Droplist (`#scope-dropdown-wrap`)
  const scopeToggleBtn = document.getElementById("scope-toggle-btn");
  if (scopeToggleBtn) {
    scopeToggleBtn.classList.toggle("active", canvasScope === "file");
    scopeToggleBtn.setAttribute("data-canvas-scope", canvasScope);
    const labelSpan = document.getElementById("scope-toggle-label");
    if (labelSpan) {
      const i18nKey = canvasScope === "file" ? "canvas.currentDoc" : "canvas.allDocs";
      labelSpan.setAttribute("data-i18n", i18nKey);
      labelSpan.textContent = t(i18nKey);
    }
    const totalDocs = SNAP?.vault_files.length ?? 4;
    const countSpan = scopeToggleBtn.querySelector(".scope-doc-count");
    if (countSpan) {
      countSpan.textContent = canvasScope === "file" ? `1/${totalDocs}` : `${totalDocs}`;
    }
    const projOptTag = document.getElementById("scope-opt-project-tag");
    if (projOptTag) {
      projOptTag.textContent = `${totalDocs} Docs`;
    }
    const fileOptTag = document.getElementById("scope-opt-file-tag");
    if (fileOptTag) {
      fileOptTag.textContent = `1/${totalDocs}`;
    }
  }
  const scopeMenuEl = document.getElementById("scope-droplist-menu");
  if (scopeMenuEl) {
    scopeMenuEl.querySelectorAll<HTMLElement>("[data-scope-opt]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.scopeOpt === canvasScope);
    });
    syncMenuHoverPillIfIdle(scopeMenuEl);
  }

  // 1. Sync Layout Button & Droplist (clicking an already-active layout resets custom positions)
  const layoutBtnEl = document.getElementById("layout-cycle-btn");
  if (layoutBtnEl) {
    layoutBtnEl.style.removeProperty("min-width");
  }
  const layoutLabelEl = document.getElementById("layout-trigger-label");
  if (layoutLabelEl) {
    if (isBuiltinLayoutAlgo(activeLayoutAlgo)) {
      const key = getLayoutI18nKey(activeLayoutAlgo);
      layoutLabelEl.setAttribute("data-i18n", key);
      layoutLabelEl.textContent = t(key);
    } else {
      layoutLabelEl.removeAttribute("data-i18n");
      layoutLabelEl.textContent = getLayoutDisplayLabel(activeLayoutAlgo);
    }
  }
  const layoutMenuEl = document.getElementById("layout-droplist-menu");
  if (layoutMenuEl) {
    layoutMenuEl.querySelectorAll<HTMLElement>("[data-layout-opt]").forEach((btn) => {
      const isActive = btn.dataset.layoutOpt === activeLayoutAlgo;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("data-reclick-action", isActive ? "reset-positions" : "switch-layout");
      btn.title = isActive ? t("layout.resetCustom") : "";
    });
    syncMenuHoverPillIfIdle(layoutMenuEl);
  }

  // 2. Sync External Canvas Theme Button & Droplist (`#theme-dropdown-wrap`)
  const activeThemeId = SNAP?.active_theme_id || "maquette";
  const themeBtnEl = document.getElementById("theme-cycle-btn");
  if (themeBtnEl) {
    themeBtnEl.style.removeProperty("min-width");
  }
  const themeLabelEl = document.getElementById("theme-trigger-label");
  if (themeLabelEl) {
    const themeKey = getThemeI18nKey(activeThemeId);
    themeLabelEl.setAttribute("data-i18n", themeKey);
    themeLabelEl.textContent = t(themeKey);
  }
  const themeMenuEl = document.getElementById("theme-droplist-menu");
  if (themeMenuEl) {
    themeMenuEl.querySelectorAll<HTMLElement>("[data-theme-opt]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.themeOpt === activeThemeId);
    });
    syncMenuHoverPillIfIdle(themeMenuEl);
  }
  if (typeof document !== "undefined") {
    const activeThemeHex = statusAccentColor("active", "main", activeThemeId);
    document
      .querySelectorAll<HTMLElement>("#graph-legend-bar .dot.emerald, #canvas-help-popover .dot.emerald")
      .forEach((dotEl) => {
        dotEl.style.backgroundColor = activeThemeHex;
      });
  }

  // 3. Sync 2D/3D/View Button & Droplist
  const viewBtnEl = document.getElementById("view-mode-cycle-btn");
  if (viewBtnEl) {
    viewBtnEl.style.removeProperty("min-width");
  }
  const viewLabelEl = document.getElementById("view-mode-trigger-label");
  const viewBadgeEl = document.getElementById("view-mode-angle-badge");
  if (viewLabelEl) {
    const modeKey = activeViewMode === "2d" ? "canvas.mode2d" : "canvas.mode3d";
    viewLabelEl.setAttribute("data-i18n", modeKey);
    viewLabelEl.textContent = t(modeKey);
  }
  if (viewBadgeEl) {
    const badgeMap: Record<ViewPresetId, string> = {
      "2d_workflow": "2D Flow",
      "3d_iso": "2.5D Iso",
      "3d_low": "Low 33°",
      "3d_west": "West -18°",
      "3d_top": "Top 50°",
    };
    viewBadgeEl.textContent = badgeMap[activeViewPreset] ?? "2.5D Iso";
  }
  const viewMenuEl = document.getElementById("view-mode-droplist-menu");
  if (viewMenuEl) {
    viewMenuEl.querySelectorAll<HTMLElement>("[data-view-preset]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.viewPreset === activeViewPreset);
    });
    syncMenuHoverPillIfIdle(viewMenuEl);
  }
}

export function applyVisualTheme(themeId: string, announce = true) {
  const themeSelect = document.getElementById("theme-select") as HTMLSelectElement | null;
  if (themeSelect) themeSelect.value = themeId;
  const settingsThemeSelect = document.getElementById(
    "settings-theme-select",
  ) as HTMLSelectElement | null;
  if (settingsThemeSelect) settingsThemeSelect.value = themeId;
  if (SNAP) {
    SNAP.active_theme_id = themeId;
  }
  if (typeof document !== "undefined") {
    const ideRoot = document.querySelector<HTMLElement>(".keystave-obsidian-ide");
    if (ideRoot) {
      ideRoot.setAttribute("data-theme", themeId);
      ideRoot.setAttribute("data-world-profile", themeId);
    }
    const graphPane = document.getElementById("obsidian-graph-pane");
    if (graphPane) {
      graphPane.setAttribute("data-world-sim", themeId);
    }
  }
  void callIpc("set_visual_theme", { theme_id: themeId });
  syncUnifiedToolbarDropdownUi();
  syncSettingsSummaryPill();
  refreshAllCustomSelects();
  if (announce) {
    showToast(t(getThemeI18nKey(themeId)), "THEME");
  }
}

export function cycleVisualTheme() {
  const order = ["maquette", "glass", "tabletop", "terrain"];
  const cur = SNAP?.active_theme_id || "maquette";
  const idx = order.indexOf(cur);
  const nextTheme = order[(idx + 1) % order.length];
  applyVisualTheme(nextTheme, true);
}


export function applyViewPreset(preset: ViewPresetId, announce = true) {
  const prevMode = activeViewMode;
  activeViewPreset = preset;
  if (preset === "2d_workflow") {
    activeViewMode = "2d";
    if (typeof document !== "undefined") {
      void callIpc("set_viewport_dimension", { dimension: "2d" });
    }
  } else {
    activeViewMode = "3d";
    if (preset === "3d_iso") {
      targetCameraYaw = -0.14;
      targetCameraPitch = 0.72;
    } else if (preset === "3d_low") {
      targetCameraYaw = 0.22;
      targetCameraPitch = 0.56;
    } else if (preset === "3d_west") {
      targetCameraYaw = -0.32;
      targetCameraPitch = 0.66;
    } else if (preset === "3d_top") {
      targetCameraYaw = 0.0;
      targetCameraPitch = 0.88;
    }
    if (typeof document !== "undefined") {
      void callIpc("set_viewport_dimension", { dimension: "3d" });
    }
  }

  // Trigger Option C Stage Depth Zoom-Through & Crossfade Transition (`景深缩放穿云过渡`) when switching 2D ⇄ 3D
  if (prevMode !== activeViewMode) {
    pluginHost?.emitCameraDimensionChange(activeViewMode);
    transitionOutgoingPanX = panX;
    transitionOutgoingPanY = panY;
    transitionOutgoingZoom = zoom;
    transitionOutgoingRig = activeSandboxCameraRig;

    if (activeViewMode === "3d") {
      // Enter 3D directly at target azimuth with a subtle vertical depth settle
      cameraYaw = targetCameraYaw;
      cameraPitch = Math.min(0.9, targetCameraPitch + 0.06);
      activeSandboxCameraRig = new KeystaveCameraRig3D({
        yaw: cameraYaw,
        pitch: cameraPitch,
        lookAtX: activeSandboxLookAtX,
        lookAtY: activeSandboxLookAtY,
        orthoBlend: 0.42,
      });
    }

    // Re-anchor pan so the relative scene focus at the viewport center stays locked across 2D ⇄ 3D
    if (SNAP && SNAP.scene) {
      const vp = resolveSettledCanvasViewportMetrics();
      const vw = vp.width > 80 ? vp.width : 1280;
      const vh = vp.unobstructedHeight > 80 ? vp.unobstructedHeight : 800;
      const visCenterX = vw * 0.5;
      const visCenterY = vh * 0.5;
      const aspect = vw / Math.max(1, vh);
      const prevBounds = computeSceneTargetWorldBounds(
        prevMode,
        cameraYaw,
        cameraPitch,
        aspect,
      );
      const nextBounds = computeSceneTargetWorldBounds(
        activeViewMode,
        targetCameraYaw,
        targetCameraPitch,
        aspect,
      );
      const prevSpanX = Math.max(240, prevBounds.maxX - prevBounds.minX);
      const prevSpanY = Math.max(200, prevBounds.maxY - prevBounds.minY);
      const nextSpanX = Math.max(240, nextBounds.maxX - nextBounds.minX);
      const nextSpanY = Math.max(200, nextBounds.maxY - nextBounds.minY);
      const prevFocusWx = (visCenterX - targetPanX) / targetZoom;
      const prevFocusWy = (visCenterY - targetPanY) / targetZoom;
      const relX = (prevFocusWx - prevBounds.centerX) / prevSpanX;
      const relY = (prevFocusWy - prevBounds.centerY) / prevSpanY;
      const nextFocusWx = nextBounds.centerX + relX * nextSpanX;
      const nextFocusWy = nextBounds.centerY + relY * nextSpanY;
      targetPanX = visCenterX - nextFocusWx * targetZoom;
      targetPanY = visCenterY - nextFocusWy * targetZoom;
      panX = targetPanX;
      panY = targetPanY;
      panVelX = 0;
      panVelY = 0;
    }

    viewDimTransitionState = stepViewDimensionTransition(
      viewDimTransitionState,
      activeViewMode,
      0.0,
      0.3,
    );
    modeMorph = activeViewMode === "3d" ? viewDimTransitionState.toAlpha : 1.0 - viewDimTransitionState.toAlpha;
  }

  cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.78);
  saveCanvasViewportStateToStorage();
  syncSettingsSummaryPill();
  syncUnifiedToolbarDropdownUi();
  updateLegendHintText();
  refreshAllCustomSelects();

  if (announce) {
    const labelMap: Record<ViewPresetId, string> = {
      "2d_workflow": t("view.opt2d"),
      "3d_iso": t("view.opt3dIso"),
      "3d_low": t("view.opt3dLow"),
      "3d_west": t("view.opt3dWest"),
      "3d_top": t("view.opt3dTop"),
    };
    showToast(labelMap[preset], "VIEW");
  }
}

export const VIEW_PRESET_CYCLE_ORDER: readonly ViewPresetId[] = [
  "2d_workflow",
  "3d_iso",
  "3d_low",
  "3d_west",
  "3d_top",
];

export function cycleViewPresetOrMode(): ViewPresetId {
  const domOrder =
    typeof document !== "undefined"
      ? Array.from(
          document.querySelectorAll<HTMLElement>("#view-mode-droplist-menu [data-view-preset]"),
        )
          .map((el) => el.getAttribute("data-view-preset") as ViewPresetId | null)
          .filter(
            (v): v is ViewPresetId =>
              v === "2d_workflow" ||
              v === "3d_iso" ||
              v === "3d_low" ||
              v === "3d_west" ||
              v === "3d_top",
          )
      : [];
  const order: readonly ViewPresetId[] =
    domOrder.length >= 2 ? domOrder : VIEW_PRESET_CYCLE_ORDER;
  const idx = order.indexOf(activeViewPreset);
  const nextPreset = order[(idx + 1) % order.length];
  applyViewPreset(nextPreset, true);
  return nextPreset;
}

export function cycleSpatialLayoutAlgorithm(): LayoutAlgorithmId {
  const builtinOrder: LayoutAlgorithmId[] = [
    "dag_layered",
    "chronological",
    "radial_hub",
    "compact_matrix",
  ];
  const pluginOrder = pluginHost ? Array.from(pluginHost.layoutAlgorithms.keys()) : [];
  const order: LayoutAlgorithmId[] = [
    ...builtinOrder,
    ...pluginOrder.filter((id) => !builtinOrder.includes(id)),
  ];
  const idx = order.indexOf(activeLayoutAlgo);
  const nextAlgo = order[(idx + 1) % order.length];
  setSpatialLayoutAlgorithm(nextAlgo, true);
  return nextAlgo;
}

let lastRenderedProjSelectHtml = "";
let lastRenderedVaultFileListHtml = "";
let lastRenderedEntityListHtml = "";
let lastRenderedMutationListHtml = "";

export function computeHorizontalWheelTranslation(
  deltaX: number,
  deltaY: number,
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
): { shouldTranslate: boolean; nextScrollLeft: number } {
  const maxScrollLeft = scrollWidth - clientWidth;
  if (maxScrollLeft <= 1) {
    return { shouldTranslate: false, nextScrollLeft: scrollLeft };
  }
  // Native horizontal trackpad swipe / Shift+Wheel: let browser GPU compositor handle 120fps inertial scroll natively!
  if (Math.abs(deltaX) >= Math.abs(deltaY) && deltaX !== 0) {
    return { shouldTranslate: false, nextScrollLeft: scrollLeft };
  }
  if (deltaY === 0) {
    return { shouldTranslate: false, nextScrollLeft: scrollLeft };
  }
  const clamped = Math.max(0, Math.min(maxScrollLeft, scrollLeft + deltaY));
  return {
    shouldTranslate: clamped !== scrollLeft,
    nextScrollLeft: clamped,
  };
}

function syncWorkspaceUi() {
  if (!SNAP) return;

  const activeProjEntry =
    SNAP.projects?.find((p) => p.project_id === SNAP?.active_project_id) ?? SNAP.projects?.[0];
  setActiveEditorDomainMode(activeProjEntry?.mode ?? "decision_os");

  const projSelect = document.getElementById("project-select") as HTMLSelectElement | null;
  if (projSelect && SNAP.projects) {
    const nextProjHtml = SNAP.projects
      .map(
        (p) =>
          `<option value="${escapeHtml(p.project_id)}" ${p.project_id === SNAP?.active_project_id ? "selected" : ""}>${escapeHtml(p.name)} (${p.case_count})</option>`,
      )
      .join("");
    if (nextProjHtml !== lastRenderedProjSelectHtml) {
      lastRenderedProjSelectHtml = nextProjHtml;
      projSelect.innerHTML = nextProjHtml;
    }
  }

  const branchSelect = document.getElementById("branch-select") as HTMLSelectElement | null;
  if (branchSelect && SNAP.active_branch_id) {
    branchSelect.value = SNAP.active_branch_id;
  }

  const themeSelect = document.getElementById("theme-select") as HTMLSelectElement | null;
  if (themeSelect) {
    themeSelect.value = SNAP.active_theme_id;
  }
  const settingsThemeSelect = document.getElementById(
    "settings-theme-select",
  ) as HTMLSelectElement | null;
  if (settingsThemeSelect) {
    settingsThemeSelect.value = SNAP.active_theme_id;
  }

  const settingsLayoutSelect = document.getElementById(
    "settings-layout-select",
  ) as HTMLSelectElement | null;
  if (settingsLayoutSelect) {
    settingsLayoutSelect.value = activeLayoutAlgo;
  }
  syncSettingsSummaryPill();
  syncUnifiedToolbarDropdownUi();
  refreshAllCustomSelects();

  const docCountPill = document.getElementById("sidebar-doc-count-pill");
  if (docCountPill) {
    docCountPill.textContent = String(SNAP.vault_files.length);
  }

  const fileListEl = document.getElementById("vault-file-list");
  if (fileListEl) {
    const activeProjId = SNAP.active_project_id || "proj-2025-venture";
    const renderFileItem = (f: VaultFileEntry) => {
      const isActive = f.rel_path === SNAP?.active_file_path;
      const isSource = f.kind === "source";
      const scopedPath = `${activeProjId}/${f.rel_path}`;
      const iconSvg =
        f.kind === "principle"
          ? Icons.scale
          : isSource
            ? Icons.sourceNote
            : Icons.fileText;
      const docNodes = isSource
        ? []
        : SNAP!.scene.nodes.filter(
            (n) =>
              n.branch_id === "main" &&
              (n.case_id === f.id || (f.kind === "principle" && n.layer === 5)),
          );
      const citedCount = isSource
        ? SNAP!.scene.nodes.filter(
            (n) =>
              n.branch_id === "main" &&
              (n.sources ?? []).some((s) => s.includes(f.rel_path) || s.includes(f.id)),
          ).length
        : 0;
      const activeCount = docNodes.filter((n) => n.status === "active").length;
      const staleCount = docNodes.filter((n) => n.status === "stale").length;
      const falsifiedCount = docNodes.filter((n) => n.status === "falsified").length;
      const countBadge = isSource ? `@${citedCount}` : `${docNodes.length}`;
      const statsText = isSource
        ? currentLang === "zh"
          ? `自由随写与参考资料 · 被文档引用 ${citedCount} 次（不直接显示在画布）`
          : `Free-form Source Note · Cited by ${citedCount} nodes`
        : currentLang === "zh"
          ? `${activeCount} 有效 · ${staleCount} 待复核 · ${falsifiedCount} 已失效`
          : `${activeCount} Active · ${staleCount} Stale · ${falsifiedCount} Falsified`;

      const countTierClass = isSource
        ? "is-source-ref"
        : f.kind === "principle"
          ? "is-principle-count"
          : "is-case-count";

      return `<li class="tree-item kind-${escapeHtml(f.kind)} ${isActive ? "active" : ""}" title="${escapeHtml(f.title)} (${escapeHtml(scopedPath)})" data-rel-path="${escapeHtml(f.rel_path)}" data-scoped-path="${escapeHtml(scopedPath)}" data-case-id="${escapeHtml(f.id)}" data-doc-title="${escapeHtml(f.title)}" data-doc-kind="${escapeHtml(f.kind)}" data-node-stats="${escapeHtml(statsText)}">
        <span class="tree-icon">${iconSvg}</span>
        <div class="tree-meta">
          <div class="tree-title-row">
            <div class="tree-title" title="${escapeHtml(f.title)}">${escapeHtml(f.title)}</div>
            <span class="tree-node-count ${countTierClass}">${countBadge}</span>
          </div>
          <div class="tree-path">${escapeHtml(scopedPath)}</div>
        </div>
      </li>`;
    };

    const caseFiles = SNAP.vault_files.filter((f) => f.kind === "case");
    const sourceFiles = SNAP.vault_files.filter((f) => f.kind === "source");
    const principleFiles = SNAP.vault_files.filter((f) => f.kind === "principle");

    const groupsHtml: string[] = [];
    if (caseFiles.length > 0) {
      groupsHtml.push(
        `<li class="tree-group-header case-tier"><span>${escapeHtml(t("sidebar.groupCases"))}</span><span class="tree-group-count">${caseFiles.length}</span></li>`,
        ...caseFiles.map(renderFileItem),
      );
    }
    if (principleFiles.length > 0) {
      groupsHtml.push(
        `<li class="tree-group-header principle-tier"><span>${escapeHtml(t("sidebar.groupPrinciples"))}</span><span class="tree-group-count">${principleFiles.length}</span></li>`,
        ...principleFiles.map(renderFileItem),
      );
    }
    if (sourceFiles.length > 0) {
      groupsHtml.push(
        `<li class="tree-group-header source-tier"><span>${escapeHtml(t("sidebar.groupSources"))}</span><span class="tree-group-count">${sourceFiles.length}</span></li>`,
        ...sourceFiles.map(renderFileItem),
      );
    }

    const nextVaultFilesHtml = groupsHtml.join("");
    if (nextVaultFilesHtml !== lastRenderedVaultFileListHtml) {
      lastRenderedVaultFileListHtml = nextVaultFilesHtml;
      fileListEl.innerHTML = nextVaultFilesHtml;

      fileListEl.querySelectorAll<HTMLElement>(".tree-item").forEach((el) => {
        el.onclick = () => {
          hideSidebarHoverTooltip();
          closeMutationDiffInDrawer();
          const p = el.dataset.relPath;
          const cid = el.dataset.caseId;
          const kind = el.dataset.docKind;
          if (p) {
            sourceReturnBreadcrumb = null;
            void callIpc("open_markdown_file", { rel_path: p });
            expandRightDrawer(kind === "source" ? { view: "doc" } : {});
          }
          if (cid && kind !== "source") {
            centerCameraOnTerritory(cid);
          }
        };

        // Item 1: Instant floating hover tooltip showing full untruncated document title & stats
        el.onmouseenter = () => {
          const title = el.dataset.docTitle ?? "";
          const scopedPath = el.dataset.scopedPath ?? el.dataset.relPath ?? "";
          const rawKind = el.dataset.docKind;
          const kind =
            rawKind === "principle"
              ? currentLang === "zh"
                ? "复盘原则"
                : "PRINCIPLES"
              : rawKind === "source"
                ? currentLang === "zh"
                  ? "来源随写"
                  : "SOURCE NOTE"
                : currentLang === "zh"
                  ? "核心文档"
                  : "DOCUMENT";
          const stats = el.dataset.nodeStats ?? "";
          showSidebarHoverTooltip(el, {
            badge: kind,
            rightMeta: scopedPath,
            title,
            subMeta: stats,
          });
        };
        el.onmouseleave = () => {
          hideSidebarHoverTooltip();
        };
      });
    }
  }

  const tabTitleEl = document.getElementById("active-tab-filename");
  if (tabTitleEl) {
    tabTitleEl.textContent = `${SNAP.active_project_id}/${SNAP.active_file_path}`;
  }

  if (SNAP.active_file_path && typeof SNAP.active_file_content === "string") {
    fileContentByRelPathCache.set(SNAP.active_file_path, SNAP.active_file_content);
  }

  if (
    editorView &&
    (SNAP.active_file_path !== lastLoadedFilePath ||
      SNAP.active_file_content !== lastLoadedFullContent)
  ) {
    const prevFilePath = lastLoadedFilePath;
    const prevBodyLines = editorView.state.doc.toString().split("\n");
    lastLoadedFilePath = SNAP.active_file_path;
    lastLoadedFullContent = SNAP.active_file_content;

    const cleanBody = renderObsidianPropertiesPanel(SNAP.active_file_content);
    const nextBodyLines = cleanBody.split("\n");

    const addedLineNums: number[] = [];
    if (prevFilePath === SNAP.active_file_path) {
      nextBodyLines.forEach((lineText, idx) => {
        if (!prevBodyLines.includes(lineText) && lineText.trim().startsWith("- [")) {
          addedLineNums.push(idx + 1);
        }
      });
    }

    isApplyingRemoteDoc = true;
    editorView.dispatch({
      changes: {
        from: 0,
        to: editorView.state.doc.length,
        insert: cleanBody,
      },
      effects:
        addedLineNums.length > 0 ? [setNewlyWovenLinesEffect.of(addedLineNums)] : [],
    });
    isApplyingRemoteDoc = false;
  }

  const entityCountPill = document.getElementById("sidebar-entity-count-pill");
  if (entityCountPill) {
    entityCountPill.textContent = String(SNAP.entity_names.length);
  }

  const clearEntityBtn = document.getElementById("clear-entity-filter-btn");
  if (clearEntityBtn) {
    clearEntityBtn.style.display = SNAP.highlighted_entity ? "inline-flex" : "none";
    clearEntityBtn.textContent = currentLang === "zh" ? "全部实体" : "All";
    clearEntityBtn.onclick = (ev) => {
      ev.stopPropagation();
      void callIpc("highlight_entity_thread", { entity_name: null });
      showToast("All Entities", "ENTITY");
    };
  }

  const entityContainer = document.getElementById("sidebar-entity-list");
  if (entityContainer) {
    const nextEntitySig = `${currentLang}|${SNAP.highlighted_entity ?? ""}|${SNAP.entity_names
      .map((name) => {
        const refNodes = SNAP!.scene.nodes.filter(
          (n) => n.branch_id === "main" && n.content.includes(name),
        );
        const activeCnt = refNodes.filter((n) => n.status === "active").length;
        const falsifiedCnt = refNodes.filter((n) => n.status === "falsified").length;
        return `${name}:${refNodes.length}:${activeCnt}:${falsifiedCnt}`;
      })
      .join(",")}`;
    if (nextEntitySig !== lastRenderedEntityListHtml) {
      lastRenderedEntityListHtml = nextEntitySig;
      entityContainer.innerHTML = SNAP.entity_names
        .map((name) => {
          const active = SNAP?.highlighted_entity === name;
          const refNodes = SNAP!.scene.nodes.filter(
            (n) => n.branch_id === "main" && n.content.includes(name),
          );
          const refCount = Math.max(1, refNodes.length);
          const activeCnt = refNodes.filter((n) => n.status === "active").length;
          const falsifiedCnt = refNodes.filter((n) => n.status === "falsified").length;
          const caseSet = new Set(refNodes.map((n) => n.case_id));
          const subText =
            currentLang === "zh"
              ? `${Math.max(1, caseSet.size)} 篇文档 · ${activeCnt} 有效${falsifiedCnt > 0 ? ` · ${falsifiedCnt} 已失效` : ""}`
              : `${Math.max(1, caseSet.size)} Docs · ${activeCnt} Active${falsifiedCnt > 0 ? ` · ${falsifiedCnt} Falsified` : ""}`;
          return `<button class="entity-chip ${active ? "active" : ""}" title="@${escapeHtml(name)} (${refCount} nodes)" data-entity="${escapeHtml(name)}" data-ref-count="${refCount}">
            <div class="entity-chip-top">
              <span class="entity-chip-name">${renderEntityGazeAvatarHtml(name, 20)}<span>@${escapeHtml(name)}</span></span>
              <span class="entity-chip-count">${refCount}</span>
            </div>
            <div class="entity-chip-sub">${escapeHtml(subText)}</div>
          </button>`;
        })
        .join("");
      entityContainer.querySelectorAll<HTMLElement>(".entity-chip").forEach((btn) => {
        btn.onclick = () => {
          hideSidebarHoverTooltip();
          const name = btn.dataset.entity ?? "";
          const next = SNAP?.highlighted_entity === name ? null : name;
          void callIpc("highlight_entity_thread", { entity_name: next }).then(() => {
            if (next) {
              focusEntityThreadOnCanvas(next);
            }
          });
          showToast(next ? `@${name}` : "All Entities", "ENTITY");
        };
        btn.onmouseenter = () => {
          const name = btn.dataset.entity ?? "";
          const cnt = btn.dataset.refCount ?? "1";
          showSidebarHoverTooltip(btn, {
            badge: currentLang === "zh" ? "关联实体" : "ENTITY THREAD",
            rightMeta: currentLang === "zh" ? `${cnt} 节点` : `${cnt} Nodes`,
            title: `@${name}`,
            subMeta:
              currentLang === "zh"
                ? `点击高亮 @${name} 关联的全部跨文档节点`
                : `Click to filter all nodes involving @${name}`,
          });
        };
        btn.onmouseleave = () => {
          hideSidebarHoverTooltip();
        };
      });
    }
  }

  const graphPaneEl = document.getElementById("obsidian-graph-pane");
  if (graphPaneEl) {
    graphPaneEl.setAttribute("data-canvas-scope", canvasScope);
  }
  const scopeToggleBtn = document.getElementById("scope-toggle-btn");
  if (scopeToggleBtn) {
    scopeToggleBtn.classList.toggle("active", canvasScope === "file");
    scopeToggleBtn.setAttribute("data-canvas-scope", canvasScope);
    const labelSpan = document.getElementById("scope-toggle-label");
    if (labelSpan) {
      const i18nKey = canvasScope === "file" ? "canvas.currentDoc" : "canvas.allDocs";
      labelSpan.setAttribute("data-i18n", i18nKey);
      labelSpan.textContent = t(i18nKey);
    }
    const countSpan = scopeToggleBtn.querySelector(".scope-doc-count");
    if (countSpan) {
      const totalDocs = SNAP.vault_files.length;
      countSpan.textContent = canvasScope === "file" ? `1/${totalDocs}` : `${totalDocs}`;
    }
  }

  updateLegendHintText();

  const telemetryEl = document.getElementById("wgpu-telemetry-bar");
  if (telemetryEl) {
    const f = SNAP.latest_frame;
    const restoredBadge =
      f.restored_falsified_nodes_at_scrubber > 0
        ? ` · <span class="restored-pill">+${f.restored_falsified_nodes_at_scrubber}</span>`
        : "";
    const worldTitle =
      SNAP.active_theme_id === "glass"
        ? "GLASS"
        : SNAP.active_theme_id === "tabletop"
          ? "TABLETOP"
          : SNAP.active_theme_id === "terrain"
            ? "TERRAIN"
            : "MAQUETTE";
    const algoBadge = getLayoutShortBadge(activeLayoutAlgo);
    const modeTag =
      activeViewMode === "3d"
        ? `2.5D SANDBOX // ${worldTitle} · ${algoBadge}`
        : `2D WORKFLOW // ${worldTitle} · ${algoBadge}`;
    telemetryEl.innerHTML = `
      <span class="telemetry-chip">${Icons.layers} <strong>${modeTag}</strong></span>
      <span class="telemetry-chip">${SNAP.vault_files.length} Docs · ${f.active_visible_nodes_at_scrubber}/${f.node_count} Nodes · ${f.edge_count} Edges${restoredBadge}</span>
      <span class="telemetry-muted">${(f.frame_time_micros / 1000).toFixed(2)}ms</span>
    `;
  }

  renderAeonTimelineRuler(SNAP.scrubber_timestamp);
  renderWhatIfBottomDock();
  renderProjectOverviewDrawer();

  // Dedicated Mutation History List in `[data-tab-panel="mutations"]`
  const mutCountPill = document.getElementById("sidebar-mutation-count-pill");
  const mutLatestLabel = document.getElementById("sidebar-mutation-latest-label");
  const mutList = document.getElementById("sidebar-mutation-list");

  const recentMuts = SNAP.overview.recent_mutations ?? [];
  if (
    activeDiffMutationId &&
    !recentMuts.some((m) => m.mutation_id === activeDiffMutationId)
  ) {
    closeMutationDiffInDrawer();
  }
  if (mutCountPill) {
    mutCountPill.textContent = String(recentMuts.length);
  }
  if (mutLatestLabel) {
    mutLatestLabel.textContent =
      recentMuts.length > 0 ? recentMuts[0].source_channel : t("sidebar.ready");
  }

  if (mutList) {
    const diffHintLabel = currentLang === "zh" ? "点击对比 Diff" : "View Diff";
    const nextMutListHtml = recentMuts
      .map(
        (m) => `<li class="mutation-card ${m.mutation_id === activeDiffMutationId ? "active-diff" : ""}" data-mut-id="${escapeHtml(m.mutation_id)}">
          <div class="mut-summary" title="${escapeHtml(m.summary)}">${escapeHtml(m.summary)}</div>
          <div class="mut-file-line">
            <span>${escapeHtml(m.file_path)}</span>
            <span class="mut-diff-hint">${Icons.code}<span>${escapeHtml(diffHintLabel)}</span></span>
          </div>
          <div class="mut-meta">
            <span>${escapeHtml(m.source_channel)}</span>
            <button type="button" class="mut-undo-btn" data-mut-id="${escapeHtml(m.mutation_id)}">${Icons.undo} ${escapeHtml(t("top.undo"))}</button>
          </div>
        </li>`,
      )
      .join("");
    if (nextMutListHtml !== lastRenderedMutationListHtml) {
      lastRenderedMutationListHtml = nextMutListHtml;
      mutList.innerHTML = nextMutListHtml;
      mutList.querySelectorAll<HTMLElement>(".mutation-card").forEach((card) => {
        card.onclick = (ev) => {
          if ((ev.target as HTMLElement | null)?.closest(".mut-undo-btn")) return;
          const mutId = card.dataset.mutId;
          if (mutId) {
            void openMutationDiffInDrawer(mutId);
          }
        };
      });
      mutList.querySelectorAll<HTMLElement>(".mut-undo-btn").forEach((btn) => {
        btn.onclick = async (ev) => {
          ev.stopPropagation();
          const mutId = btn.dataset.mutId;
          if (mutId && mutId === activeDiffMutationId) {
            closeMutationDiffInDrawer();
          }
          await callIpc("undo_last_mutation", { mutation_id: mutId });
          renderWhatIfBottomDock(true);
          showToast(t("top.undo"), "UNDO");
        };
      });
    }
  }

  detectExternalAgentMutationAndFollow();
  syncSystemTrayAndLightweightUi();
  syncAgentWorkbenchUi();
  pluginHost?.syncDynamicDomSlots();
  pluginHost?.refreshActiveDynamicPanels();
}

function syncSystemTrayAndLightweightUi() {
  if (!SNAP) return;
  if (SNAP.system_tray) {
    systemTrayUiState = stepSystemTrayRuntimeState(systemTrayUiState, {
      type: "sync_from_snapshot",
      tray: SNAP.system_tray,
    });
  }
  const isLightweight = systemTrayUiState.runtimeMode === "headless_mcp";
  const mcpCalls = SNAP.system_tray?.mcp_call_count ?? systemTrayUiState.mcpCallCount;
  const mcpScope = SNAP.system_tray?.mcp_project_scope ?? systemTrayUiState.mcpProjectScope ?? "all";
  const iconStatusMode =
    SNAP.system_tray?.tray_icon_status_mode ?? systemTrayUiState.trayIconStatusMode ?? "none";
  const menuShowStatus =
    SNAP.system_tray?.tray_menu_show_status ?? systemTrayUiState.trayMenuShowStatus ?? false;
  const lastAgent = SNAP.system_tray?.last_mcp_agent ?? systemTrayUiState.lastMcpAgent ?? "mcp-cc";
  const lastTool =
    SNAP.system_tray?.last_mcp_tool ?? systemTrayUiState.lastMcpTool ?? "keystave_upsert";
  const stdioCmd =
    SNAP.system_tray?.builtin_mcp_stdio_cmd ??
    'keystave-desktop-tauri --mcp --vault "./my-universe"';
  const httpEndpoint =
    SNAP.system_tray?.builtin_mcp_http_endpoint ?? "http://127.0.0.1:4319/api/mcp";

  const ideRoot = document.querySelector<HTMLElement>(".keystave-obsidian-ide");
  if (ideRoot) {
    ideRoot.setAttribute("data-app-runtime-mode", systemTrayUiState.runtimeMode);
    ideRoot.setAttribute("data-system-tray", "builtin-headless-mcp");
  }

  const trayWrap = document.getElementById("ks-system-tray-wrap");
  if (trayWrap) {
    trayWrap.setAttribute("data-tray-open", systemTrayUiState.trayMenuOpen ? "true" : "false");
    trayWrap.setAttribute("data-runtime-mode", systemTrayUiState.runtimeMode);
    trayWrap.setAttribute("data-mcp-scope", mcpScope);
    trayWrap.setAttribute("data-tray-badge-mode", iconStatusMode);
    trayWrap.setAttribute("data-tray-show-status", menuShowStatus ? "true" : "false");
  }
  const trayBtn = document.getElementById("ks-system-tray-btn");
  if (trayBtn) {
    trayBtn.classList.toggle("is-lightweight", isLightweight);
    trayBtn.classList.toggle("active", systemTrayUiState.trayMenuOpen);
    trayBtn.setAttribute("aria-expanded", systemTrayUiState.trayMenuOpen ? "true" : "false");
  }
  const trayPopover = document.getElementById("ks-system-tray-popover");
  if (trayPopover) {
    if (systemTrayUiState.trayMenuOpen && trayBtn) {
      const rect = trayBtn.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const rightOffset = Math.max(12, window.innerWidth - rect.right);
        const topOffset = Math.max(46, rect.bottom + 7);
        trayPopover.style.top = `${Math.round(topOffset)}px`;
        trayPopover.style.right = `${Math.round(rightOffset)}px`;
      }
    }
    trayPopover.classList.toggle("open", systemTrayUiState.trayMenuOpen);
  }
  const modeLabel = document.getElementById("ks-tray-mode-label");
  if (modeLabel) {
    const key = isLightweight ? "tray.modeLightweight" : "tray.modeWorkbench";
    modeLabel.setAttribute("data-i18n", key);
    modeLabel.textContent = t(key);
  }
  const callPill = document.getElementById("ks-tray-call-pill");
  if (callPill) {
    if (iconStatusMode === "none") {
      callPill.hidden = true;
      callPill.textContent = String(mcpCalls);
    } else if (iconStatusMode === "mode") {
      callPill.hidden = false;
      callPill.textContent = isLightweight ? "MCP" : currentLang === "zh" ? "桌面" : "GUI";
    } else if (iconStatusMode === "stale_nodes") {
      const staleCount = SNAP.overview?.stale_nodes ?? 0;
      callPill.hidden = false;
      callPill.textContent = staleCount > 0 ? `!${staleCount}` : "OK";
    } else if (iconStatusMode === "project") {
      callPill.hidden = false;
      if (mcpScope === "all") {
        callPill.textContent = currentLang === "zh" ? "全部" : "ALL";
      } else {
        const proj = SNAP.projects?.find((p) => p.project_id === mcpScope);
        callPill.textContent = (proj?.name ?? mcpScope).slice(0, 6);
      }
    } else {
      callPill.hidden = false;
      callPill.textContent = String(mcpCalls);
    }
  }
  const trayStatusBlock = document.getElementById("tray-status-block");
  if (trayStatusBlock) {
    trayStatusBlock.hidden = !menuShowStatus;
  }
  const endpointEl = document.getElementById("tray-endpoint-label");
  if (endpointEl) {
    endpointEl.textContent = httpEndpoint;
  }
  const daemonStatusText = document.getElementById("tray-daemon-status-text");
  if (daemonStatusText) {
    const key = isLightweight ? "tray.daemonLightweight" : "tray.daemonActive";
    daemonStatusText.setAttribute("data-i18n", key);
    daemonStatusText.textContent = t(key);
  }
  const modeToggleBtn = document.getElementById("tray-toggle-runtime-mode-btn");
  if (modeToggleBtn) {
    modeToggleBtn.setAttribute(
      "data-ipc",
      isLightweight ? "wake_workbench_from_tray" : "enter_lightweight_mcp_mode",
    );
    modeToggleBtn.classList.toggle("is-lightweight", isLightweight);
  }
  const modeBtnLabel = document.getElementById("tray-runtime-mode-btn-label");
  if (modeBtnLabel) {
    const key = isLightweight ? "tray.wakeWorkbench" : "tray.switchToLightweight";
    modeBtnLabel.setAttribute("data-i18n", key);
    modeBtnLabel.textContent = t(key);
  }
  const modeBtnSub = document.getElementById("tray-runtime-mode-btn-sub");
  if (modeBtnSub) {
    const key = isLightweight ? "tray.wakeWorkbenchSub" : "tray.switchToLightweightSub";
    modeBtnSub.setAttribute("data-i18n", key);
    modeBtnSub.textContent = t(key);
  }

  const scopeOptionsHtml = SNAP.projects
    ? [
        `<option value="all" ${mcpScope === "all" ? "selected" : ""} data-i18n="tray.scopeAll">${escapeHtml(t("tray.scopeAll"))}</option>`,
        ...SNAP.projects.map(
          (p) =>
            `<option value="${escapeHtml(p.project_id)}" ${p.project_id === mcpScope ? "selected" : ""}>${escapeHtml(p.name)} (${p.case_count})</option>`,
        ),
      ].join("")
    : "";

  const trayProjSelect = document.getElementById("tray-project-select") as HTMLSelectElement | null;
  if (trayProjSelect && scopeOptionsHtml) {
    trayProjSelect.innerHTML = scopeOptionsHtml;
  }
  const settingsMcpScopeSelect = document.getElementById(
    "settings-mcp-scope-select",
  ) as HTMLSelectElement | null;
  if (settingsMcpScopeSelect && scopeOptionsHtml) {
    settingsMcpScopeSelect.innerHTML = scopeOptionsHtml;
  }
  const settingsTrayBadgeModeSelect = document.getElementById(
    "settings-tray-badge-mode-select",
  ) as HTMLSelectElement | null;
  if (settingsTrayBadgeModeSelect) {
    settingsTrayBadgeModeSelect.value = iconStatusMode;
  }
  const settingsTrayMenuStatusSelect = document.getElementById(
    "settings-tray-menu-status-select",
  ) as HTMLSelectElement | null;
  if (settingsTrayMenuStatusSelect) {
    settingsTrayMenuStatusSelect.value = menuShowStatus ? "on" : "off";
  }
  if (SNAP.projects) {
    refreshAllCustomSelects();
  }

  const metricActive = document.getElementById("tray-metric-active");
  if (metricActive) metricActive.textContent = String(SNAP.overview?.active_nodes ?? 0);
  const metricStale = document.getElementById("tray-metric-stale");
  if (metricStale) metricStale.textContent = String(SNAP.overview?.stale_nodes ?? 0);
  const metricFalsified = document.getElementById("tray-metric-falsified");
  if (metricFalsified) metricFalsified.textContent = String(SNAP.overview?.falsified_nodes ?? 0);
  const metricCalls = document.getElementById("tray-metric-mcp-calls");
  if (metricCalls) metricCalls.textContent = String(mcpCalls);

  const lastCallCode = document.getElementById("tray-last-mcp-call-code");
  if (lastCallCode) {
    lastCallCode.textContent = `${lastAgent} · ${lastTool}`;
  }

  const lwHud = document.getElementById("ks-lightweight-mcp-hud");
  if (lwHud) {
    lwHud.hidden = !isLightweight;
  }
  const lwStdioCode = document.getElementById("lightweight-mcp-stdio-code");
  if (lwStdioCode) {
    lwStdioCode.textContent = stdioCmd;
  }
}

function initSystemTrayAndLightweightInteractions() {
  const trayWrap = document.getElementById("ks-system-tray-wrap");
  const trayBtn = document.getElementById("ks-system-tray-btn");
  const modeToggleBtn = document.getElementById("tray-toggle-runtime-mode-btn");
  const trayProjSelect = document.getElementById("tray-project-select") as HTMLSelectElement | null;
  const settingsMcpScopeSelect = document.getElementById(
    "settings-mcp-scope-select",
  ) as HTMLSelectElement | null;
  const settingsTrayBadgeModeSelect = document.getElementById(
    "settings-tray-badge-mode-select",
  ) as HTMLSelectElement | null;
  const settingsTrayMenuStatusSelect = document.getElementById(
    "settings-tray-menu-status-select",
  ) as HTMLSelectElement | null;
  const trayTestMcpBtn = document.getElementById("tray-test-mcp-btn");
  const trayCopyMcpBtn = document.getElementById("tray-copy-mcp-btn");
  const trayUndoMcpBtn = document.getElementById("tray-undo-mcp-btn");
  const trayOpenSettingsBtn = document.getElementById("tray-open-mcp-settings-btn");

  const lwWakeBtn = document.getElementById("lightweight-wake-workbench-btn");
  const lwTestMcpBtn = document.getElementById("lightweight-test-mcp-btn");
  const lwCopyMcpBtn = document.getElementById("lightweight-copy-mcp-btn");
  const lwUndoBtn = document.getElementById("lightweight-undo-btn");
  const settingsEnterLwBtn = document.getElementById("settings-enter-lightweight-btn");

  if (trayBtn) {
    trayBtn.onclick = (ev) => {
      ev.stopPropagation();
      systemTrayUiState = stepSystemTrayRuntimeState(systemTrayUiState, {
        type: "toggle_tray_menu",
      });
      syncSystemTrayAndLightweightUi();
    };
  }

  const handleToggleRuntimeMode = async () => {
    const isCurrentlyLightweight = systemTrayUiState.runtimeMode === "headless_mcp";
    if (isCurrentlyLightweight) {
      systemTrayUiState = stepSystemTrayRuntimeState(systemTrayUiState, {
        type: "wake_workbench",
      });
      await callIpc("wake_workbench_from_tray", {});
      showToast(t("tray.wokeWorkbenchToast"), "WORKBENCH");
    } else {
      systemTrayUiState = stepSystemTrayRuntimeState(systemTrayUiState, {
        type: "enter_lightweight_mcp",
      });
      await callIpc("enter_lightweight_mcp_mode", {});
      showToast(t("tray.enteredLightweightToast"), "HEADLESS MCP");
    }
    syncSystemTrayAndLightweightUi();
  };

  if (modeToggleBtn) {
    modeToggleBtn.onclick = (ev) => {
      ev.stopPropagation();
      void handleToggleRuntimeMode();
    };
  }
  if (lwWakeBtn) {
    lwWakeBtn.onclick = (ev) => {
      ev.stopPropagation();
      systemTrayUiState = stepSystemTrayRuntimeState(systemTrayUiState, {
        type: "wake_workbench",
      });
      void callIpc("wake_workbench_from_tray", {}).then(() => {
        syncSystemTrayAndLightweightUi();
        showToast(t("tray.wokeWorkbenchToast"), "WORKBENCH");
      });
    };
  }
  if (settingsEnterLwBtn) {
    settingsEnterLwBtn.onclick = (ev) => {
      ev.stopPropagation();
      const settingsModal = document.getElementById("ks-settings-modal");
      settingsModal?.classList.remove("open");
      systemTrayUiState = stepSystemTrayRuntimeState(systemTrayUiState, {
        type: "enter_lightweight_mcp",
      });
      void callIpc("enter_lightweight_mcp_mode", {}).then(() => {
        syncSystemTrayAndLightweightUi();
        showToast(t("tray.enteredLightweightToast"), "HEADLESS MCP");
      });
    };
  }

  const handleSetMcpProjectScope = async (scope: string) => {
    const cleanScope = (scope || "all").trim() || "all";
    systemTrayUiState = stepSystemTrayRuntimeState(systemTrayUiState, {
      type: "set_mcp_project_scope",
      scope: cleanScope,
    });
    await callIpc("set_mcp_project_scope", { scope: cleanScope });
    syncSystemTrayAndLightweightUi();
    if (cleanScope === "all") {
      showToast(t("tray.scopeAll"), "MCP · SCOPE");
    } else {
      const proj = SNAP?.projects.find((p) => p.project_id === cleanScope);
      showToast(proj?.name ?? cleanScope, "MCP · PINNED");
    }
  };

  if (trayProjSelect) {
    trayProjSelect.onchange = () => {
      void handleSetMcpProjectScope(trayProjSelect.value);
    };
  }
  if (settingsMcpScopeSelect) {
    settingsMcpScopeSelect.onchange = () => {
      void handleSetMcpProjectScope(settingsMcpScopeSelect.value);
    };
  }
  if (settingsTrayBadgeModeSelect) {
    settingsTrayBadgeModeSelect.onchange = async () => {
      const mode = (settingsTrayBadgeModeSelect.value || "none") as TrayIconStatusMode;
      systemTrayUiState = stepSystemTrayRuntimeState(systemTrayUiState, {
        type: "configure_tray_display",
        iconStatusMode: mode,
      });
      await callIpc("configure_system_tray_display", {
        icon_status_mode: mode,
      });
      syncSystemTrayAndLightweightUi();
    };
  }
  if (settingsTrayMenuStatusSelect) {
    settingsTrayMenuStatusSelect.onchange = async () => {
      const showStatus = settingsTrayMenuStatusSelect.value === "on";
      systemTrayUiState = stepSystemTrayRuntimeState(systemTrayUiState, {
        type: "configure_tray_display",
        menuShowStatus: showStatus,
      });
      await callIpc("configure_system_tray_display", {
        menu_show_status: showStatus,
      });
      syncSystemTrayAndLightweightUi();
    };
  }

  const executeBuiltinMcpWriteTest = async () => {
    const activeCaseFile =
      SNAP?.vault_files.find((f) => f.kind === "case") ?? SNAP?.vault_files[0];
    const caseId = activeCaseFile?.id ?? "w-supply-crisis";
    const nodeId = `f-tray-${Date.now().toString(36).slice(-4)}`;
    systemTrayUiState = stepSystemTrayRuntimeState(systemTrayUiState, {
      type: "record_mcp_call",
      tool: "keystave_upsert",
      agent: "mcp:tray-agent",
    });
    await callIpc("dispatch_builtin_mcp_rpc", {
      agent_name: "mcp:tray-agent",
      rpc: {
        jsonrpc: "2.0",
        id: Date.now(),
        method: "tools/call",
        params: {
          name: "keystave_upsert",
          arguments: {
            case_id: caseId,
            title: activeCaseFile?.title ?? caseId,
            nodes: [
              {
                id: nodeId,
                node_type: "fact",
                content:
                  currentLang === "zh"
                    ? `由内置 Headless MCP 写入的外部 Agent 事实节点 (${nodeId})`
                    : `External Agent fact written via built-in Headless MCP (${nodeId})`,
                event_time: new Date().toISOString().slice(0, 10),
                entities: ["TrayAgent"],
              },
            ],
            edges: [],
          },
        },
      },
    });
    showToast(t("tray.mcpTestedToast"), "MCP · UPSERT");
  };

  if (trayTestMcpBtn) {
    trayTestMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void executeBuiltinMcpWriteTest();
    };
  }
  if (lwTestMcpBtn) {
    lwTestMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void executeBuiltinMcpWriteTest();
    };
  }

  const copyBuiltinMcpCommand = async () => {
    const cmd =
      SNAP?.system_tray?.builtin_mcp_stdio_cmd ??
      'keystave-desktop-tauri --mcp --vault "./my-universe"';
    try {
      await navigator.clipboard?.writeText(cmd);
    } catch {
      // Clipboard may be unavailable in headless test environments
    }
    showToast(t("agent.copied"), "MCP");
  };

  if (trayCopyMcpBtn) {
    trayCopyMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void copyBuiltinMcpCommand();
    };
  }
  if (lwCopyMcpBtn) {
    lwCopyMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void copyBuiltinMcpCommand();
    };
  }

  const undoLastMcpMutation = async () => {
    await callIpc("undo_last_mutation", {});
    showToast(t("top.undo"), "UNDO");
  };

  if (trayUndoMcpBtn) {
    trayUndoMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void undoLastMcpMutation();
    };
  }
  if (lwUndoBtn) {
    lwUndoBtn.onclick = (ev) => {
      ev.stopPropagation();
      void undoLastMcpMutation();
    };
  }

  if (trayOpenSettingsBtn) {
    trayOpenSettingsBtn.onclick = (ev) => {
      ev.stopPropagation();
      systemTrayUiState = stepSystemTrayRuntimeState(systemTrayUiState, {
        type: "close_tray_menu",
      });
      syncSystemTrayAndLightweightUi();
      setActiveSettingsTab("mcp");
      const settingsModal = document.getElementById("ks-settings-modal");
      settingsModal?.classList.add("open");
    };
  }

  // Expose native OS System Tray bridge callbacks so the Rust `tray-icon` host can
  // immediately open the MCP settings tab or trigger a live state refresh when waking
  // or remounting the Desktop Window/WebView shell.
  if (typeof window !== "undefined") {
    const winRecord = window as unknown as Record<string, unknown>;
    winRecord.__ksOpenMcpSettingsFromTray = () => {
      setActiveSettingsTab("mcp");
      document.getElementById("ks-settings-modal")?.classList.add("open");
    };
    winRecord.__ksSyncStateFromTray = () => {
      void callIpc("snapshot_state", {});
    };
    if (window.location.search.includes("openSettings=mcp")) {
      setActiveSettingsTab("mcp");
      document.getElementById("ks-settings-modal")?.classList.add("open");
    }
  }

  document.addEventListener("mousedown", (ev) => {
    if (!systemTrayUiState.trayMenuOpen) return;
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (trayWrap?.contains(target) || target.closest("#ks-custom-select-portal")) return;
    systemTrayUiState = stepSystemTrayRuntimeState(systemTrayUiState, {
      type: "close_tray_menu",
    });
    syncSystemTrayAndLightweightUi();
  });
}

// ── Keystave AI Agent Panel (Docked in the Right Container: 文档 | 助理) ──
//
// Design (docs/gui-workbench.md §6):
// - Lives in the same fixed-width right container as the document drawer, so the canvas stays visible
//   and every reference click drives the canvas WITHOUT closing the conversation.
// - One composer: intent is detected automatically (ask vs. weave), with a non-blocking hint the user can flip.
// - Slash commands replace the old skill buttons; context chips (auto-following canvas selection) replace
//   the old context sidebar and map 1:1 to `keystave_recall` parameters.
// - Agent messages = collapsible tool trace + linked body + result card + ≤3 follow-ups.
// - External MCP writes go to the "Activity" sub-view (never interrupt the chat); MCP config lives in Settings.

export type RightPanelView = "doc" | "agent" | (string & {});
export type AgentPanelSubView = "chat" | "activity";
type AgentIntent = "ask" | "weave";

interface AgentActionChip {
  kind:
    | "focus_node"
    | "scrub_time"
    | "switch_branch"
    | "highlight_entity"
    | "open_doc"
    | "exec_weave"
    | "run_skill"
    | "open_activity"
    | "save_to_source";
  label: string;
  value: string;
  extra?: string;
  accent?: "gold" | "emerald" | "indigo" | "rose";
}

interface AgentToolTrace {
  tool: string;
  detail: string;
  result: string;
}

interface AgentPrincipleDraft {
  title: string;
  content: string;
  sources: string[];
  candidates: Array<{ id: string; label: string; status: string }>;
}

interface AgentResultCard {
  kind: "write" | "branch" | "principle_draft" | "principle_written";
  tone: "gold" | "emerald" | "rose" | "indigo";
  title: string;
  meta?: string;
  body?: string;
  code?: string;
  mutationId?: string;
  undone?: boolean;
  done?: boolean;
  draft?: AgentPrincipleDraft;
  branch?: { slug: string; pivot: string; hypothesis: string; decision: string };
}

interface AgentChatMessage {
  id: string;
  role: "agent" | "user";
  timestamp: string;
  htmlBody: string;
  thinkingText?: string;
  providerUsed?: string;
  modelUsed?: string;
  trace?: AgentToolTrace[];
  traceSummary?: string;
  traceMs?: number;
  card?: AgentResultCard;
  followUps?: AgentActionChip[];
}

interface AgentContextItem {
  key: string;
  kind: "project" | "doc" | "slice" | "branch" | "node" | "entity";
  value: string;
  label: string;
  removable: boolean;
  pinned?: boolean;
}

interface AgentPopoverItem {
  key: string;
  icon: string;
  label: string;
  desc: string;
  apply: () => void;
}

interface AgentSlashCommand {
  id: "summary" | "stale" | "entity" | "whatif" | "distill" | "weave" | "extract";
  aliases: string[];
  skill: string;
  icon: string;
}

const AGENT_SLASH_COMMANDS: AgentSlashCommand[] = [
  { id: "summary", aliases: ["总结", "summary", "audit"], skill: "audit_project", icon: Icons.activity },
  { id: "stale", aliases: ["诊断", "stale", "diagnose"], skill: "inspect_stale", icon: Icons.search },
  { id: "entity", aliases: ["实体", "entity", "trace"], skill: "trace_entities", icon: Icons.users },
  { id: "whatif", aliases: ["推演", "whatif", "what-if"], skill: "propose_what_if", icon: Icons.gitBranch },
  { id: "distill", aliases: ["沉淀", "distill", "principle"], skill: "distill_principle", icon: Icons.scale },
  { id: "extract", aliases: ["提炼", "extract", "source"], skill: "extract_source", icon: Icons.paperclip },
  { id: "weave", aliases: ["织入", "weave"], skill: "weave", icon: Icons.edit },
];

let rightPanelView: RightPanelView = "doc";
let agentSubView: AgentPanelSubView = "chat";
let agentChatHistory: AgentChatMessage[] = [];
let agentLoadedProjectId = "";
let agentFollowCanvas = true;
let agentLockedNodeId: string | null = null;
let agentPinnedContext: AgentContextItem[] = [];
const agentDismissedContext = new Set<string>();
let agentIntentOverride: AgentIntent | null = null;
let agentFeedVersion = 0;
let agentFeedSignature = "";
let agentContextSignature = "";
let agentActivitySignature = "";
let agentUnreadActivity = 0;
let agentPopoverMode: "slash" | "mention" | null = null;
let agentPopoverItems: AgentPopoverItem[] = [];
let agentPopoverIndex = 0;
let autoFollowExternalAgent = true;
let lastKnownMutationId: string | null = null;
let agentLoadedBranchId = "main";

// ── Pi Agent Runtime (`@mariozechner/pi-agent-core` + 5 Bi-Temporal Causal Tools) ──
const piAgentRuntime = new KeystavePiAgentRuntime({
  // Inside the desktop shell the host attaches the BYOK key; the browser preview has no relay.
  relayLlmRequest: getTauriInvoke()
    ? async (api, body) =>
        (await getTauriInvoke()!("byok_proxy_request", { api, body })) as {
          status: number;
          body: unknown;
        }
    : undefined,
  getVaultContext: () => {
    const activeProj =
      SNAP?.projects.find((p) => p.project_id === SNAP?.active_project_id) ?? SNAP?.projects[0];
    const ctxItems = computeAgentContextItems();
    const ctxNodeId = ctxItems.find((c) => c.kind === "node")?.value ?? focusedNodeId;
    const ctxEntity = ctxItems.find((c) => c.kind === "entity")?.value ?? SNAP?.highlighted_entity ?? null;
    const ctxSlice = ctxItems.find((c) => c.kind === "slice")?.value ?? SNAP?.scrubber_timestamp ?? null;
    const ctxBranch = ctxItems.find((c) => c.kind === "branch")?.value ?? SNAP?.active_branch_id ?? "main";
    const entityNames = SNAP?.entity_names ?? [];

    return {
      project_id: SNAP?.active_project_id ?? "default",
      project_name: activeProj?.name ?? "Keystave Vault",
      project_mode: activeProj?.mode ?? "decision_os",
      active_file_path: SNAP?.active_file_path ?? "cases/index.md",
      active_branch_id: ctxBranch,
      scrubber_timestamp: ctxSlice,
      highlighted_entity: ctxEntity,
      focused_node_id: ctxNodeId,
      pinned_node_ids: ctxItems.filter((c) => c.kind === "node").map((c) => c.value),
      nodes: (SNAP?.scene.nodes ?? []).map((n) => ({
        node_id: n.node_id,
        branch_id: n.branch_id,
        case_id: n.case_id,
        layer: n.layer,
        node_type: n.node_type,
        status: n.status,
        event_time: n.event_time,
        recorded_at: n.recorded_at,
        invalidated_at: n.invalidated_at,
        content: n.content,
        entities: entityNames.filter((e) => n.content.includes(e)),
        sources: n.sources ?? [],
        line_number: n.line_number,
      })),
      edges: (SNAP?.scene.edges ?? []).map((e) => ({
        source_id: e.source_id,
        target_id: e.target_id,
        branch_id: e.branch_id,
        polarity: e.polarity,
        relation: e.relation,
      })),
    };
  },
  executeUpsert: async (rawText: string) => {
    setSaveStatus(t("top.syncing"), "syncing");
    const snap = await callIpc("submit_cmd_k_dump", { raw_text: rawText.trim() });
    setSaveStatus(t("top.synced"), "synced");
    const latestMut = snap.overview.recent_mutations[0];
    const nodeMatch = latestMut?.summary.match(/#([a-z]+-\d+)/i);
    const newNodeId = nodeMatch ? nodeMatch[1] : "d-new";
    lastKnownMutationId = latestMut?.mutation_id ?? lastKnownMutationId;
    const newNode = findSnapNode(newNodeId);
    return {
      node_id: newNodeId,
      node_type: newNode?.node_type ?? "decision",
      file_path: snap.active_file_path,
      markdown_line: `+ ${rawText.trim()}`,
      mutation_id: latestMut?.mutation_id,
    };
  },
  executeWhatIfBranch: async (params) => {
    const cleanSlug = params.branch_slug.replace(/^what-if\//i, "");
    const branchId = `what-if/${cleanSlug}`;
    ensureCanvasStageForAgentAction();
    showAllWhatIfBranches = false;
    await callIpc("create_what_if_branch", {
      branch_slug: cleanSlug,
      pivot_node_id: params.pivot_node_id,
      title: params.title || cleanSlug,
      hypothesis: params.hypothesis,
      decision_content: params.decision_content,
    });
    setActiveBottomDockTab("what-if");
    applyBottomDockOpenState("click_inside");
    renderWhatIfBottomDock(true);
    focusWhatIfScenarioOnCanvas({
      kind: "branch",
      branchId,
      pivotNodeId: params.pivot_node_id,
    });
    return {
      branch_id: branchId,
      pivot_node_id: params.pivot_node_id,
      title: params.title,
      hypothesis: params.hypothesis,
      decision_content: params.decision_content,
    };
  },
  executeDistillPrinciple: async (params) => {
    const snap = await callIpc("distill_principle", {
      title: params.title,
      content: params.content,
      linked_nodes: params.derived_from,
    });
    const latestMut = snap.overview.recent_mutations[0];
    const prinMatch = latestMut?.summary.match(/#(prin-\d+)/);
    const newPrinId = prinMatch ? `#${prinMatch[1]}` : "#prin-new";
    lastKnownMutationId = latestMut?.mutation_id ?? lastKnownMutationId;
    return {
      principle_id: newPrinId,
      title: params.title,
      content: params.content,
      derived_from: params.derived_from,
    };
  },
});

function nowTimeHHMMSS(): string {
  return new Date().toTimeString().slice(0, 8);
}

function tf(key: string, vars: Record<string, string | number>): string {
  return t(key).replace(/\{(\w+)\}/g, (_m, k: string) => String(vars[k] ?? ""));
}

function fileBaseName(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

function bumpAgentFeed() {
  agentFeedVersion++;
}

function pushAgentMessage(msg: Omit<AgentChatMessage, "id" | "timestamp"> & { id?: string }) {
  agentChatHistory.push({
    id: msg.id ?? `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: nowTimeHHMMSS(),
    ...msg,
  } as AgentChatMessage);
  bumpAgentFeed();
  renderAgentChatFeed(true);
}

function findAgentMessage(id: string | undefined): AgentChatMessage | undefined {
  if (!id) return undefined;
  return agentChatHistory.find((m) => m.id === id);
}

function cleanNodeIdOf(id: string): string {
  return id.replace(/^#/, "");
}

function findSnapNode(id: string): NodeSpatialLayout | undefined {
  const clean = cleanNodeIdOf(id);
  return SNAP?.scene.nodes.find((n) => cleanNodeIdOf(n.node_id) === clean);
}

// ── Right Container View Switching (文档 | 助理 | Multi-Button Horizontal Overflow) & Focus Mode ──

export interface DrawerSegButtonMetric {
  offsetLeft: number;
  offsetWidth: number;
}

export function computeDrawerSegSliderStyle(
  activeIndex: number,
  buttonMetrics: ReadonlyArray<DrawerSegButtonMetric>,
): { widthPx: number; translateXPx: number } | null {
  if (activeIndex < 0 || activeIndex >= buttonMetrics.length) {
    return null;
  }
  const metric = buttonMetrics[activeIndex];
  if (!metric || metric.offsetWidth <= 0) {
    return null;
  }
  return {
    widthPx: Math.round(metric.offsetWidth),
    translateXPx: Math.round(metric.offsetLeft),
  };
}

export function syncDrawerViewSegSlider(scrollActiveIntoView = false) {
  if (typeof document === "undefined") return;
  const segEl =
    document.getElementById("drawer-view-seg") ??
    document.querySelector<HTMLElement>(".drawer-view-seg");
  if (!segEl) return;
  const buttons = Array.from(segEl.querySelectorAll<HTMLElement>(".drawer-seg-btn"));
  if (buttons.length === 0) return;

  let activeIdx = buttons.findIndex((b) => b.classList.contains("active"));
  if (activeIdx < 0) {
    activeIdx = 0;
  }
  const style = computeDrawerSegSliderStyle(
    activeIdx,
    buttons.map((b) => ({
      offsetLeft: b.offsetLeft,
      offsetWidth: b.offsetWidth,
    })),
  );
  if (style) {
    segEl.style.setProperty("--seg-slider-w", `${style.widthPx}px`);
    segEl.style.setProperty("--seg-slider-x", `${style.translateXPx}px`);
  }

  const activeBtn = buttons[activeIdx];
  if (scrollActiveIntoView && activeBtn && segEl.scrollWidth > segEl.clientWidth) {
    const btnLeft = activeBtn.offsetLeft;
    const btnRight = btnLeft + activeBtn.offsetWidth;
    const viewLeft = segEl.scrollLeft;
    const viewRight = viewLeft + segEl.clientWidth;
    const pad = 6;
    if (btnLeft - pad < viewLeft) {
      segEl.scrollLeft = Math.max(0, btnLeft - pad);
    } else if (btnRight + pad > viewRight) {
      segEl.scrollLeft = Math.min(
        segEl.scrollWidth - segEl.clientWidth,
        btnRight - segEl.clientWidth + pad,
      );
    }
  }
}

export function syncBottomDockTabSlider(scrollActiveIntoView = false) {
  if (typeof document === "undefined") return;
  const tabsEl =
    document.getElementById("bottom-dock-tabs") ??
    document.querySelector<HTMLElement>(".aeon-dock-tabs");
  if (!tabsEl) return;
  const buttons = Array.from(tabsEl.querySelectorAll<HTMLElement>(".aeon-dock-tab-btn"));
  if (buttons.length === 0) return;

  let activeIdx = buttons.findIndex((b) => b.classList.contains("active"));
  if (activeIdx < 0) {
    activeIdx = 0;
  }
  const style = computeDrawerSegSliderStyle(
    activeIdx,
    buttons.map((b) => ({
      offsetLeft: b.offsetLeft,
      offsetWidth: b.offsetWidth,
    })),
  );
  if (style) {
    tabsEl.style.setProperty("--dock-slider-w", `${style.widthPx}px`);
    tabsEl.style.setProperty("--dock-slider-x", `${style.translateXPx}px`);
  }

  const activeBtn = buttons[activeIdx];
  if (scrollActiveIntoView && activeBtn && tabsEl.scrollWidth > tabsEl.clientWidth) {
    const btnLeft = activeBtn.offsetLeft;
    const btnRight = btnLeft + activeBtn.offsetWidth;
    const viewLeft = tabsEl.scrollLeft;
    const viewRight = viewLeft + tabsEl.clientWidth;
    const pad = 6;
    if (btnLeft - pad < viewLeft) {
      tabsEl.scrollLeft = Math.max(0, btnLeft - pad);
    } else if (btnRight + pad > viewRight) {
      tabsEl.scrollLeft = Math.min(
        tabsEl.scrollWidth - tabsEl.clientWidth,
        btnRight - tabsEl.clientWidth + pad,
      );
    }
  }
}

export function setRightPanelView(view: RightPanelView) {
  const prevView = rightPanelView;
  rightPanelView = view;
  const pane = document.getElementById("obsidian-editor-pane");
  pane?.setAttribute("data-right-view", view);
  document.querySelectorAll<HTMLElement>("[data-right-view-btn]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.rightViewBtn === view);
  });
  document.querySelectorAll<HTMLElement>(".drawer-view[data-drawer-view]").forEach((viewEl) => {
    viewEl.classList.toggle("active-drawer-view", viewEl.dataset.drawerView === view);
  });
  document.querySelectorAll<HTMLElement>(".drawer-head-actions[data-for]").forEach((bar) => {
    bar.classList.toggle("active", bar.dataset.for === view);
  });
  if (prevView !== view) {
    pluginHost?.notifyTabLifecycle("rightDrawer.tab", prevView, "close");
  }
  pluginHost?.notifyTabLifecycle("rightDrawer.tab", view, "open");
  pluginHost?.notifyTabLifecycle("rightDrawer.tab", view, "activate");
  pluginHost?.refreshActiveDynamicPanels();
  syncDrawerViewSegSlider(true);
  syncStageToggleButtons();
  saveRightDrawerStateToStorage();
  if (view === "agent") {
    agentFeedSignature = "";
    agentContextSignature = "";
    renderAgentPanel();
  } else if (view === "doc") {
    requestAnimationFrame(() => editorView?.requestMeasure());
  }
}

function syncStageToggleButtons() {
  if (typeof document === "undefined") return;
  const activeStageTab: "canvas" | "preview" =
    activeStageMode === "preview" ? "preview" : "canvas";
  document
    .getElementById("stage-mode-segmented")
    ?.setAttribute("data-active-stage-tab", activeStageTab);
  document
    .getElementById("stage-toggle-canvas")
    ?.classList.toggle("active", activeStageTab === "canvas");
  document
    .getElementById("stage-toggle-preview")
    ?.classList.toggle("active", activeStageTab === "preview");
  document.querySelectorAll<HTMLElement>(".ribbon-icon[data-sidebar-tab]").forEach((tabEl) => {
    const tabId = tabEl.dataset.sidebarTab as SidebarTabId | undefined;
    tabEl.classList.toggle("active", sidebarPinnedOpen && tabId === activeSidebarTab);
  });
  document
    .getElementById("drawer-full-preview-btn")
    ?.classList.toggle("active", activeStageMode === "preview" && rightPanelView === "doc");
  const focusBtn = document.getElementById("agent-focus-mode-btn");
  focusBtn?.classList.toggle("active", activeStageMode === "preview" && rightPanelView === "agent");
  syncRightDrawerToggleBtn();
}

function isAgentPanelVisible(): boolean {
  return (
    rightPanelView === "agent" &&
    (activeStageMode === "preview" || canvasDrawerState === "expanded")
  );
}

export function openAgentPanel(
  opts: { prefill?: string; subView?: AgentPanelSubView; mode?: RightDrawerExpandMode } = {},
) {
  expandRightDrawer({ view: "agent", mode: opts.mode });
  setAgentSubView(opts.subView ?? "chat");
  requestAnimationFrame(() => {
    const input = getAgentComposerInput();
    if (input && (opts.subView ?? "chat") === "chat") {
      if (opts.prefill !== undefined) {
        input.value = opts.prefill;
        onAgentComposerInput();
      }
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  });
}

export function toggleAgentPanel() {
  if (isAgentPanelVisible()) {
    closeRightDrawer({ exitPreviewToCanvas: true });
  } else {
    openAgentPanel();
  }
}

export function toggleAgentFocusMode() {
  if (activeStageMode === "preview") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  } else {
    setRightPanelView("agent");
    setStageMode("preview");
  }
  syncStageToggleButtons();
}

export function setAgentSubView(view: AgentPanelSubView) {
  agentSubView = view;
  const root = document.getElementById("agent-panel-view");
  root?.setAttribute("data-agent-subview", view);
  document.querySelectorAll<HTMLElement>("[data-agent-subview-btn]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.agentSubviewBtn === view);
  });
  if (view === "activity") {
    agentUnreadActivity = 0;
    agentActivitySignature = "";
    renderAgentActivity();
  }
  syncAgentUnreadBadge();
}

function syncAgentUnreadBadge() {
  const badge = document.getElementById("agent-activity-unread");
  if (!badge) return;
  badge.textContent = agentUnreadActivity > 9 ? "9+" : String(agentUnreadActivity);
  badge.classList.toggle("visible", agentUnreadActivity > 0);
}

/** Camera-safe focus: keeps the panel open and the node visible left of the dragged drawer width. */
function focusNodeFromAgent(nodeId: string) {
  const cleanId = cleanNodeIdOf(nodeId);
  const nodeObj = findSnapNode(cleanId);
  if (activeStageMode === "preview") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  }
  focusedNodeId = cleanId;
  centerCameraOnNode(cleanId);
  cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.85);
  if (nodeObj) {
    void selectNodeOnCanvas(nodeObj.case_id, nodeObj.line_number, cleanId, false);
  }
  renderAgentContextBar();
}

function ensureCanvasStageForAgentAction() {
  if (activeStageMode === "preview") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  }
}

// ── Project Scope & Context Chips ──

function syncAgentProjectScope() {
  if (!SNAP) return;
  const activeBranch = SNAP.active_branch_id || "main";
  if (agentLoadedProjectId !== SNAP.active_project_id) {
    agentLoadedProjectId = SNAP.active_project_id;
    agentLoadedBranchId = activeBranch;
    agentChatHistory = [];
    agentPinnedContext = [];
    agentDismissedContext.clear();
    agentLockedNodeId = null;
    piAgentRuntime.syncSessionBranch(SNAP.active_project_id, activeBranch);
    bumpAgentFeed();
  } else if (agentLoadedBranchId !== activeBranch) {
    agentLoadedBranchId = activeBranch;
    piAgentRuntime.syncSessionBranch(SNAP.active_project_id, activeBranch);
  }
}

function computeAgentContextItems(): AgentContextItem[] {
  if (!SNAP) return [];
  const items: AgentContextItem[] = [];
  const activeNodeIds = agentFollowCanvas
    ? selectedNodeIds.size > 0
      ? Array.from(selectedNodeIds)
      : focusedNodeId
        ? [cleanNodeIdOf(focusedNodeId)]
        : []
    : agentLockedNodeId
      ? [cleanNodeIdOf(agentLockedNodeId)]
      : [];
  for (const rawId of activeNodeIds) {
    const cleanId = cleanNodeIdOf(rawId);
    items.push({
      key: `node:${cleanId}`,
      kind: "node",
      value: cleanId,
      label: `#${cleanId}`,
      removable: true,
    });
  }
  if (SNAP.highlighted_entity) {
    items.push({
      key: `entity:${SNAP.highlighted_entity}`,
      kind: "entity",
      value: SNAP.highlighted_entity,
      label: `@${SNAP.highlighted_entity}`,
      removable: true,
    });
  }
  if (SNAP.scrubber_timestamp) {
    items.push({
      key: `slice:${SNAP.scrubber_timestamp}`,
      kind: "slice",
      value: SNAP.scrubber_timestamp,
      label: `${t("agent.ctxSlice")} ${SNAP.scrubber_timestamp}`,
      removable: true,
    });
  }
  if (SNAP.active_branch_id && SNAP.active_branch_id !== "main") {
    items.push({
      key: `branch:${SNAP.active_branch_id}`,
      kind: "branch",
      value: SNAP.active_branch_id,
      label: SNAP.active_branch_id,
      removable: true,
    });
  }
  for (const p of agentPinnedContext) {
    if (!items.some((it) => it.key === p.key)) {
      items.push(p);
    }
  }
  return items.filter((it) => !agentDismissedContext.has(it.key));
}

function getAgentContextNodeIds(): string[] {
  return computeAgentContextItems()
    .filter((c) => c.kind === "node")
    .map((c) => c.value);
}

function contextChipIcon(kind: AgentContextItem["kind"]): string {
  switch (kind) {
    case "project":
      return Icons.layers;
    case "doc":
      return Icons.fileText;
    case "slice":
      return Icons.clock;
    case "branch":
      return Icons.gitBranch;
    case "node":
      return Icons.hash;
    case "entity":
      return Icons.user;
    default:
      return Icons.tag;
  }
}

function renderAgentContextBar(force = false) {
  const bar = document.getElementById("agent-context-bar");
  if (!bar || !SNAP) return;
  const items = computeAgentContextItems();
  const sig = `${currentLang}|${agentFollowCanvas}|${items.map((i) => i.key).join(",")}`;
  if (!force && sig === agentContextSignature) return;
  agentContextSignature = sig;

  bar.classList.toggle("empty", items.length === 0);
  if (items.length === 0) {
    bar.innerHTML = "";
    return;
  }

  const chips = items
    .map((it) => {
      const node = it.kind === "node" ? findSnapNode(it.value) : undefined;
      const statusCls = node ? ` st-${node.status}` : "";
      return `<span class="ap-ctx-chip kind-${it.kind}${statusCls}${it.pinned ? " pinned" : ""}" data-ctx-key="${escapeHtml(it.key)}" title="${escapeHtml(it.kind === "node" && node ? node.content : it.value)}">
        ${contextChipIcon(it.kind)}
        <span class="ap-ctx-chip-text">${escapeHtml(it.label)}</span>
        ${it.removable ? `<button type="button" class="ap-ctx-remove" data-ctx-remove="${escapeHtml(it.key)}" aria-label="remove">${Icons.close}</button>` : ""}
      </span>`;
    })
    .join("");

  bar.innerHTML = `<div class="ap-ctx-chips">${chips}</div>
    <button type="button" class="ap-follow-toggle ${agentFollowCanvas ? "active" : ""}" id="agent-follow-canvas-btn" title="${escapeHtml(t("agent.followCanvasTip"))}">
      ${Icons.target}<span>${escapeHtml(t("agent.followCanvas"))}</span>
    </button>`;
}

function onAgentContextBarClick(ev: MouseEvent) {
  const target = ev.target as HTMLElement;
  const removeBtn = target.closest<HTMLElement>("[data-ctx-remove]");
  if (removeBtn) {
    ev.stopPropagation();
    const key = removeBtn.dataset.ctxRemove ?? "";
    const pinnedIdx = agentPinnedContext.findIndex((p) => p.key === key);
    if (pinnedIdx >= 0) {
      agentPinnedContext.splice(pinnedIdx, 1);
    } else {
      agentDismissedContext.add(key);
    }
    renderAgentContextBar(true);
    return;
  }
  if (target.closest("#agent-ctx-add-btn")) {
    const input = getAgentComposerInput();
    if (input) {
      const needsSpace = input.value.length > 0 && !/\s$/.test(input.value);
      input.value = `${input.value}${needsSpace ? " " : ""}@`;
      input.focus();
      onAgentComposerInput();
    }
    return;
  }
  if (target.closest("#agent-follow-canvas-btn")) {
    agentFollowCanvas = !agentFollowCanvas;
    agentLockedNodeId = agentFollowCanvas ? null : focusedNodeId;
    renderAgentContextBar(true);
    return;
  }
  const chip = target.closest<HTMLElement>("[data-ctx-key]");
  if (chip) {
    const item = computeAgentContextItems().find((c) => c.key === chip.dataset.ctxKey);
    if (!item) return;
    if (item.kind === "node") focusNodeFromAgent(item.value);
    else if (item.kind === "doc") {
      void callIpc("open_markdown_file", { rel_path: item.value });
      setRightPanelView("doc");
    } else if (item.kind === "entity") {
      void executeAgentActionChip("highlight_entity", item.value, "");
    }
  }
}

// ── Composer: Intent Detection, Slash Commands & @ Mentions ──

function getAgentComposerInput(): HTMLTextAreaElement | null {
  return document.getElementById("agent-composer-input") as HTMLTextAreaElement | null;
}

function detectAgentIntent(text: string): AgentIntent | "slash" {
  const s = text.trim();
  if (!s) return "ask";
  if (s.startsWith("/")) return "slash";
  if (s.startsWith("- [")) return "weave";
  const question =
    /[?？]|为什么|如何|怎么|总结|分析|有哪些|什么|帮我|查看|巡检|诊断|解释|是否|能否|哪些|why|how|what|which|summar|audit|explain|should|could/i.test(
      s,
    );
  const event =
    /\b20\d{2}-\d{2}-\d{2}\b/.test(s) ||
    ((s.includes("@") || s.includes("#")) &&
      /决定|签署|发现|启动|确认|推翻|证伪|完成|切换|上线|撤回|暂停|decided|launched|signed|found|shipped|paused/i.test(
        s,
      ));
  return event && !question ? "weave" : "ask";
}

function findSlashCommand(token: string): AgentSlashCommand | undefined {
  const lower = token.toLowerCase();
  return AGENT_SLASH_COMMANDS.find((c) => c.aliases.some((a) => a.toLowerCase() === lower));
}

function slashToken(cmd: AgentSlashCommand): string {
  return currentLang === "zh" ? cmd.aliases[0] : cmd.aliases[1];
}

function renderAgentIntentHint() {
  const hint = document.getElementById("agent-intent-hint");
  const input = getAgentComposerInput();
  if (!hint || !input || !SNAP) return;
  const raw = input.value;
  const detected = detectAgentIntent(raw);
  if (detected === "slash") {
    const token = raw.trim().slice(1).split(/\s+/)[0] ?? "";
    const cmd = findSlashCommand(token);
    hint.className = "ap-intent-hint intent-slash";
    hint.innerHTML = `${Icons.slash}<span>${escapeHtml(cmd ? t(`agent.cmd.${cmd.id}.desc`) : t("agent.hintSlash"))}</span>`;
    hint.removeAttribute("data-toggleable");
    return;
  }
  const effective = agentIntentOverride ?? detected;
  hint.setAttribute("data-toggleable", raw.trim() ? "true" : "false");
  hint.title = raw.trim() ? t("agent.hintToggle") : "";
  if (effective === "weave") {
    hint.className = "ap-intent-hint intent-weave";
    hint.innerHTML = `${Icons.edit}<span>${escapeHtml(t("agent.hintWeave"))} ${escapeHtml(fileBaseName(SNAP.active_file_path))}</span>`;
  } else {
    hint.className = "ap-intent-hint intent-ask";
    hint.innerHTML = `${Icons.chat}<span>${escapeHtml(t("agent.hintAsk"))}</span>`;
  }
}

function autosizeAgentComposer(input: HTMLTextAreaElement) {
  input.style.height = "auto";
  input.style.height = `${Math.min(168, Math.max(22, input.scrollHeight))}px`;
}

function onAgentComposerInput() {
  const input = getAgentComposerInput();
  if (!input) return;
  autosizeAgentComposer(input);
  if (!input.value.trim()) {
    agentIntentOverride = null;
  }
  renderAgentIntentHint();

  const value = input.value;
  const caret = input.selectionStart ?? value.length;
  const beforeCaret = value.slice(0, caret);

  if (/^\/[^\s]*$/.test(beforeCaret)) {
    openAgentPopover("slash", beforeCaret.slice(1));
    return;
  }
  const mention = beforeCaret.match(/(^|\s)@([^\s@]*)$/);
  if (mention) {
    openAgentPopover("mention", mention[2]);
    return;
  }
  closeAgentPopover();
}

export function buildSlashPopoverItems(query: string): AgentPopoverItem[] {
  const q = query.toLowerCase();
  const builtins: AgentPopoverItem[] = AGENT_SLASH_COMMANDS.filter(
    (c) => !q || c.aliases.some((a) => a.toLowerCase().startsWith(q)),
  ).map((c) => ({
    key: `slash:${c.id}`,
    icon: c.icon,
    label: `/${slashToken(c)}`,
    desc: t(`agent.cmd.${c.id}.desc`),
    apply: () => {
      const input = getAgentComposerInput();
      if (!input) return;
      if (c.id === "weave") {
        input.value = `/${slashToken(c)} `;
        input.focus();
        onAgentComposerInput();
        closeAgentPopover();
        return;
      }
      input.value = "";
      closeAgentPopover();
      onAgentComposerInput();
      void submitAgentPrompt(`/${slashToken(c)}`);
    },
  }));

  const pluginItems: AgentPopoverItem[] = [];
  if (pluginHost) {
    const seenSlashKeys = new Set<string>(
      builtins.map((b) => b.label.replace(/^\//, "").toLowerCase()),
    );
    for (const [cmdKey, entry] of pluginHost.slashCommands.entries()) {
      const cleanKey = cmdKey.replace(/^\//, "");
      seenSlashKeys.add(cleanKey.toLowerCase());
      if (!q || cleanKey.toLowerCase().startsWith(q)) {
        const desc =
          typeof entry.ext.description === "object"
            ? (currentLang === "zh" ? entry.ext.description.zh : entry.ext.description.en)
            : entry.ext.description;
        pluginItems.push({
          key: `slash:plugin:${cleanKey}`,
          icon: Icons.zap,
          label: `/${cleanKey}`,
          desc,
          apply: () => {
            const input = getAgentComposerInput();
            if (!input) return;
            input.value = `/${cleanKey} `;
            input.focus();
            onAgentComposerInput();
            closeAgentPopover();
          },
        });
      }
    }
    for (const [toolName, entry] of pluginHost.agentTools.entries()) {
      const cleanTool = toolName.replace(/^\//, "");
      if (seenSlashKeys.has(cleanTool.toLowerCase())) continue;
      const desc =
        typeof entry.ext.description === "object"
          ? (currentLang === "zh" ? entry.ext.description.zh : entry.ext.description.en)
          : entry.ext.description;
      const label = `/tool ${cleanTool}`;
      if (
        !q ||
        cleanTool.toLowerCase().includes(q) ||
        "tool".startsWith(q) ||
        desc.toLowerCase().includes(q)
      ) {
        pluginItems.push({
          key: `slash:tool:${cleanTool}`,
          icon: Icons.zap,
          label,
          desc,
          apply: () => {
            const input = getAgentComposerInput();
            if (!input) return;
            input.value = `${label} `;
            input.focus();
            onAgentComposerInput();
            closeAgentPopover();
          },
        });
      }
    }
    for (const [cmdId, entry] of pluginHost.commands.entries()) {
      const title =
        typeof entry.ext.title === "object"
          ? (currentLang === "zh" ? entry.ext.title.zh : entry.ext.title.en)
          : entry.ext.title;
      const label = `/cmd ${cmdId}`;
      if (
        !q ||
        cmdId.toLowerCase().includes(q) ||
        "cmd".startsWith(q) ||
        title.toLowerCase().includes(q)
      ) {
        pluginItems.push({
          key: `slash:command:${cmdId}`,
          icon: Icons.sparkles,
          label,
          desc: entry.ext.shortcut ? `${title} (${entry.ext.shortcut})` : title,
          apply: () => {
            const input = getAgentComposerInput();
            if (input) {
              input.value = "";
              onAgentComposerInput();
            }
            closeAgentPopover();
            void submitAgentPrompt(label);
          },
        });
      }
    }
  }

  return [...builtins, ...pluginItems];
}

function buildMentionPopoverItems(query: string): AgentPopoverItem[] {
  if (!SNAP) return [];
  const q = query.toLowerCase();
  const out: AgentPopoverItem[] = [];
  const pin = (item: AgentContextItem) => {
    agentDismissedContext.delete(item.key);
    if (!agentPinnedContext.some((p) => p.key === item.key)) {
      agentPinnedContext.push(item);
    }
    const input = getAgentComposerInput();
    if (input) {
      const caret = input.selectionStart ?? input.value.length;
      const before = input.value.slice(0, caret).replace(/(^|\s)@[^\s@]*$/, "$1");
      input.value = before + input.value.slice(caret);
      input.focus();
      input.setSelectionRange(before.length, before.length);
    }
    closeAgentPopover();
    renderAgentContextBar(true);
    renderAgentIntentHint();
  };

  for (const ent of SNAP.entity_names) {
    if (!q || ent.toLowerCase().includes(q)) {
      out.push({
        key: `m-ent:${ent}`,
        icon: renderEntityGazeAvatarHtml(ent, 16),
        label: `@${ent}`,
        desc: t("agent.mentionEntity"),
        apply: () =>
          pin({ key: `entity:${ent}`, kind: "entity", value: ent, label: `@${ent}`, removable: true, pinned: true }),
      });
    }
  }
  const seen = new Set<string>();
  for (const n of SNAP.scene.nodes) {
    const id = cleanNodeIdOf(n.node_id);
    if (seen.has(id) || n.branch_id !== "main") continue;
    seen.add(id);
    if (!q || id.toLowerCase().includes(q) || n.content.toLowerCase().includes(q)) {
      out.push({
        key: `m-node:${id}`,
        icon: Icons.hash,
        label: `#${id}`,
        desc: n.content,
        apply: () =>
          pin({ key: `node:${id}`, kind: "node", value: id, label: `#${id}`, removable: true, pinned: true }),
      });
    }
  }
  for (const vf of SNAP.vault_files) {
    if (!q || vf.rel_path.toLowerCase().includes(q) || vf.title.toLowerCase().includes(q)) {
      out.push({
        key: `m-doc:${vf.rel_path}`,
        icon: vf.kind === "principle" ? Icons.scale : Icons.fileText,
        label: fileBaseName(vf.rel_path),
        desc: vf.title,
        apply: () =>
          pin({
            key: `doc:${vf.rel_path}`,
            kind: "doc",
            value: vf.rel_path,
            label: fileBaseName(vf.rel_path),
            removable: true,
            pinned: true,
          }),
      });
    }
  }
  return out.slice(0, 8);
}

function openAgentPopover(mode: "slash" | "mention", query: string) {
  agentPopoverMode = mode;
  agentPopoverItems = mode === "slash" ? buildSlashPopoverItems(query) : buildMentionPopoverItems(query);
  agentPopoverIndex = 0;
  renderAgentPopover();
}

function closeAgentPopover() {
  agentPopoverMode = null;
  agentPopoverItems = [];
  renderAgentPopover();
}

function renderAgentPopover() {
  const pop = document.getElementById("agent-composer-popover");
  if (!pop) return;
  if (!agentPopoverMode) {
    pop.classList.remove("open");
    pop.innerHTML = "";
    return;
  }
  const header = agentPopoverMode === "slash" ? t("agent.popSlash") : t("agent.popMention");
  const rows = agentPopoverItems.length
    ? agentPopoverItems
        .map(
          (it, idx) => `<button type="button" class="ap-pop-item ${idx === agentPopoverIndex ? "active" : ""}" data-pop-idx="${idx}">
            <span class="ap-pop-icon">${it.icon}</span>
            <span class="ap-pop-label">${escapeHtml(it.label)}</span>
            <span class="ap-pop-desc">${escapeHtml(it.desc)}</span>
          </button>`,
        )
        .join("")
    : `<div class="ap-pop-empty">${escapeHtml(t("agent.mentionEmpty"))}</div>`;
  pop.innerHTML = `<div class="ap-pop-header">${escapeHtml(header)}</div>${rows}`;
  pop.classList.add("open");
}

function onAgentComposerKeydown(ev: KeyboardEvent) {
  if (agentPopoverMode) {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      const n = agentPopoverItems.length;
      if (n > 0) {
        agentPopoverIndex = (agentPopoverIndex + (ev.key === "ArrowDown" ? 1 : n - 1)) % n;
        renderAgentPopover();
      }
      return;
    }
    if ((ev.key === "Enter" || ev.key === "Tab") && agentPopoverItems.length > 0) {
      ev.preventDefault();
      agentPopoverItems[agentPopoverIndex]?.apply();
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closeAgentPopover();
      return;
    }
  }
  if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
    ev.preventDefault();
    const input = getAgentComposerInput();
    if (!input) return;
    const text = input.value;
    if (!text.trim()) return;
    input.value = "";
    autosizeAgentComposer(input);
    const override = agentIntentOverride;
    agentIntentOverride = null;
    renderAgentIntentHint();
    void submitAgentPrompt(text, override);
  }
}

async function submitAgentPrompt(rawText: string, override: AgentIntent | null = null) {
  const trimmed = rawText.trim();
  if (!trimmed || !SNAP) return;
  if (agentSubView !== "chat") setAgentSubView("chat");

  pushAgentMessage({ role: "user", htmlBody: `<p>${escapeHtml(trimmed)}</p>` });

  if (trimmed.startsWith("/")) {
    const [tokenWithSlash, ...rest] = trimmed.split(/\s+/);
    const token = tokenWithSlash.slice(1).toLowerCase();
    const remainder = rest.join(" ").trim();

    // Check plugin-registered slash commands and agent tools
    if (pluginHost) {
      const slashRes = await pluginHost.executeSlashCommand(token, remainder);
      if (slashRes.executed) {
        if (slashRes.error) {
          pushAgentMessage({
            role: "agent",
            htmlBody: `<p style="color:#F43F5E;">Plugin command error: ${escapeHtml(slashRes.error)}</p>`,
          });
        } else {
          pushAgentMessage({
            role: "agent",
            htmlBody: `<div class="plugin-agent-response">${formatPluginAgentMarkdownToHtml(slashRes.output)}</div>`,
          });
        }
        return;
      }

      if (token === "tool" && rest.length > 0) {
        const [toolName, ...toolRest] = rest;
        const toolArg = toolRest.join(" ").trim();
        const toolResult = await pluginHost.executeAgentTool(toolName, {
          node_id: toolArg,
          query: toolArg,
        });
        if (toolResult.executed) {
          pushAgentMessage({
            role: "agent",
            htmlBody: toolResult.error
              ? `<p style="color:#F43F5E;">Plugin tool error: ${escapeHtml(toolResult.error)}</p>`
              : `<div class="plugin-agent-response">${formatPluginAgentMarkdownToHtml(toolResult.output)}</div>`,
          });
          return;
        }
      } else if (pluginHost.agentTools.has(token)) {
        const toolResult = await pluginHost.executeAgentTool(token, {
          node_id: remainder,
          query: remainder,
        });
        if (toolResult.executed) {
          pushAgentMessage({
            role: "agent",
            htmlBody: toolResult.error
              ? `<p style="color:#F43F5E;">Plugin tool error: ${escapeHtml(toolResult.error)}</p>`
              : `<div class="plugin-agent-response">${formatPluginAgentMarkdownToHtml(toolResult.output)}</div>`,
          });
          return;
        }
      } else if (token === "cmd" && remainder) {
        const ok = pluginHost.executeCommand(remainder);
        if (ok) {
          pushAgentMessage({
            role: "agent",
            htmlBody: `<div class="plugin-agent-response">Executed command: <code>${escapeHtml(remainder)}</code></div>`,
          });
          return;
        }
      } else if (pluginHost.commands.has(tokenWithSlash.slice(1))) {
        const cmdId = tokenWithSlash.slice(1);
        const ok = pluginHost.executeCommand(cmdId);
        if (ok) {
          pushAgentMessage({
            role: "agent",
            htmlBody: `<div class="plugin-agent-response">Executed command: <code>${escapeHtml(cmdId)}</code></div>`,
          });
          return;
        }
      }
    }

    const cmd = findSlashCommand(token);
    if (!cmd) {
      pushAgentMessage({
        role: "agent",
        htmlBody: `<p>${escapeHtml(t("agent.unknownCommand"))}</p>`,
        followUps: AGENT_SLASH_COMMANDS.slice(0, 3).map((c) => ({
          kind: "run_skill",
          label: `/${slashToken(c)}`,
          value: c.skill,
        })),
      });
      return;
    }
    if (cmd.skill === "weave") {
      if (!remainder) {
        pushAgentMessage({ role: "agent", htmlBody: `<p>${escapeHtml(t("agent.weaveNeedsText"))}</p>` });
        return;
      }
      await executeSemanticWeaveToMarkdown(remainder);
      return;
    }
    await runAgentQuickSkill(cmd.skill);
    return;
  }

  const intent = override ?? (detectAgentIntent(trimmed) as AgentIntent);
  if (intent === "weave") {
    await executeSemanticWeaveToMarkdown(trimmed);
    return;
  }
  await answerAgentQuestion(trimmed);
}

// ── Message Rendering (Trace · Linked Body · Result Card · Follow-Ups) ──

function linkifyAgentRefs(html: string): string {
  return html
    .replace(/<code>#([a-zA-Z0-9_-]+)<\/code>/g, (_m, id: string) => {
      const node = findSnapNode(id);
      const st = node ? ` st-${node.status}` : "";
      return `<button type="button" class="ap-ref ref-node${st}" data-ref-node="${escapeHtml(id)}">#${escapeHtml(id)}</button>`;
    })
    .replace(
      /<code>@(\d{4}-\d{2}-\d{2})<\/code>/g,
      (_m, d: string) =>
        `<button type="button" class="ap-ref ref-date" data-ref-date="${d}">${Icons.clock}${d}</button>`,
    )
    .replace(
      /<code>(what-if\/[a-zA-Z0-9_-]+)<\/code>/g,
      (_m, b: string) =>
        `<button type="button" class="ap-ref ref-branch" data-ref-branch="${escapeHtml(b)}">${Icons.gitBranch}${escapeHtml(b)}</button>`,
    )
    .replace(
      /<code>((?:cases|principles|sources)\/[^<]+?\.md)<\/code>/g,
      (_m, p: string) => {
        const icon = p.startsWith("sources/") ? Icons.sourceNote : Icons.fileText;
        return `<button type="button" class="ap-ref ref-doc" data-ref-doc="${escapeHtml(p)}">${icon}${escapeHtml(fileBaseName(p))}</button>`;
      },
    )
    .replace(
      /<strong>@([^<]+)<\/strong>/g,
      (_m, e: string) =>
        `<button type="button" class="ap-ref ref-entity" data-ref-entity="${escapeHtml(e)}">@${escapeHtml(e)}</button>`,
    );
}

function chipIcon(c: AgentActionChip): string {
  switch (c.kind) {
    case "focus_node":
      return c.accent === "rose" ? Icons.search : Icons.target;
    case "scrub_time":
      return Icons.rewind;
    case "switch_branch":
      return c.value === "main" ? Icons.undo : Icons.gitBranch;
    case "highlight_entity":
      return Icons.user;
    case "open_doc":
      return Icons.fileText;
    case "exec_weave":
      return Icons.edit;
    case "save_to_source":
      return Icons.sourceNote;
    case "run_skill": {
      const cmd = AGENT_SLASH_COMMANDS.find((s) => s.skill === c.value);
      return cmd?.icon ?? Icons.sparkles;
    }
    case "open_activity":
      return Icons.plug;
    default:
      return Icons.sparkles;
  }
}

function renderChipButtons(chips: AgentActionChip[] | undefined, cls = "ap-followup"): string {
  if (!chips || chips.length === 0) return "";
  return chips
    .slice(0, 3)
    .map(
      (c) =>
        `<button type="button" class="${cls}${c.accent ? ` accent-${c.accent}` : ""}" data-chip-kind="${escapeHtml(c.kind)}" data-chip-val="${escapeHtml(c.value)}" data-chip-extra="${escapeHtml(c.extra ?? "")}">${chipIcon(c)}<span>${escapeHtml(c.label)}</span></button>`,
    )
    .join("");
}

function renderAgentResultCard(msg: AgentChatMessage): string {
  const card = msg.card;
  if (!card) return "";
  const mid = escapeHtml(msg.id);
  const head = (icon: string, right = "") => `<div class="ap-card-head">
      <span class="ap-card-title">${icon}<span>${escapeHtml(card.title)}</span></span>
      ${card.meta ? `<span class="ap-card-meta">${escapeHtml(card.meta)}</span>` : ""}
      ${right}
    </div>`;

  if (card.kind === "write" || card.kind === "principle_written") {
    const undoBtn = card.undone
      ? `<span class="ap-card-status">${Icons.check}<span>${escapeHtml(t("agent.undone"))}</span></span>`
      : card.mutationId
        ? `<button type="button" class="ap-card-btn ghost" data-card-action="undo" data-msg-id="${mid}">${Icons.undo}<span>${escapeHtml(t("agent.undo"))}</span></button>`
        : "";
    return `<div class="ap-card tone-${card.tone}${card.undone ? " is-undone" : ""}">
      ${head(card.kind === "write" ? Icons.edit : Icons.scale, undoBtn)}
      ${card.body ? `<div class="ap-card-body">${escapeHtml(card.body)}</div>` : ""}
      ${card.code ? `<pre class="ap-diff">${escapeHtml(card.code)}</pre>` : ""}
    </div>`;
  }

  if (card.kind === "branch" && card.branch) {
    const b = card.branch;
    const actions = card.done
      ? `<button type="button" class="ap-card-btn" data-chip-kind="switch_branch" data-chip-val="${escapeHtml(b.slug)}" data-chip-extra="">${Icons.gitBranch}<span>${escapeHtml(t("agent.viewOnCanvas"))}</span></button>
         <button type="button" class="ap-card-btn ghost" data-chip-kind="switch_branch" data-chip-val="main" data-chip-extra="">${Icons.undo}<span>${escapeHtml(t("agent.backToMain"))}</span></button>`
      : `<button type="button" class="ap-card-btn primary" data-card-action="create-branch" data-msg-id="${mid}">${Icons.gitBranch}<span>${escapeHtml(t("agent.createBranch"))}</span></button>`;
    return `<div class="ap-card tone-${card.tone}">
      ${head(Icons.gitBranch)}
      <div class="ap-card-body">${escapeHtml(b.hypothesis)}</div>
      ${card.code ? `<pre class="ap-diff">${escapeHtml(card.code)}</pre>` : ""}
      <div class="ap-card-foot">
        <span class="ap-card-note">${escapeHtml(t("agent.mainUntouched"))}</span>
        <span class="ap-card-actions">${actions}</span>
      </div>
    </div>`;
  }

  if (card.kind === "principle_draft" && card.draft) {
    const d = card.draft;
    const sources = d.candidates
      .map((c) => {
        const on = d.sources.includes(c.id);
        return `<button type="button" class="ap-source-chip st-${escapeHtml(c.status)} ${on ? "on" : ""}" data-card-action="toggle-source" data-msg-id="${mid}" data-source-id="${escapeHtml(c.id)}" title="${escapeHtml(c.label)}">${on ? Icons.check : Icons.hash}<span>${escapeHtml(c.id)}</span></button>`;
      })
      .join("");
    return `<div class="ap-card tone-${card.tone}">
      ${head(Icons.scale)}
      <label class="ap-field">
        <span>${escapeHtml(t("agent.draftTitle"))}</span>
        <input type="text" data-draft-field="title" data-msg-id="${mid}" value="${escapeHtml(d.title)}" />
      </label>
      <label class="ap-field">
        <span>${escapeHtml(t("agent.draftContent"))}</span>
        <textarea data-draft-field="content" data-msg-id="${mid}" rows="4">${escapeHtml(d.content)}</textarea>
      </label>
      <div class="ap-field">
        <span>${escapeHtml(t("agent.draftSources"))}</span>
        <div class="ap-source-list">${sources}</div>
      </div>
      <div class="ap-card-foot">
        <span class="ap-card-note">principles/core-principles.md</span>
        <span class="ap-card-actions"><button type="button" class="ap-card-btn primary" data-card-action="write-principle" data-msg-id="${mid}">${Icons.scale}<span>${escapeHtml(t("agent.draftWrite"))}</span></button></span>
      </div>
    </div>`;
  }
  return "";
}

function renderAgentEmptyState(): string {
  if (!SNAP) return "";
  const ov = SNAP.overview;
  const mainNodes = SNAP.scene.nodes.filter((n) => n.branch_id === "main");
  const stale = mainNodes.filter((n) => n.status === "stale");
  const pivot = stale[0] ?? mainNodes.find((n) => n.node_type === "decision");
  const proj = SNAP.projects.find((p) => p.project_id === SNAP?.active_project_id) ?? SNAP.projects[0];

  const suggestions: Array<{ icon: string; label: string; run: string }> = [];
  if (stale.length > 0) {
    suggestions.push({ icon: Icons.search, label: tf("agent.suggestStale", { n: stale.length }), run: "skill:inspect_stale" });
  }
  suggestions.push({ icon: Icons.activity, label: t("agent.suggestSummary"), run: "skill:audit_project" });
  if (pivot) {
    suggestions.push({
      icon: Icons.gitBranch,
      label: tf("agent.suggestWhatIf", { id: `#${cleanNodeIdOf(pivot.node_id)}` }),
      run: "skill:propose_what_if",
    });
  }
  if (ov.falsified_nodes > 0) {
    suggestions.push({ icon: Icons.scale, label: t("agent.suggestDistill"), run: "skill:distill_principle" });
  } else if (SNAP.entity_names[0]) {
    suggestions.push({
      icon: Icons.users,
      label: tf("agent.suggestEntity", { e: SNAP.entity_names[0] }),
      run: "skill:trace_entities",
    });
  }

  return `<div class="ap-empty">
    <div class="ap-empty-title">${escapeHtml(t("agent.emptyTitle"))}</div>
    <div class="ap-empty-sub">${escapeHtml(proj?.name ?? "")}</div>
    <div class="ap-empty-stats">
      <span><b>${SNAP.vault_files.length}</b>${escapeHtml(t("ov.docs"))}</span>
      <span class="st-active"><b>${ov.active_nodes}</b>${escapeHtml(t("ov.active"))}</span>
      <span class="st-stale"><b>${ov.stale_nodes}</b>${escapeHtml(t("ov.stale"))}</span>
      <span class="st-falsified"><b>${ov.falsified_nodes}</b>${escapeHtml(t("ov.falsified"))}</span>
    </div>
    <div class="ap-suggest-list">
      ${suggestions
        .slice(0, 4)
        .map(
          (s) =>
            `<button type="button" class="ap-suggest" data-suggest="${escapeHtml(s.run)}">${s.icon}<span>${escapeHtml(s.label)}</span></button>`,
        )
        .join("")}
    </div>
    <div class="ap-empty-tip">${escapeHtml(t("agent.emptyTip"))}</div>
  </div>`;
}

function renderAgentChatFeed(force = false) {
  const feedEl = document.getElementById("agent-chat-feed");
  if (!feedEl || !SNAP) return;
  syncAgentProjectScope();
  const emptySig =
    agentChatHistory.length === 0
      ? `${SNAP.active_project_id}:${SNAP.overview.stale_nodes}:${SNAP.overview.falsified_nodes}:${SNAP.overview.active_nodes}`
      : "";
  const sig = `${currentLang}|${agentFeedVersion}|${agentChatHistory.length}|${emptySig}`;
  if (!force && sig === agentFeedSignature) return;
  agentFeedSignature = sig;

  if (agentChatHistory.length === 0) {
    feedEl.innerHTML = renderAgentEmptyState();
    return;
  }

  feedEl.innerHTML = agentChatHistory
    .map((msg) => {
      if (msg.role === "user") {
        return `<pi-user-message class="ap-msg ap-user" data-pi-component="user-message"><div class="ap-bubble">${msg.htmlBody}</div></pi-user-message>`;
      }
      const thinkingHtml = renderPiThinkingBlockHtml(msg.thinkingText, currentLang, escapeHtml);
      const traceHtml = renderPiToolTraceBlockHtml(
        {
          traces: msg.trace,
          traceSummary: msg.traceSummary,
          traceMs: msg.traceMs,
          providerUsed: msg.providerUsed,
          modelUsed: msg.modelUsed,
        },
        escapeHtml,
      );
      const followHtml = renderChipButtons(msg.followUps);
      return `<pi-assistant-message class="ap-msg ap-agent" data-pi-component="assistant-message" data-msg-id="${escapeHtml(msg.id)}" data-pi-provider="${escapeHtml(msg.providerUsed ?? "embedded-pi")}" data-pi-model="${escapeHtml(msg.modelUsed ?? "pi-bitemporal-local")}">
        ${thinkingHtml}
        ${traceHtml}
        <div class="ap-body">${linkifyAgentRefs(msg.htmlBody)}</div>
        ${renderAgentResultCard(msg)}
        ${followHtml ? `<div class="ap-followups">${followHtml}</div>` : ""}
      </pi-assistant-message>`;
    })
    .join("");

  feedEl.scrollTop = feedEl.scrollHeight;
}

async function onAgentFeedClick(ev: MouseEvent) {
  const target = ev.target as HTMLElement;

  const suggest = target.closest<HTMLElement>("[data-suggest]");
  if (suggest) {
    const run = suggest.dataset.suggest ?? "";
    if (run.startsWith("skill:")) {
      const skill = run.slice(6);
      const cmd = AGENT_SLASH_COMMANDS.find((c) => c.skill === skill);
      pushAgentMessage({ role: "user", htmlBody: `<p>${escapeHtml(suggest.textContent?.trim() ?? (cmd ? `/${slashToken(cmd)}` : skill))}</p>` });
      await runAgentQuickSkill(skill);
    }
    return;
  }

  const ref = target.closest<HTMLElement>(".ap-ref");
  if (ref) {
    if (ref.dataset.refNode) focusNodeFromAgent(ref.dataset.refNode);
    else if (ref.dataset.refDate) await executeAgentActionChip("scrub_time", ref.dataset.refDate, "");
    else if (ref.dataset.refBranch) await executeAgentActionChip("switch_branch", ref.dataset.refBranch, "");
    else if (ref.dataset.refDoc) await executeAgentActionChip("open_doc", ref.dataset.refDoc, "");
    else if (ref.dataset.refEntity) await executeAgentActionChip("highlight_entity", ref.dataset.refEntity, "");
    return;
  }

  const chip = target.closest<HTMLElement>("[data-chip-kind]");
  if (chip) {
    await executeAgentActionChip(
      chip.dataset.chipKind as AgentActionChip["kind"],
      chip.dataset.chipVal ?? "",
      chip.dataset.chipExtra ?? "",
    );
    return;
  }

  const action = target.closest<HTMLElement>("[data-card-action]");
  if (!action) return;
  const msg = findAgentMessage(action.dataset.msgId);
  if (!msg || !msg.card) return;
  const card = msg.card;

  if (action.dataset.cardAction === "undo" && card.mutationId && !card.undone) {
    await callIpc("undo_last_mutation", { mutation_id: card.mutationId });
    card.undone = true;
    bumpAgentFeed();
    renderAgentChatFeed(true);
    showToast(t("agent.undone"), "UNDO");
    return;
  }
  if (action.dataset.cardAction === "toggle-source" && card.draft) {
    const sid = action.dataset.sourceId ?? "";
    const idx = card.draft.sources.indexOf(sid);
    if (idx >= 0) card.draft.sources.splice(idx, 1);
    else card.draft.sources.push(sid);
    bumpAgentFeed();
    renderAgentChatFeed(true);
    return;
  }
  if (action.dataset.cardAction === "write-principle" && card.draft) {
    const d = card.draft;
    if (!d.content.trim()) {
      showToast(t("agent.draftEmpty"), "PRINCIPLE");
      return;
    }
    card.done = true;
    await executeDistillPrincipleWrite(d.title, d.content, d.sources);
    return;
  }
  if (action.dataset.cardAction === "create-branch" && card.branch && !card.done) {
    await executeWhatIfBranch(msg);
  }
}

function onAgentFeedInput(ev: Event) {
  const el = ev.target as HTMLInputElement | HTMLTextAreaElement;
  const field = el.dataset?.draftField;
  if (!field) return;
  const msg = findAgentMessage(el.dataset.msgId);
  if (!msg?.card?.draft) return;
  if (field === "title") msg.card.draft.title = el.value;
  if (field === "content") msg.card.draft.content = el.value;
}

function onAgentFeedHover(ev: MouseEvent, entering: boolean) {
  const ref = (ev.target as HTMLElement).closest<HTMLElement>(".ap-ref.ref-node");
  if (!ref) return;
  hoveredNodeId = entering ? cleanNodeIdOf(ref.dataset.refNode ?? "") : null;
}

// ── Actions ──

async function executeAgentActionChip(kind: AgentActionChip["kind"], val: string, _extra: string) {
  if (kind === "focus_node") {
    focusNodeFromAgent(val);
    return;
  }
  if (kind === "scrub_time") {
    ensureCanvasStageForAgentAction();
    const targetDate = val === "LIVE" ? null : val;
    const idx = timelinePoints.findIndex((p) => p.date === targetDate);
    if (idx >= 0) {
      applyScrubberIndex(idx, true);
    } else {
      await callIpc("set_scrubber_timestamp", { timestamp: targetDate });
      triggerSmoothTemporalSliceTransition(undefined);
      showToast(targetDate ? `${t("timeline.slicePrefix")}${targetDate}` : t("timeline.liveHead"), "TIMELINE");
    }
    renderAgentContextBar();
    return;
  }
  if (kind === "switch_branch") {
    ensureCanvasStageForAgentAction();
    showAllWhatIfBranches = false;
    await callIpc("set_active_branch", { branch_id: val, compare_with_main: true });
    setActiveBottomDockTab("what-if");
    renderWhatIfBottomDock(true);
    focusWhatIfScenarioOnCanvas(
      val === "main" ? { kind: "main" } : { kind: "branch", branchId: val },
    );
    const branchSelect = document.getElementById("branch-select") as HTMLSelectElement | null;
    if (branchSelect) branchSelect.value = val;
    showToast(val, "BRANCH");
    return;
  }
  if (kind === "highlight_entity") {
    ensureCanvasStageForAgentAction();
    const cleanEntity = val.replace(/^@/, "");
    await callIpc("highlight_entity_thread", { entity_name: cleanEntity });
    focusEntityThreadOnCanvas(cleanEntity);
    showToast(`@${cleanEntity}`, "ENTITY");
    return;
  }
  if (kind === "open_doc") {
    await callIpc("open_markdown_file", { rel_path: val });
    expandRightDrawer({ view: "doc" });
    const vf = SNAP?.vault_files.find((f) => f.rel_path === val);
    if (vf && vf.kind !== "source") centerCameraOnTerritory(vf.id);
    return;
  }
  if (kind === "exec_weave") {
    await executeSemanticWeaveToMarkdown(val);
    return;
  }
  if (kind === "save_to_source") {
    if (!SNAP) return;
    const dateStr = new Date().toISOString().slice(0, 10);
    const slug = `${dateStr}-agent-note-${Date.now().toString(36).slice(-4)}`;
    const title =
      currentLang === "zh"
        ? `助理对话随写落档 · ${val.slice(0, 18)}`
        : `Agent Discussion Note · ${val.slice(0, 22)}`;
    const linkedCase =
      SNAP.vault_files.find((f) => f.rel_path === SNAP?.active_file_path && f.kind === "case") ??
      SNAP.vault_files.find((f) => f.kind === "case");
    const lastAgentMsg = [...agentChatHistory].reverse().find((m) => m.role === "agent");
    const plainReply = lastAgentMsg
      ? lastAgentMsg.htmlBody.replace(/<[^>]+>/g, "").trim()
      : val;
    const body = `## 讨论摘录 (${dateStr})\n\n- **议题**：${val}\n- **要点记录**：${plainReply.slice(0, 320)}\n`;
    await callIpc("create_source_file", {
      source_id: slug,
      title,
      content: body,
      linked_case_id: linkedCase?.id ?? "w-supply-crisis",
    });
    const relPath = `sources/${slug}.md`;
    pushAgentMessage({
      role: "agent",
      htmlBody:
        currentLang === "zh"
          ? `<p>已将本次探讨保存至来源随写 <code>${escapeHtml(relPath)}</code>。您可随时在其中自由补充，并将核心结论提炼为节点。</p>`
          : `<p>Archived this discussion as a free-form source note at <code>${escapeHtml(relPath)}</code>.</p>`,
      followUps: [
        {
          kind: "open_doc",
          label: currentLang === "zh" ? `打开 ${slug}.md` : `Open ${slug}.md`,
          value: relPath,
          accent: "indigo",
        },
      ],
    });
    showToast(`${t("source.savedToast")} ${relPath}`, "SOURCE");
    return;
  }
  if (kind === "run_skill") {
    await runAgentQuickSkill(val);
    return;
  }
  if (kind === "open_activity") {
    setAgentSubView("activity");
  }
}

function getPrincipleCandidates(): AgentPrincipleDraft["candidates"] {
  if (!SNAP) return [];
  return SNAP.scene.nodes
    .filter(
      (n) =>
        n.branch_id === "main" &&
        (n.status === "falsified" || n.status === "stale" || n.node_type === "decision"),
    )
    .slice(0, 8)
    .map((n) => ({ id: `#${cleanNodeIdOf(n.node_id)}`, label: n.content, status: n.status }));
}

function buildAgentMessageFromPiResult(
  piResult: Awaited<ReturnType<typeof piAgentRuntime.runPrompt>>,
  followUps: AgentActionChip[] = [],
): Omit<AgentChatMessage, "id" | "timestamp"> {
  const traces: AgentToolTrace[] = piResult.traces.map((tr) => ({
    tool: tr.tool,
    detail: tr.detail,
    result: tr.result,
  }));
  const recallDet = piResult.toolDetails.find((d) => d.details?.kind === "recall")?.details;
  const writeDet = piResult.toolDetails.find((d) => d.details?.kind === "write_diff")?.details;
  const whatIfDet = piResult.toolDetails.find((d) => d.details?.kind === "what_if_proposal")?.details;
  const distillDet = piResult.toolDetails.find((d) => d.details?.kind === "principle_draft")?.details;

  const traceSummary = writeDet
    ? tf("agent.traceWrite", { id: `#${writeDet.nodeId}` })
    : tf("agent.traceSummary", {
        n: recallDet?.recalledCount ?? SNAP?.scene.nodes.length ?? 0,
        p: recallDet?.principlesRecalled ?? 1,
      });

  let card: AgentResultCard | undefined;
  if (writeDet) {
    const newNode = findSnapNode(writeDet.nodeId);
    card = {
      kind: "write",
      tone: "gold",
      title: `${t("agent.cardWritten")} ${fileBaseName(writeDet.filePath)}`,
      meta: newNode ? `L${newNode.line_number}` : `#${writeDet.nodeId}`,
      mutationId: writeDet.mutationId,
      code: writeDet.diffCode,
    };
  } else if (whatIfDet) {
    const slug = `what-if/${whatIfDet.branchSlug}`;
    card = {
      kind: "branch",
      tone: "indigo",
      title: t("agent.cardBranch"),
      meta: slug,
      code: `- [note] #wi-hyp (${slug}) ${whatIfDet.whatIfHypothesis}\n  <- causes: ${whatIfDet.pivotNodeId}\n- [decision] #wi-dec (${slug}) ${whatIfDet.whatIfDecision}`,
      branch: {
        slug,
        pivot: whatIfDet.pivotNodeId,
        hypothesis: whatIfDet.whatIfHypothesis,
        decision: whatIfDet.whatIfDecision,
      },
    };
  } else if (distillDet) {
    const candidates = getPrincipleCandidates();
    const sources = (distillDet.sourceNodes as string[]).map((s) => (s.startsWith("#") ? s : `#${s}`));
    card = {
      kind: "principle_draft",
      tone: "emerald",
      title: t("agent.cardDraft"),
      draft: {
        title: distillDet.principleTitle,
        content: distillDet.principleContent,
        sources,
        candidates,
      },
    };
  }

  return {
    role: "agent",
    thinkingText: piResult.thinkingText,
    providerUsed: piResult.providerUsed,
    modelUsed: piResult.modelUsed,
    trace: traces,
    traceSummary,
    traceMs: Math.max(1, piResult.totalDurationMs),
    htmlBody: piResult.assistantMarkdown,
    card,
    followUps,
  };
}

export async function runAgentQuickSkill(skillId: string) {
  if (!SNAP) return;
  syncAgentProjectScope();
  if (agentSubView !== "chat") setAgentSubView("chat");

  if (skillId === "extract_source") {
    const sourceFile =
      SNAP.vault_files.find((f) => f.rel_path === SNAP?.active_file_path && f.kind === "source") ??
      SNAP.vault_files.find((f) => f.kind === "source");
    const targetCase =
      SNAP.vault_files.find((f) => f.rel_path === SNAP?.active_file_path && f.kind === "case") ??
      SNAP.vault_files.find((f) => f.kind === "case");
    if (!sourceFile) {
      pushAgentMessage({
        role: "agent",
        htmlBody:
          currentLang === "zh"
            ? `<p>当前项目尚无来源随写文档（<code>sources/*.md</code>）。可先点击左侧 <b>+ 随写</b> 创建自由随写。</p>`
            : `<p>No source manuscript found in <code>sources/*.md</code> yet.</p>`,
      });
      return;
    }
    const snap = await callIpc("extract_from_source_to_case", {
      source_path: sourceFile.rel_path,
      case_id: targetCase?.id ?? "w-supply-crisis",
    });
    const latestMut = snap.overview.recent_mutations[0];
    const nodeMatch = latestMut?.summary.match(/#([a-z0-9_-]+)/i);
    const extractedId = nodeMatch ? nodeMatch[1] : "n-src";
    pushAgentMessage({
      role: "agent",
      htmlBody:
        currentLang === "zh"
          ? `<p>已从来源随写 <code>${escapeHtml(sourceFile.rel_path)}</code> 提炼结构化节点 <code>#${escapeHtml(extractedId)}</code> 并写入文档 <code>cases/${escapeHtml(targetCase?.id ?? "w-supply-crisis")}.md</code>，自动挂载 <code>@source</code> 溯源引用。</p>`
          : `<p>Distilled node <code>#${escapeHtml(extractedId)}</code> from <code>${escapeHtml(sourceFile.rel_path)}</code> into <code>cases/${escapeHtml(targetCase?.id ?? "w-supply-crisis")}.md</code> with <code>@source</code> provenance.</p>`,
      card: {
        kind: "write",
        tone: "indigo",
        title: `${t("agent.cardWritten")} cases/${targetCase?.id ?? "w-supply-crisis"}.md`,
        meta: `#${extractedId}`,
        mutationId: latestMut?.mutation_id,
        code: `+ - [note] #${extractedId} ...\n+   - @source: ${sourceFile.rel_path} "${sourceFile.title}"`,
      },
      followUps: [
        {
          kind: "focus_node",
          label: currentLang === "zh" ? `在画布定位 #${extractedId}` : `Locate #${extractedId}`,
          value: extractedId,
          accent: "indigo",
        },
        {
          kind: "open_doc",
          label: currentLang === "zh" ? "查看原随写" : "Open source note",
          value: sourceFile.rel_path,
        },
      ],
    });
    return;
  }

  const mainNodes = SNAP.scene.nodes.filter((n) => n.branch_id === "main");
  const falsifiedNodes = mainNodes.filter((n) => n.status === "falsified");
  const staleNodes = mainNodes.filter((n) => n.status === "stale");
  const zh = currentLang === "zh";

  const skillPromptMap: Record<string, string> = {
    audit_project: "/总结",
    inspect_stale: "/诊断",
    trace_entities: "/实体",
    propose_what_if: "/推演",
    distill_principle: "/沉淀",
  };
  const prompt = skillPromptMap[skillId] ?? `/${skillId}`;
  const piResult = await piAgentRuntime.runPrompt(prompt, {
    lang: currentLang,
    intentOverride: "ask",
  });

  const followUps: AgentActionChip[] = [];
  if (skillId === "audit_project") {
    if (staleNodes.length > 0) {
      followUps.push({
        kind: "run_skill",
        label: zh ? "诊断待复核原因" : "Diagnose stale nodes",
        value: "inspect_stale",
        accent: "gold",
      });
    }
    followUps.push({
      kind: "run_skill",
      label: zh ? "推演 What-If" : "Simulate What-If",
      value: "propose_what_if",
    });
    if (falsifiedNodes.length > 0) {
      followUps.push({
        kind: "run_skill",
        label: zh ? "沉淀原则" : "Distill principle",
        value: "distill_principle",
        accent: "emerald",
      });
    }
  } else if (skillId === "inspect_stale") {
    if (falsifiedNodes[0]?.event_time) {
      followUps.push({
        kind: "scrub_time",
        label: zh ? `回溯到证伪前 ${falsifiedNodes[0].event_time}` : `Rewind to ${falsifiedNodes[0].event_time}`,
        value: falsifiedNodes[0].event_time,
        accent: "indigo",
      });
    }
    followUps.push({
      kind: "run_skill",
      label: zh ? "推演 What-If" : "Simulate What-If",
      value: "propose_what_if",
    });
    followUps.push({
      kind: "run_skill",
      label: zh ? "沉淀原则" : "Distill principle",
      value: "distill_principle",
      accent: "emerald",
    });
  } else if (skillId === "trace_entities") {
    for (const ent of SNAP.entity_names.slice(0, 3)) {
      followUps.push({
        kind: "highlight_entity",
        label: zh ? `追踪 @${ent}` : `Trace @${ent}`,
        value: ent,
        accent: "indigo",
      });
    }
  }

  pushAgentMessage(buildAgentMessageFromPiResult(piResult, followUps));
}

async function answerAgentQuestion(question: string) {
  if (!SNAP) return;
  const lower = question.toLowerCase();

  if (/stale|待复核|证伪|falsif|污染|为什么.*(失效|复核)/.test(lower)) {
    await runAgentQuickSkill("inspect_stale");
    return;
  }
  if (/what-if|what if|平行|如果|假设|反事实|分叉/.test(lower)) {
    await runAgentQuickSkill("propose_what_if");
    return;
  }
  if (/原则|沉淀|教训|principle|lesson/.test(lower)) {
    await runAgentQuickSkill("distill_principle");
    return;
  }
  if (/提炼|来源|随写|extract|source/.test(lower)) {
    await runAgentQuickSkill("extract_source");
    return;
  }
  if (/实体|entity|人物|轨迹|角色/.test(lower)) {
    await runAgentQuickSkill("trace_entities");
    return;
  }
  if (/总结|概览|主线|summar|overview/.test(lower)) {
    await runAgentQuickSkill("audit_project");
    return;
  }

  const zh = currentLang === "zh";
  const piResult = await piAgentRuntime.runPrompt(question, {
    lang: currentLang,
    intentOverride: "ask",
  });

  pushAgentMessage(
    buildAgentMessageFromPiResult(piResult, [
      {
        kind: "exec_weave",
        label: zh ? `织入 ${fileBaseName(SNAP.active_file_path)}` : `Weave into ${fileBaseName(SNAP.active_file_path)}`,
        value: question,
        accent: "gold",
      },
      {
        kind: "save_to_source",
        label: t("agent.saveToSource"),
        value: question,
        accent: "indigo",
      },
      { kind: "run_skill", label: zh ? "诊断待复核" : "Diagnose stale", value: "inspect_stale" },
    ]),
  );
}

async function executeWhatIfBranch(msg: AgentChatMessage) {
  const b = msg.card?.branch;
  if (!b || !msg.card) return;
  const cleanSlug = b.slug.replace(/^what-if\//i, "");
  const branchId = `what-if/${cleanSlug}`;
  ensureCanvasStageForAgentAction();
  showAllWhatIfBranches = false;
  setSaveStatus(t("top.syncing"), "syncing");
  await callIpc("create_what_if_branch", {
    branch_slug: cleanSlug,
    pivot_node_id: b.pivot,
    title: cleanSlug,
    hypothesis: b.hypothesis,
    decision_content: b.decision,
  });
  setSaveStatus(t("top.synced"), "synced");
  const branchSelect = document.getElementById("branch-select") as HTMLSelectElement | null;
  if (branchSelect) branchSelect.value = branchId;
  if (SNAP) {
    piAgentRuntime.syncSessionBranch(SNAP.active_project_id, branchId);
  }
  setActiveBottomDockTab("what-if");
  applyBottomDockOpenState("click_inside");
  renderWhatIfBottomDock(true);
  focusWhatIfScenarioOnCanvas({
    kind: "branch",
    branchId,
    pivotNodeId: b.pivot,
  });
  msg.card.done = true;
  msg.card.meta = `${branchId} · ${t("agent.created")}`;
  bumpAgentFeed();
  renderAgentChatFeed(true);
  showToast(branchId, "WHAT-IF");
}

async function executeDistillPrincipleWrite(title: string, content: string, linkedNodes: string[]) {
  if (!content.trim()) return;
  setSaveStatus(t("top.syncing"), "syncing");
  const snap = await callIpc("distill_principle", {
    title: title.trim(),
    content: content.trim(),
    linked_nodes: linkedNodes,
  });
  setSaveStatus(t("top.synced"), "synced");

  const latestMut = snap.overview.recent_mutations[0];
  const prinMatch = latestMut?.summary.match(/#(prin-\d+)/);
  const newPrinId = prinMatch ? `#${prinMatch[1]}` : "#prin-new";
  lastKnownMutationId = latestMut?.mutation_id ?? lastKnownMutationId;

  pushAgentMessage({
    role: "agent",
    htmlBody:
      currentLang === "zh"
        ? `<p>原则已写入 <code>principles/core-principles.md</code>，新节点 <code>${escapeHtml(newPrinId)}</code>。</p>`
        : `<p>Saved to <code>principles/core-principles.md</code> as <code>${escapeHtml(newPrinId)}</code>.</p>`,
    card: {
      kind: "principle_written",
      tone: "emerald",
      title: `${t("agent.cardWritten")} core-principles.md`,
      meta: newPrinId,
      mutationId: latestMut?.mutation_id,
      code: `+ - [principle] ${newPrinId} 【${title.trim()}】${content.trim()}\n${linkedNodes.map((n) => `+   -> links: ${n}`).join("\n")}`,
    },
  });
  showToast(`${newPrinId} → principles/core-principles.md`, "PRINCIPLE");
}

async function executeSemanticWeaveToMarkdown(rawText: string) {
  if (!rawText.trim() || !SNAP) return;
  const piResult = await piAgentRuntime.runPrompt(rawText.trim(), {
    lang: currentLang,
    intentOverride: "weave",
  });
  const writeDet = piResult.toolDetails.find((d) => d.details?.kind === "write_diff")?.details;
  const newNodeId = writeDet?.nodeId ?? "d-new";
  const filePath = writeDet?.filePath ?? SNAP.active_file_path;

  pushAgentMessage(
    buildAgentMessageFromPiResult(piResult, [
      {
        kind: "focus_node",
        label: currentLang === "zh" ? `在画布定位 #${newNodeId}` : `Locate #${newNodeId}`,
        value: newNodeId,
        accent: "gold",
      },
      {
        kind: "open_doc",
        label: currentLang === "zh" ? "查看文档" : "Open doc",
        value: filePath,
      },
    ]),
  );
  showToast(`#${newNodeId} → ${fileBaseName(filePath)}`, "WEAVE");
}

// ── Activity (External MCP Writes) — never interrupts the chat ──

function renderAgentActivity(force = false) {
  const listEl = document.getElementById("agent-activity-list");
  const followBtn = document.getElementById("agent-activity-follow-btn");
  if (followBtn) {
    followBtn.classList.toggle("active", autoFollowExternalAgent);
    const label = followBtn.querySelector("span");
    if (label) label.textContent = t(autoFollowExternalAgent ? "agent.followOn" : "agent.followOff");
  }
  if (!listEl || !SNAP) return;
  const muts = SNAP.overview.recent_mutations ?? [];
  const sig = `${currentLang}|${muts.map((m) => m.mutation_id).join(",")}`;
  if (!force && sig === agentActivitySignature) return;
  agentActivitySignature = sig;

  if (muts.length === 0) {
    listEl.innerHTML = `<li class="ap-activity-empty">${escapeHtml(t("agent.activityEmpty"))}</li>`;
    return;
  }
  listEl.innerHTML = muts
    .slice(0, 12)
    .map((m) => {
      const isExt = m.source_channel.startsWith("mcp:");
      const nodeMatch = m.summary.match(/#([a-z0-9-]+)/i);
      const focusNode = nodeMatch ? nodeMatch[1] : "";
      const source = isExt ? m.source_channel.replace(/^mcp:/, "") : t("agent.sourceLocal");
      return `<li class="ap-activity-item ${isExt ? "is-external" : ""}">
        <div class="ap-activity-top">
          <span class="ap-activity-source">${isExt ? Icons.plug : Icons.edit}<span>${escapeHtml(source)}</span></span>
          <span class="ap-activity-file">${escapeHtml(fileBaseName(m.file_path))}</span>
          <span class="ap-activity-time">${escapeHtml(m.created_at.slice(11, 19) || "LIVE")}</span>
        </div>
        <div class="ap-activity-summary">${escapeHtml(m.summary)}</div>
        <div class="ap-activity-actions">
          ${focusNode ? `<button type="button" class="ap-mini-btn" data-act-focus="${escapeHtml(focusNode)}">${Icons.target}<span>${escapeHtml(t("agent.activityFocus"))}</span></button>` : ""}
          <button type="button" class="ap-mini-btn" data-act-discuss="${escapeHtml(m.mutation_id)}">${Icons.chat}<span>${escapeHtml(t("agent.activityDiscuss"))}</span></button>
          <button type="button" class="ap-mini-btn" data-act-undo="${escapeHtml(m.mutation_id)}">${Icons.undo}<span>${escapeHtml(t("agent.undo"))}</span></button>
        </div>
      </li>`;
    })
    .join("");
}

async function onAgentActivityClick(ev: MouseEvent) {
  const target = ev.target as HTMLElement;
  if (target.closest("#agent-activity-follow-btn")) {
    autoFollowExternalAgent = !autoFollowExternalAgent;
    syncFollowSettingSelect();
    renderAgentActivity(true);
    return;
  }
  const focusBtn = target.closest<HTMLElement>("[data-act-focus]");
  if (focusBtn) {
    focusNodeFromAgent(focusBtn.dataset.actFocus ?? "");
    return;
  }
  const discussBtn = target.closest<HTMLElement>("[data-act-discuss]");
  if (discussBtn && SNAP) {
    const m = SNAP.overview.recent_mutations.find((x) => x.mutation_id === discussBtn.dataset.actDiscuss);
    if (!m) return;
    setAgentSubView("chat");
    const nodeMatch = m.summary.match(/#([a-z0-9-]+)/i);
    if (nodeMatch) {
      agentPinnedContext.push({
        key: `node:${nodeMatch[1]}`,
        kind: "node",
        value: nodeMatch[1],
        label: `#${nodeMatch[1]}`,
        removable: true,
        pinned: true,
      });
      renderAgentContextBar(true);
    }
    await submitAgentPrompt(
      currentLang === "zh" ? `解释这次写入的影响：${m.summary}` : `Explain the impact of this write: ${m.summary}`,
      "ask",
    );
    return;
  }
  const undoBtn = target.closest<HTMLElement>("[data-act-undo]");
  if (undoBtn) {
    await callIpc("undo_last_mutation", { mutation_id: undoBtn.dataset.actUndo });
    showToast(t("agent.undone"), "UNDO");
  }
}

function syncFollowSettingSelect() {
  const sel = document.getElementById("settings-follow-select") as HTMLSelectElement | null;
  if (sel) sel.value = autoFollowExternalAgent ? "on" : "off";
}

function detectExternalAgentMutationAndFollow() {
  if (!SNAP) return;
  const latest = SNAP.overview.recent_mutations?.[0];
  if (!latest) return;
  if (lastKnownMutationId === null) {
    lastKnownMutationId = latest.mutation_id;
    return;
  }
  if (latest.mutation_id === lastKnownMutationId) return;
  lastKnownMutationId = latest.mutation_id;

  if (!latest.source_channel.startsWith("mcp:")) return;
  if (!(isAgentPanelVisible() && agentSubView === "activity")) {
    agentUnreadActivity++;
    syncAgentUnreadBadge();
  }
  showToast(latest.summary, latest.source_channel.replace(/^mcp:/, "").toUpperCase());
  if (autoFollowExternalAgent) {
    cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.9);
    const branchMatch = latest.summary.match(/(what-if\/[a-z0-9\u4e00-\u9fa5_-]+)/i);
    const nodeMatch = latest.summary.match(/#([a-z0-9_-]+)/i);
    if (
      branchMatch &&
      (SNAP?.active_branch_id === branchMatch[1] || showAllWhatIfBranches)
    ) {
      focusWhatIfScenarioOnCanvas({
        kind: "branch",
        branchId: branchMatch[1],
        pivotNodeId: nodeMatch ? nodeMatch[1] : undefined,
      });
    } else if (nodeMatch) {
      focusedNodeId = nodeMatch[1];
      centerCameraOnNode(nodeMatch[1]);
    } else if (latest.case_id) {
      centerCameraOnTerritory(latest.case_id);
    }
  }
}

export async function triggerSimulatedExternalAgent(simKind: string) {
  setSaveStatus(t("top.syncing"), "syncing");
  const map: Record<string, { agent_name: string; action_kind: string }> = {
    claude_code: { agent_name: "claude-code", action_kind: "upsert" },
    cursor: { agent_name: "cursor", action_kind: "invalidate" },
    codex: { agent_name: "codex-cli", action_kind: "what_if" },
  };
  const payload = map[simKind] ?? map.claude_code;
  await callIpc("simulate_external_agent_trigger", payload);
  setSaveStatus(t("top.synced"), "synced");
}

function renderAgentPanel() {
  renderAgentContextBar();
  renderAgentChatFeed();
  renderAgentActivity();
  renderAgentIntentHint();
  syncAgentUnreadBadge();
}

export type SettingsModalTabId = "workspace" | "byok" | "mcp" | "plugins";
export type ByokScopeViewId = "global" | "project";
export type ByokProjectPolicyId = "inherit" | "custom";

let activeSettingsTab: SettingsModalTabId = "workspace";
let activeByokScopeTab: ByokScopeViewId = "global";
let activeProjectByokPolicy: ByokProjectPolicyId = "inherit";
let lastSyncedProjectIdForByok = "";
let lastByokFormSignature = "";
let editingByokEnabled = false;
let editingByokModels: string[] = ["qwen2.5:14b", "qwen2.5:7b"];
let editingActiveModel = "qwen2.5:14b";

function normalizePiProvider(raw: string | undefined): PiProviderKind {
  if (raw === "anthropic") return "anthropic";
  if (raw === "openai") return "openai";
  return "openai-compatible";
}

function syncProviderPresetCardsHighlight(prov: PiProviderKind) {
  document
    .querySelectorAll<HTMLElement>("#byok-provider-preset-cards [data-provider-preset]")
    .forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.providerPreset === prov);
    });
}

function setActiveSettingsTab(tab: SettingsModalTabId) {
  activeSettingsTab = tab;
  closeActiveCustomSelect();
  const modal = document.getElementById("ks-settings-modal");
  modal?.setAttribute("data-active-settings-tab", tab);
  document.querySelectorAll<HTMLElement>("[data-settings-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.settingsTab === tab);
  });
  document.querySelectorAll<HTMLElement>(".ks-settings-pane[data-settings-pane]").forEach((pane) => {
    pane.hidden = pane.dataset.settingsPane !== tab;
  });
  if (tab === "plugins") {
    renderSettingsPluginsManager();
  }
}

export function renderSettingsPluginsManager() {
  if (!pluginHost) return;
  const listEl = document.getElementById("plugins-installed-list") || document.getElementById("settings-plugins-list");
  const toggleBtn = document.getElementById("plugins-third-party-toggle-btn");
  const toggleLabel = document.getElementById("plugins-third-party-toggle-label");
  const statusBadge = document.getElementById("plugins-third-party-status-badge");
  const statusText = document.getElementById("plugins-third-party-status-text");
  const urlLoaderBar = document.getElementById("plugins-url-loader-bar");
  const tpEnabled = pluginHost.isThirdPartyEnabled();

  if (toggleBtn) {
    toggleBtn.classList.toggle("active", tpEnabled);
    toggleBtn.classList.toggle("is-enabled", tpEnabled);
    toggleBtn.setAttribute("aria-pressed", tpEnabled ? "true" : "false");
  }
  if (toggleLabel) {
    toggleLabel.textContent = tpEnabled
      ? currentLang === "zh"
        ? "已开启第三方插件加载"
        : "Third-party plugins allowed"
      : currentLang === "zh"
        ? "未开启第三方插件加载"
        : "Third-party plugins disabled";
  }
  if (statusBadge) {
    statusBadge.classList.toggle("is-active", tpEnabled);
  }
  if (statusText) {
    statusText.textContent = tpEnabled
      ? currentLang === "zh" ? "已开启" : "Active"
      : currentLang === "zh" ? "已关闭" : "Disabled";
  }
  if (urlLoaderBar) {
    urlLoaderBar.setAttribute("data-third-party-ready", tpEnabled ? "true" : "false");
  }

  if (!listEl) return;
  const plugins = pluginHost.getInstalledPlugins();
  const zh = currentLang === "zh";

  listEl.innerHTML = plugins
    .map((record) => {
      const def = record.definition.manifest;
      const isEnabled = record.enabled;
      const isBuiltin = record.trustTier === "builtin";
      const isOfficial = record.trustTier === "official";
      const isUrlPlugin = Boolean(record.sourceUrl);
      const name = resolveLocalizedText(def.name, currentLang === "en" ? "en" : "zh");
      const desc = resolveLocalizedText(def.description, currentLang === "en" ? "en" : "zh");

      const typeBadge = isBuiltin
        ? `<span class="ks-plugin-tier-badge plugin-type-badge builtin">${zh ? "内置核心" : "BUILTIN"}</span>`
        : isOfficial
          ? `<span class="ks-plugin-tier-badge plugin-type-badge official">${zh ? "官方扩展" : "OFFICIAL"}</span>`
          : `<span class="ks-plugin-tier-badge plugin-type-badge third-party">${zh ? "第三方 URL" : "EXTERNAL"}</span>`;

      const slots = (def.slots ?? [])
        .map((s) => `<span class="ks-plugin-slot-pill plugin-slot-pill">${escapeHtml(s)}</span>`)
        .join("");
      const depsHtml = (def.dependencies ?? [])
        .map(
          (depId) =>
            `<span class="ks-plugin-slot-pill plugin-dep-pill" data-plugin-dep="${escapeHtml(depId)}">${zh ? "依赖" : "dep"}: ${escapeHtml(depId)}</span>`,
        )
        .join("");
      const authorText = def.author ? ` · ${escapeHtml(def.author)}` : "";
      const verText = def.version ? `v${escapeHtml(def.version)}` : "";

      const toggleActionHtml = isBuiltin
        ? `<button type="button" class="ks-btn plugin-ctrl-btn active is-builtin-locked" disabled title="${zh ? "内置核心模块常驻启用" : "Built-in core module (always enabled)"}">
            ${zh ? "核心常驻" : "Core Locked"}
          </button>`
        : `<button type="button" class="ks-btn plugin-ctrl-btn ${isEnabled ? "active" : ""}" data-plugin-toggle="${escapeHtml(def.id)}" title="${isEnabled ? (zh ? "停用此插件" : "Disable plugin") : (zh ? "启用此插件" : "Enable plugin")}">
            ${isEnabled ? (zh ? "已启用" : "Enabled") : (zh ? "已停用" : "Disabled")}
          </button>`;

      const canReloadOrRetry =
        isUrlPlugin || record.state === "circuit-broken" || record.state === "error";
      const reloadBtnHtml = canReloadOrRetry
        ? `<button type="button" class="ks-btn plugin-ctrl-btn" data-plugin-reload="${escapeHtml(def.id)}" title="${isUrlPlugin ? (zh ? "从链接重新拉取加载" : "Reload from URL") : (zh ? "重新激活插件" : "Retry activation")}">
            ${isUrlPlugin ? (zh ? "重新拉取" : "Reload") : (zh ? "重载恢复" : "Retry")}
          </button>`
        : "";

      const uninstallBtnHtml = isUrlPlugin || (!isBuiltin && !isOfficial)
        ? `<button type="button" class="ks-btn plugin-ctrl-btn danger" data-plugin-uninstall="${escapeHtml(def.id)}" title="${zh ? "卸载此插件" : "Uninstall"}">
            ${zh ? "卸载" : "Remove"}
          </button>`
        : "";

      const hasError = Boolean(record.error);
      const isStandby = isEnabled && !record.active && !hasError;
      const dotClass = hasError
        ? "error"
        : record.active
          ? "active"
          : isStandby
            ? "standby"
            : "disabled";
      const dotLevel = hasError
        ? "critical"
        : record.active
          ? "healthy"
          : isStandby
            ? "warning"
            : "";
      const errorBannerHtml = hasError
        ? `<div class="ks-plugin-card-error" data-plugin-error="${escapeHtml(def.id)}">${escapeHtml(record.error ?? "")}</div>`
        : isStandby && record.trustTier === "third-party" && !tpEnabled
          ? `<div class="ks-plugin-card-standby" data-plugin-standby="${escapeHtml(def.id)}">${zh ? "已配置启用 · 需开启上方「允许加载第三方插件」总开关后挂载" : "Enabled · Turn on 'Allow Third-Party Plugins' above to activate"}</div>`
          : "";

      const settingsSchema = def.settingsSchema ?? [];
      const settingsHtml =
        record.active && settingsSchema.length > 0 && pluginHost
          ? `<div class="ks-plugin-card-settings" data-plugin-settings-for="${escapeHtml(def.id)}">
              ${settingsSchema
                .map((field) => {
                  const fLabel = resolveLocalizedText(
                    field.label,
                    currentLang === "en" ? "en" : "zh",
                  );
                  const curVal = pluginHost!.getPluginSetting(def.id, field.key, field.default);
                  if (field.type === "boolean") {
                    const checked = Boolean(curVal);
                    return `<label class="ks-plugin-setting-item">
                      <span>${escapeHtml(fLabel)}</span>
                      <input type="checkbox" data-plugin-setting-plugin="${escapeHtml(def.id)}" data-plugin-setting-key="${escapeHtml(field.key)}" data-plugin-setting-type="boolean" ${checked ? "checked" : ""} />
                    </label>`;
                  }
                  if (field.type === "select" && field.options) {
                    const optsHtml = field.options
                      .map((o) => {
                        const oLabel = resolveLocalizedText(
                          o.label,
                          currentLang === "en" ? "en" : "zh",
                        );
                        return `<option value="${escapeHtml(o.value)}" ${String(curVal) === o.value ? "selected" : ""}>${escapeHtml(oLabel)}</option>`;
                      })
                      .join("");
                    return `<label class="ks-plugin-setting-item">
                      <span>${escapeHtml(fLabel)}</span>
                      <select class="ks-input" data-plugin-setting-plugin="${escapeHtml(def.id)}" data-plugin-setting-key="${escapeHtml(field.key)}" data-plugin-setting-type="select">${optsHtml}</select>
                    </label>`;
                  }
                  if (field.type === "string") {
                    const ph = resolveLocalizedText(
                      field.placeholder,
                      currentLang === "en" ? "en" : "zh",
                    );
                    return `<label class="ks-plugin-setting-item">
                      <span>${escapeHtml(fLabel)}</span>
                      <input type="text" class="ks-input" style="width:128px;padding:2px 6px;" data-plugin-setting-plugin="${escapeHtml(def.id)}" data-plugin-setting-key="${escapeHtml(field.key)}" data-plugin-setting-type="string" value="${escapeHtml(String(curVal ?? field.default))}" ${ph ? `placeholder="${escapeHtml(ph)}"` : ""} />
                    </label>`;
                  }
                  return `<label class="ks-plugin-setting-item">
                    <span>${escapeHtml(fLabel)}</span>
                    <input type="number" class="ks-input" style="width:68px;padding:2px 6px;" data-plugin-setting-plugin="${escapeHtml(def.id)}" data-plugin-setting-key="${escapeHtml(field.key)}" data-plugin-setting-type="number" value="${escapeHtml(String(curVal ?? field.default))}" ${typeof field.min === "number" ? `min="${field.min}"` : ""} ${typeof field.max === "number" ? `max="${field.max}"` : ""} ${typeof field.step === "number" ? `step="${field.step}"` : ""} />
                  </label>`;
                })
                .join("")}
              <button type="button" class="ks-btn plugin-ctrl-btn" data-plugin-settings-reset="${escapeHtml(def.id)}" title="${zh ? "恢复此插件默认参数" : "Reset plugin settings to defaults"}">${zh ? "恢复默认" : "Reset"}</button>
            </div>`
          : "";

      return `<div class="ks-plugin-card plugin-item-card ${record.active ? "is-active" : "is-disabled"}" data-plugin-id="${escapeHtml(def.id)}" data-enabled="${isEnabled ? "true" : "false"}" data-active="${record.active ? "true" : "false"}" data-lifecycle-state="${escapeHtml(record.state ?? "")}">
        <div class="ks-plugin-card-head plugin-item-top">
          <div class="ks-plugin-card-title-row plugin-item-title-row">
            <span class="ks-plugin-status-dot plugin-status-dot ${dotClass}" data-slot="badge-dot" ${dotLevel ? `data-level="${dotLevel}"` : ""}></span>
            <span class="ks-plugin-card-name plugin-name">${escapeHtml(name)}</span>
            <span class="ks-plugin-card-id plugin-meta">${escapeHtml(verText)}${authorText}</span>
            ${typeBadge}
          </div>
          <div class="ks-plugin-card-actions plugin-item-actions">
            ${toggleActionHtml}
            ${reloadBtnHtml}
            ${uninstallBtnHtml}
          </div>
        </div>
        <div class="ks-plugin-card-desc plugin-desc">${escapeHtml(desc)}</div>
        ${errorBannerHtml}
        ${settingsHtml}
        ${slots || depsHtml ? `<div class="ks-plugin-card-slots plugin-slots-row">${depsHtml}${slots}</div>` : ""}
      </div>`;
    })
    .join("");

  listEl.querySelectorAll<HTMLElement>("[data-plugin-toggle]").forEach((btn) => {
    btn.onclick = async (ev) => {
      ev.stopPropagation();
      const pid = btn.dataset.pluginToggle;
      if (!pid || !pluginHost) return;
      const rec = pluginHost.getPlugin(pid);
      if (!rec || rec.trustTier === "builtin") return;
      const targetEnabled = !rec.enabled;
      const ok = await pluginHost.setPluginEnabled(pid, targetEnabled);
      renderSettingsPluginsManager();
      if (!ok) {
        const latestRec = pluginHost.getPlugin(pid);
        showToast(
          latestRec?.error ||
            (zh ? `无法切换插件 ${pid} 状态` : `Could not toggle plugin ${pid}`),
          "ERROR",
        );
        return;
      }
      showToast(
        targetEnabled
          ? (zh ? `已启用插件 ${pid}` : `Plugin ${pid} enabled`)
          : (zh ? `已停用插件 ${pid}` : `Plugin ${pid} disabled`),
        "PLUGIN",
      );
    };
  });

  listEl.querySelectorAll<HTMLElement>("[data-plugin-reload]").forEach((btn) => {
    btn.onclick = async (ev) => {
      ev.stopPropagation();
      const pid = btn.dataset.pluginReload;
      if (!pid || !pluginHost) return;
      showToast(zh ? `正在重新拉取插件...` : `Reloading plugin...`, "PLUGIN");
      const ok = await pluginHost.reloadPlugin(pid);
      renderSettingsPluginsManager();
      if (ok) {
        showToast(zh ? `插件重新拉取成功: ${pid}` : `Plugin reloaded: ${pid}`, "PLUGIN");
      } else {
        showToast(zh ? `重新拉取失败` : `Failed to reload plugin`, "ERROR");
      }
    };
  });

  listEl.querySelectorAll<HTMLElement>("[data-plugin-uninstall]").forEach((btn) => {
    btn.onclick = async (ev) => {
      ev.stopPropagation();
      const pid = btn.dataset.pluginUninstall;
      if (!pid || !pluginHost) return;
      await pluginHost.uninstallPlugin(pid);
      renderSettingsPluginsManager();
      showToast(zh ? `已卸载插件 ${pid}` : `Uninstalled ${pid}`, "PLUGIN");
    };
  });

  listEl
    .querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-plugin-setting-plugin]")
    .forEach((inp) => {
      inp.onchange = () => {
        const pid = inp.dataset.pluginSettingPlugin;
        const key = inp.dataset.pluginSettingKey;
        const typ = inp.dataset.pluginSettingType;
        if (!pid || !key || !pluginHost) return;
        const rawVal =
          typ === "boolean"
            ? (inp as HTMLInputElement).checked
            : typ === "number"
              ? Number(inp.value)
              : inp.value;
        const saved = pluginHost.setPluginSetting(pid, key, rawVal);
        if (typ === "number") {
          inp.value = String(saved);
        }
      };
    });

  listEl.querySelectorAll<HTMLElement>("[data-plugin-settings-reset]").forEach((btn) => {
    btn.onclick = (ev) => {
      ev.stopPropagation();
      const pid = btn.dataset.pluginSettingsReset;
      if (!pid || !pluginHost) return;
      pluginHost.resetPluginSettings(pid);
      renderSettingsPluginsManager();
      showToast(
        zh ? `已恢复插件 ${pid} 默认设置` : `Reset ${pid} settings to defaults`,
        "PLUGIN",
      );
    };
  });
}

export function initSettingsPluginsInteractions() {
  const toggleBtn = document.getElementById("plugins-third-party-toggle-btn");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", async () => {
      if (!pluginHost) return;
      const next = !pluginHost.isThirdPartyEnabled();
      await pluginHost.setThirdPartyEnabled(next);
      renderSettingsPluginsManager();
      showToast(
        next
          ? (currentLang === "zh" ? "已允许第三方插件加载" : "Third-party plugins allowed")
          : (currentLang === "zh" ? "已禁用第三方插件加载" : "Third-party plugins disabled"),
        "PLUGIN",
      );
    });
  }

  const installBtn = document.getElementById("plugin-install-url-btn");
  const installInput = document.getElementById("plugin-install-url-input") as HTMLInputElement | null;
  if (installBtn && installInput) {
    installBtn.addEventListener("click", async () => {
      if (!pluginHost) return;
      const url = installInput.value.trim();
      if (!url) {
        showToast(currentLang === "zh" ? "请输入插件脚本 URL" : "Please enter plugin script URL", "ERROR");
        return;
      }
      installBtn.setAttribute("disabled", "true");
      showToast(currentLang === "zh" ? `正在拉取并挂载插件: ${url}` : `Fetching & mounting plugin: ${url}`, "PLUGIN");
      try {
        const record = await pluginHost.loadPluginFromUrl(url);
        installBtn.removeAttribute("disabled");
        installInput.value = "";
        renderSettingsPluginsManager();
        showToast(
          currentLang === "zh"
            ? `第三方插件安装成功: ${record.definition.manifest.id}`
            : `Plugin installed successfully: ${record.definition.manifest.id}`,
          "PLUGIN",
        );
      } catch (err) {
        installBtn.removeAttribute("disabled");
        renderSettingsPluginsManager();
        showToast(String(err instanceof Error ? err.message : err), "ERROR");
      }
    });
  }

  document.querySelectorAll<HTMLElement>("[data-preset-plugin-url]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const url = btn.dataset.presetPluginUrl;
      if (url && installInput) {
        installInput.value = url;
        installInput.focus();
      }
    });
  });
}

export function getNodeTemporalPulseState(
  nodeId: string,
  branchId?: string,
): { presence: number; pulse: number; accentHex: string } | undefined {
  const clean = cleanNodeIdOf(nodeId);
  if (branchId) {
    return nodeTemporalStateMap.get(`${clean}::${branchId}`);
  }
  const activeBranch = SNAP?.active_branch_id || "main";
  return (
    nodeTemporalStateMap.get(`${clean}::${activeBranch}`) ??
    nodeTemporalStateMap.get(`${clean}::main`) ??
    nodeTemporalStateMap.get(clean)
  );
}

function syncPluginAgentToolsToPiRuntime() {
  if (!pluginHost) return;
  const lang = currentLang === "en" ? "en" : "zh";
  const specs = Array.from(pluginHost.agentTools.values()).map(({ ext }) => ({
    name: ext.name,
    description: resolveLocalizedText(ext.description, lang),
    execute: async (params: Record<string, unknown>) => {
      const res = await pluginHost!.executeAgentTool(ext.name, params);
      return formatPluginAgentMarkdownToHtml(res.output);
    },
  }));
  piAgentRuntime.setDynamicPluginTools(specs);
}

export function initKeystavePluginSystem(): KeystavePluginHost {
  if (pluginHost) return pluginHost;

  const env: PluginHostEnvironment = {
    getSnapshot: () => SNAP ?? ({} as RuntimeSnapshot),
    getLiveActiveFileContent: () => {
      if (editorView) {
        return reassembleMarkdownFrontmatterAndBody(
          currentRawFrontmatterBlock,
          editorView.state.doc.toString(),
        );
      }
      return SNAP?.active_file_content ?? "";
    },
    getLang: () => (currentLang === "en" ? "en" : "zh"),
    getSelectedNodeIds: () => Array.from(selectedNodeIds),
    getHoveredNodeId: () => hoveredNodeId,
    getViewportState: () => ({
      mode: activeViewMode === "3d" ? "3d" : "2d",
      zoom,
      panX,
      panY,
      layoutAlgo: activeLayoutAlgo,
      themeId: SNAP?.active_theme_id ?? "maquette",
    }),
    focusNode: (nodeId, options) => {
      const cleanId = cleanNodeIdOf(nodeId);
      if (activeStageMode === "preview") {
        expandRightDrawer({ exitPreviewToCanvas: true });
      }
      if (options?.select !== false) {
        selectedNodeIds.clear();
        selectedNodeIds.add(cleanId);
        if (options?.pinDetailCard) {
          pinnedDetailNodeIds.clear();
          pinnedDetailNodeIds.add(cleanId);
        }
        syncCanvasSelectionState({
          selectedNodeIds: Array.from(selectedNodeIds),
          pinnedDetailNodeIds: Array.from(pinnedDetailNodeIds),
          focusedNodeId: cleanId,
        });
      }
      if (options?.openDoc) {
        const node = SNAP?.scene.nodes.find((n) => cleanNodeIdOf(n.node_id) === cleanId);
        if (node?.case_id) {
          void callIpc("open_markdown_file", { rel_path: `cases/${node.case_id}.md` });
          expandRightDrawer({ view: "doc" });
        }
      }
      centerCameraOnNode(cleanId);
      cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.85);
    },
    focusTerritory: (caseId) => {
      if (activeStageMode === "preview") {
        expandRightDrawer({ exitPreviewToCanvas: true });
      }
      centerCameraOnTerritory(caseId);
      cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.85);
    },
    selectNodes: (nodeIds, options) => {
      selectedNodeIds.clear();
      for (const nid of nodeIds) {
        selectedNodeIds.add(cleanNodeIdOf(nid));
      }
      if (options?.pinDetailCard && nodeIds.length === 1) {
        pinnedDetailNodeIds.clear();
        pinnedDetailNodeIds.add(cleanNodeIdOf(nodeIds[0]));
      }
      syncCanvasSelectionState({
        selectedNodeIds: Array.from(selectedNodeIds),
        pinnedDetailNodeIds: Array.from(pinnedDetailNodeIds),
        focusedNodeId: nodeIds[0] ? cleanNodeIdOf(nodeIds[0]) : null,
      });
    },
    pulseNodes: (nodeIds, colorHex) => {
      const activeBranch = SNAP?.active_branch_id || "main";
      for (const nid of nodeIds) {
        const clean = cleanNodeIdOf(nid);
        let matched = false;
        const prefix = `${clean}::`;
        for (const [k, cur] of nodeTemporalStateMap.entries()) {
          if (k === clean || k.startsWith(prefix)) {
            cur.pulse = 1.0;
            if (colorHex) cur.accentHex = colorHex;
            matched = true;
          }
        }
        if (!matched) {
          const node = SNAP?.scene?.nodes.find((n) => cleanNodeIdOf(n.node_id) === clean);
          const branchId = node?.branch_id || activeBranch;
          nodeTemporalStateMap.set(`${clean}::${branchId}`, {
            presence: 1.0,
            pulse: 1.0,
            accentHex: colorHex ?? statusAccentColor(node?.status ?? "active", branchId),
          });
        }
      }
      cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.65);
    },
    setSpotlight: (nodeIds) => {
      pluginSpotlightSet = nodeIds ? new Set(Array.from(nodeIds).map(cleanNodeIdOf)) : null;
      cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.5);
    },
    getSpotlight: () => pluginSpotlightSet,
    setViewportDimension: (dim) => {
      if (dim === "2d") {
        applyViewPreset("2d_workflow", true);
      } else {
        applyViewPreset("3d_iso", true);
      }
    },
    setLayoutAlgorithm: (algoId) => {
      setSpatialLayoutAlgorithm(algoId as LayoutAlgorithmId, true);
    },
    openFile: async (relPath, options) => {
      await callIpc("open_markdown_file", { rel_path: relPath });
      if (options?.expandDrawer !== false) {
        setRightPanelView("doc");
        expandRightDrawer({ view: "doc" });
      }
      if (typeof options?.line === "number" && Number.isFinite(options.line)) {
        jumpToEditorLine(options.line, undefined, options?.expandDrawer !== false);
      }
    },
    scrollToNode: (nodeId) => {
      const cleanId = cleanNodeIdOf(nodeId);
      const node = SNAP?.scene?.nodes.find((n) => cleanNodeIdOf(n.node_id) === cleanId);
      if (node) {
        expandRightDrawer({ view: "doc", exitPreviewToCanvas: activeStageMode === "preview" });
        const targetFile = findVaultFileForCaseId(node.case_id);
        if (targetFile && targetFile.rel_path !== SNAP?.active_file_path) {
          void callIpc("open_markdown_file", { rel_path: targetFile.rel_path }).then(() => {
            jumpToEditorLine(node.line_number, cleanId, true);
          });
        } else {
          jumpToEditorLine(node.line_number, cleanId, true);
        }
      }
      centerCameraOnNode(cleanId);
      cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.7);
    },
    replaceActiveFileBody: (newBodyOrFullMarkdown) => {
      if (!SNAP || !SNAP.active_file_path) return false;
      const parsedNew = splitMarkdownFrontmatterAndBody(newBodyOrFullMarkdown);
      let rawFm = currentRawFrontmatterBlock;
      if (parsedNew.rawFrontmatterBlock) {
        rawFm = parsedNew.rawFrontmatterBlock;
        currentRawFrontmatterBlock = rawFm;
      } else if (!rawFm && SNAP.active_file_content) {
        rawFm = splitMarkdownFrontmatterAndBody(SNAP.active_file_content).rawFrontmatterBlock;
        currentRawFrontmatterBlock = rawFm;
      }
      const bodyToApply = parsedNew.rawFrontmatterBlock
        ? parsedNew.bodyMarkdown
        : newBodyOrFullMarkdown;
      const fullMd = reassembleMarkdownFrontmatterAndBody(rawFm, bodyToApply);
      SNAP.active_file_content = fullMd;
      if (editorView) {
        editorView.dispatch({
          changes: { from: 0, to: editorView.state.doc.length, insert: bodyToApply },
        });
      } else {
        void saveMarkdownNow(SNAP.active_file_path, fullMd);
      }
      return true;
    },
    insertTextAtCursor: (text) => {
      if (!SNAP || !SNAP.active_file_path || !text) return false;
      if (editorView) {
        const { from, to } = editorView.state.selection.main;
        editorView.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + text.length },
        });
        SNAP.active_file_content = reassembleMarkdownFrontmatterAndBody(
          currentRawFrontmatterBlock,
          editorView.state.doc.toString(),
        );
        return true;
      }
      const existing = SNAP.active_file_content ?? "";
      const sep = existing && !existing.endsWith("\n") && !text.startsWith("\n") ? "\n" : "";
      const nextFull = `${existing}${sep}${text}`;
      SNAP.active_file_content = nextFull;
      void saveMarkdownNow(SNAP.active_file_path, nextFull);
      return true;
    },
    openCopilotWithPrompt: (prompt) => {
      setRightPanelView("agent");
      expandRightDrawer({ view: "agent" });
      const inp = getAgentComposerInput();
      if (inp) {
        inp.value = prompt;
        inp.focus();
        onAgentComposerInput();
      }
    },
    showToast: (message, badge) => {
      showToast(message, badge ?? "PLUGIN");
    },
    activateSidebarTab: (tabId) => {
      setActiveSidebarTab(tabId as SidebarTabId, true);
      setSidebarPinnedState(true);
    },
    activateBottomDockTab: (tabId, expandLayer2) => {
      setActiveBottomDockTab(tabId);
      if (expandLayer2) {
        const aeonDockEl = document.getElementById("aeon-scrubber-dock");
        bottomDockOpenState = stepBottomDockOpenState(bottomDockOpenState, "click_inside");
        if (aeonDockEl) {
          aeonDockEl.setAttribute(
            "data-dock-open",
            bottomDockOpenState.isOpen ? "true" : "false",
          );
          aeonDockEl.setAttribute(
            "data-dock-pinned",
            bottomDockOpenState.pinnedByClick ? "true" : "false",
          );
        }
      }
    },
    activateRightDrawerTab: (tabId, expandMode) => {
      setRightPanelView(tabId as RightPanelView);
      expandRightDrawer({ view: tabId as RightPanelView, mode: expandMode });
    },
    onSlotsChanged: () => {
      if (pluginHost) {
        canonicalSpatialLayoutCache.clear();
        if (
          pendingPersistedPluginLayoutAlgo &&
          pluginHost.layoutAlgorithms.has(pendingPersistedPluginLayoutAlgo)
        ) {
          activeLayoutAlgo = pendingPersistedPluginLayoutAlgo;
          pendingPersistedPluginLayoutAlgo = null;
        } else if (
          !isBuiltinLayoutAlgo(activeLayoutAlgo) &&
          !pluginHost.layoutAlgorithms.has(activeLayoutAlgo)
        ) {
          setSpatialLayoutAlgorithm("dag_layered", false);
        }
        pluginHost.syncDynamicDomSlots();
        syncSettingsSummaryPill();
        syncUnifiedToolbarDropdownUi();
        syncPluginAgentToolsToPiRuntime();
        setDynamicEditorTokenRules(pluginHost.getDynamicEditorTokenRules());
        if (editorView) {
          editorView.dispatch({ effects: refreshDynamicTokensEffect.of(Date.now()) });
        }
        if (typeof document !== "undefined") {
          refreshAllCustomSelects();
          syncDrawerViewSegSlider(false);
          syncBottomDockTabSlider(false);
          syncStageToggleButtons();
          renderProjectOverviewDrawer(true);
          renderSettingsPluginsManager();
        }
        cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.5);
      }
    },
  };

  const host = new KeystavePluginHost(env);
  pluginHost = host;
  host.exposeGlobalPluginSdk();

  // Batch-register builtin core plugins + official extension plugins synchronously
  host.registerBuiltinPlugins([...createBuiltinCorePlugins(), createRiskRadarExtensionPlugin()]);

  // Hook dynamic editor tokens and Pi Agent tools
  syncPluginAgentToolsToPiRuntime();
  setDynamicEditorTokenRules(host.getDynamicEditorTokenRules());
  if (editorView) {
    editorView.dispatch({ effects: refreshDynamicTokensEffect.of(Date.now()) });
  }

  // Restore persisted third-party plugins asynchronously
  void host.restorePersistedThirdPartyPlugins().then(() => {
    host.syncDynamicDomSlots();
    syncUnifiedToolbarDropdownUi();
    syncPluginAgentToolsToPiRuntime();
    setDynamicEditorTokenRules(host.getDynamicEditorTokenRules());
    if (editorView) {
      editorView.dispatch({ effects: refreshDynamicTokensEffect.of(Date.now()) });
    }
    if (typeof document !== "undefined") {
      renderSettingsPluginsManager();
    }
  });

  return host;
}

function syncByokEnableToggleUi() {
  const toggleBtn = document.getElementById("byok-enabled-toggle-btn");
  const toggleLabel = document.getElementById("byok-enabled-toggle-label");
  const enabledCheckbox = document.getElementById(
    "settings-byok-enabled-checkbox",
  ) as HTMLInputElement | null;
  if (toggleBtn) {
    toggleBtn.classList.toggle("active", editingByokEnabled);
    toggleBtn.classList.toggle("is-enabled", editingByokEnabled);
  }
  if (toggleLabel) {
    toggleLabel.setAttribute(
      "data-i18n",
      editingByokEnabled ? "settings.byokEnabledOn" : "settings.byokEnabledOff",
    );
    toggleLabel.textContent = t(
      editingByokEnabled ? "settings.byokEnabledOn" : "settings.byokEnabledOff",
    );
  }
  if (enabledCheckbox) {
    enabledCheckbox.checked = editingByokEnabled;
  }
}

function renderByokModelsChips() {
  const listEl = document.getElementById("byok-models-chip-list");
  if (!listEl) return;
  if (editingByokModels.length === 0) {
    editingByokModels = [editingActiveModel || "qwen2.5:14b"];
  }
  if (!editingByokModels.includes(editingActiveModel)) {
    editingActiveModel = editingByokModels[0];
  }
  listEl.innerHTML = editingByokModels
    .map((m) => {
      const isPrimary = m === editingActiveModel;
      const innerHtml = [
        `<span>${escapeHtml(m)}</span>`,
        isPrimary
          ? `<span class="ks-chip-primary-tag">${currentLang === "zh" ? "当前" : "ACTIVE"}</span>`
          : "",
        editingByokModels.length > 1
          ? `<button type="button" class="ks-model-chip-remove ks-chip-remove" data-byok-model-remove="${escapeHtml(m)}" aria-label="remove">×</button>`
          : "",
      ].join("");
      return renderShadcnBadgeHtml({
        labelHtml: innerHtml,
        variant: isPrimary ? "active" : "outline",
        tone: isPrimary ? "emerald" : "neutral",
        active: isPrimary,
        dot: true,
        className: "ks-model-chip",
        attrs: `data-byok-model-chip="${escapeHtml(m)}" title="${escapeHtml(m)}"`,
      });
    })
    .join("");
}

function formatFriendlyProviderName(provRaw: string | undefined): string {
  const prov = normalizePiProvider(provRaw);
  if (prov === "openai") return "OpenAI";
  if (prov === "anthropic") return "Anthropic";
  return currentLang === "zh" ? "OpenAI 兼容服务" : "OpenAI-Compatible";
}

function populateCatalogModelSelect(prov: PiProviderKind) {
  const catalogSelect = document.getElementById(
    "byok-catalog-model-select",
  ) as HTMLSelectElement | null;
  if (!catalogSelect) return;
  const entries = getCatalogModelsForProvider(prov);
  const placeholder =
    currentLang === "zh"
      ? "从常用模型快速添加…"
      : "Quick-add a popular model…";
  const reasoningTag = currentLang === "zh" ? " · 深度推理" : " · Reasoning";
  catalogSelect.innerHTML = [
    `<option value="">${escapeHtml(placeholder)}</option>`,
    ...entries.map(
      (entry) =>
        `<option value="${escapeHtml(entry.id)}">${escapeHtml(entry.id)}${entry.reasoning ? reasoningTag : ""}</option>`,
    ),
  ].join("");
  catalogSelect.value = "";
}

function populateByokEditorFieldsFromConfig(cfg: RouterSectionSnapshot) {
  const prov = normalizePiProvider(cfg.provider);
  const providerSelect = document.getElementById(
    "settings-byok-provider-select",
  ) as HTMLSelectElement | null;
  const modelInput = document.getElementById("settings-byok-model-input") as HTMLInputElement | null;
  const baseUrlInput = document.getElementById(
    "settings-byok-baseurl-input",
  ) as HTMLInputElement | null;
  const apiKeyInput = document.getElementById(
    "settings-byok-apikey-input",
  ) as HTMLInputElement | null;

  editingByokEnabled = Boolean(cfg.enabled);
  const rawModels = Array.isArray(cfg.models) && cfg.models.length > 0 ? [...cfg.models] : [];
  const primaryModel = (cfg.model || rawModels[0] || "qwen2.5:14b").trim();
  if (!rawModels.includes(primaryModel)) {
    rawModels.unshift(primaryModel);
  }
  editingByokModels = rawModels;
  editingActiveModel = primaryModel;

  if (providerSelect) providerSelect.value = prov;
  if (modelInput) modelInput.value = editingActiveModel;
  if (baseUrlInput) baseUrlInput.value = cfg.base_url || "http://127.0.0.1:11434/v1";
  if (apiKeyInput) {
    apiKeyInput.value = "";
    apiKeyInput.dataset.defaultPlaceholder ??= apiKeyInput.placeholder;
    apiKeyInput.placeholder = cfg.api_key_set
      ? currentLang === "zh"
        ? `已保存 ${cfg.api_key_hint ?? ""}（留空保持不变）`
        : `Saved ${cfg.api_key_hint ?? ""} (leave empty to keep)`
      : apiKeyInput.dataset.defaultPlaceholder;
  }

  syncByokEnableToggleUi();
  renderByokModelsChips();
  populateCatalogModelSelect(prov);
  syncProviderPresetCardsHighlight(prov);
  refreshAllCustomSelects();
}

function syncByokScopeViewChrome() {
  if (!SNAP?.byok) return;
  const byok = SNAP.byok;
  const isProjActiveInBackend = byok.project_override_enabled;
  const isGlobalTab = activeByokScopeTab === "global";
  const showInheritCard = !isGlobalTab && activeProjectByokPolicy === "inherit";
  const showEditorCard = isGlobalTab || activeProjectByokPolicy === "custom";

  const modal = document.getElementById("ks-settings-modal");
  modal?.setAttribute("data-byok-scope-view", activeByokScopeTab);

  document.querySelectorAll<HTMLElement>("[data-byok-scope-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.byokScopeTab === activeByokScopeTab);
  });

  document.querySelectorAll<HTMLElement>("[data-byok-proj-policy]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.byokProjPolicy === activeProjectByokPolicy);
  });

  const overrideCheckbox = document.getElementById(
    "settings-byok-override-checkbox",
  ) as HTMLInputElement | null;
  if (overrideCheckbox) {
    overrideCheckbox.checked = !isGlobalTab && activeProjectByokPolicy === "custom";
  }

  const policyBar = document.getElementById("byok-project-policy-bar");
  const inheritedCard = document.getElementById("byok-project-inherited-card");
  const editorCard = document.getElementById("byok-endpoint-editor-card");
  const copyFromGlobalBtn = document.getElementById("byok-copy-from-global-btn");
  const editorScopeTitle = document.getElementById("byok-editor-scope-title");
  const targetFileCode = document.getElementById("byok-target-file-code");
  const saveLabel = document.getElementById("settings-byok-save-label");
  const inheritNote = document.getElementById("byok-inherited-status-note");

  if (policyBar) policyBar.style.display = isGlobalTab ? "none" : "flex";
  if (inheritedCard) inheritedCard.style.display = showInheritCard ? "flex" : "none";
  if (editorCard) editorCard.style.display = showEditorCard ? "flex" : "none";
  if (copyFromGlobalBtn) {
    copyFromGlobalBtn.style.display =
      !isGlobalTab && activeProjectByokPolicy === "custom" ? "inline-flex" : "none";
  }

  if (editorScopeTitle) {
    editorScopeTitle.textContent = isGlobalTab
      ? currentLang === "zh"
        ? "服务商与模型参数（对所有项目默认生效）"
        : "Provider & Model Settings (Default for all projects)"
      : currentLang === "zh"
        ? `当前项目专属设置（仅对 ${SNAP.active_project_id} 生效）`
        : `Custom Settings for Project (${SNAP.active_project_id})`;
  }

  if (targetFileCode) {
    targetFileCode.textContent = isGlobalTab
      ? ".keystave/config.toml"
      : `${SNAP.active_project_id}/.keystave/config.toml`;
  }

  if (saveLabel) {
    if (isGlobalTab) {
      saveLabel.textContent = t("settings.byokSaveBtn");
    } else if (activeProjectByokPolicy === "custom") {
      saveLabel.textContent = t("settings.byokSaveProjectBtn");
    } else {
      saveLabel.textContent = t("settings.byokApplyInheritBtn");
    }
  }

  if (inheritNote) {
    const pendingRevert = isProjActiveInBackend && activeProjectByokPolicy === "inherit";
    inheritNote.classList.toggle("is-pending-revert", pendingRevert);
    if (pendingRevert) {
      inheritNote.textContent =
        currentLang === "zh"
          ? `当前项目原本使用了独立设置。点击下方「恢复使用全局默认」即可立即恢复为全局默认模型。`
          : `This project currently uses custom settings. Click "${t("settings.byokApplyInheritBtn")}" below to switch back to the global default.`;
    } else {
      inheritNote.textContent =
        currentLang === "zh"
          ? "当前项目直接沿用全局默认设置。如需为这个项目单独指定其他服务商或模型，请点击上方「为此项目单独设置」。"
          : "This project uses your Global Default model settings. To set a different model just for this project, select 'Custom for This Project' above.";
    }
  }
}

function renderComposerModelSwitcherPopover() {
  const popEl = document.getElementById("agent-model-switcher-popover");
  if (!popEl || !SNAP?.byok) return;
  const eff = SNAP.byok.effective_config;
  const models =
    Array.isArray(eff.models) && eff.models.length > 0 ? eff.models : [eff.model || "qwen2.5:14b"];
  const headerText =
    currentLang === "zh"
      ? "切换当前对话模型"
      : "SWITCH ACTIVE MODEL";
  const settingsBtnText =
    currentLang === "zh"
      ? "管理模型与连接设置…"
      : "Manage Models & Connections…";

  popEl.innerHTML = `
    <div class="ap-model-switcher-head">${escapeHtml(headerText)}</div>
    ${models
      .map(
        (m) => `<button type="button" class="ap-model-switcher-item ${m === eff.model ? "active" : ""}" data-switch-model="${escapeHtml(m)}">
          <span>${escapeHtml(m)}</span>
          <span class="ap-ms-provider">${escapeHtml(formatFriendlyProviderName(eff.provider))}</span>
        </button>`,
      )
      .join("")}
    <button type="button" class="ap-model-switcher-footer-btn" data-open-byok-settings="true">
      ${Icons.sliders}<span>${escapeHtml(settingsBtnText)}</span>
    </button>
  `;
}

function closeComposerModelSwitcherPopover() {
  document.getElementById("agent-model-switcher-popover")?.classList.remove("open");
}

function syncByokSettingsAndRuntimeUi(forceForm = false) {
  if (!SNAP?.byok) return;
  const byok = SNAP.byok;
  const eff = byok.effective_config;
  const globalCfg = byok.global_config;
  const projCfg = byok.project_config;
  const isProj = byok.project_override_enabled;
  const isByokConfigured = Boolean(byok.byok_configured ?? eff.enabled);
  const providerKind = normalizePiProvider(eff.provider);

  if (lastSyncedProjectIdForByok !== SNAP.active_project_id) {
    lastSyncedProjectIdForByok = SNAP.active_project_id;
    activeProjectByokPolicy = isProj ? "custom" : "inherit";
  }

  const hasStoredApiKey = Boolean(eff.api_key_set);

  piAgentRuntime.setEndpointConfig({
    enabled: isByokConfigured,
    provider: providerKind,
    modelId: eff.model || "qwen2.5:14b",
    models: Array.isArray(eff.models) && eff.models.length > 0 ? eff.models : [eff.model || "qwen2.5:14b"],
    baseUrl: eff.base_url || "http://127.0.0.1:11434/v1",
    apiKeyEnv: eff.api_key_env || "OPENAI_API_KEY",
    scope: isProj ? "project" : "global",
    apiKeySet: hasStoredApiKey,
  });

  // Sync dimmed / hijack state (`data-byok-ready="true" | "false"`) on AI Assistant & entry triggers
  const readyAttr = isByokConfigured ? "true" : "false";
  document.getElementById("agent-panel-view")?.setAttribute("data-byok-ready", readyAttr);
  document
    .querySelectorAll<HTMLElement>('[data-right-view-btn="agent"]')
    .forEach((btn) => btn.setAttribute("data-byok-ready", readyAttr));
  document.getElementById("open-cmdk-btn")?.setAttribute("data-byok-ready", readyAttr);

  const composerInput = getAgentComposerInput();
  if (composerInput) {
    composerInput.disabled = !isByokConfigured;
  }
  const sendBtn = document.getElementById("agent-send-btn") as HTMLButtonElement | null;
  if (sendBtn) {
    sendBtn.disabled = !isByokConfigured;
  }

  const aiConvertBtnEl = document.getElementById("ai-convert-sources-btn") as HTMLButtonElement | null;
  if (aiConvertBtnEl) {
    aiConvertBtnEl.disabled = !isByokConfigured;
    aiConvertBtnEl.setAttribute("data-byok-ready", readyAttr);
    aiConvertBtnEl.setAttribute("aria-disabled", isByokConfigured ? "false" : "true");
    aiConvertBtnEl.title = isByokConfigured
      ? currentLang === "zh"
        ? "使用 AI 自动将源文件 (sources/*.md) 转化为结构化卷宗 (cases/*.md)"
        : "Auto-convert source notes (sources/*.md) into structured cases (cases/*.md)"
      : currentLang === "zh"
        ? "请先配置内置 AI 模型 (BYOK) 后使用 AI 转化"
        : "Configure built-in AI model (BYOK) before using AI Convert";
    if (!isByokConfigured) {
      document.getElementById("ai-convert-confirm-popover")?.classList.remove("visible");
      const pop = document.getElementById("ai-convert-confirm-popover");
      if (pop) {
        pop.hidden = true;
        pop.setAttribute("data-confirm-open", "false");
      }
      aiConvertBtnEl.removeAttribute("data-confirm-active");
      aiConvertBtnEl.setAttribute("aria-expanded", "false");
    }
  }

  const friendlyEffProvider = formatFriendlyProviderName(eff.provider);

  const pillLabel = document.getElementById("agent-model-pill-label");
  if (pillLabel) {
    const modelCount = Array.isArray(eff.models) ? eff.models.length : 1;
    pillLabel.textContent = isByokConfigured
      ? `${ eff.model }${modelCount > 1 ? ` (+${modelCount - 1})` : ""}`
      : currentLang === "zh"
        ? "未开启内置模型"
        : "Built-in Model Off";
  }
  const pillScope = document.getElementById("agent-model-scope-tag");
  if (pillScope) {
    pillScope.textContent = !isByokConfigured
      ? "MCP"
      : isProj
        ? currentLang === "zh"
          ? "项目"
          : "PROJECT"
        : currentLang === "zh"
          ? "全局"
          : "GLOBAL";
    pillScope.classList.toggle("is-project", isByokConfigured && isProj);
  }

  const effDot = document.getElementById("byok-effective-dot");
  if (effDot) {
    effDot.classList.toggle("is-unconfigured", !isByokConfigured);
    effDot.classList.toggle("is-disabled", !isByokConfigured);
    effDot.classList.toggle("is-project", isByokConfigured && isProj);
  }
  const effRouteSummary = document.getElementById("byok-effective-route-summary");
  if (effRouteSummary) {
    const extraCount = Array.isArray(eff.models) && eff.models.length > 1 ? ` (+${eff.models.length - 1})` : "";
    effRouteSummary.textContent = isByokConfigured
      ? `${friendlyEffProvider} · ${eff.model}${extraCount}`
      : currentLang === "zh"
        ? "内置 AI 对话助手（当前未开启）"
        : "Built-in AI Chat (Currently Off)";
  }
  const effUrlSummary = document.getElementById("byok-effective-url-summary");
  if (effUrlSummary) {
    effUrlSummary.textContent = isByokConfigured
      ? eff.base_url
      : currentLang === "zh"
        ? "如果你没有使用 Claude Code 或 Cursor 等外部工具，可在此开启内置对话模型"
        : "Enable a built-in model here if you aren't connecting an external tool via MCP";
  }

  const badgeEl = document.getElementById("settings-byok-effective-badge");
  if (badgeEl) {
    badgeEl.classList.toggle("is-unconfigured", !isByokConfigured);
    badgeEl.classList.toggle("is-disabled", !isByokConfigured);
    badgeEl.classList.toggle("is-project", isByokConfigured && isProj);
    badgeEl.textContent = !isByokConfigured
      ? currentLang === "zh"
        ? "未开启"
        : "Off"
      : isProj
        ? currentLang === "zh"
          ? "当前项目专属"
          : "Project Custom"
        : currentLang === "zh"
          ? "全局生效"
          : "Active";
  }

  const envStatusEl = document.getElementById("settings-byok-env-status");
  if (envStatusEl) {
    const hasKey = hasStoredApiKey || byok.api_key_env_present;
    envStatusEl.classList.toggle("is-ready", isByokConfigured && hasKey);
    envStatusEl.textContent = hasStoredApiKey
      ? currentLang === "zh"
        ? "已填写密钥"
        : "Key Configured"
      : currentLang === "zh"
        ? "未填写密钥"
        : "No Key Set";
  }

  // Update 2-Scope Switcher Cards & Read-Only Inherited Snapshot Card
  const globalTabSummary = document.getElementById("byok-scope-global-summary");
  if (globalTabSummary) {
    const gModelsCount = Array.isArray(globalCfg.models) ? globalCfg.models.length : 1;
    globalTabSummary.textContent =
      currentLang === "zh"
        ? `${formatFriendlyProviderName(globalCfg.provider)} · ${globalCfg.model} (${gModelsCount})`
        : `${formatFriendlyProviderName(globalCfg.provider)} · ${globalCfg.model} (${gModelsCount})`;
  }
  const projTabId = document.getElementById("byok-scope-project-id");
  if (projTabId) {
    projTabId.textContent = SNAP.active_project_id;
  }
  const projTabTag = document.getElementById("byok-scope-project-tag");
  if (projTabTag) {
    projTabTag.classList.toggle("is-project", isProj);
    projTabTag.textContent = isProj
      ? currentLang === "zh"
        ? "独立设置"
        : "Custom"
      : currentLang === "zh"
        ? "使用全局"
        : "Global";
  }
  const projTabSummary = document.getElementById("byok-scope-project-summary");
  if (projTabSummary) {
    projTabSummary.textContent = isProj
      ? `${formatFriendlyProviderName(projCfg.provider)} · ${projCfg.model}`
      : `${formatFriendlyProviderName(globalCfg.provider)} · ${globalCfg.model}`;
  }

  const inhProv = document.getElementById("byok-inherit-val-provider");
  const inhModel = document.getElementById("byok-inherit-val-model");
  const inhUrl = document.getElementById("byok-inherit-val-url");
  const inhEnv = document.getElementById("byok-inherit-val-env");
  if (inhProv) inhProv.textContent = formatFriendlyProviderName(globalCfg.provider);
  if (inhModel) {
    inhModel.textContent =
      Array.isArray(globalCfg.models) && globalCfg.models.length > 0
        ? globalCfg.models.join(", ")
        : globalCfg.model;
  }
  if (inhUrl) inhUrl.textContent = globalCfg.base_url;
  if (inhEnv) {
    inhEnv.textContent = globalCfg.api_key_set
      ? currentLang === "zh"
        ? "已配置密钥"
        : "API Key Set"
      : currentLang === "zh"
        ? "未填写（本地免密服务可留空）"
        : "Empty (Local / Keyless)";
  }

  syncByokScopeViewChrome();

  const gModelsSig = Array.isArray(globalCfg.models) ? globalCfg.models.join(",") : globalCfg.model;
  const pModelsSig = Array.isArray(projCfg.models) ? projCfg.models.join(",") : projCfg.model;
  const sig = `${SNAP.active_project_id}|${activeByokScopeTab}|${isProj}|${isByokConfigured}|${globalCfg.enabled}|${globalCfg.provider}|${globalCfg.model}|${gModelsSig}|${globalCfg.base_url}|${globalCfg.api_key_hint ?? ""}|${projCfg.enabled}|${projCfg.provider}|${projCfg.model}|${pModelsSig}|${projCfg.base_url}|${projCfg.api_key_hint ?? ""}`;
  if (!forceForm && sig === lastByokFormSignature) return;
  lastByokFormSignature = sig;

  const targetCfg = activeByokScopeTab === "global" ? globalCfg : projCfg;
  populateByokEditorFieldsFromConfig(targetCfg);
}

function syncAgentWorkbenchUi() {
  syncAgentProjectScope();
  syncByokSettingsAndRuntimeUi();
  if (rightPanelView === "agent") {
    renderAgentPanel();
  }
}

function openSettingsModalAtTab(tab: SettingsModalTabId) {
  const settingsModal = document.getElementById("ks-settings-modal");
  if (!settingsModal) return;
  setActiveSettingsTab(tab);
  if (tab === "byok") {
    if (SNAP?.byok?.project_override_enabled) {
      activeByokScopeTab = "project";
      activeProjectByokPolicy = "custom";
    }
    syncByokSettingsAndRuntimeUi(true);
  }
  settingsModal.classList.add("open");
}

function initAgentPanelInteractions() {
  const drawerViewSegEl =
    document.getElementById("drawer-view-seg") ??
    document.querySelector<HTMLElement>(".drawer-view-seg");

  const handleRightViewBtnActivate = (btn: HTMLElement) => {
    const viewAttr = btn.dataset.rightViewBtn;
    if (viewAttr) {
      expandRightDrawer({ view: viewAttr });
      if (
        viewAttr === "agent" &&
        SNAP?.byok?.byok_configured &&
        (activeStageMode === "preview" || canvasDrawerState === "expanded")
      ) {
        requestAnimationFrame(() => getAgentComposerInput()?.focus());
      }
    }
  };

  if (drawerViewSegEl) {
    drawerViewSegEl.addEventListener("click", (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>(".drawer-seg-btn");
      if (!btn || !drawerViewSegEl.contains(btn)) return;
      ev.stopPropagation();
      handleRightViewBtnActivate(btn);
    });
    drawerViewSegEl.addEventListener(
      "wheel",
      (ev) => {
        const res = computeHorizontalWheelTranslation(
          ev.deltaX,
          ev.deltaY,
          drawerViewSegEl.scrollLeft,
          drawerViewSegEl.scrollWidth,
          drawerViewSegEl.clientWidth,
        );
        if (res.shouldTranslate) {
          ev.preventDefault();
          drawerViewSegEl.scrollLeft = res.nextScrollLeft;
        }
      },
      { passive: false },
    );
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => syncDrawerViewSegSlider(false));
      ro.observe(drawerViewSegEl);
    }
    if (typeof MutationObserver !== "undefined") {
      const mo = new MutationObserver(() => syncDrawerViewSegSlider(false));
      mo.observe(drawerViewSegEl, { childList: true, subtree: true, characterData: true });
    }
    requestAnimationFrame(() => syncDrawerViewSegSlider(false));
  } else {
    document.querySelectorAll<HTMLElement>("[data-right-view-btn]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        handleRightViewBtnActivate(btn);
      });
    });
  }
  document.querySelectorAll<HTMLElement>("[data-agent-subview-btn]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setAgentSubView((btn.dataset.agentSubviewBtn as AgentPanelSubView) || "chat");
    });
  });

  // Hijack Onboarding View CTAs (MCP Primary vs Optional BYOK Fallback)
  document.getElementById("agent-hijack-open-mcp-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    openSettingsModalAtTab("mcp");
  });
  document.getElementById("agent-hijack-open-byok-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    openSettingsModalAtTab("byok");
    editingByokEnabled = true;
    syncByokEnableToggleUi();
  });

  document.getElementById("agent-new-thread-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    agentChatHistory = [];
    agentPinnedContext = [];
    agentDismissedContext.clear();
    piAgentRuntime.resetActiveSession();
    bumpAgentFeed();
    setAgentSubView("chat");
    renderAgentPanel();
    if (SNAP?.byok?.byok_configured) {
      getAgentComposerInput()?.focus();
    }
  });
  document.getElementById("agent-focus-mode-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    toggleAgentFocusMode();
  });
  document.getElementById("agent-collapse-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    closeRightDrawer({ exitPreviewToCanvas: true });
  });

  document.getElementById("agent-context-bar")?.addEventListener("click", (ev) => onAgentContextBarClick(ev));

  const feed = document.getElementById("agent-chat-feed");
  if (feed) {
    feed.addEventListener("click", (ev) => void onAgentFeedClick(ev));
    feed.addEventListener("input", (ev) => onAgentFeedInput(ev));
    feed.addEventListener("mouseover", (ev) => onAgentFeedHover(ev, true));
    feed.addEventListener("mouseout", (ev) => onAgentFeedHover(ev, false));
  }
  document.getElementById("agent-activity-view")?.addEventListener("click", (ev) => void onAgentActivityClick(ev));

  const input = getAgentComposerInput();
  if (input) {
    input.addEventListener("input", () => onAgentComposerInput());
    input.addEventListener("keydown", (ev) => onAgentComposerKeydown(ev));
    input.addEventListener("blur", () => setTimeout(() => closeAgentPopover(), 160));
  }
  document.getElementById("agent-composer-popover")?.addEventListener("mousedown", (ev) => {
    const item = (ev.target as HTMLElement).closest<HTMLElement>("[data-pop-idx]");
    if (!item) return;
    ev.preventDefault();
    agentPopoverItems[Number(item.dataset.popIdx)]?.apply();
  });
  document.getElementById("agent-intent-hint")?.addEventListener("click", () => {
    const hint = document.getElementById("agent-intent-hint");
    const inp = getAgentComposerInput();
    if (!hint || !inp || hint.getAttribute("data-toggleable") !== "true") return;
    const detected = detectAgentIntent(inp.value);
    if (detected === "slash") return;
    const current = agentIntentOverride ?? detected;
    agentIntentOverride = current === "weave" ? "ask" : "weave";
    renderAgentIntentHint();
    inp.focus();
  });
  document.getElementById("agent-slash-btn")?.addEventListener("click", () => {
    const inp = getAgentComposerInput();
    if (!inp || inp.disabled) return;
    inp.value = "/";
    inp.focus();
    onAgentComposerInput();
  });
  document.getElementById("agent-mention-btn")?.addEventListener("click", () => {
    const inp = getAgentComposerInput();
    if (!inp || inp.disabled) return;
    const needsSpace = inp.value.length > 0 && !/\s$/.test(inp.value);
    inp.value = `${inp.value}${needsSpace ? " " : ""}@`;
    inp.focus();
    onAgentComposerInput();
  });
  document.getElementById("agent-send-btn")?.addEventListener("click", () => {
    const inp = getAgentComposerInput();
    if (!inp || inp.disabled || !inp.value.trim()) return;
    const text = inp.value;
    inp.value = "";
    autosizeAgentComposer(inp);
    const override = agentIntentOverride;
    agentIntentOverride = null;
    renderAgentIntentHint();
    void submitAgentPrompt(text, override);
  });

  // Top-level 3-Tab Settings Modal Switcher (`workspace` | `byok` | `mcp`)
  document.querySelectorAll<HTMLElement>("[data-settings-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = (btn.dataset.settingsTab as SettingsModalTabId) || "workspace";
      setActiveSettingsTab(tab);
      if (tab === "byok") {
        syncByokSettingsAndRuntimeUi(true);
      }
    });
  });

  // Model Pill in Composer -> Toggles Multi-Model Switcher Popover (when BYOK active) or opens BYOK Settings
  document.getElementById("agent-model-pill")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (!SNAP?.byok?.byok_configured) {
      openSettingsModalAtTab("byok");
      editingByokEnabled = true;
      syncByokEnableToggleUi();
      return;
    }
    const popEl = document.getElementById("agent-model-switcher-popover");
    if (!popEl) {
      openSettingsModalAtTab("byok");
      return;
    }
    const willOpen = !popEl.classList.contains("open");
    if (willOpen) {
      renderComposerModelSwitcherPopover();
      popEl.classList.add("open");
    } else {
      popEl.classList.remove("open");
    }
  });

  document.getElementById("agent-model-switcher-popover")?.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    const target = ev.target as HTMLElement;
    const openBtn = target.closest<HTMLElement>("[data-open-byok-settings]");
    if (openBtn) {
      closeComposerModelSwitcherPopover();
      openSettingsModalAtTab("byok");
      return;
    }
    const modelBtn = target.closest<HTMLElement>("[data-switch-model]");
    if (modelBtn && SNAP?.byok) {
      const chosenModel = modelBtn.dataset.switchModel?.trim();
      closeComposerModelSwitcherPopover();
      if (!chosenModel) return;
      const isProj = SNAP.byok.project_override_enabled;
      const eff = SNAP.byok.effective_config;
      await callIpc("configure_byok_provider", {
        scope: isProj ? "project" : "global",
        enabled: true,
        override_global: isProj,
        provider: eff.provider,
        model: chosenModel,
        models: eff.models ?? [chosenModel],
        base_url: eff.base_url,
        api_key_env: eff.api_key_env,
      });
      syncByokSettingsAndRuntimeUi(true);
      showToast(
        currentLang === "zh" ? `已切换当前模型为 ${chosenModel}` : `Switched active model to ${chosenModel}`,
        "BYOK · MODEL",
      );
    }
  });

  window.addEventListener("click", () => {
    closeComposerModelSwitcherPopover();
  });

  // 2-Scope BYOK Switcher (`global` vs `project`), Enable Toggle & Multi-Model Chip Manager
  const byokOverrideCheckbox = document.getElementById(
    "settings-byok-override-checkbox",
  ) as HTMLInputElement | null;
  const byokProviderSelect = document.getElementById(
    "settings-byok-provider-select",
  ) as HTMLSelectElement | null;
  const byokModelInput = document.getElementById(
    "settings-byok-model-input",
  ) as HTMLInputElement | null;
  const byokCatalogSelect = document.getElementById(
    "byok-catalog-model-select",
  ) as HTMLSelectElement | null;
  const byokBaseUrlInput = document.getElementById(
    "settings-byok-baseurl-input",
  ) as HTMLInputElement | null;
  const byokApiKeyInput = document.getElementById(
    "settings-byok-apikey-input",
  ) as HTMLInputElement | null;
  const byokSaveBtn = document.getElementById("settings-byok-save-btn");

  document.getElementById("byok-enabled-toggle-btn")?.addEventListener("click", async () => {
    editingByokEnabled = !editingByokEnabled;
    syncByokEnableToggleUi();
    const provider = normalizePiProvider(byokProviderSelect?.value);
    const model = byokModelInput?.value.trim() || editingActiveModel || "qwen2.5:14b";
    if (!editingByokModels.includes(model)) {
      editingByokModels.unshift(model);
    }
    const base_url = byokBaseUrlInput?.value.trim() || "http://127.0.0.1:11434/v1";
    // Empty keeps the stored key (the host drops it if provider / base URL changed).
    const api_key = byokApiKeyInput?.value.trim() || undefined;
    const isProjScope = activeByokScopeTab === "project" && activeProjectByokPolicy === "custom";
    await callIpc("configure_byok_provider", {
      scope: isProjScope ? "project" : "global",
      enabled: editingByokEnabled,
      override_global: isProjScope,
      provider,
      model,
      models: editingByokModels,
      base_url,
      api_key,
    });
    syncByokSettingsAndRuntimeUi(true);
    showToast(
      editingByokEnabled
        ? currentLang === "zh"
          ? "已启用内置 BYOK 兜底引擎，助理对话已解锁"
          : "Built-in BYOK fallback enabled; Copilot chat unlocked"
        : currentLang === "zh"
          ? "已关闭内置 BYOK 兜底，助理面板已置灰并恢复 MCP 引导"
          : "Built-in BYOK disabled; Copilot dimmed with MCP onboarding",
      "BYOK",
    );
  });

  const addModelToChipList = (rawModelId: string) => {
    const cleaned = rawModelId.trim();
    if (!cleaned) return;
    if (!editingByokModels.includes(cleaned)) {
      editingByokModels.push(cleaned);
    }
    editingActiveModel = cleaned;
    if (byokModelInput) {
      byokModelInput.value = cleaned;
    }
    renderByokModelsChips();
  };

  document.getElementById("byok-add-model-btn")?.addEventListener("click", () => {
    addModelToChipList(byokModelInput?.value ?? "");
  });

  byokModelInput?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      addModelToChipList(byokModelInput.value);
    }
  });

  byokCatalogSelect?.addEventListener("change", () => {
    const val = byokCatalogSelect.value.trim();
    if (!val) return;
    addModelToChipList(val);
    byokCatalogSelect.value = "";
    refreshAllCustomSelects();
  });

  document.getElementById("byok-models-chip-list")?.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement;
    const removeBtn = target.closest<HTMLElement>("[data-byok-model-remove]");
    if (removeBtn) {
      ev.stopPropagation();
      const rmModel = removeBtn.dataset.byokModelRemove ?? "";
      editingByokModels = editingByokModels.filter((m) => m !== rmModel);
      if (editingByokModels.length === 0) {
        editingByokModels = ["qwen2.5:14b"];
      }
      if (editingActiveModel === rmModel) {
        editingActiveModel = editingByokModels[0];
        if (byokModelInput) byokModelInput.value = editingActiveModel;
      }
      renderByokModelsChips();
      return;
    }
    const chipEl = target.closest<HTMLElement>("[data-byok-model-chip]");
    if (chipEl) {
      const m = chipEl.dataset.byokModelChip ?? "";
      if (m) {
        editingActiveModel = m;
        if (byokModelInput) byokModelInput.value = m;
        renderByokModelsChips();
      }
    }
  });

  document.querySelectorAll<HTMLElement>("[data-byok-scope-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!SNAP?.byok) return;
      closeActiveCustomSelect();
      const nextScope = (btn.dataset.byokScopeTab as ByokScopeViewId) || "global";
      activeByokScopeTab = nextScope;
      if (nextScope === "project") {
        activeProjectByokPolicy = SNAP.byok.project_override_enabled ? "custom" : "inherit";
      }
      const targetCfg =
        nextScope === "global" ? SNAP.byok.global_config : SNAP.byok.project_config;
      populateByokEditorFieldsFromConfig(targetCfg);
      syncByokScopeViewChrome();
    });
  });

  document.querySelectorAll<HTMLElement>("[data-byok-proj-policy]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!SNAP?.byok) return;
      closeActiveCustomSelect();
      const nextPolicy = (btn.dataset.byokProjPolicy as ByokProjectPolicyId) || "inherit";
      activeByokScopeTab = "project";
      activeProjectByokPolicy = nextPolicy;
      if (nextPolicy === "custom") {
        populateByokEditorFieldsFromConfig(SNAP.byok.project_config);
      }
      syncByokScopeViewChrome();
    });
  });

  document.getElementById("byok-jump-global-btn")?.addEventListener("click", () => {
    if (!SNAP?.byok) return;
    activeByokScopeTab = "global";
    populateByokEditorFieldsFromConfig(SNAP.byok.global_config);
    syncByokScopeViewChrome();
  });

  document.getElementById("byok-copy-from-global-btn")?.addEventListener("click", () => {
    if (!SNAP?.byok) return;
    populateByokEditorFieldsFromConfig(SNAP.byok.global_config);
    showToast(
      currentLang === "zh"
        ? "已将全局默认参数复制到当前项目表单"
        : "Copied Global Default parameters into project form",
      "BYOK",
    );
  });

  byokOverrideCheckbox?.addEventListener("change", () => {
    if (!SNAP?.byok) return;
    if (byokOverrideCheckbox.checked) {
      activeByokScopeTab = "project";
      activeProjectByokPolicy = "custom";
      populateByokEditorFieldsFromConfig(SNAP.byok.project_config);
    } else {
      activeProjectByokPolicy = "inherit";
      populateByokEditorFieldsFromConfig(SNAP.byok.global_config);
    }
    syncByokScopeViewChrome();
  });

  const applyProviderDefaultsToInputs = (prov: PiProviderKind) => {
    syncProviderPresetCardsHighlight(prov);
    if (byokProviderSelect && byokProviderSelect.value !== prov) {
      byokProviderSelect.value = prov;
    }
    if (prov === "openai") {
      editingByokModels = ["gpt-4.1", "gpt-4.1-mini", "o4-mini"];
      editingActiveModel = editingByokModels[0];
      if (byokBaseUrlInput) byokBaseUrlInput.value = "https://api.openai.com/v1";
    } else if (prov === "anthropic") {
      editingByokModels = ["claude-sonnet-4-20250514", "claude-3-7-sonnet-latest"];
      editingActiveModel = editingByokModels[0];
      if (byokBaseUrlInput) byokBaseUrlInput.value = "https://api.anthropic.com";
    } else {
      // openai-compatible (Custom Base URL: Ollama / DeepSeek / OpenRouter / Magpie / vLLM)
      editingByokModels = ["qwen2.5:14b", "deepseek-chat", "gpt-4.1-mini"];
      editingActiveModel = editingByokModels[0];
      if (byokBaseUrlInput) byokBaseUrlInput.value = "http://127.0.0.1:11434/v1";
    }
    if (byokModelInput) byokModelInput.value = editingActiveModel;
    renderByokModelsChips();
    populateCatalogModelSelect(prov);
    refreshAllCustomSelects();
  };

  document
    .querySelectorAll<HTMLElement>("#byok-provider-preset-cards [data-provider-preset]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const prov = normalizePiProvider(btn.dataset.providerPreset);
        applyProviderDefaultsToInputs(prov);
      });
    });

  byokProviderSelect?.addEventListener("change", () => {
    const prov = normalizePiProvider(byokProviderSelect.value);
    applyProviderDefaultsToInputs(prov);
  });

  byokSaveBtn?.addEventListener("click", async () => {
    const provider = normalizePiProvider(byokProviderSelect?.value);
    const typedModel = byokModelInput?.value.trim() || editingActiveModel || "qwen2.5:14b";
    if (!editingByokModels.includes(typedModel)) {
      editingByokModels.unshift(typedModel);
    }
    editingActiveModel = typedModel;
    const base_url = byokBaseUrlInput?.value.trim() || "http://127.0.0.1:11434/v1";
    // Empty keeps the stored key (the host drops it if provider / base URL changed).
    const api_key = byokApiKeyInput?.value.trim() || undefined;

    if (activeByokScopeTab === "global") {
      editingByokEnabled = true;
      syncByokEnableToggleUi();
      await callIpc("configure_byok_provider", {
        scope: "global",
        enabled: true,
        override_global: false,
        provider,
        model: editingActiveModel,
        models: editingByokModels,
        base_url,
        api_key,
      });
      syncByokSettingsAndRuntimeUi(true);
      showToast(t("settings.byokSavedGlobal"), "BYOK · GLOBAL");
      return;
    }

    const enableCustom = activeProjectByokPolicy === "custom";
    if (enableCustom) {
      editingByokEnabled = true;
      syncByokEnableToggleUi();
    }
    await callIpc("configure_byok_provider", {
      scope: "project",
      enabled: enableCustom ? true : Boolean(SNAP?.byok?.global_config.enabled),
      override_global: enableCustom,
      provider,
      model: editingActiveModel,
      models: editingByokModels,
      base_url,
      api_key,
    });
    syncByokSettingsAndRuntimeUi(true);
    showToast(
      t(enableCustom ? "settings.byokSavedProject" : "settings.byokSavedInherit"),
      enableCustom ? "BYOK · PROJECT" : "BYOK · INHERIT",
    );
  });

  // Settings & Hijack View → Agent Integrations (MCP) 1-Click Copy
  document.querySelectorAll<HTMLElement>("[data-copy-mcp]").forEach((btn) => {
    btn.onclick = async () => {
      const kind = btn.dataset.copyMcp ?? "claude_code";
      const snippet =
        kind === "cursor"
          ? `{ "mcpServers": { "keystave": { "command": "ks", "args": ["mcp", "--vault", "./my-vault"] } } }`
          : kind === "codex"
            ? `codex --mcp "ks mcp --vault ./my-vault"`
            : `claude mcp add keystave -- ks mcp --vault ./my-vault`;
      try {
        await navigator.clipboard?.writeText(snippet);
      } catch {
        // Clipboard may be unavailable in headless environments
      }
      showToast(t("agent.copied"), "MCP");
    };
  });
  document.querySelectorAll<HTMLElement>("[data-sim-ext]").forEach((btn) => {
    btn.onclick = async () => {
      await triggerSimulatedExternalAgent(btn.dataset.simExt ?? "claude_code");
    };
  });
  const followSel = document.getElementById("settings-follow-select") as HTMLSelectElement | null;
  if (followSel) {
    followSel.onchange = () => {
      autoFollowExternalAgent = followSel.value === "on";
      renderAgentActivity(true);
    };
  }
}

// ── Item 4 & Item 5: Multi-Algorithm Spatial Layout Engine & Generous 3D Padding ──

export interface TerritoryLayoutInfo {
  case_id: string;
  rel_path: string;
  title: string;
  kind: string;
  originX: number;
  originY: number;
}

export interface TerritoryIntrinsicBounds {
  localMinX: number;
  localMinY: number;
  localMaxX: number;
  localMaxY: number;
  width: number;
  height: number;
}

export interface ProjectSpatialLayoutResult {
  territories: Map<string, TerritoryLayoutInfo>;
  nodeOffsets: Map<string, { dx: number; dy: number }>;
  territoryBounds: Map<string, TerritoryIntrinsicBounds>;
}

function getTerritoryPaddingConfig(
  mode: "2d" | "3d",
  paddingPreset: "compact" | "standard" | "spacious" = activeTerritoryPadding,
) {
  if (mode === "2d") {
    return { padX: 36, padTop: 58, padBottom: 32 };
  }
  // Item 5: Generous boundary redundancy for 3D document islands so models never look crowded
  if (paddingPreset === "compact") {
    return { padX: 66, padTop: 76, padBottom: 60 };
  }
  if (paddingPreset === "standard") {
    return { padX: 86, padTop: 88, padBottom: 72 };
  }
  return { padX: 108, padTop: 102, padBottom: 88 };
}

export function setSpatialLayoutAlgorithm(
  algo: LayoutAlgorithmId,
  announce = true,
): { switched: boolean; resetPositions: boolean; activeAlgo: LayoutAlgorithmId } {
  const isReclickActive = algo === activeLayoutAlgo;
  activeLayoutAlgo = algo;
  if (typeof document !== "undefined") {
    const settingsLayoutSelect = document.getElementById(
      "settings-layout-select",
    ) as HTMLSelectElement | null;
    if (settingsLayoutSelect) settingsLayoutSelect.value = algo;
  }

  // Clicking the already-selected layout option resets custom dragged node/territory positions
  if (isReclickActive) {
    resetCustomDraggedPositions(announce);
    if (SNAP && SNAP.scene) {
      resetCameraViewAndFit(false);
    }
    if (typeof document !== "undefined") {
      syncSettingsSummaryPill();
      syncUnifiedToolbarDropdownUi();
      refreshAllCustomSelects();
    }
    return { switched: false, resetPositions: true, activeAlgo: activeLayoutAlgo };
  }

  // Trigger a gentle camera motion pulse and re-fit the newly arranged layout inside the settled viewport
  cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.75);
  if (SNAP && SNAP.scene) {
    resetCameraViewAndFit(false);
  } else {
    saveCanvasViewportStateToStorage();
  }
  if (typeof document !== "undefined") {
    syncSettingsSummaryPill();
    syncUnifiedToolbarDropdownUi();
    refreshAllCustomSelects();
    if (announce) {
      showToast(getLayoutDisplayLabel(algo), "LAYOUT");
    }
  }
  return { switched: true, resetPositions: false, activeAlgo: activeLayoutAlgo };
}

function resolveSemanticCausalTier(n: NodeSpatialLayout): number {
  const nt = (n.node_type || "").toLowerCase();
  if (
    nt === "fact" ||
    nt === "canon" ||
    nt === "incident" ||
    nt === "metric" ||
    nt === "经历" ||
    nt === "往事" ||
    nt === "摘录" ||
    nt === "设定" ||
    n.layer === 1
  ) {
    return 0;
  }
  if (
    nt === "note" ||
    nt === "hypothesis" ||
    nt === "clue" ||
    nt === "foreshadow" ||
    nt === "world_lore" ||
    nt === "idea" ||
    nt === "workaround" ||
    nt === "draft" ||
    nt === "觉察" ||
    nt === "心结" ||
    nt === "思辨" ||
    nt === "伏笔" ||
    nt === "闪念" ||
    nt === "轶事" ||
    nt === "存疑" ||
    nt === "脑洞" ||
    n.layer === 2 ||
    n.layer === 3
  ) {
    return 1;
  }
  if (
    nt === "decision" ||
    nt === "scene" ||
    nt === "adr" ||
    nt === "guideline" ||
    nt === "抉择" ||
    nt === "转折" ||
    nt === "新解" ||
    nt === "名场面" ||
    n.layer === 4
  ) {
    return 2;
  }
  if (
    nt === "outcome" ||
    nt === "principle" ||
    nt === "payoff" ||
    nt === "theme" ||
    nt === "invariant" ||
    nt === "心法" ||
    nt === "家风" ||
    nt === "通识" ||
    nt === "法则" ||
    nt === "结果" ||
    n.layer >= 5
  ) {
    return 3;
  }
  return 1;
}

function segmentsProperlyIntersect2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const ccw = (p1x: number, p1y: number, p2x: number, p2y: number, p3x: number, p3y: number) =>
    (p3y - p1y) * (p2x - p1x) - (p2y - p1y) * (p3x - p1x);
  const d1 = ccw(cx, cy, dx, dy, ax, ay);
  const d2 = ccw(cx, cy, dx, dy, bx, by);
  const d3 = ccw(ax, ay, bx, by, cx, cy);
  const d4 = ccw(ax, ay, bx, by, dx, dy);
  return ((d1 > 1e-5 && d2 < -1e-5) || (d1 < -1e-5 && d2 > 1e-5)) &&
    ((d3 > 1e-5 && d4 < -1e-5) || (d3 < -1e-5 && d4 > 1e-5));
}

export function segmentIntersectsCardBox2D(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
): boolean {
  const minX = rx;
  const maxX = rx + rw;
  const minY = ry;
  const maxY = ry + rh;

  if (Math.max(x1, x2) < minX || Math.min(x1, x2) > maxX) return false;
  if (Math.max(y1, y2) < minY || Math.min(y1, y2) > maxY) return false;

  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 - minX, maxX - x1, y1 - minY, maxY - y1];

  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-8) {
      if (q[i] < 0) return false;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1;
}

export type PortSide2D = "left" | "right" | "top" | "bottom";

export interface AdaptiveEdgePortPair2D {
  sourceSide: PortSide2D;
  targetSide: PortSide2D;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
}

/**
 * Resolves the canonical 2D workflow card port pair (`sourceSide: "right" -> targetSide: "left"`):
 * - All 2D workflow node cards are wide horizontal plates (`228px × 82px`) with a dedicated Left Input
 *   terminal (`○`) and Right Output terminal (`●`).
 * - Keeping `right -> left` across all 4 layout algorithms (`dag_layered`, `chronological`, `radial_hub`,
 *   `compact_matrix`) guarantees zero port-jumping during layout morphs, zero pin-cushion clutter on top/bottom
 *   card borders, and allows `TIME`, `HUB`, and `GRID` to preserve clean Left -> Right causal flow while
 *   `computeObstacleAware2DSpline` routes inter-row connections smoothly through horizontal inter-row corridors.
 */
export function resolveAdaptive2DEdgePorts(
  sourceBox: { x: number; y: number; w: number; h: number },
  targetBox: { x: number; y: number; w: number; h: number },
  _algo: LayoutAlgorithmId = "dag_layered",
): AdaptiveEdgePortPair2D {
  return {
    sourceSide: "right",
    targetSide: "left",
    sx: sourceBox.x + sourceBox.w,
    sy: sourceBox.y + sourceBox.h * 0.5,
    tx: targetBox.x,
    ty: targetBox.y + targetBox.h * 0.5,
  };
}

function evaluateIntraTerritoryLayoutCost(
  coordByCleanId: ReadonlyMap<string, { dx: number; dy: number }>,
  intraEdges: ReadonlyArray<{ s: string; t: string }>,
  mode: "2d" | "3d",
  algo: LayoutAlgorithmId = "dag_layered",
): { crossings: number; occlusions: number; spanCost: number; totalScore: number } {
  const is3d = mode === "3d";
  const cardW = is3d ? 168 : 228;
  const cardH = is3d ? 108 : 82;
  const padX = is3d ? 4 : 8;
  const padY = is3d ? 4 : 10;

  const segments: Array<{
    s: string;
    t: string;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }> = [];

  let occlusions = 0;
  let spanCost = 0;

  for (const e of intraEdges) {
    const pS = coordByCleanId.get(e.s);
    const pT = coordByCleanId.get(e.t);
    if (!pS || !pT) continue;

    let x1: number;
    let y1: number;
    let x2: number;
    let y2: number;
    if (is3d) {
      x1 = pS.dx;
      y1 = pS.dy;
      x2 = pT.dx;
      y2 = pT.dy;
    } else {
      x1 = pS.dx + cardW;
      y1 = pS.dy + cardH * 0.5;
      x2 = pT.dx;
      y2 = pT.dy + cardH * 0.5;
    }
    segments.push({ s: e.s, t: e.t, x1, y1, x2, y2 });

    const dy = Math.abs(pT.dy - pS.dy);
    const dx = Math.abs(pT.dx - pS.dx);
    const backwardWeight = algo === "dag_layered" || algo === "chronological" ? 420 : 280;
    const sameColWeight = algo === "dag_layered" ? 110 : 45;
    const backwardPenalty =
      pS.dx > pT.dx + 12 ? backwardWeight : pS.dx >= pT.dx - 12 ? sameColWeight : 0;
    spanCost += dy * 0.9 + dx * 0.22 + backwardPenalty;

    for (const [otherId, pO] of coordByCleanId.entries()) {
      if (otherId === e.s || otherId === e.t) continue;
      const rx = is3d ? pO.dx - cardW * 0.5 - padX : pO.dx - padX;
      const ry = is3d ? pO.dy - cardH * 0.5 - padY : pO.dy - padY;
      const rw = cardW + padX * 2;
      const rh = cardH + padY * 2;
      if (segmentIntersectsCardBox2D(x1, y1, x2, y2, rx, ry, rw, rh)) {
        occlusions++;
      }
    }
  }

  let crossings = 0;
  for (let i = 0; i < segments.length; i++) {
    const a = segments[i];
    for (let j = i + 1; j < segments.length; j++) {
      const b = segments[j];
      if (a.s === b.s || a.s === b.t || a.t === b.s || a.t === b.t) continue;
      if (segmentsProperlyIntersect2D(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1, b.x2, b.y2)) {
        crossings++;
      }
    }
  }

  return {
    crossings,
    occlusions,
    spanCost,
    totalScore: crossings * 10000 + occlusions * 3800 + Math.round(spanCost),
  };
}

function enforceMinNodeSeparation(
  coords: Array<{ key: string; dx: number; dy: number; pinOrder: number }>,
  minGapX: number,
  minGapY: number,
  baseStartX: number,
  baseStartY: number,
) {
  if (coords.length <= 1) return;
  for (let pass = 0; pass < 10; pass++) {
    let movedAny = false;
    for (let i = 0; i < coords.length; i++) {
      for (let j = i + 1; j < coords.length; j++) {
        const a = coords[i];
        const b = coords[j];
        const diffX = b.dx - a.dx;
        const diffY = b.dy - a.dy;
        const absX = Math.abs(diffX);
        const absY = Math.abs(diffY);
        if (absX < minGapX && absY < minGapY) {
          const penX = minGapX - absX;
          const penY = minGapY - absY;
          // Push the later node (`b`) along the axis requiring smaller normalized shift
          if (penX / minGapX <= penY / minGapY) {
            const signX = diffX >= 0 ? 1 : -1;
            b.dx = Math.round(b.dx + signX * (penX + 4));
          } else {
            const signY = diffY >= 0 ? 1 : -1;
            b.dy = Math.round(b.dy + signY * (penY + 4));
          }
          movedAny = true;
        }
      }
    }
    if (!movedAny) break;
  }

  let minDx = Number.POSITIVE_INFINITY;
  let minDy = Number.POSITIVE_INFINITY;
  for (const c of coords) {
    minDx = Math.min(minDx, c.dx);
    minDy = Math.min(minDy, c.dy);
  }
  if (Number.isFinite(minDx) && Number.isFinite(minDy)) {
    const shiftX = minDx < baseStartX ? baseStartX - minDx : 0;
    const shiftY = minDy < baseStartY ? baseStartY - minDy : 0;
    if (shiftX !== 0 || shiftY !== 0) {
      for (const c of coords) {
        c.dx = Math.round(c.dx + shiftX);
        c.dy = Math.round(c.dy + shiftY);
      }
    }
  }
}

function computeTerritoryNodeOffsets(
  nodesInTerr: NodeSpatialLayout[],
  sceneEdges: EdgeCurveLayout[],
  algo: LayoutAlgorithmId,
  mode: "2d" | "3d",
): Map<string, { dx: number; dy: number }> {
  const result = new Map<string, { dx: number; dy: number }>();
  if (nodesInTerr.length === 0) return result;

  // Partition Mainline (`main`) baseline nodes from Counterfactual (`what-if/*`) nodes:
  // - Mainline nodes are solved independently at the top of the territory so toggling branches never shifts mainline layout.
  // - Counterfactual branches are placed into dedicated Parallel Swimlanes directly beneath the mainline baseline.
  const mainNodes = nodesInTerr.filter((n) => !n.branch_id || n.branch_id === "main");
  const whatIfNodes = nodesInTerr.filter((n) => Boolean(n.branch_id && n.branch_id !== "main"));
  if (whatIfNodes.length > 0 && mainNodes.length > 0) {
    const mainEdges = sceneEdges.filter((e) => !e.branch_id || e.branch_id === "main");
    const mainOffsets = computeTerritoryNodeOffsets(mainNodes, mainEdges, algo, mode);
    const swimlaneRes = computeWhatIfSwimlaneOffsets({
      mainOffsets,
      whatIfNodes,
      edges: sceneEdges,
      mode,
      orderedBranchIds: getOrderedWhatIfBranchIds(),
    });
    for (const [k, pos] of mainOffsets.entries()) {
      result.set(k, pos);
    }
    for (const [k, pos] of swimlaneRes.nodeOffsets.entries()) {
      result.set(k, pos);
    }
    return result;
  }

  const is3d = mode === "3d";
  const baseStartX = is3d ? 148 : 38;
  const baseStartY = is3d ? 118 : 58;
  const minGapX = is3d ? 236 : 272;
  const minGapY = is3d ? 148 : 112;

  const nodeKey = (n: NodeSpatialLayout) => `${n.node_id.replace(/^#/, "")}::${n.branch_id}`;
  const cleanIdOf = (n: NodeSpatialLayout) => n.node_id.replace(/^#/, "");

  if (pluginHost) {
    const customOffsets = pluginHost.evaluateLayoutOffsets(String(algo), {
      nodes: nodesInTerr,
      edges: sceneEdges,
      mode,
    });
    if (customOffsets) {
      for (const n of nodesInTerr) {
        const cleanId = cleanIdOf(n);
        const key = nodeKey(n);
        const pos =
          customOffsets.get(key) ?? customOffsets.get(cleanId) ?? customOffsets.get(n.node_id);
        if (pos) {
          result.set(key, { dx: Math.round(pos.dx), dy: Math.round(pos.dy) });
        }
      }
      if (result.size > 0) {
        return result;
      }
    }
  }

  // Build intra-territory adjacency, outgoing/incoming lists & degree maps
  const inTerritoryIds = new Set<string>(nodesInTerr.map(cleanIdOf));
  const incomingInTerr = new Map<string, string[]>();
  const outgoingInTerr = new Map<string, string[]>();
  const neighborsInTerr = new Map<string, string[]>();
  const degreeMap = new Map<string, number>();
  const intraEdges: Array<{ s: string; t: string }> = [];

  for (const id of inTerritoryIds) {
    incomingInTerr.set(id, []);
    outgoingInTerr.set(id, []);
    neighborsInTerr.set(id, []);
    degreeMap.set(id, 0);
  }
  for (const e of sceneEdges) {
    const s = e.source_id.replace(/^#/, "");
    const tId = e.target_id.replace(/^#/, "");
    if (degreeMap.has(s)) degreeMap.set(s, (degreeMap.get(s) ?? 0) + 1);
    if (degreeMap.has(tId)) degreeMap.set(tId, (degreeMap.get(tId) ?? 0) + 1);
    if (s !== tId && inTerritoryIds.has(s) && inTerritoryIds.has(tId)) {
      const inArr = incomingInTerr.get(tId)!;
      if (!inArr.includes(s)) {
        inArr.push(s);
        intraEdges.push({ s, t: tId });
      }
      const outArr = outgoingInTerr.get(s)!;
      if (!outArr.includes(tId)) outArr.push(tId);
      const nbS = neighborsInTerr.get(s)!;
      if (!nbS.includes(tId)) nbS.push(tId);
      const nbT = neighborsInTerr.get(tId)!;
      if (!nbT.includes(s)) nbT.push(s);
    }
  }

  const placedCoords: Array<{
    key: string;
    cleanId: string;
    branchId: string;
    colGroup: number;
    dx: number;
    dy: number;
    pinOrder: number;
  }> = [];

  if (algo === "dag_layered") {
    // 1. Semantic causal tier (0..3) refined by intra-territory directed edges up to tier 5
    const tierByCleanId = new Map<string, number>();
    for (const n of nodesInTerr) {
      tierByCleanId.set(cleanIdOf(n), resolveSemanticCausalTier(n));
    }
    for (let pass = 0; pass < 5; pass++) {
      for (const n of nodesInTerr) {
        const cid = cleanIdOf(n);
        const curTier = tierByCleanId.get(cid) ?? 1;
        const parents = incomingInTerr.get(cid) ?? [];
        for (const pId of parents) {
          const pTier = tierByCleanId.get(pId) ?? 0;
          // Guard against 2-cycles pushing both nodes to max tier
          const isMutualCycle = (incomingInTerr.get(pId) ?? []).includes(cid);
          if (!isMutualCycle && curTier <= pTier && pTier < 5) {
            tierByCleanId.set(cid, Math.min(5, pTier + 1));
          }
        }
      }
    }

    // 2. Group nodes by causal column
    const rawCols = new Map<number, Array<{ n: NodeSpatialLayout; docIdx: number }>>();
    nodesInTerr.forEach((n, docIdx) => {
      const tVal = tierByCleanId.get(cleanIdOf(n)) ?? 1;
      const list = rawCols.get(tVal) ?? [];
      list.push({ n, docIdx });
      rawCols.set(tVal, list);
    });
    const sortedTiers = Array.from(rawCols.keys()).sort((a, b) => a - b);

    // Max rows per column before splitting into an adjacent sub-column so columns stay balanced
    const maxRowsPerCol =
      sortedTiers.length === 1 && nodesInTerr.length >= 3
        ? 2
        : nodesInTerr.length <= 9
          ? 3
          : nodesInTerr.length <= 20
            ? 4
            : 5;

    const finalColumns: Array<Array<{ n: NodeSpatialLayout; docIdx: number }>> = [];
    for (const tVal of sortedTiers) {
      const group = rawCols.get(tVal)!;
      const tierMemberIds = new Set(group.map((g) => cleanIdOf(g.n)));
      // Sort intra-tier parents before intra-tier children when splitting a large tier into sub-columns
      group.sort((a, b) => {
        const branchCmp = (a.n.branch_id === "main" ? 0 : 1) - (b.n.branch_id === "main" ? 0 : 1);
        if (branchCmp !== 0) return branchCmp;
        const idA = cleanIdOf(a.n);
        const idB = cleanIdOf(b.n);
        if ((incomingInTerr.get(idB) ?? []).includes(idA)) return -1;
        if ((incomingInTerr.get(idA) ?? []).includes(idB)) return 1;
        const intraInA = (incomingInTerr.get(idA) ?? []).filter((p) => tierMemberIds.has(p)).length;
        const intraInB = (incomingInTerr.get(idB) ?? []).filter((p) => tierMemberIds.has(p)).length;
        if (intraInA !== intraInB) return intraInA - intraInB;
        return a.docIdx - b.docIdx;
      });

      for (let start = 0; start < group.length; start += maxRowsPerCol) {
        finalColumns.push(group.slice(start, start + maxRowsPerCol));
      }
    }

    // 3. Multi-Pass Bi-Directional Sugiyama Barycenter Sweep (Forward 0 -> K-1 & Backward K-1 -> 0)
    const assignedPos = new Map<string, { col: number; row: number; normY: number }>();
    const syncAssignedPos = () => {
      finalColumns.forEach((col, cIdx) => {
        const len = col.length;
        col.forEach((item, rIdx) => {
          assignedPos.set(cleanIdOf(item.n), {
            col: cIdx,
            row: rIdx,
            normY: len <= 1 ? 0.5 : rIdx / (len - 1),
          });
        });
      });
    };
    syncAssignedPos();

    const computeBarycenterForNode = (
      cid: string,
      curCol: number,
      preferUpstream: boolean,
    ): number | null => {
      let weightedSum = 0;
      let totalWeight = 0;
      const parents = incomingInTerr.get(cid) ?? [];
      const children = outgoingInTerr.get(cid) ?? [];

      for (const pId of parents) {
        const pos = assignedPos.get(pId);
        if (!pos) continue;
        const w = pos.col < curCol ? (preferUpstream ? 1.0 : 0.45) : 0.25;
        weightedSum += pos.normY * w;
        totalWeight += w;
      }
      for (const chId of children) {
        const pos = assignedPos.get(chId);
        if (!pos) continue;
        const w = pos.col > curCol ? (!preferUpstream ? 1.0 : 0.45) : 0.25;
        weightedSum += pos.normY * w;
        totalWeight += w;
      }
      return totalWeight > 0 ? weightedSum / totalWeight : null;
    };

    for (let sweep = 0; sweep < 4; sweep++) {
      // Forward pass (Left -> Right)
      for (let c = 0; c < finalColumns.length; c++) {
        const col = finalColumns[c];
        if (col.length <= 1) continue;
        col.sort((a, b) => {
          const branchCmp =
            (a.n.branch_id === "main" ? 0 : 1) - (b.n.branch_id === "main" ? 0 : 1);
          if (branchCmp !== 0) return branchCmp;
          const bA = computeBarycenterForNode(cleanIdOf(a.n), c, true);
          const bB = computeBarycenterForNode(cleanIdOf(b.n), c, true);
          if (bA !== null && bB !== null && Math.abs(bA - bB) > 0.01) {
            return bA - bB;
          }
          return a.docIdx - b.docIdx;
        });
        syncAssignedPos();
      }

      // Backward pass (Right -> Left)
      for (let c = finalColumns.length - 1; c >= 0; c--) {
        const col = finalColumns[c];
        if (col.length <= 1) continue;
        col.sort((a, b) => {
          const branchCmp =
            (a.n.branch_id === "main" ? 0 : 1) - (b.n.branch_id === "main" ? 0 : 1);
          if (branchCmp !== 0) return branchCmp;
          const bA = computeBarycenterForNode(cleanIdOf(a.n), c, false);
          const bB = computeBarycenterForNode(cleanIdOf(b.n), c, false);
          if (bA !== null && bB !== null && Math.abs(bA - bB) > 0.01) {
            return bA - bB;
          }
          return a.docIdx - b.docIdx;
        });
        syncAssignedPos();
      }
    }

    const stepX = is3d ? 264 : 286;
    const stepY = is3d ? 162 : 122;
    const maxRows = Math.max(1, ...finalColumns.map((col) => col.length));

    finalColumns.forEach((colItems, colIdx) => {
      const centerOffY = ((maxRows - colItems.length) * stepY) * 0.5;
      const staggerY = (colIdx % 2) * (is3d ? 20 : 16);
      colItems.forEach((item, rowInCol) => {
        const dx = Math.round(baseStartX + colIdx * stepX);
        const dy = Math.round(baseStartY + centerOffY + rowInCol * stepY + staggerY);
        placedCoords.push({
          key: nodeKey(item.n),
          cleanId: cleanIdOf(item.n),
          branchId: item.n.branch_id,
          colGroup: colIdx,
          dx,
          dy,
          pinOrder: colIdx * 100 + rowInCol,
        });
      });
    });
  } else if (algo === "chronological") {
    // Left -> Right Chronological Time Columns (`TIME`):
    // - Never reverses odd rows right-to-left (which would force Left-Input / Right-Output 2D cards into backward loops).
    // - For small territories (`<= 5` nodes): places nodes in a single Left -> Right chronological stream (`col = 0 .. N-1`)
    //   with vertical `Y` stepped by semantic causal tier + alternating wave (`>= 54px` vertical separation between consecutive
    //   columns) so skip-edges (`col 0 -> col 2`) pass cleanly above/below intermediate cards.
    // - For larger territories (`> 5` nodes): partitions chronological nodes into Left -> Right Time Window Columns
    //   (`col = Math.floor(rank / rowsPerCol)`), stacking events within each time window vertically (`row = rank % rowsPerCol`)
    //   and aligning rows by barycenter so every cross-window edge flows strictly Left -> Right!
    const sorted = nodesInTerr
      .map((n, docIdx) => ({ n, docIdx }))
      .sort((a, b) => {
        const branchCmp = (a.n.branch_id === "main" ? 0 : 1) - (b.n.branch_id === "main" ? 0 : 1);
        if (branchCmp !== 0) return branchCmp;
        const etA = a.n.event_time ?? "9999-99-99";
        const etB = b.n.event_time ?? "9999-99-99";
        if (etA !== etB) return etA.localeCompare(etB);
        if (a.n.recorded_at !== b.n.recorded_at) {
          return a.n.recorded_at.localeCompare(b.n.recorded_at);
        }
        return a.docIdx - b.docIdx;
      });

    if (sorted.length <= 5) {
      const stepX = is3d ? 268 : 288;
      const tierStepY = is3d ? 44 : 38;
      const waveStepY = is3d ? 38 : 34;
      sorted.forEach((item, rank) => {
        const tier = resolveSemanticCausalTier(item.n);
        const wave = (rank % 2 === 0 ? 0 : 1) * waveStepY + (rank % 3 === 2 ? -18 : 0);
        const dx = Math.round(baseStartX + rank * stepX);
        const dy = Math.round(baseStartY + tier * tierStepY + wave);
        placedCoords.push({
          key: nodeKey(item.n),
          cleanId: cleanIdOf(item.n),
          branchId: item.n.branch_id,
          colGroup: rank,
          dx,
          dy,
          pinOrder: rank,
        });
      });
    } else {
      const numCols = Math.min(5, Math.max(3, Math.ceil(Math.sqrt(sorted.length * 1.6))));
      const rowsPerCol = Math.max(2, Math.ceil(sorted.length / numCols));
      const timeColumns: Array<Array<{ n: NodeSpatialLayout; docIdx: number; chronoRank: number }>> = [];
      for (let start = 0; start < sorted.length; start += rowsPerCol) {
        const slice = sorted.slice(start, start + rowsPerCol).map((it, idx) => ({
          ...it,
          chronoRank: start + idx,
        }));
        // Ensure any intra-column parent sits above its intra-column child
        slice.sort((a, b) => {
          const idA = cleanIdOf(a.n);
          const idB = cleanIdOf(b.n);
          if ((incomingInTerr.get(idB) ?? []).includes(idA)) return -1;
          if ((incomingInTerr.get(idA) ?? []).includes(idB)) return 1;
          return a.chronoRank - b.chronoRank;
        });
        timeColumns.push(slice);
      }

      const stepX = is3d ? 268 : 288;
      const stepY = is3d ? 164 : 134;
      const maxRows = Math.max(1, ...timeColumns.map((c) => c.length));

      timeColumns.forEach((colItems, colIdx) => {
        const centerOffY = ((maxRows - colItems.length) * stepY) * 0.5;
        const staggerY = (colIdx % 2) * (is3d ? 24 : 20);
        colItems.forEach((item, rowInCol) => {
          placedCoords.push({
            key: nodeKey(item.n),
            cleanId: cleanIdOf(item.n),
            branchId: item.n.branch_id,
            colGroup: colIdx,
            dx: Math.round(baseStartX + colIdx * stepX),
            dy: Math.round(baseStartY + centerOffY + rowInCol * stepY + staggerY),
            pinOrder: item.chronoRank,
          });
        });
      });
    }
  } else if (algo === "radial_hub") {
    // Polarized Causal Hub-and-Spoke (`HUB`):
    // - Places the highest-degree/salience Hub node (`degreeSorted[0]`) at the central focal origin `(0, 0)`.
    // - Partitions satellite nodes into a Left Upstream Radial Arc (`dx < 0`) and Right Downstream Radial Arc (`dx > 0`)
    //   based on causal direction relative to the hub:
    //   - Upstream causes/inputs (`sat -> hub`) sit on the Left Arc so their `right -> left` splines flow straight into the hub's left input port.
    //   - Downstream effects/actions (`hub -> sat`) sit on the Right Arc so `hub -> sat` spokes fan out cleanly from the hub's right output port without ever wrapping backward across the hub card!
    const degreeSorted = nodesInTerr
      .map((n, docIdx) => ({
        n,
        docIdx,
        deg: degreeMap.get(cleanIdOf(n)) ?? 0,
      }))
      .sort((a, b) => {
        const branchCmp = (a.n.branch_id === "main" ? 0 : 1) - (b.n.branch_id === "main" ? 0 : 1);
        if (branchCmp !== 0) return branchCmp;
        if (b.deg !== a.deg) return b.deg - a.deg;
        if (b.n.layer !== a.n.layer) return b.n.layer - a.n.layer;
        return a.docIdx - b.docIdx;
      });

    if (degreeSorted.length === 1) {
      placedCoords.push({
        key: nodeKey(degreeSorted[0].n),
        cleanId: cleanIdOf(degreeSorted[0].n),
        branchId: degreeSorted[0].n.branch_id,
        colGroup: 0,
        dx: baseStartX + (is3d ? 110 : 80),
        dy: baseStartY + (is3d ? 70 : 50),
        pinOrder: 0,
      });
    } else {
      const hubItem = degreeSorted[0];
      const hubId = cleanIdOf(hubItem.n);
      const hubTier = resolveSemanticCausalTier(hubItem.n);
      const hubParents = new Set(incomingInTerr.get(hubId) ?? []);
      const hubChildren = new Set(outgoingInTerr.get(hubId) ?? []);

      placedCoords.push({
        key: nodeKey(hubItem.n),
        cleanId: hubId,
        branchId: hubItem.n.branch_id,
        colGroup: 0,
        dx: 0,
        dy: 0,
        pinOrder: 0,
      });

      // Cluster satellites by neighbor walk so connected satellites sit adjacent on their radial arc
      const rawSatellites = degreeSorted.slice(1);
      const satByCleanId = new Map(rawSatellites.map((item) => [cleanIdOf(item.n), item]));
      const visitedSatIds = new Set<string>();
      const satellites: typeof rawSatellites = [];

      for (const seed of rawSatellites) {
        const seedId = cleanIdOf(seed.n);
        if (visitedSatIds.has(seedId)) continue;
        const queue = [seed];
        visitedSatIds.add(seedId);
        while (queue.length > 0) {
          const cur = queue.shift()!;
          satellites.push(cur);
          const nbs = (neighborsInTerr.get(cleanIdOf(cur.n)) ?? [])
            .map((nbId) => satByCleanId.get(nbId))
            .filter(
              (nb): nb is (typeof rawSatellites)[number] =>
                Boolean(nb) &&
                !visitedSatIds.has(cleanIdOf(nb!.n)) &&
                (nb!.n.branch_id === "main") === (cur.n.branch_id === "main"),
            );
          for (const nb of nbs) {
            visitedSatIds.add(cleanIdOf(nb.n));
            queue.push(nb);
          }
        }
      }

      const upstreamSats: typeof satellites = [];
      const downstreamSats: typeof satellites = [];

      for (const sat of satellites) {
        const sid = cleanIdOf(sat.n);
        const sTier = resolveSemanticCausalTier(sat.n);
        const isParentOfHub = hubParents.has(sid) && !hubChildren.has(sid);
        const isChildOfHub = hubChildren.has(sid);
        if (isParentOfHub) {
          upstreamSats.push(sat);
        } else if (isChildOfHub) {
          downstreamSats.push(sat);
        } else if (sTier < hubTier) {
          upstreamSats.push(sat);
        } else if (sTier > hubTier) {
          downstreamSats.push(sat);
        } else if (upstreamSats.length < downstreamSats.length) {
          upstreamSats.push(sat);
        } else {
          downstreamSats.push(sat);
        }
      }

      // If all satellites fell on the right side and none are direct children of the hub (`hub -> sat`),
      // balance the earliest satellites onto the Left Arc so the hub sits in the middle.
      if (
        upstreamSats.length === 0 &&
        downstreamSats.length >= 2 &&
        downstreamSats.every((s) => !hubChildren.has(cleanIdOf(s.n)))
      ) {
        const moveCount = Math.floor(downstreamSats.length / 2);
        upstreamSats.push(...downstreamSats.splice(0, moveCount));
      }

      const placeArc = (
        arcNodes: typeof satellites,
        sideSign: -1 | 1,
        baseOrderOffset: number,
      ) => {
        if (arcNodes.length === 0) return;
        // Sort within arc so any intra-arc parent sits above its intra-arc child
        const arcMemberIds = new Set(arcNodes.map((a) => cleanIdOf(a.n)));
        arcNodes.sort((a, b) => {
          const idA = cleanIdOf(a.n);
          const idB = cleanIdOf(b.n);
          if ((incomingInTerr.get(idB) ?? []).includes(idA)) return -1;
          if ((incomingInTerr.get(idA) ?? []).includes(idB)) return 1;
          const inA = (incomingInTerr.get(idA) ?? []).filter((p) => arcMemberIds.has(p)).length;
          const inB = (incomingInTerr.get(idB) ?? []).filter((p) => arcMemberIds.has(p)).length;
          if (inA !== inB) return inA - inB;
          return a.docIdx - b.docIdx;
        });

        let cursor = 0;
        let ringIdx = 1;
        while (cursor < arcNodes.length) {
          const arcCap = 4 + (ringIdx - 1) * 2;
          const slice = arcNodes.slice(cursor, cursor + arcCap);
          cursor += slice.length;
          const count = slice.length;

          const baseRx = (is3d ? 286 : 324) + (ringIdx - 1) * (is3d ? 262 : 296);
          const stepY = is3d ? 162 : 128;
          const halfSpan = (count - 1) * 0.5;

          slice.forEach((item, idxInArc) => {
            const normIdx = count <= 1 ? 0 : (idxInArc - halfSpan) / Math.max(1, halfSpan);
            const curvePullX =
              count <= 1 ? 0 : Math.round((1 - normIdx * normIdx) * (is3d ? 38 : 34));
            const staggerY = count === 1 ? (ringIdx % 2 === 1 ? -18 : 18) : 0;
            const dx = sideSign * (baseRx + curvePullX);
            const dy = Math.round((idxInArc - halfSpan) * stepY + staggerY);
            placedCoords.push({
              key: nodeKey(item.n),
              cleanId: cleanIdOf(item.n),
              branchId: item.n.branch_id,
              colGroup: sideSign * ringIdx,
              dx,
              dy,
              pinOrder: baseOrderOffset + ringIdx * 100 + idxInArc + 1,
            });
          });
          ringIdx++;
        }
      };

      placeArc(upstreamSats, -1, 100);
      placeArc(downstreamSats, 1, 500);

      // Normalize radial coordinates so top-left starts cleanly at (baseStartX, baseStartY)
      let minDx = Number.POSITIVE_INFINITY;
      let minDy = Number.POSITIVE_INFINITY;
      for (const c of placedCoords) {
        minDx = Math.min(minDx, c.dx);
        minDy = Math.min(minDy, c.dy);
      }
      for (const c of placedCoords) {
        c.dx = Math.round(c.dx - minDx + baseStartX);
        c.dy = Math.round(c.dy - minDy + baseStartY);
      }
    }
  } else {
    // `compact_matrix` (`GRID`): Left -> Right, Top -> Bottom Corridor Matrix
    // - Never reverses odd rows right-to-left (preserving canonical Left -> Right card flow within every row).
    // - Orders nodes within each row so any intra-row edge `u -> v` has `col(u) < col(v)`.
    // - Uses generous inter-row vertical spacing (`stepY = 138` in 2D -> `56px` empty horizontal corridor between `82px`-tall cards)
    //   and subtle column stagger so inter-row connections glide cleanly through the horizontal corridor between rows.
    const docOrdered = nodesInTerr
      .map((n, docIdx) => ({
        n,
        docIdx,
        inDeg: (incomingInTerr.get(cleanIdOf(n)) ?? []).length,
        tier: resolveSemanticCausalTier(n),
      }))
      .sort((a, b) => {
        const branchCmp = (a.n.branch_id === "main" ? 0 : 1) - (b.n.branch_id === "main" ? 0 : 1);
        if (branchCmp !== 0) return branchCmp;
        if (a.tier !== b.tier) return a.tier - b.tier;
        if (a.inDeg !== b.inDeg) return a.inDeg - b.inDeg;
        return a.docIdx - b.docIdx;
      });

    const nodeByCleanId = new Map(docOrdered.map((item) => [cleanIdOf(item.n), item]));
    const visitedGridIds = new Set<string>();
    const topoWalked: typeof docOrdered = [];

    for (const seed of docOrdered) {
      const seedId = cleanIdOf(seed.n);
      if (visitedGridIds.has(seedId)) continue;
      const queue = [seed];
      visitedGridIds.add(seedId);
      while (queue.length > 0) {
        const cur = queue.shift()!;
        topoWalked.push(cur);
        const curId = cleanIdOf(cur.n);
        const nextIds = [
          ...(outgoingInTerr.get(curId) ?? []),
          ...(neighborsInTerr.get(curId) ?? []),
        ];
        for (const nbId of nextIds) {
          const nbItem = nodeByCleanId.get(nbId);
          if (
            nbItem &&
            !visitedGridIds.has(nbId) &&
            (nbItem.n.branch_id === "main") === (cur.n.branch_id === "main")
          ) {
            visitedGridIds.add(nbId);
            queue.push(nbItem);
          }
        }
      }
    }

    const cols =
      topoWalked.length <= 1 ? 1 : topoWalked.length <= 4 ? 2 : topoWalked.length <= 12 ? 3 : 4;
    const stepX = is3d ? 256 : 284;
    const stepY = is3d ? 168 : 138;

    for (let rowStart = 0; rowStart < topoWalked.length; rowStart += cols) {
      const rowIdx = Math.floor(rowStart / cols);
      const rowSlice = topoWalked.slice(rowStart, rowStart + cols);
      const rowMemberIds = new Set(rowSlice.map((it) => cleanIdOf(it.n)));
      // Ensure intra-row edges always point Left -> Right (`col(u) < col(v)`)
      rowSlice.sort((a, b) => {
        const idA = cleanIdOf(a.n);
        const idB = cleanIdOf(b.n);
        if ((incomingInTerr.get(idB) ?? []).includes(idA)) return -1;
        if ((incomingInTerr.get(idA) ?? []).includes(idB)) return 1;
        const inA = (incomingInTerr.get(idA) ?? []).filter((p) => rowMemberIds.has(p)).length;
        const inB = (incomingInTerr.get(idB) ?? []).filter((p) => rowMemberIds.has(p)).length;
        if (inA !== inB) return inA - inB;
        if (a.tier !== b.tier) return a.tier - b.tier;
        return a.docIdx - b.docIdx;
      });

      rowSlice.forEach((item, colIdx) => {
        const staggerY = (colIdx % 2) * (is3d ? 18 : 14);
        placedCoords.push({
          key: nodeKey(item.n),
          cleanId: cleanIdOf(item.n),
          branchId: item.n.branch_id,
          colGroup: rowIdx + 1,
          dx: Math.round(baseStartX + colIdx * stepX),
          dy: Math.round(baseStartY + rowIdx * stepY + staggerY),
          pinOrder: rowStart + colIdx,
        });
      });
    }
  }

  // 4. Local Transpose & Slot-Swap Crossing/Occlusion Minimization Pass (for DAG columns, Time columns, Radial arcs, and Matrix rows)
  if (intraEdges.length > 0 && placedCoords.length >= 3) {
    const coordByCleanId = new Map<string, { dx: number; dy: number }>();
    for (const c of placedCoords) {
      coordByCleanId.set(c.cleanId, { dx: c.dx, dy: c.dy });
    }
    let bestEval = evaluateIntraTerritoryLayoutCost(coordByCleanId, intraEdges, mode, algo);

    for (let pass = 0; pass < 4 && bestEval.totalScore > 0; pass++) {
      let improved = false;
      for (let i = 0; i < placedCoords.length; i++) {
        for (let j = i + 1; j < placedCoords.length; j++) {
          const a = placedCoords[i];
          const b = placedCoords[j];
          // Preserve column/arc/row assignment and main vs what-if branch grouping
          if (a.colGroup !== b.colGroup) continue;
          if ((a.branchId === "main") !== (b.branchId === "main")) continue;

          // Test swapping slots (dx, dy) between node `a` and node `b`
          const tmpX = a.dx;
          const tmpY = a.dy;
          a.dx = b.dx;
          a.dy = b.dy;
          b.dx = tmpX;
          b.dy = tmpY;
          coordByCleanId.set(a.cleanId, { dx: a.dx, dy: a.dy });
          coordByCleanId.set(b.cleanId, { dx: b.dx, dy: b.dy });

          const candEval = evaluateIntraTerritoryLayoutCost(
            coordByCleanId,
            intraEdges,
            mode,
            algo,
          );
          if (candEval.totalScore < bestEval.totalScore) {
            bestEval = candEval;
            improved = true;
          } else {
            // Revert swap
            b.dx = a.dx;
            b.dy = a.dy;
            a.dx = tmpX;
            a.dy = tmpY;
            coordByCleanId.set(a.cleanId, { dx: a.dx, dy: a.dy });
            coordByCleanId.set(b.cleanId, { dx: b.dx, dy: b.dy });
          }
        }
      }
      if (!improved) break;
    }

    // 5. Skip-Layer Corridor Nudge: if a long edge still passes directly over an intermediate node,
    // test nudging that intermediate node vertically out of the edge's line of sight
    if (bestEval.occlusions > 0) {
      const nudgeCandidates = is3d ? [-74, 74] : [-58, 58];
      for (const item of placedCoords) {
        const origDy = item.dy;
        for (const deltaY of nudgeCandidates) {
          item.dy = origDy + deltaY;
          coordByCleanId.set(item.cleanId, { dx: item.dx, dy: item.dy });
          const candEval = evaluateIntraTerritoryLayoutCost(
            coordByCleanId,
            intraEdges,
            mode,
            algo,
          );
          if (
            candEval.occlusions < bestEval.occlusions &&
            candEval.crossings <= bestEval.crossings
          ) {
            bestEval = candEval;
            break;
          } else {
            item.dy = origDy;
            coordByCleanId.set(item.cleanId, { dx: item.dx, dy: origDy });
          }
        }
      }
    }
  }

  // Final deterministic separation pass so zero nodes ever overlap in any layout
  enforceMinNodeSeparation(placedCoords, minGapX, minGapY, baseStartX, baseStartY);

  for (const c of placedCoords) {
    result.set(c.key, { dx: c.dx, dy: c.dy });
  }
  return result;
}

function computeTerritoryIntrinsicBounds(
  offsets: Array<{ dx: number; dy: number }>,
  mode: "2d" | "3d",
  paddingPreset: "compact" | "standard" | "spacious",
): TerritoryIntrinsicBounds {
  const padCfg = getTerritoryPaddingConfig(mode, paddingPreset);
  const CARD_W = 228;
  const CARD_H = 82;
  if (offsets.length === 0) {
    const w = mode === "3d" ? 640 : 540;
    const h = mode === "3d" ? 360 : 260;
    return { localMinX: 0, localMinY: 0, localMaxX: w, localMaxY: h, width: w, height: h };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const pt of offsets) {
    if (mode === "2d") {
      minX = Math.min(minX, pt.dx - padCfg.padX);
      minY = Math.min(minY, pt.dy - padCfg.padTop);
      maxX = Math.max(maxX, pt.dx + CARD_W + padCfg.padX);
      maxY = Math.max(maxY, pt.dy + CARD_H + padCfg.padBottom);
    } else {
      minX = Math.min(minX, pt.dx - 84 - padCfg.padX);
      minY = Math.min(minY, pt.dy - 56 - padCfg.padTop);
      maxX = Math.max(maxX, pt.dx + 84 + padCfg.padX);
      maxY = Math.max(maxY, pt.dy + 52 + padCfg.padBottom);
    }
  }

  const clampedMaxX = Math.max(minX + (mode === "3d" ? 220 : 280), maxX);
  const clampedMaxY = Math.max(minY + (mode === "3d" ? 160 : 180), maxY);
  return {
    localMinX: minX,
    localMinY: minY,
    localMaxX: clampedMaxX,
    localMaxY: clampedMaxY,
    width: clampedMaxX - minX,
    height: clampedMaxY - minY,
  };
}

function enforceTerritoryAABBNonOverlap(
  items: Array<{
    id: string;
    originX: number;
    originY: number;
    bounds: TerritoryIntrinsicBounds;
  }>,
  interGapX: number,
  interGapY: number,
) {
  if (items.length <= 1) return;
  for (let pass = 0; pass < 12; pass++) {
    let movedAny = false;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        const aMinX = a.originX + a.bounds.localMinX;
        const aMaxX = a.originX + a.bounds.localMaxX;
        const aMinY = a.originY + a.bounds.localMinY;
        const aMaxY = a.originY + a.bounds.localMaxY;

        const bMinX = b.originX + b.bounds.localMinX;
        const bMaxX = b.originX + b.bounds.localMaxX;
        const bMinY = b.originY + b.bounds.localMinY;
        const bMaxY = b.originY + b.bounds.localMaxY;

        const penRight = aMaxX + interGapX - bMinX;
        const penLeft = bMaxX + interGapX - aMinX;
        const penDown = aMaxY + interGapY - bMinY;
        const penUp = bMaxY + interGapY - aMinY;

        if (penRight > 0 && penLeft > 0 && penDown > 0 && penUp > 0) {
          const aCenterX = (aMinX + aMaxX) * 0.5;
          const bCenterX = (bMinX + bMaxX) * 0.5;
          const aCenterY = (aMinY + aMaxY) * 0.5;
          const bCenterY = (bMinY + bMaxY) * 0.5;
          const shiftX = bCenterX >= aCenterX ? penRight : -penLeft;
          const shiftY = bCenterY >= aCenterY ? penDown : -penUp;

          if (Math.abs(shiftX) <= Math.abs(shiftY)) {
            b.originX = Math.round(b.originX + shiftX);
          } else {
            b.originY = Math.round(b.originY + shiftY);
          }
          movedAny = true;
        }
      }
    }
    if (!movedAny) break;
  }
}

interface CanonicalSpatialLayoutCacheEntry {
  vaultFilesRef: VaultFileEntry[];
  sceneNodesRef: NodeSpatialLayout[];
  sceneEdgesRef: EdgeCurveLayout[];
  nodeCount: number;
  edgeCount: number;
  fileCount: number;
  placedTerritories: Array<{
    vf: VaultFileEntry;
    id: string;
    originX: number;
    originY: number;
    bounds: TerritoryIntrinsicBounds;
  }>;
  nodeOffsets: Map<string, { dx: number; dy: number }>;
  territoryBounds: Map<string, TerritoryIntrinsicBounds>;
}

const canonicalSpatialLayoutCache = new Map<string, CanonicalSpatialLayoutCacheEntry>();

/**
 * Unified, deterministic multi-algorithm spatial layout solver (`dag_layered`, `chronological`,
 * `radial_hub`, `compact_matrix`) for both `2d` and `3d` modes:
 * 1. Solves intra-territory node offsets (`nodeOffsets`) with full awareness of sibling nodes,
 *    causal edges, semantic layers, and minimum AABB clearance (zero node-on-node overlap).
 * 2. Computes each territory's exact intrinsic bounding box (`territoryBounds`) from its nodes + padding.
 * 3. Positions territory islands (`territories`) using their true dimensions and an AABB separation
 *    pass so no two territories ever overlap in any layout mode.
 * 4. Memoizes canonical layout results by `(projectId, mode, algo, paddingPreset, activeBranchId, includeAllWhatIfBranches)`
 *    so 60–120fps render frames are O(1) cache hits when scene topology is unchanged.
 */
export function computeProjectSpatialLayout(options?: {
  mode?: "2d" | "3d";
  algo?: LayoutAlgorithmId;
  vaultFiles?: VaultFileEntry[];
  sceneNodes?: NodeSpatialLayout[];
  sceneEdges?: EdgeCurveLayout[];
  paddingPreset?: "compact" | "standard" | "spacious";
  activeBranchId?: string;
  includeAllWhatIfBranches?: boolean;
  territoryOffsetMap?: Map<string, { dx: number; dy: number }>;
  projectId?: string;
}): ProjectSpatialLayoutResult {
  const mode = options?.mode ?? activeViewMode;
  const algo = options?.algo ?? activeLayoutAlgo;
  const vaultFiles = options?.vaultFiles ?? SNAP?.vault_files ?? [];
  const rawSceneNodes = options?.sceneNodes ?? SNAP?.scene?.nodes ?? [];
  const rawSceneEdges = options?.sceneEdges ?? SNAP?.scene?.edges ?? [];
  const paddingPreset = options?.paddingPreset ?? activeTerritoryPadding;
  const activeBranchId = options?.activeBranchId ?? SNAP?.active_branch_id ?? "main";
  const includeAllWhatIfBranches = options?.includeAllWhatIfBranches ?? showAllWhatIfBranches;
  const territoryOffsetMap = options?.territoryOffsetMap ?? customTerritoryOffsetMap;
  const projectId = options?.projectId ?? SNAP?.active_project_id ?? "default";

  const territories = new Map<string, TerritoryLayoutInfo>();

  const files = vaultFiles.filter((f) => f.kind !== "source");
  if (files.length === 0) {
    return {
      territories,
      nodeOffsets: new Map<string, { dx: number; dy: number }>(),
      territoryBounds: new Map<string, TerritoryIntrinsicBounds>(),
    };
  }

  const cacheKey = `${projectId}::${mode}::${algo}::${paddingPreset}::${activeBranchId}::${includeAllWhatIfBranches ? 1 : 0}`;
  const cached = canonicalSpatialLayoutCache.get(cacheKey);
  if (
    cached &&
    cached.vaultFilesRef === vaultFiles &&
    cached.sceneNodesRef === rawSceneNodes &&
    cached.sceneEdgesRef === rawSceneEdges &&
    cached.fileCount === files.length &&
    cached.nodeCount === rawSceneNodes.length &&
    cached.edgeCount === rawSceneEdges.length
  ) {
    for (const item of cached.placedTerritories) {
      const customKey = `${projectId}::${algo}::${mode}::${item.vf.id}`;
      const customOffset = territoryOffsetMap.get(customKey);
      territories.set(item.vf.id, {
        case_id: item.vf.id,
        rel_path: item.vf.rel_path,
        title: item.vf.title,
        kind: item.vf.kind,
        originX: item.originX + (customOffset?.dx ?? 0),
        originY: item.originY + (customOffset?.dy ?? 0),
      });
    }
    return {
      territories,
      nodeOffsets: cached.nodeOffsets,
      territoryBounds: cached.territoryBounds,
    };
  }

  const filteredScene = filterAndOverlayCounterfactualScene(
    rawSceneNodes,
    rawSceneEdges,
    activeBranchId,
    includeAllWhatIfBranches,
  );
  const sceneNodes = filteredScene.renderableNodes;
  const sceneEdges = filteredScene.renderableEdges;

  const nodeOffsets = new Map<string, { dx: number; dy: number }>();
  const territoryBounds = new Map<string, TerritoryIntrinsicBounds>();

  const fileById = new Map<string, VaultFileEntry>();
  const nodesByTerritory = new Map<string, NodeSpatialLayout[]>();
  for (const vf of files) {
    fileById.set(vf.id, vf);
    nodesByTerritory.set(vf.id, []);
  }

  for (const n of sceneNodes) {
    if (!shouldShowNodeInBranchView(n.branch_id, activeBranchId, includeAllWhatIfBranches)) {
      continue;
    }
    let territoryKey = n.case_id;
    if (!fileById.has(territoryKey)) {
      const matched = files.find(
        (tItem) =>
          tItem.id === n.case_id ||
          (tItem.kind === "principle" && (n.layer === 5 || n.node_type === "principle")),
      );
      if (matched) {
        territoryKey = matched.id;
      }
    }
    if (!nodesByTerritory.has(territoryKey)) continue;
    nodesByTerritory.get(territoryKey)!.push(n);
  }

  // Omit 0-node documents (e.g. empty `principles/core-principles.md` or empty draft `cases/*.md`)
  // from spatial canvas layout so ghost 0-node islands never waste canvas space or skew Fit View.
  // Empty documents remain accessible in Left Sidebar & Panorama and materialize once a node is added.
  const populatedFiles = files.filter((vf) => (nodesByTerritory.get(vf.id)?.length ?? 0) > 0);
  if (populatedFiles.length === 0) {
    return {
      territories,
      nodeOffsets: new Map<string, { dx: number; dy: number }>(),
      territoryBounds: new Map<string, TerritoryIntrinsicBounds>(),
    };
  }

  // 1. Solve intra-territory node positions and intrinsic bounding box for each populated territory
  for (const vf of populatedFiles) {
    const terrNodes = nodesByTerritory.get(vf.id) ?? [];
    const terrNodeMap = computeTerritoryNodeOffsets(terrNodes, sceneEdges, algo, mode);
    for (const [k, pos] of terrNodeMap.entries()) {
      nodeOffsets.set(k, pos);
    }
    const intrinsic = computeTerritoryIntrinsicBounds(
      Array.from(terrNodeMap.values()),
      mode,
      paddingPreset,
    );
    territoryBounds.set(vf.id, intrinsic);
  }

  // 2. Solve inter-territory origins using actual territory widths & heights
  const is3d = mode === "3d";
  const interGapX = is3d ? 136 : 104;
  const interGapY = is3d ? 124 : 92;
  const placedTerritories: Array<{
    vf: VaultFileEntry;
    id: string;
    originX: number;
    originY: number;
    bounds: TerritoryIntrinsicBounds;
  }> = [];

  if (algo === "dag_layered") {
    const caseFiles = populatedFiles.filter((f) => f.kind !== "principle");
    const principleFiles = populatedFiles.filter((f) => f.kind === "principle");

    const caseCols = Math.min(2, Math.max(1, caseFiles.length));
    const caseRows = Math.max(1, Math.ceil(caseFiles.length / caseCols));
    const colWidths = new Array<number>(caseCols).fill(0);
    const rowHeights = new Array<number>(caseRows).fill(0);

    caseFiles.forEach((vf, idx) => {
      const col = idx % caseCols;
      const row = Math.floor(idx / caseCols);
      const bnd = territoryBounds.get(vf.id)!;
      colWidths[col] = Math.max(colWidths[col], bnd.width);
      rowHeights[row] = Math.max(rowHeights[row], bnd.height);
    });

    const colLeftX = new Array<number>(caseCols).fill(0);
    for (let c = 1; c < caseCols; c++) {
      colLeftX[c] = colLeftX[c - 1] + colWidths[c - 1] + interGapX;
    }
    const rowTopY = new Array<number>(caseRows).fill(0);
    for (let r = 1; r < caseRows; r++) {
      rowTopY[r] = rowTopY[r - 1] + rowHeights[r - 1] + interGapY;
    }

    caseFiles.forEach((vf, idx) => {
      const col = idx % caseCols;
      const row = Math.floor(idx / caseCols);
      const bnd = territoryBounds.get(vf.id)!;
      placedTerritories.push({
        vf,
        id: vf.id,
        originX: Math.round(colLeftX[col] - bnd.localMinX),
        originY: Math.round(rowTopY[row] - bnd.localMinY),
        bounds: bnd,
      });
    });

    if (principleFiles.length > 0) {
      const totalCaseW =
        caseFiles.length > 0
          ? colLeftX[caseCols - 1] + colWidths[caseCols - 1]
          : 0;
      const totalCaseH =
        caseFiles.length > 0
          ? rowTopY[caseRows - 1] + rowHeights[caseRows - 1]
          : 0;
      const govLeftX =
        caseFiles.length > 0 ? totalCaseW + Math.round(interGapX * 1.15) : 0;
      const totalGovH =
        principleFiles.reduce((acc, pf) => acc + territoryBounds.get(pf.id)!.height, 0) +
        Math.max(0, principleFiles.length - 1) * interGapY;
      let curGovTopY = Math.max(0, Math.round((totalCaseH - totalGovH) * 0.5));

      for (const pf of principleFiles) {
        const bnd = territoryBounds.get(pf.id)!;
        placedTerritories.push({
          vf: pf,
          id: pf.id,
          originX: Math.round(govLeftX - bnd.localMinX),
          originY: Math.round(curGovTopY - bnd.localMinY),
          bounds: bnd,
        });
        curGovTopY += bnd.height + interGapY;
      }
    }
  } else if (algo === "chronological") {
    // Sort territories by earliest node timestamp (cases first in chronological order, principles next)
    const chronoOrderedFiles = [...populatedFiles].sort((a, b) => {
      if (a.kind !== b.kind) {
        return a.kind === "principle" ? 1 : -1;
      }
      const nodesA = nodesByTerritory.get(a.id) ?? [];
      const nodesB = nodesByTerritory.get(b.id) ?? [];
      const earliestOf = (list: NodeSpatialLayout[]): string => {
        let minT = "9999-99-99";
        for (const n of list) {
          const t = (n.event_time || n.recorded_at || "9999-99-99").trim();
          if (t && t < minT) minT = t;
        }
        return minT;
      };
      const tA = earliestOf(nodesA);
      const tB = earliestOf(nodesB);
      if (tA !== tB) return tA.localeCompare(tB);
      return populatedFiles.indexOf(a) - populatedFiles.indexOf(b);
    });

    // Left -> Right, Top -> Bottom Chronological Territory Stream (never reversing odd rows)
    const timeCols = Math.min(2, Math.max(1, chronoOrderedFiles.length));
    const timeRows = Math.max(1, Math.ceil(chronoOrderedFiles.length / timeCols));
    const colWidths = new Array<number>(timeCols).fill(0);
    const rowHeights = new Array<number>(timeRows).fill(0);
    const stepStaggerY = timeCols > 1 ? (is3d ? 46 : 36) : 0;

    chronoOrderedFiles.forEach((vf, idx) => {
      const col = idx % timeCols;
      const row = Math.floor(idx / timeCols);
      const bnd = territoryBounds.get(vf.id)!;
      colWidths[col] = Math.max(colWidths[col], bnd.width);
      rowHeights[row] = Math.max(rowHeights[row], bnd.height + col * stepStaggerY);
    });

    const colLeftX = new Array<number>(timeCols).fill(0);
    for (let c = 1; c < timeCols; c++) {
      colLeftX[c] = colLeftX[c - 1] + colWidths[c - 1] + interGapX;
    }
    const rowTopY = new Array<number>(timeRows).fill(0);
    for (let r = 1; r < timeRows; r++) {
      rowTopY[r] = rowTopY[r - 1] + rowHeights[r - 1] + interGapY;
    }

    chronoOrderedFiles.forEach((vf, idx) => {
      const col = idx % timeCols;
      const row = Math.floor(idx / timeCols);
      const bnd = territoryBounds.get(vf.id)!;
      placedTerritories.push({
        vf,
        id: vf.id,
        originX: Math.round(colLeftX[col] - bnd.localMinX),
        originY: Math.round(rowTopY[row] + col * stepStaggerY - bnd.localMinY),
        bounds: bnd,
      });
    });
  } else if (algo === "radial_hub") {
    const hubCenterX = is3d ? 480 : 420;
    const hubCenterY = is3d ? 320 : 260;

    // Pick the highest-salience Case territory (node count + cross-territory edge degree) as the central hub
    const nodeToTerr = new Map<string, string>();
    for (const vf of populatedFiles) {
      for (const n of nodesByTerritory.get(vf.id) ?? []) {
        nodeToTerr.set(n.node_id.replace(/^#/, ""), vf.id);
      }
    }
    const crossTerrDegree = new Map<string, number>();
    const outToHub = new Map<string, number>();
    const inFromHub = new Map<string, number>();
    for (const vf of populatedFiles) {
      crossTerrDegree.set(vf.id, 0);
      outToHub.set(vf.id, 0);
      inFromHub.set(vf.id, 0);
    }
    for (const e of sceneEdges) {
      const sT = nodeToTerr.get(e.source_id.replace(/^#/, ""));
      const tT = nodeToTerr.get(e.target_id.replace(/^#/, ""));
      if (sT && tT && sT !== tT) {
        crossTerrDegree.set(sT, (crossTerrDegree.get(sT) ?? 0) + 1);
        crossTerrDegree.set(tT, (crossTerrDegree.get(tT) ?? 0) + 1);
      }
    }

    const sortedByHubSalience = [...populatedFiles].sort((a, b) => {
      const aIsCase = a.kind !== "principle" ? 1 : 0;
      const bIsCase = b.kind !== "principle" ? 1 : 0;
      if (aIsCase !== bIsCase) return bIsCase - aIsCase;
      const scoreA =
        (nodesByTerritory.get(a.id)?.length ?? 0) * 2 + (crossTerrDegree.get(a.id) ?? 0) * 3;
      const scoreB =
        (nodesByTerritory.get(b.id)?.length ?? 0) * 2 + (crossTerrDegree.get(b.id) ?? 0) * 3;
      if (scoreA !== scoreB) return scoreB - scoreA;
      return populatedFiles.indexOf(a) - populatedFiles.indexOf(b);
    });

    const hubVf = sortedByHubSalience[0];
    const hubBnd = territoryBounds.get(hubVf.id)!;
    placedTerritories.push({
      vf: hubVf,
      id: hubVf.id,
      originX: Math.round(hubCenterX - (hubBnd.localMinX + hubBnd.width * 0.5)),
      originY: Math.round(hubCenterY - (hubBnd.localMinY + hubBnd.height * 0.5)),
      bounds: hubBnd,
    });

    for (const e of sceneEdges) {
      const sT = nodeToTerr.get(e.source_id.replace(/^#/, ""));
      const tT = nodeToTerr.get(e.target_id.replace(/^#/, ""));
      if (sT && tT && sT !== tT) {
        if (tT === hubVf.id) outToHub.set(sT, (outToHub.get(sT) ?? 0) + 1);
        if (sT === hubVf.id) inFromHub.set(tT, (inFromHub.get(tT) ?? 0) + 1);
      }
    }

    const satellites = sortedByHubSalience.slice(1);
    if (satellites.length > 0) {
      // Polarize satellite territories into Left Arc (upstream / feeding into hub) and Right Arc (downstream / principles)
      const leftSats: VaultFileEntry[] = [];
      const rightSats: VaultFileEntry[] = [];
      satellites.forEach((satVf) => {
        if (satVf.kind === "principle") {
          rightSats.push(satVf);
        } else if ((outToHub.get(satVf.id) ?? 0) > (inFromHub.get(satVf.id) ?? 0)) {
          leftSats.push(satVf);
        } else if ((inFromHub.get(satVf.id) ?? 0) > (outToHub.get(satVf.id) ?? 0)) {
          rightSats.push(satVf);
        } else if (leftSats.length < rightSats.length) {
          leftSats.push(satVf);
        } else {
          rightSats.push(satVf);
        }
      });

      const placeSatelliteArc = (list: VaultFileEntry[], sideSign: -1 | 1) => {
        if (list.length === 0) return;
        const maxArcW = Math.max(...list.map((v) => territoryBounds.get(v.id)!.width));
        const totalArcH =
          list.reduce((acc, v) => acc + territoryBounds.get(v.id)!.height, 0) +
          Math.max(0, list.length - 1) * interGapY;
        const baseArcCenterX =
          hubCenterX + sideSign * (hubBnd.width * 0.5 + maxArcW * 0.5 + interGapX * 1.15);
        let curTopY = hubCenterY - totalArcH * 0.5;

        list.forEach((satVf, idx) => {
          const sb = territoryBounds.get(satVf.id)!;
          const normIdx =
            list.length <= 1 ? 0 : (idx - (list.length - 1) * 0.5) / ((list.length - 1) * 0.5);
          const curveBowX = list.length <= 1 ? 0 : Math.round((1 - normIdx * normIdx) * 44);
          const cx = baseArcCenterX + sideSign * curveBowX;
          const cy = curTopY + sb.height * 0.5;
          placedTerritories.push({
            vf: satVf,
            id: satVf.id,
            originX: Math.round(cx - (sb.localMinX + sb.width * 0.5)),
            originY: Math.round(cy - (sb.localMinY + sb.height * 0.5)),
            bounds: sb,
          });
          curTopY += sb.height + interGapY;
        });
      };

      placeSatelliteArc(leftSats, -1);
      placeSatelliteArc(rightSats, 1);
    }
  } else {
    // `compact_matrix`: Left -> Right, Top -> Bottom Bento Matrix with balanced column centering
    const gridCols = populatedFiles.length <= 1 ? 1 : populatedFiles.length <= 5 ? 2 : 3;
    const gridRows = Math.max(1, Math.ceil(populatedFiles.length / gridCols));
    const colWidths = new Array<number>(gridCols).fill(0);
    const rowHeights = new Array<number>(gridRows).fill(0);

    populatedFiles.forEach((vf, idx) => {
      const col = idx % gridCols;
      const row = Math.floor(idx / gridCols);
      const bnd = territoryBounds.get(vf.id)!;
      colWidths[col] = Math.max(colWidths[col], bnd.width);
      rowHeights[row] = Math.max(rowHeights[row], bnd.height);
    });

    const colLeftX = new Array<number>(gridCols).fill(0);
    for (let c = 1; c < gridCols; c++) {
      colLeftX[c] = colLeftX[c - 1] + colWidths[c - 1] + interGapX;
    }
    const rowTopY = new Array<number>(gridRows).fill(0);
    for (let r = 1; r < gridRows; r++) {
      rowTopY[r] = rowTopY[r - 1] + rowHeights[r - 1] + interGapY;
    }

    populatedFiles.forEach((vf, idx) => {
      const col = idx % gridCols;
      const row = Math.floor(idx / gridCols);
      const bnd = territoryBounds.get(vf.id)!;
      const cellCenterOffsetX = Math.max(0, Math.round((colWidths[col] - bnd.width) * 0.5));
      placedTerritories.push({
        vf,
        id: vf.id,
        originX: Math.round(colLeftX[col] + cellCenterOffsetX - bnd.localMinX),
        originY: Math.round(rowTopY[row] - bnd.localMinY),
        bounds: bnd,
      });
    });
  }

  // Guarantee zero canonical territory-to-territory overlap across all layout algorithms
  enforceTerritoryAABBNonOverlap(placedTerritories, interGapX, interGapY);

  canonicalSpatialLayoutCache.set(cacheKey, {
    vaultFilesRef: vaultFiles,
    sceneNodesRef: rawSceneNodes,
    sceneEdgesRef: rawSceneEdges,
    nodeCount: rawSceneNodes.length,
    edgeCount: rawSceneEdges.length,
    fileCount: files.length,
    placedTerritories,
    nodeOffsets,
    territoryBounds,
  });

  for (const item of placedTerritories) {
    const customKey = `${projectId}::${algo}::${mode}::${item.vf.id}`;
    const customOffset = territoryOffsetMap.get(customKey);
    territories.set(item.vf.id, {
      case_id: item.vf.id,
      rel_path: item.vf.rel_path,
      title: item.vf.title,
      kind: item.vf.kind,
      originX: item.originX + (customOffset?.dx ?? 0),
      originY: item.originY + (customOffset?.dy ?? 0),
    });
  }

  return { territories, nodeOffsets, territoryBounds };
}

function computeProjectTerritories(mode: "2d" | "3d" = activeViewMode): Map<string, TerritoryLayoutInfo> {
  if (!SNAP) return new Map<string, TerritoryLayoutInfo>();
  return computeProjectSpatialLayout({ mode }).territories;
}

/**
 * Computes deterministic target node positions within its territory according to `activeLayoutAlgo`,
 * then smoothly interpolates (`lerp`) from the previous frame's coordinates for silky layout transitions.
 */
function computeTargetNodeOffsetInTerritory(
  n: NodeSpatialLayout,
  localIdx: number,
  totalInTerritory: number,
  _globalChronoRank: number,
  mode: "2d" | "3d",
  precomputedOffsets?: Map<string, { dx: number; dy: number }>,
): { dx: number; dy: number } {
  const cleanId = n.node_id.replace(/^#/, "");
  const lookupKey = `${cleanId}::${n.branch_id}`;
  const hit = precomputedOffsets?.get(lookupKey);
  if (hit) {
    return hit;
  }
  if (SNAP) {
    const layoutHit = computeProjectSpatialLayout({ mode }).nodeOffsets.get(lookupKey);
    if (layoutHit) {
      return layoutHit;
    }
  }

  const is3d = mode === "3d";
  const cols = totalInTerritory <= 1 ? 1 : totalInTerritory <= 6 ? 2 : 3;
  const col = localIdx % cols;
  const row = Math.floor(localIdx / cols);
  const stepX = is3d ? 286 : 288;
  const stepY = is3d ? 160 : 120;
  return {
    dx: (is3d ? 148 : 38) + col * stepX,
    dy: (is3d ? 118 : 58) + row * stepY,
  };
}

function getInterpolatedNodeWorldPos(
  key: string,
  targetWx: number,
  targetWy: number,
  instantSnap = false,
): { wx: number; wy: number } {
  const scopedKey = `${SNAP?.active_project_id ?? "default"}::${key}`;
  const prev = animatedNodePosMap.get(scopedKey);
  if (!prev || instantSnap) {
    const init = { wx: targetWx, wy: targetWy };
    animatedNodePosMap.set(scopedKey, init);
    return init;
  }
  prev.wx += (targetWx - prev.wx) * 0.18;
  prev.wy += (targetWy - prev.wy) * 0.18;
  return prev;
}

function getInterpolatedTerritoryBounds(
  key: string,
  targetMinX: number,
  targetMinY: number,
  targetMaxX: number,
  targetMaxY: number,
  instantSnap = false,
): { minX: number; minY: number; maxX: number; maxY: number } {
  const scopedKey = `${SNAP?.active_project_id ?? "default"}::${key}`;
  const prev = animatedTerritoryBoundsMap.get(scopedKey);
  if (!prev || instantSnap) {
    const init = {
      minX: targetMinX,
      minY: targetMinY,
      maxX: targetMaxX,
      maxY: targetMaxY,
    };
    animatedTerritoryBoundsMap.set(scopedKey, init);
    return init;
  }
  prev.minX += (targetMinX - prev.minX) * 0.18;
  prev.minY += (targetMinY - prev.minY) * 0.18;
  prev.maxX += (targetMaxX - prev.maxX) * 0.18;
  prev.maxY += (targetMaxY - prev.maxY) * 0.18;
  return prev;
}

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (Math.abs(span) < 1e-6) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / span));
  return t * t * (3 - 2 * t);
}

function smoothMinScalar(a: number, b: number, k = 8): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/**
 * Item 5: Layout-Aware Soft Spline Generator (柔性自适应贝塞尔软连接)
 * Adapts cubic Bezier control tangents to `activeLayoutAlgo` and smooths out sharp turns.
 * Uses C1-continuous blending across horizontal/vertical aspect ratios so layout switches
 * and node drags never trigger a hard regime jump at `|dx| = 0.65 * |dy|`.
 */
function computeLayoutAwareSoftSpline(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  algo: LayoutAlgorithmId,
  verticalArchLift = 0,
): { c1x: number; c1y: number; c2x: number; c2y: number } {
  const dx = tx - sx;
  const dy = ty - sy;
  const dist = Math.hypot(dx, dy);

  if (algo === "radial_hub") {
    // Organic radial arc that always lifts upward in screen Y (never dipping into the 3D floor slab)
    const midX = (sx + tx) * 0.5;
    const midY = (sy + ty) * 0.5;
    const perpX = -dy * 0.14;
    const upwardBowY = -Math.abs(dx) * 0.10 - verticalArchLift;
    return {
      c1x: (sx + midX) * 0.5 + perpX * 0.7,
      c1y: (sy + midY) * 0.5 + upwardBowY * 0.78,
      c2x: (tx + midX) * 0.5 + perpX * 0.7,
      c2y: (ty + midY) * 0.5 + upwardBowY * 0.78,
    };
  }

  // Smooth horizontal-flow S-spline with gentle catenary lift
  const dir = algo === "dag_layered" || algo === "chronological" ? 1 : Math.tanh(dx / 24);
  const tension = Math.max(52, Math.min(220, Math.abs(dx) * 0.44 + dist * 0.08));
  const hC1x = sx + dir * tension;
  const hC1y = sy - verticalArchLift * 0.85;
  const hC2x = tx - dir * tension;
  const hC2y = ty - verticalArchLift * 0.85;

  if (algo === "dag_layered" || algo === "chronological") {
    return { c1x: hC1x, c1y: hC1y, c2x: hC2x, c2y: hC2y };
  }

  // Smooth vertical/diagonal S-spline when nodes are stacked vertically in `compact_matrix`,
  // blended C1-continuously with the horizontal S-spline across `|dx|/|dy| in [0.42, 0.90]`.
  const vTension = Math.max(48, Math.min(180, Math.abs(dy) * 0.42));
  const vDir = Math.tanh(dy / 18);
  const vC1x = sx + dx * 0.18;
  const vC1y = sy + vDir * vTension - verticalArchLift * 0.6;
  const vC2x = tx - dx * 0.18;
  const vC2y = ty - vDir * vTension - verticalArchLift * 0.6;

  const aspectRatio = Math.abs(dx) / Math.max(1, Math.abs(dy));
  const horizMix = smoothstep01(0.42, 0.90, aspectRatio);
  return {
    c1x: vC1x + (hC1x - vC1x) * horizMix,
    c1y: vC1y + (hC1y - vC1y) * horizMix,
    c2x: vC2x + (hC2x - vC2x) * horizMix,
    c2y: vC2y + (hC2y - vC2y) * horizMix,
  };
}

export interface SculptureObstacle3D {
  id: string;
  wx: number;
  wy: number;
  wz: number;
  scale3d?: number;
}

export interface EdgeArchState3D {
  archLiftZ: number;
  lateralShift: number;
}

const edgeSplineControlCache3D = new Map<string, EdgeArchState3D>();

/**
 * Smoothly damps 3D world-space arch parameters (`archLiftZ` and `lateralShift`) across frames
 * with both exponential smoothing and bounded per-frame velocity so 3D light-threads never flash
 * or snap when sculptures are dragged or when layout algorithms switch.
 */
export function stepEdgeSplineOffsets3D(
  prev: EdgeArchState3D | undefined,
  target: EdgeArchState3D,
  dtSeconds = 1 / 60,
): EdgeArchState3D {
  if (
    !prev ||
    !Number.isFinite(prev.archLiftZ) ||
    !Number.isFinite(prev.lateralShift)
  ) {
    return {
      archLiftZ: target.archLiftZ,
      lateralShift: target.lateralShift,
    };
  }
  const dt = Math.max(1 / 240, Math.min(0.08, Number.isFinite(dtSeconds) ? dtSeconds : 1 / 60));
  const alpha = 1 - Math.exp(-dt * 14);
  const maxLiftStep = 340 * dt;
  const maxLatStep = 300 * dt;

  const rawLiftDelta = (target.archLiftZ - prev.archLiftZ) * alpha;
  const clampedLiftDelta = Math.max(-maxLiftStep, Math.min(maxLiftStep, rawLiftDelta));
  const rawLatDelta = (target.lateralShift - prev.lateralShift) * alpha;
  const clampedLatDelta = Math.max(-maxLatStep, Math.min(maxLatStep, rawLatDelta));

  return {
    archLiftZ: prev.archLiftZ + clampedLiftDelta,
    lateralShift: prev.lateralShift + clampedLatDelta,
  };
}

/**
 * Computes a perspective-correct 3D elevated arch spline between two 3D node sculpture crowns:
 * - Constructs control points in 3D world space `(wx, wy, wz + archLiftZ)` and projects them through
 *   the active 3D camera rig so arches rotate and foreshorten naturally across all camera yaw/pitch angles
 *   and across all 4 layout algorithms (`dag_layered`, `chronological`, `radial_hub`, `compact_matrix`).
 * - Uses C1-continuous `smoothstep` longitudinal and radial clearance windows plus hysteresis-stabilized
 *   `tanh` lateral repulsion so intermediate 3D sculptures never trigger 1-frame step jumps or left/right flips.
 */
export function compute3DElevatedArchSpline(params: {
  sourceId: string;
  targetId: string;
  sWx: number;
  sWy: number;
  sWz: number;
  sScale3d?: number;
  tWx: number;
  tWy: number;
  tWz: number;
  tScale3d?: number;
  algo: LayoutAlgorithmId;
  isCrossDoc?: boolean;
  backboneWeight?: number;
  obstacles3d?: ReadonlyArray<SculptureObstacle3D>;
  prevState?: EdgeArchState3D;
  dtSeconds?: number;
  projectPoint: (wx: number, wy: number, wz: number) => { x: number; y: number };
}): {
  startX: number;
  startY: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  endX: number;
  endY: number;
  archLiftZ: number;
  lateralShift: number;
} {
  const sScale = params.sScale3d ?? 1.0;
  const tScale = params.tScale3d ?? 1.0;
  const sCrownWz = params.sWz + 32 * sScale;
  const tCrownWz = params.tWz + 32 * tScale;

  const startPt = params.projectPoint(params.sWx, params.sWy, sCrownWz);
  const endPt = params.projectPoint(params.tWx, params.tWy, tCrownWz);

  const dWx = params.tWx - params.sWx;
  const dWy = params.tWy - params.sWy;
  const worldDist = Math.hypot(dWx, dWy);
  const nx = worldDist > 1e-3 ? -dWy / worldDist : 0;
  const ny = worldDist > 1e-3 ? dWx / worldDist : -1;

  const baseArchLiftZ =
    (params.isCrossDoc ? 56 : 28 + (params.backboneWeight ?? 0) * 14) +
    Math.min(54, worldDist * 0.068);
  const baseLateralShift =
    params.algo === "radial_hub" ? Math.min(36, worldDist * 0.075) : 0;

  let targetArchLiftZ = baseArchLiftZ;
  let targetLateralShift = baseLateralShift;

  if (params.obstacles3d && params.obstacles3d.length > 0 && worldDist > 24) {
    const prevLat = params.prevState?.lateralShift ?? baseLateralShift;
    for (const ob of params.obstacles3d) {
      if (ob.id === params.sourceId || ob.id === params.targetId) continue;
      const tProj =
        ((ob.wx - params.sWx) * dWx + (ob.wy - params.sWy) * dWy) / (worldDist * worldDist);
      const longW =
        smoothstep01(0.04, 0.22, tProj) * (1 - smoothstep01(0.78, 0.96, tProj));
      if (longW <= 1e-4) continue;

      const cx = params.sWx + dWx * tProj;
      const cy = params.sWy + dWy * tProj;
      const perpDist = Math.hypot(ob.wx - cx, ob.wy - cy);
      const obScale = ob.scale3d ?? 1.0;
      const clearRadius = 88 * obScale;
      if (perpDist >= clearRadius) continue;

      const u = Math.max(0, 1 - perpDist / clearRadius);
      const radW = u * u * (3 - 2 * u);
      const obsW = longW * radW;

      const obCrownWz = ob.wz + 42 * obScale;
      const chordWz = sCrownWz + (tCrownWz - sCrownWz) * tProj;
      const extraClearanceZ = Math.max(0, obCrownWz - chordWz) + 56;
      const neededLift = baseArchLiftZ + obsW * extraClearanceZ;
      targetArchLiftZ = Math.max(targetArchLiftZ, neededLift);

      const signedSide = (ob.wx - cx) * nx + (ob.wy - cy) * ny;
      const hystBias =
        Math.abs(prevLat) > 1.5
          ? -Math.sign(prevLat) *
            Math.min(10, Math.abs(prevLat) * 0.28) *
            (1 - smoothstep01(4, 24, Math.abs(signedSide)))
          : 0;
      const pushShift =
        -Math.tanh((signedSide + hystBias) / 14) * clearRadius * 0.54 * obsW;
      if (Math.abs(pushShift) > Math.abs(targetLateralShift)) {
        targetLateralShift = pushShift;
      }
    }
  }

  const smoothedState = params.prevState
    ? stepEdgeSplineOffsets3D(
        params.prevState,
        { archLiftZ: targetArchLiftZ, lateralShift: targetLateralShift },
        params.dtSeconds ?? 1 / 60,
      )
    : { archLiftZ: targetArchLiftZ, lateralShift: targetLateralShift };

  const archLiftZ = smoothedState.archLiftZ;
  const lateralShift = smoothedState.lateralShift;

  const c1Wx = params.sWx + dWx * 0.33 + nx * lateralShift;
  const c1Wy = params.sWy + dWy * 0.33 + ny * lateralShift;
  const c1Wz = sCrownWz + (tCrownWz - sCrownWz) * 0.33 + archLiftZ;

  const c2Wx = params.sWx + dWx * 0.67 + nx * lateralShift;
  const c2Wy = params.sWy + dWy * 0.67 + ny * lateralShift;
  const c2Wz = sCrownWz + (tCrownWz - sCrownWz) * 0.67 + archLiftZ;

  const c1Pt = params.projectPoint(c1Wx, c1Wy, c1Wz);
  const c2Pt = params.projectPoint(c2Wx, c2Wy, c2Wz);

  const chordY1 = startPt.y + (endPt.y - startPt.y) * 0.33;
  const chordY2 = startPt.y + (endPt.y - startPt.y) * 0.67;

  return {
    startX: startPt.x,
    startY: startPt.y,
    c1x: c1Pt.x,
    c1y: smoothMinScalar(c1Pt.y, chordY1 - 12, 8),
    c2x: c2Pt.x,
    c2y: smoothMinScalar(c2Pt.y, chordY2 - 12, 8),
    endX: endPt.x,
    endY: endPt.y,
    archLiftZ,
    lateralShift,
  };
}

export interface CardObstacleBox2D {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface EdgeSplineOffsets2D {
  dC1x: number;
  dC1y: number;
  dC2x: number;
  dC2y: number;
}

const edgeSplineControlCache2D = new Map<string, EdgeSplineOffsets2D>();

/**
 * Smoothly damps 2D cubic Bezier control-point offsets relative to the live endpoint ports:
 * `dC1 = (c1x - sx, c1y - sy)` and `dC2 = (c2x - tx, c2y - ty)`.
 * - Because offsets are stored relative to `(sx, sy)` and `(tx, ty)`, rigid translations (e.g. dragging
 *   a node, territory, or counterfactual swimlane) keep ports 100% locked to the moving cards with zero
 *   rubber-band lag.
 * - Any curve deflection or obstacle-avoidance arch change is smoothed over time via exponential damping
 *   plus a per-frame deflection velocity cap so edges never flash or snap to a new position in 1 frame.
 */
export function stepEdgeSplineOffsets2D(
  prev: EdgeSplineOffsets2D | undefined,
  endpoints: { sx: number; sy: number; tx: number; ty: number },
  targetCtrl: { c1x: number; c1y: number; c2x: number; c2y: number },
  dtSeconds = 1 / 60,
): {
  dC1x: number;
  dC1y: number;
  dC2x: number;
  dC2y: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
} {
  const targetDC1x = targetCtrl.c1x - endpoints.sx;
  const targetDC1y = targetCtrl.c1y - endpoints.sy;
  const targetDC2x = targetCtrl.c2x - endpoints.tx;
  const targetDC2y = targetCtrl.c2y - endpoints.ty;

  if (
    !prev ||
    !Number.isFinite(prev.dC1x) ||
    !Number.isFinite(prev.dC1y) ||
    !Number.isFinite(prev.dC2x) ||
    !Number.isFinite(prev.dC2y)
  ) {
    return {
      dC1x: targetDC1x,
      dC1y: targetDC1y,
      dC2x: targetDC2x,
      dC2y: targetDC2y,
      c1x: targetCtrl.c1x,
      c1y: targetCtrl.c1y,
      c2x: targetCtrl.c2x,
      c2y: targetCtrl.c2y,
    };
  }

  const dt = Math.max(1 / 240, Math.min(0.08, Number.isFinite(dtSeconds) ? dtSeconds : 1 / 60));
  const alpha = 1 - Math.exp(-dt * 14);
  const maxStep = 520 * dt;

  const stepComponent = (prevVal: number, targetVal: number): number => {
    const rawDelta = (targetVal - prevVal) * alpha;
    const clampedDelta = Math.max(-maxStep, Math.min(maxStep, rawDelta));
    return prevVal + clampedDelta;
  };

  const dC1x = stepComponent(prev.dC1x, targetDC1x);
  const dC1y = stepComponent(prev.dC1y, targetDC1y);
  const dC2x = stepComponent(prev.dC2x, targetDC2x);
  const dC2y = stepComponent(prev.dC2y, targetDC2y);

  return {
    dC1x,
    dC1y,
    dC2x,
    dC2y,
    c1x: endpoints.sx + dC1x,
    c1y: endpoints.sy + dC1y,
    c2x: endpoints.tx + dC2x,
    c2y: endpoints.ty + dC2y,
  };
}

/**
 * Tests whether a 2D cubic Bezier curve `(sx, sy) .. (tx, ty)` passes through a 2D node card's bounding box.
 * - For intermediate third-party cards (`isEndpoint = false`), checks the entire curve (`t in [0, 1]`)
 *   against the card box expanded by `(padX, padY)`.
 * - For the edge's own source/target endpoint cards (`isEndpoint = true`), checks the interior parameter span
 *   (`t in [0.125, 0.875]`) against the slightly inset card interior so port attachment at `t = 0` / `t = 1`
 *   is permitted while curves folding back through the card body are detected.
 */
export function doesCubicBezierIntersectCardBox2D(
  spline: {
    sx: number;
    sy: number;
    c1x: number;
    c1y: number;
    c2x: number;
    c2y: number;
    tx: number;
    ty: number;
  },
  box: { x: number; y: number; w: number; h: number },
  isEndpoint = false,
  padX = 6,
  padY = 8,
): boolean {
  const rx = isEndpoint ? box.x + 3 : box.x - padX;
  const ry = isEndpoint ? box.y + 2 : box.y - padY;
  const rw = isEndpoint ? Math.max(4, box.w - 6) : box.w + padX * 2;
  const rh = isEndpoint ? Math.max(4, box.h - 4) : box.h + padY * 2;

  const steps = 16;
  const startStep = isEndpoint ? 2 : 0;
  const endStep = isEndpoint ? 14 : 16;

  let prev = evalCubicBezier(
    spline.sx,
    spline.sy,
    spline.c1x,
    spline.c1y,
    spline.c2x,
    spline.c2y,
    spline.tx,
    spline.ty,
    startStep / steps,
  );
  for (let k = startStep + 1; k <= endStep; k++) {
    const cur = evalCubicBezier(
      spline.sx,
      spline.sy,
      spline.c1x,
      spline.c1y,
      spline.c2x,
      spline.c2y,
      spline.tx,
      spline.ty,
      k / steps,
    );
    if (segmentIntersectsCardBox2D(prev.x, prev.y, cur.x, cur.y, rx, ry, rw, rh)) {
      return true;
    }
    prev = cur;
  }
  return false;
}

/**
 * Computes obstacle-avoiding cubic Bezier control points `(c1x, c1y, c2x, c2y)` for a 2D workflow edge:
 * 1. Guarantees right-facing departure (`c1x > sx`) and left-facing arrival (`c2x < tx`) so backward or
 *    same-column edges never fold back through the source or target card's own body.
 * 2. Smoothly blends between forward S-splines, inter-row S-curves, and C-arches across `dx` and `dy`
 *    transition zones so moving a node across `dx = 24` or `|dy| = 72` never causes a hard step jump.
 * 3. Uses soft proximity cushioning and directional hysteresis (`prevOffsets`) so edges arching around
 *    an obstacle card never flip abruptly between top-arch and bottom-arch during drag or layout morphs.
 */
export function computeObstacleAware2DSpline(params: {
  sourceId: string;
  targetId: string;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  algo?: LayoutAlgorithmId;
  sourceSide?: PortSide2D;
  targetSide?: PortSide2D;
  obstacles?: ReadonlyArray<CardObstacleBox2D>;
  sourceBox?: CardObstacleBox2D;
  targetBox?: CardObstacleBox2D;
  outFanOffsetY?: number;
  inFanOffsetY?: number;
  prevOffsets?: EdgeSplineOffsets2D;
}): { c1x: number; c1y: number; c2x: number; c2y: number } {
  const { sx, sy, tx, ty, prevOffsets } = params;
  const algo = params.algo ?? "dag_layered";
  const sourceSide: PortSide2D = params.sourceSide ?? "right";
  const outFan = params.outFanOffsetY ?? 0;
  const inFan = params.inFanOffsetY ?? 0;
  const dx = tx - sx;
  const dy = ty - sy;

  // 1. Forward S-spline branch (smoothly active for `dx > -4`, full weight for `dx >= 52`)
  const raw = computeLayoutAwareSoftSpline(sx, sy, tx, ty, algo, 0);
  const fwdC1x = Math.max(sx + 44, raw.c1x);
  const fwdC2x = Math.min(tx - 44, raw.c2x);
  const fwdC1y = raw.c1y + outFan;
  const fwdC2y = raw.c2y + inFan;

  // 2. Step-back / same-column branch (smoothly blended between C-arch for small `|dy|` and inter-row S-curve for larger `|dy|`)
  const outReach = Math.max(64, Math.min(108, 60 + Math.max(0, -dx) * 0.055));
  const backC1x = sx + outReach;
  const backC2x = tx - outReach;

  const vSign = Math.tanh(dy / 20);
  const vPull = Math.max(82, Math.min(148, Math.abs(dy) * 0.70));
  const sCurveC1y = sy + vSign * vPull + outFan * 0.35;
  const sCurveC2y = ty - vSign * vPull + inFan * 0.35;

  const prevMeanDy = prevOffsets ? 0.5 * (prevOffsets.dC1y + prevOffsets.dC2y) : 0;
  const archDir =
    Math.abs(dy) < 28 && Math.abs(prevMeanDy) > 10
      ? prevMeanDy < 0
        ? -1
        : 1
      : dy > 8
        ? 1
        : -1;
  const archMag = 104;
  const cArchC1y = sy + archDir * archMag + outFan * 0.35;
  const cArchC2y = ty + archDir * archMag + inFan * 0.35;

  const sCurveMix = smoothstep01(42, 92, Math.abs(dy));
  const backC1y = cArchC1y + (sCurveC1y - cArchC1y) * sCurveMix;
  const backC2y = cArchC2y + (sCurveC2y - cArchC2y) * sCurveMix;

  const fwdMix = smoothstep01(-4, 52, dx);
  const baseC1x = backC1x + (fwdC1x - backC1x) * fwdMix;
  const baseC1y = backC1y + (fwdC1y - backC1y) * fwdMix;
  const baseC2x = backC2x + (fwdC2x - backC2x) * fwdMix;
  const baseC2y = backC2y + (fwdC2y - backC2y) * fwdMix;

  const allObstacles = params.obstacles ?? [];
  const sBox = params.sourceBox ?? allObstacles.find((b) => b.id === params.sourceId);
  const tBox = params.targetBox ?? allObstacles.find((b) => b.id === params.targetId);
  const otherBoxes = allObstacles.filter(
    (b) => b.id !== params.sourceId && b.id !== params.targetId,
  );

  if (otherBoxes.length === 0 && !sBox && !tBox) {
    return { c1x: baseC1x, c1y: baseC1y, c2x: baseC2x, c2y: baseC2y };
  }

  const scoreCandidate = (
    c1x: number,
    c1y: number,
    c2x: number,
    c2y: number,
  ): { hitCount: number; penDepth: number; softProxCost: number } => {
    const minX = Math.min(sx, tx, c1x, c2x) - 24;
    const maxX = Math.max(sx, tx, c1x, c2x) + 24;
    const minY = Math.min(sy, ty, c1y, c2y) - 26;
    const maxY = Math.max(sy, ty, c1y, c2y) + 26;

    const steps = 16;
    const pts: Array<{ x: number; y: number }> = [];
    for (let k = 0; k <= steps; k++) {
      pts.push(evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, k / steps));
    }

    let hitCount = 0;
    let penDepth = 0;
    let softProxCost = 0;

    for (const ob of otherBoxes) {
      if (ob.x + ob.w < minX || ob.x > maxX || ob.y + ob.h < minY || ob.y > maxY) {
        continue;
      }
      const rx = ob.x - 6;
      const ry = ob.y - 8;
      const rw = ob.w + 12;
      const rh = ob.h + 16;

      const srx = ob.x - 18;
      const sry = ob.y - 22;
      const srw = ob.w + 36;
      const srh = ob.h + 44;

      let hitThisBox = false;
      let maxBoxPen = 0;
      let maxSoftPen = 0;

      for (let k = 1; k <= steps; k++) {
        const p0 = pts[k - 1];
        const p1 = pts[k];
        if (segmentIntersectsCardBox2D(p0.x, p0.y, p1.x, p1.y, rx, ry, rw, rh)) {
          hitThisBox = true;
          const midY = (p0.y + p1.y) * 0.5;
          const clearUp = Math.max(0, midY - ry);
          const clearDown = Math.max(0, ry + rh - midY);
          maxBoxPen = Math.max(maxBoxPen, Math.min(clearUp, clearDown));
        } else if (segmentIntersectsCardBox2D(p0.x, p0.y, p1.x, p1.y, srx, sry, srw, srh)) {
          const midY = (p0.y + p1.y) * 0.5;
          const softUp = Math.max(0, midY - sry);
          const softDown = Math.max(0, sry + srh - midY);
          maxSoftPen = Math.max(maxSoftPen, Math.min(18, Math.min(softUp, softDown)));
        }
      }
      if (hitThisBox) {
        hitCount++;
        penDepth += 24 + maxBoxPen;
      } else if (maxSoftPen > 0) {
        softProxCost += maxSoftPen * 1.4;
      }
    }

    for (const epBox of [sBox, tBox]) {
      if (!epBox) continue;
      const rx = epBox.x + 3;
      const ry = epBox.y + 2;
      const rw = Math.max(4, epBox.w - 6);
      const rh = Math.max(4, epBox.h - 4);
      let hitEp = false;
      for (let k = 2; k <= 14; k++) {
        if (segmentIntersectsCardBox2D(pts[k - 1].x, pts[k - 1].y, pts[k].x, pts[k].y, rx, ry, rw, rh)) {
          hitEp = true;
          break;
        }
      }
      if (hitEp) {
        hitCount++;
        penDepth += 48;
      }
    }

    return { hitCount, penDepth, softProxCost };
  };

  const prevC1x = prevOffsets ? sx + prevOffsets.dC1x : baseC1x;
  const prevC1y = prevOffsets ? sy + prevOffsets.dC1y : baseC1y;
  const prevC2x = prevOffsets ? tx + prevOffsets.dC2x : baseC2x;
  const prevC2y = prevOffsets ? ty + prevOffsets.dC2y : baseC2y;
  const prevDeflectionMag = prevOffsets
    ? Math.hypot(prevC1y - baseC1y, prevC2y - baseC2y) +
      0.45 * Math.hypot(prevC1x - baseC1x, prevC2x - baseC2x)
    : 0;

  const baseEval = scoreCandidate(baseC1x, baseC1y, baseC2x, baseC2y);
  if (baseEval.hitCount === 0 && (prevDeflectionMag < 8 || baseEval.softProxCost === 0)) {
    return { c1x: baseC1x, c1y: baseC1y, c2x: baseC2x, c2y: baseC2y };
  }

  const candidates: Array<{ c1x: number; c1y: number; c2x: number; c2y: number }> = [];

  if (prevOffsets) {
    candidates.push({ c1x: prevC1x, c1y: prevC1y, c2x: prevC2x, c2y: prevC2y });
    candidates.push({
      c1x: (prevC1x + baseC1x) * 0.5,
      c1y: (prevC1y + baseC1y) * 0.5,
      c2x: (prevC2x + baseC2x) * 0.5,
      c2y: (prevC2y + baseC2y) * 0.5,
    });
  }

  // 1. Obstacle-targeted top & bottom clearance arches (bounded to [-196, +196] to prevent extreme loops)
  const spanMinX = Math.min(sx, tx) - 80;
  const spanMaxX = Math.max(sx, tx) + 80;
  for (const ob of otherBoxes) {
    if (ob.x + ob.w < spanMinX || ob.x > spanMaxX) continue;
    const obCenterX = ob.x + ob.w * 0.5;
    const rawT = Math.abs(dx) > 24 ? (obCenterX - sx) / dx : 0.5;
    const tOb = Math.max(0.20, Math.min(0.80, rawT));
    const basePt = evalCubicBezier(sx, sy, baseC1x, baseC1y, baseC2x, baseC2y, tx, ty, tOb);
    const basisSum = Math.max(0.32, 3 * tOb * (1 - tOb));

    const targetTopY = ob.y - 20;
    const targetBotY = ob.y + ob.h + 20;
    const shiftUp = Math.max(-196, Math.min(196, ((targetTopY - basePt.y) / basisSum) * 1.22));
    const shiftDown = Math.max(-196, Math.min(196, ((targetBotY - basePt.y) / basisSum) * 1.22));

    for (const shift of [shiftUp, shiftDown, shiftUp * 0.72, shiftDown * 0.72]) {
      candidates.push({
        c1x: baseC1x,
        c1y: baseC1y + shift,
        c2x: baseC2x,
        c2y: baseC2y + shift,
      });
      // Obstacle-biased asymmetric arch (stronger lift near the closer endpoint)
      const w1 = 1.24 - 0.48 * tOb;
      const w2 = 0.76 + 0.48 * tOb;
      candidates.push({
        c1x: baseC1x,
        c1y: baseC1y + shift * w1,
        c2x: baseC2x,
        c2y: baseC2y + shift * w2,
      });
    }
  }

  // 2. Fine-grained bounded symmetric vertical arch ladder for smooth graduated transitions
  const archOffsets = [
    -20, 20, -36, 36, -52, 52, -68, 68, -84, 84, -102, 102, -120, 120, -138, 138, -156, 156, -174,
    174, -192, 192,
  ];
  for (const dY of archOffsets) {
    candidates.push({
      c1x: baseC1x,
      c1y: baseC1y + dY,
      c2x: baseC2x,
      c2y: baseC2y + dY,
    });
  }

  // 3. Corridor S-curves and outer envelope arches for inter-row / same-column edges
  if (dx < 48) {
    const outDir = sourceSide === "left" ? -1 : 1;
    const vSignCand = dy >= 0 ? 1 : -1;
    for (const reach of [72, 98]) {
      for (const pull of [88, 118, 148]) {
        candidates.push({
          c1x: sx + outDir * reach,
          c1y: sy + vSignCand * pull,
          c2x: tx - outDir * reach,
          c2y: ty - vSignCand * pull,
        });
      }
      const envTopY = Math.min(sBox ? sBox.y : sy - 41, tBox ? tBox.y : ty - 41);
      const envBotY = Math.max(
        sBox ? sBox.y + sBox.h : sy + 41,
        tBox ? tBox.y + tBox.h : ty + 41,
      );
      for (const margin of [48, 84, 124]) {
        candidates.push({
          c1x: sx + outDir * reach,
          c1y: envTopY - margin,
          c2x: tx - outDir * reach,
          c2y: envTopY - margin,
        });
        candidates.push({
          c1x: sx + outDir * reach,
          c1y: envBotY + margin,
          c2x: tx - outDir * reach,
          c2y: envBotY + margin,
        });
      }
    }
  }

  let best = { c1x: baseC1x, c1y: baseC1y, c2x: baseC2x, c2y: baseC2y };
  const baseTemporalCost = prevOffsets
    ? 0.62 * Math.hypot(baseC1y - prevC1y, baseC2y - prevC2y) +
      0.35 * Math.hypot(baseC1x - prevC1x, baseC2x - prevC2x)
    : 0;
  let bestCost =
    baseEval.hitCount * 100000 +
    baseEval.penDepth * 250 +
    baseEval.softProxCost * 8 +
    baseTemporalCost;

  for (const cand of candidates) {
    const ev = scoreCandidate(cand.c1x, cand.c1y, cand.c2x, cand.c2y);
    const deflectDist =
      Math.hypot(cand.c1y - baseC1y, cand.c2y - baseC2y) +
      0.45 * Math.hypot(cand.c1x - baseC1x, cand.c2x - baseC2x);
    const temporalCost = prevOffsets
      ? 0.62 * Math.hypot(cand.c1y - prevC1y, cand.c2y - prevC2y) +
        0.35 * Math.hypot(cand.c1x - prevC1x, cand.c2x - prevC2x)
      : 0;
    const totalCost =
      ev.hitCount * 100000 +
      ev.penDepth * 250 +
      ev.softProxCost * 8 +
      deflectDist +
      temporalCost;
    if (totalCost < bestCost) {
      bestCost = totalCost;
      best = cand;
    }
  }

  return {
    c1x: Math.round(best.c1x * 10) / 10,
    c1y: Math.round(best.c1y * 10) / 10,
    c2x: Math.round(best.c2x * 10) / 10,
    c2y: Math.round(best.c2y * 10) / 10,
  };
}

/**
 * Active spotlight set:
 * Returns ONLY the explicitly selected nodes (`selectedNodeIds`, or `[seedNodeId]` if passed).
 * Never runs a whole-graph BFS so `Shift + Click` multi-selection never lights up unselected nodes across the graph!
 */
function computeActiveSpotlightSet(
  seedNodeId: string | null = focusedNodeId,
): Set<string> | null {
  if (pluginSpotlightSet !== null) {
    return new Set<string>(pluginSpotlightSet);
  }
  if (!SNAP) return null;
  if (selectedNodeIds.size > 0) {
    return new Set<string>(selectedNodeIds);
  }
  if (!seedNodeId) return null;
  const cleanSeed = seedNodeId.replace(/^#/, "");
  return new Set<string>([cleanSeed]);
}

function computeNodeDegreeStats(cleanId: string): { inDeg: number; outDeg: number; total: number } {
  if (!SNAP) return { inDeg: 0, outDeg: 0, total: 0 };
  let inDeg = 0;
  let outDeg = 0;
  for (const e of SNAP.scene.edges) {
    if (e.source_id.replace(/^#/, "") === cleanId) outDeg++;
    if (e.target_id.replace(/^#/, "") === cleanId) inDeg++;
  }
  return { inDeg, outDeg, total: inDeg + outDeg };
}

export interface NodeCanvasLayerRankInput {
  isSelectable: boolean;
  isOtherDoc?: boolean;
  isSelected: boolean;
  isFocused: boolean;
  isHovered: boolean;
  isHighlightedEntity?: boolean;
  inSpotlight?: boolean;
  expandMix: number;
  spotMix?: number;
}

/**
 * Computes the z-layer draw & hit-test rank for a canvas node (higher rank = drawn later on top & hit-tested first):
 * - Focused (clicked) node (`isFocused = true`) always sits on the highest layer (`320+`) above all overlapping entity/expanded cards.
 * - Multi-selected nodes (`isSelected = true`) sit right below the primary focused node (`240+`).
 * - Hovered nodes (`isHovered = true`) sit above unselected expanded cards (`180+`).
 * - Highlighted-entity expanded nodes (`isHighlightedEntity = true`) sit above rest nodes (`30+`).
 */
export function computeNodeCanvasLayerRank(params: NodeCanvasLayerRankInput): number {
  const expand = Math.max(
    0,
    Math.min(1, Number.isFinite(params.expandMix) ? params.expandMix : 0),
  );
  const spot = Math.max(
    0,
    Math.min(1, Number.isFinite(params.spotMix ?? 1) ? (params.spotMix ?? 1) : 1),
  );
  if (!params.isSelectable || params.isOtherDoc) {
    return expand * 0.1;
  }
  if (params.isFocused) {
    return 320 + (params.isHovered ? 30 : 0) + expand * 10 + spot * 2;
  }
  if (params.isSelected) {
    return 240 + (params.isHovered ? 25 : 0) + expand * 10 + spot * 2;
  }
  if (params.isHovered) {
    return 180 + expand * 10 + spot * 2;
  }
  if (params.isHighlightedEntity) {
    return 30 + (params.inSpotlight !== false ? 8 : 0) + expand * 10 + spot * 2;
  }
  return 10 + (params.inSpotlight !== false ? 4 : 0) + expand * 8 + spot * 2;
}

/**
 * Determines whether a node's full detail card should be expanded on the canvas:
 * - Hovering a node (`isHovered = true`) expands its detail card; moving the pointer away (`isHovered = false`)
 *   automatically closes it unless the node was pinned via `Shift + Click` or belongs to an active entity filter.
 * - Normal click (`isSelected = true`, `isShiftPinned = false`) does NOT pin the detail card open once hover leaves,
 *   unless an entity filter is active (`isHighlightedEntity = true`).
 * - `Shift + Click` (`isSelected = true`, `isShiftPinned = true`) pins the detail card open (`常驻`) until dismissed.
 */
export function shouldExpandNodeDetailCard(params: {
  isSelectable: boolean;
  isHovered: boolean;
  isSelected: boolean;
  isShiftPinned: boolean;
  isHighlightedEntity?: boolean;
}): boolean {
  if (!params.isSelectable) return false;
  if (params.isHovered || (params.isSelected && params.isShiftPinned)) {
    return true;
  }
  if (params.isHighlightedEntity) {
    return true;
  }
  return false;
}

export interface Node3DVisualOpacityInput {
  isOtherDoc: boolean;
  isSelected: boolean;
  hasSelection: boolean;
  hasHighlightedEntity: boolean;
  spotMix: number;
  expandMix?: number;
  temporalPresence: number;
  branchAlphaMultiplier: number;
}

/**
 * Computes the unified `[0.0 .. 1.0]` visual opacity shared 1:1 between a 3D node sculpture
 * (`SdfNodeSculptureInput.opacity` / `drawSkeuomorphicLowPolyNodeModel`) and its floating 3D
 * caption (`drawNodeSandboxCaption3D` `ctx.globalAlpha`), so unselected nodes never vanish when
 * another node is selected and instead dim smoothly to the exact same opacity (`0.20`, or `0.12`
 * when an `@entity` thread is highlighted) as their captions.
 */
export function compute3DNodeVisualOpacity(input: Node3DVisualOpacityInput): number {
  const clamp01 = (v: number, fallback = 1): number =>
    Math.max(0, Math.min(1, Number.isFinite(v) ? v : fallback));
  const clampedSpot = clamp01(input.spotMix, 1);
  const rawExpand = clamp01(input.expandMix ?? 0, 0);
  const smoothExpand = rawExpand * rawExpand * (3 - 2 * rawExpand);
  const clampedPresence = clamp01(input.temporalPresence, 1);
  const clampedBranch = clamp01(input.branchAlphaMultiplier, 1);

  const unselectedRestOpacity =
    (input.hasSelection && input.hasHighlightedEntity ? 0.12 : 0.20) + clampedSpot * 0.80;
  const baseOpacity = input.isOtherDoc
    ? 0.32
    : input.isSelected
      ? 1.0
      : Math.max(unselectedRestOpacity, smoothExpand);
  return Math.max(0, Math.min(1, baseOpacity * clampedPresence * clampedBranch));
}

/**
 * Resolves the active CSS cursor for the spatial canvas:
 * - Immediately turns into `"grabbing"` as soon as any canvas pan, 3D orbit, node drag, or territory drag starts (`mousedown`)
 *   and remains `"grabbing"` throughout the entire drag gesture (`mousemove`).
 * - Shows `"pointer"` when hovering a clickable `@source` citation pill.
 * - Shows `"grab"` when hovering a draggable/selectable node or a draggable territory title header bar, and `"default"` on idle canvas background.
 */
export function resolveCanvasCursorStyle(state: {
  isDraggingCanvas: boolean;
  isOrbitDragging: boolean;
  isDraggingNode: boolean;
  isDraggingTerritory?: boolean;
  isDraggingSwimlane?: boolean;
  isHoveringSourceChip: boolean;
  isHoveringTerritoryHeader?: boolean;
  isHoveringSwimlaneHeader?: boolean;
  isHoveringNode: boolean;
}): "grabbing" | "pointer" | "grab" | "default" {
  if (
    state.isDraggingCanvas ||
    state.isOrbitDragging ||
    state.isDraggingNode ||
    state.isDraggingTerritory ||
    state.isDraggingSwimlane
  ) {
    return "grabbing";
  }
  if (state.isHoveringSourceChip) {
    return "pointer";
  }
  if (state.isHoveringNode || state.isHoveringTerritoryHeader || state.isHoveringSwimlaneHeader) {
    return "grab";
  }
  return "default";
}

function computeLinkedSourcesBlockHeight(sourceCount: number): number {
  const visibleCount = Math.min(3, Math.max(0, sourceCount));
  return visibleCount > 0 ? visibleCount * 22 + 4 : 0;
}

function drawExpandedCardLinkedSources(
  ctx: CanvasRenderingContext2D,
  cleanId: string,
  caseId: string,
  linkedSources: LinkedSourceChipSpec[],
  cardLocalX: number,
  startLocalY: number,
  cardLocalW: number,
  worldAnchorCenterX: number,
  worldAnchorTopY: number,
  localScale: number,
  smoothExpand: number,
  isSelectable: boolean,
  targetHitBoxes: WorldSourceChipHitBox[],
) {
  const visibleSources = linkedSources.slice(0, 3);
  if (visibleSources.length === 0) return;

  const chipX = cardLocalX + 10;
  const chipW = cardLocalW - 20;
  const chipH = 19;
  const chipStepY = 22;
  const ctaText = currentLang === "zh" ? "预览 ↗" : "Open ↗";

  visibleSources.forEach((spec, idx) => {
    const chipY = startLocalY + idx * chipStepY;
    const chipKey = `${cleanId}::${spec.raw}`;
    const isChipHovered = isSelectable && hoveredSourceChipKey === chipKey;

    if (isSelectable && smoothExpand > 0.45) {
      targetHitBoxes.push({
        key: chipKey,
        node_id: cleanId,
        case_id: caseId,
        raw_source: spec.raw,
        rel_path: spec.relPath,
        label: spec.label,
        wx: worldAnchorCenterX + chipX * localScale,
        wy: worldAnchorTopY + chipY * localScale,
        ww: chipW * localScale,
        wh: chipH * localScale,
      });
    }

    ctx.save();
    ctx.fillStyle = isChipHovered
      ? "rgba(99, 102, 241, 0.30)"
      : "rgba(99, 102, 241, 0.14)";
    ctx.strokeStyle = isChipHovered
      ? "#818CF8"
      : "rgba(129, 140, 248, 0.34)";
    ctx.lineWidth = isChipHovered ? 1.15 : 0.9;
    drawRoundedRect(ctx, chipX, chipY, chipW, chipH, 4.5);
    ctx.fill();
    ctx.stroke();

    // Circular status dot (Editorial Obsidian 4-sided border + dot)
    ctx.fillStyle = isChipHovered ? "#C7D2FE" : "#818CF8";
    ctx.beginPath();
    ctx.arc(chipX + 7.5, chipY + chipH * 0.5, 2.3, 0, Math.PI * 2);
    ctx.fill();

    // `@source` badge tag
    ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
    ctx.fillStyle = isChipHovered ? "#E0E7FF" : "#A5B4FC";
    const tagText = "SOURCE";
    ctx.fillText(tagText, chipX + 14, chipY + 12.8);
    const tagW = ctx.measureText(tagText).width;

    // Right CTA ("预览 ↗" / "Open ↗")
    ctx.font = `600 8.8px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    const ctaW = ctx.measureText(ctaText).width;
    ctx.fillStyle = isChipHovered ? "#FFFFFF" : "#A5B4FC";
    ctx.fillText(ctaText, chipX + chipW - ctaW - 7, chipY + 12.8);

    // Source label (truncated to fit cleanly between SOURCE tag and right CTA)
    const labelStartX = chipX + 19 + tagW;
    const maxLabelW = Math.max(30, chipX + chipW - ctaW - 13 - labelStartX);
    ctx.font = `500 10.2px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    ctx.fillStyle = isChipHovered ? "#FFFFFF" : "#F1F5F9";
    const fittedLabel = truncateTextToWidth(ctx, spec.label, maxLabelW);
    ctx.fillText(fittedLabel, labelStartX, chipY + 13);
    ctx.restore();
  });
}

function drawExpandedCardWhatIfChip(
  ctx: CanvasRenderingContext2D,
  cleanId: string,
  nodeBranchId: string,
  pivotBranches: WhatIfBranchDetail[],
  cardLocalX: number,
  startLocalY: number,
  cardLocalW: number,
  worldAnchorCenterX: number,
  worldAnchorTopY: number,
  localScale: number,
  smoothExpand: number,
  isSelectable: boolean,
  targetHitBoxes: WorldWhatIfChipHitBox[],
) {
  const chipX = cardLocalX + 10;
  const chipY = startLocalY;
  const chipW = cardLocalW - 20;
  const chipH = 19;

  const isNodeOnWhatIf = nodeBranchId !== "main";
  const hasPivotBranches = pivotBranches.length > 0;
  const primaryBranch = pivotBranches[0];
  const activeSimBranch =
    !showAllWhatIfBranches && SNAP?.active_branch_id && SNAP.active_branch_id !== "main"
      ? SNAP.active_branch_id
      : null;
  const canAppendToActiveSim = !isNodeOnWhatIf && Boolean(activeSimBranch) && !hasPivotBranches;
  const action: WorldWhatIfChipHitBox["action"] =
    isNodeOnWhatIf || canAppendToActiveSim
      ? "append-step"
      : hasPivotBranches
        ? "switch-branch"
        : "create-branch";
  const targetBranchId = isNodeOnWhatIf
    ? nodeBranchId
    : canAppendToActiveSim && activeSimBranch
      ? activeSimBranch
      : hasPivotBranches
        ? primaryBranch.branch_id
        : `what-if/plan-${cleanId}`;
  const visualBranchId = isNodeOnWhatIf
    ? nodeBranchId
    : canAppendToActiveSim && activeSimBranch
      ? activeSimBranch
      : hasPivotBranches
        ? primaryBranch.branch_id
        : `what-if/plan-${cleanId}`;
  const wiToken = getWhatIfBranchVisualToken(visualBranchId);
  const chipKey = `whatif::${cleanId}::${targetBranchId}`;
  const isChipHovered = isSelectable && hoveredWhatIfChipKey === chipKey;

  if (isSelectable && smoothExpand > 0.45) {
    targetHitBoxes.push({
      key: chipKey,
      node_id: cleanId,
      branch_id: targetBranchId,
      action,
      wx: worldAnchorCenterX + chipX * localScale,
      wy: worldAnchorTopY + chipY * localScale,
      ww: chipW * localScale,
      wh: chipH * localScale,
    });
  }

  ctx.save();
  ctx.fillStyle = isChipHovered
    ? hexToRgba(wiToken.accentHex, 0.28)
    : hasPivotBranches || isNodeOnWhatIf || canAppendToActiveSim
      ? wiToken.badgeBg
      : hexToRgba(wiToken.accentHex, 0.08);
  ctx.strokeStyle = isChipHovered
    ? wiToken.accentHex
    : hasPivotBranches || isNodeOnWhatIf || canAppendToActiveSim
      ? wiToken.badgeBorder
      : hexToRgba(wiToken.accentHex, 0.24);
  ctx.lineWidth = isChipHovered ? 1.15 : 0.9;
  drawRoundedRect(ctx, chipX, chipY, chipW, chipH, 4.5);
  ctx.fill();
  ctx.stroke();

  // Circular status dot (Editorial Obsidian 4-sided border + dot)
  ctx.fillStyle = isChipHovered ? wiToken.textHex : wiToken.accentHex;
  ctx.beginPath();
  ctx.arc(chipX + 7.5, chipY + chipH * 0.5, 2.3, 0, Math.PI * 2);
  ctx.fill();

  // `WHAT-IF` badge tag
  ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
  ctx.fillStyle = isChipHovered ? "#FFFFFF" : wiToken.textHex;
  const tagText =
    hasPivotBranches && pivotBranches.length > 1
      ? `WHAT-IF×${pivotBranches.length}`
      : isNodeOnWhatIf
        ? wiToken.badgeText
        : "WHAT-IF";
  ctx.fillText(tagText, chipX + 14, chipY + 12.8);
  const tagW = ctx.measureText(tagText).width;

  const ctaText =
    isNodeOnWhatIf || canAppendToActiveSim
      ? t("whatif.canvasChipCtaStep")
      : hasPivotBranches
        ? t("whatif.canvasChipCtaSwitch")
        : t("whatif.canvasChipCtaCreate");
  ctx.font = `600 8.8px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  const ctaW = ctx.measureText(ctaText).width;
  ctx.fillStyle = isChipHovered ? "#FFFFFF" : wiToken.textHex;
  ctx.fillText(ctaText, chipX + chipW - ctaW - 7, chipY + 12.8);

  const labelText = isNodeOnWhatIf
    ? formatWhatIfFriendlyName(nodeBranchId)
    : canAppendToActiveSim && activeSimBranch
      ? formatWhatIfFriendlyName(activeSimBranch)
      : hasPivotBranches
        ? `${primaryBranch.branch_id} · ${primaryBranch.hypothesis}`
        : currentLang === "zh"
          ? `从 #${cleanId} 新建平行推演`
          : `New What-If from #${cleanId}`;
  const labelStartX = chipX + 19 + tagW;
  const maxLabelW = Math.max(30, chipX + chipW - ctaW - 13 - labelStartX);
  ctx.font = `500 10.2px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  ctx.fillStyle = isChipHovered ? "#FFFFFF" : "#F1F5F9";
  const fittedLabel = truncateTextToWidth(ctx, labelText, maxLabelW);
  ctx.fillText(fittedLabel, labelStartX, chipY + 13);
  ctx.restore();
}

function computePluginChipsBlockHeight(chipCount: number): number {
  return chipCount > 0 ? chipCount * 22 + 2 : 0;
}

function drawExpandedCardPluginChips(
  ctx: CanvasRenderingContext2D,
  node: NodeSpatialLayout,
  cardLocalX: number,
  startLocalY: number,
  cardLocalW: number,
  worldAnchorCenterX: number,
  worldAnchorTopY: number,
  localScale: number,
  smoothExpand: number,
  isSelectable: boolean,
  targetHitBoxes: WorldPluginChipHitBox[],
): number {
  if (!pluginHost) return 0;
  const chips = pluginHost.evaluateCardActionChips(node);
  if (chips.length === 0) return 0;

  const chipX = cardLocalX + 10;
  const chipW = cardLocalW - 20;
  const chipH = 19;
  const chipStepY = 22;
  const cleanId = node.node_id.replace(/^#/, "");

  chips.forEach((c, idx) => {
    const chipY = startLocalY + idx * chipStepY;
    const chipKey = `plugin-chip::${cleanId}::${c.key}`;
    const isChipHovered = isSelectable && hoveredPluginChipKey === chipKey;

    if (isSelectable && smoothExpand > 0.45) {
      targetHitBoxes.push({
        key: chipKey,
        chip_id: c.key,
        node_id: cleanId,
        wx: worldAnchorCenterX + chipX * localScale,
        wy: worldAnchorTopY + chipY * localScale,
        ww: chipW * localScale,
        wh: chipH * localScale,
        onActivate: () => c.onClick(node),
      });
    }

    ctx.save();
    const bgRgba = isChipHovered
      ? hexToRgba(c.accentHex, 0.32)
      : hexToRgba(c.accentHex, 0.12);
    const borderRgba = isChipHovered
      ? c.accentHex
      : hexToRgba(c.accentHex, 0.36);

    ctx.fillStyle = bgRgba;
    ctx.strokeStyle = borderRgba;
    ctx.lineWidth = isChipHovered ? 1.15 : 0.9;
    drawRoundedRect(ctx, chipX, chipY, chipW, chipH, 4.5);
    ctx.fill();
    ctx.stroke();

    // Circular status dot
    ctx.fillStyle = isChipHovered ? "#FFFFFF" : c.accentHex;
    ctx.beginPath();
    ctx.arc(chipX + 7.5, chipY + chipH * 0.5, 2.3, 0, Math.PI * 2);
    ctx.fill();

    // Tag / Badge
    const tagText = c.tag ?? "ACTION";
    ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
    ctx.fillStyle = isChipHovered ? "#FFFFFF" : c.accentHex;
    ctx.fillText(tagText, chipX + 14, chipY + 12.8);
    const tagW = ctx.measureText(tagText).width;

    // Right CTA
    const ctaText = c.ctaText ?? "↗";
    ctx.font = `600 8.8px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    const ctaW = ctx.measureText(ctaText).width;
    ctx.fillStyle = isChipHovered ? "#FFFFFF" : c.accentHex;
    ctx.fillText(ctaText, chipX + chipW - ctaW - 7, chipY + 12.8);

    // Label
    const labelStartX = chipX + 19 + tagW;
    const maxLabelW = Math.max(30, chipX + chipW - ctaW - 13 - labelStartX);
    ctx.font = `500 10.2px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    ctx.fillStyle = isChipHovered ? "#FFFFFF" : "#F1F5F9";
    const fittedLabel = truncateTextToWidth(ctx, c.label, maxLabelW);
    ctx.fillText(fittedLabel, labelStartX, chipY + 13);
    ctx.restore();
  });

  return chips.length * chipStepY;
}

/**
 * Computes a zoom-compensated local world-space scale factor for an expanding node detail card:
 * - At rest (`smoothExpand = 0`): returns `1.0` (standard world-space scale).
 * - When expanded (`smoothExpand -> 1.0`): compensates `1 / zoom` so the card's effective
 *   on-screen scale (`zoom * localScale`) always lands in the high-legibility range `[1.08 .. 1.24]`,
 *   whether the canvas is zoomed out to 10% overview or zoomed in to 200%.
 */
function computeAdaptiveDetailCardScale(currentZoom: number, smoothExpand: number): number {
  if (smoothExpand <= 0.001) return 1.0;
  const safeZoom = Math.max(0.1, currentZoom);
  const targetScreenScale = Math.max(1.08, Math.min(1.24, 1.14 * Math.pow(safeZoom, 0.08)));
  const fullDetailWorldScale = targetScreenScale / safeZoom;
  return 1.0 + (fullDetailWorldScale - 1.0) * smoothExpand;
}

/**
 * Keeps an expanded node detail card inside the visible canvas viewport when the node is near the
 * screen edge, while bounding the maximum nudge offset so a selected node's card never detaches or
 * stretches across the world when the user pans the scene far away.
 */
export function clampExpandedCardBoxInWorld(
  anchorCenterX: number,
  anchorTopY: number,
  worldCardW: number,
  worldCardH: number,
  smoothExpand: number,
  viewportW = 1280,
  viewportH = 800,
  overridePanX = panX,
  overridePanY = panY,
  overrideZoom = zoom,
): { centerX: number; topY: number } {
  if (smoothExpand <= 0.01) {
    return { centerX: anchorCenterX, topY: anchorTopY };
  }
  const safeZoom = Math.max(0.1, overrideZoom);
  // `<canvas>` sits inside `.obsidian-graph-pane`, which already excludes `.obsidian-editor-pane` width.
  const minScreenX = 14;
  const maxScreenX = Math.max(minScreenX + 260, viewportW - 14);
  const minScreenY = 14;
  const maxScreenY = Math.max(minScreenY + 160, viewportH - 44);

  const minWorldX = (minScreenX - overridePanX) / safeZoom;
  const maxWorldX = (maxScreenX - overridePanX) / safeZoom;
  const minWorldY = (minScreenY - overridePanY) / safeZoom;
  const maxWorldY = (maxScreenY - overridePanY) / safeZoom;

  const halfW = worldCardW * 0.5;
  const clampedCenterX =
    maxWorldX - minWorldX > worldCardW
      ? Math.max(minWorldX + halfW, Math.min(maxWorldX - halfW, anchorCenterX))
      : (minWorldX + maxWorldX) * 0.5;
  const clampedTopY =
    maxWorldY - minWorldY > worldCardH
      ? Math.max(minWorldY, Math.min(maxWorldY - worldCardH, anchorTopY))
      : minWorldY;

  // Bound the maximum world-space shift so panning the scene far away never pulls a card away from its node
  const maxShiftX = worldCardW * 0.52;
  const maxShiftY = worldCardH * 0.52;
  const dx = Math.max(-maxShiftX, Math.min(maxShiftX, clampedCenterX - anchorCenterX));
  const dy = Math.max(-maxShiftY, Math.min(maxShiftY, clampedTopY - anchorTopY));

  return {
    centerX: anchorCenterX + dx * smoothExpand,
    topY: anchorTopY + dy * smoothExpand,
  };
}

export interface WorldBoundsBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  centerX: number;
  centerY: number;
}

export interface SettledCanvasViewportMetrics {
  width: number;
  height: number;
  unobstructedHeight: number;
  centerX: number;
  centerY: number;
  bottomDockInset: number;
}

const BOTTOM_DOCK_OPEN_INSET_PX = 68;

// Because `.obsidian-graph-pane` and `.obsidian-editor-pane` are flex siblings inside
// `#unified-main-stage`, `<canvas>` already has the exact visible width (`rectWidth`) once settled.
function getVisibleCanvasCenterX(rectWidth: number): number {
  return rectWidth * 0.5;
}

/**
 * Resolves the settled `<canvas>` viewport dimensions and unobstructed visual center:
 * - Immune to mid-transition `.obsidian-editor-pane` CSS `width` animations (`0px ⇄ --drawer-w`)
 *   by deriving settled canvas width from `#unified-main-stage` width minus target drawer width.
 * - Subtracts the `68px` slide-up Bottom Dock Layer 2 (`#aeon-scrubber-dock[data-dock-open="true"]`)
 *   so focused nodes, territories, and Parallel Deduction (`what-if`) swimlanes are never occluded.
 */
export function resolveSettledCanvasViewportMetrics(
  overrideViewportW?: number,
  overrideViewportH?: number,
  bottomDockOpenOverride?: boolean,
  overrideStageWidth?: number,
): SettledCanvasViewportMetrics {
  const isDockOpen = bottomDockOpenOverride ?? bottomDockOpenState.isOpen;
  if (
    typeof overrideViewportW === "number" &&
    overrideViewportW > 0 &&
    typeof overrideViewportH === "number" &&
    overrideViewportH > 0
  ) {
    const dockInset = isDockOpen && overrideViewportH > 180 ? BOTTOM_DOCK_OPEN_INSET_PX : 0;
    const unobstructedHeight = Math.max(80, overrideViewportH - dockInset);
    return {
      width: overrideViewportW,
      height: overrideViewportH,
      unobstructedHeight,
      centerX: overrideViewportW * 0.5,
      centerY: unobstructedHeight * 0.5,
      bottomDockInset: dockInset,
    };
  }

  if (
    typeof overrideStageWidth === "number" &&
    overrideStageWidth > 0 &&
    typeof overrideViewportH === "number" &&
    overrideViewportH > 0
  ) {
    const drawerW = activeStageMode === "canvas" ? canvasDrawerVisibleWidth(canvasDrawerState) : 0;
    const settledW = Math.max(160, overrideStageWidth - drawerW);
    const dockInset = isDockOpen && overrideViewportH > 180 ? BOTTOM_DOCK_OPEN_INSET_PX : 0;
    const unobstructedHeight = Math.max(80, overrideViewportH - dockInset);
    return {
      width: settledW,
      height: overrideViewportH,
      unobstructedHeight,
      centerX: settledW * 0.5,
      centerY: unobstructedHeight * 0.5,
      bottomDockInset: dockInset,
    };
  }

  const stageEl =
    typeof document !== "undefined" ? document.getElementById("unified-main-stage") : null;
  const canvasEl =
    typeof document !== "undefined"
      ? (document.getElementById("bitemporal-graph-canvas") as HTMLCanvasElement | null)
      : null;
  const stageRect = stageEl?.getBoundingClientRect();
  const canvasRect = canvasEl?.getBoundingClientRect();

  let settledW = overrideViewportW ?? 0;
  if (settledW <= 0) {
    if (stageRect && stageRect.width > 0) {
      const drawerW = activeStageMode === "canvas" ? canvasDrawerVisibleWidth(canvasDrawerState) : 0;
      settledW = Math.max(160, stageRect.width - drawerW);
    } else if (canvasRect && canvasRect.width > 0) {
      settledW = canvasRect.width;
    }
  }

  let settledH = overrideViewportH ?? 0;
  if (settledH <= 0) {
    if (canvasRect && canvasRect.height > 40) {
      settledH = canvasRect.height;
    } else if (stageRect && stageRect.height > 80) {
      // Fallback when exiting `preview` stage mode before `<canvas>` flex layout paints (`38px` tab bar + `34px` dock bar)
      settledH = Math.max(120, stageRect.height - 72);
    }
  }

  if (settledW <= 0 || settledH <= 0) {
    return {
      width: 0,
      height: 0,
      unobstructedHeight: 0,
      centerX: 0,
      centerY: 0,
      bottomDockInset: 0,
    };
  }

  const dockInset = isDockOpen && settledH > 180 ? BOTTOM_DOCK_OPEN_INSET_PX : 0;
  const unobstructedHeight = Math.max(80, settledH - dockInset);
  return {
    width: settledW,
    height: settledH,
    unobstructedHeight,
    centerX: settledW * 0.5,
    centerY: unobstructedHeight * 0.5,
    bottomDockInset: dockInset,
  };
}

/**
 * Pure fit-to-viewport solver computing `(targetPanX, targetPanY, targetZoom)` so `bounds`
 * fits inside `(viewportWidth, viewportHeight - bottomDockInset)` with breathing margins and
 * clamped zoom `[minZoom, maxZoom]` (default `[0.10, 0.92]`).
 */
export function computeFitCameraTargetForBounds(
  bounds: WorldBoundsBox,
  viewportWidth: number,
  viewportHeight: number,
  options?: {
    minZoom?: number;
    maxZoom?: number;
    padX?: number;
    padY?: number;
    bottomDockInset?: number;
  },
): { targetPanX: number; targetPanY: number; targetZoom: number } {
  const minZoom = options?.minZoom ?? 0.1;
  const maxZoom = options?.maxZoom ?? 0.92;
  const dockInset = options?.bottomDockInset ?? 0;
  const unobstructedH = Math.max(80, viewportHeight - dockInset);
  const padX = Math.min(options?.padX ?? 36, viewportWidth * 0.12);
  const padY = Math.min(options?.padY ?? 36, unobstructedH * 0.12);
  const availW = Math.max(64, viewportWidth - padX * 2);
  const availH = Math.max(64, unobstructedH - padY * 2);
  const spanX = Math.max(180, bounds.maxX - bounds.minX);
  const spanY = Math.max(140, bounds.maxY - bounds.minY);
  const rawFitZoom = Math.min(availW / spanX, availH / spanY);
  const fitZoom = Math.round(Math.max(minZoom, Math.min(maxZoom, rawFitZoom)) * 10000) / 10000;
  const visCenterX = getVisibleCanvasCenterX(viewportWidth);
  const visCenterY = unobstructedH * 0.5;
  return {
    targetPanX: Math.round(visCenterX - bounds.centerX * fitZoom),
    targetPanY: Math.round(visCenterY - bounds.centerY * fitZoom),
    targetZoom: fitZoom,
  };
}

interface DeterministicNodeWorldEntry {
  node: NodeSpatialLayout;
  cleanId: string;
  territoryKey: string;
  wx: number;
  wy: number;
  projectedBounds: WorldBoundsBox;
}

interface DeterministicTerritoryWorldEntry {
  info: TerritoryLayoutInfo;
  groundBounds: { minX: number; minY: number; maxX: number; maxY: number };
  projectedBounds: WorldBoundsBox;
}

function collectDeterministicSceneWorldGeometry(options?: {
  mode?: "2d" | "3d";
  targetYaw?: number;
  targetPitch?: number;
  aspectRatio?: number;
  activeBranchId?: string;
  showAllBranches?: boolean;
}): {
  nodes: DeterministicNodeWorldEntry[];
  territories: Map<string, DeterministicTerritoryWorldEntry>;
} | null {
  if (!SNAP || !SNAP.scene) return null;
  const mode = options?.mode ?? activeViewMode;
  const targetYaw = options?.targetYaw ?? targetCameraYaw;
  const targetPitch = options?.targetPitch ?? targetCameraPitch;
  const aspectRatio = options?.aspectRatio ?? 16 / 9;
  const branchId = options?.activeBranchId ?? SNAP.active_branch_id;
  const showAll = options?.showAllBranches ?? showAllWhatIfBranches;
  const scrubDate = SNAP.scrubber_timestamp;

  const spatialLayout = computeProjectSpatialLayout({
    mode,
    activeBranchId: branchId,
    includeAllWhatIfBranches: showAll,
  });
  const territories = spatialLayout.territories;
  if (territories.size === 0) return null;

  const padCfg = getTerritoryPaddingConfig(mode);
  const territoryTotals = new Map<string, number>();
  const territoryCounter = new Map<string, number>();
  const territoryGroundBounds = new Map<
    string,
    { minX: number; minY: number; maxX: number; maxY: number; info: TerritoryLayoutInfo }
  >();

  for (const [tid, tinfo] of territories.entries()) {
    territoryGroundBounds.set(tid, {
      minX: Number.POSITIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
      info: tinfo,
    });
  }

  const filteredGeom = filterAndOverlayCounterfactualScene(
    SNAP.scene.nodes,
    SNAP.scene.edges,
    branchId,
    showAll,
  );
  const visibleNodes: Array<{ n: NodeSpatialLayout; territoryKey: string }> = [];
  for (const n of filteredGeom.renderableNodes) {
    if (!shouldShowNodeInBranchView(n.branch_id, branchId, showAll)) {
      continue;
    }
    if (scrubDate && n.event_time && n.event_time > scrubDate && n.recorded_at > scrubDate) {
      continue;
    }
    let territoryKey = n.case_id;
    if (!territories.has(territoryKey)) {
      const matched = Array.from(territories.values()).find(
        (tItem) =>
          tItem.case_id === n.case_id ||
          (tItem.kind === "principle" && (n.layer === 5 || n.node_type === "principle")),
      );
      if (matched) {
        territoryKey = matched.case_id;
      }
    }
    if (!territories.has(territoryKey)) continue;
    visibleNodes.push({ n, territoryKey });
    territoryTotals.set(territoryKey, (territoryTotals.get(territoryKey) ?? 0) + 1);
  }

  const targetRig =
    mode === "3d"
      ? new KeystaveCameraRig3D({
          yaw: targetYaw,
          pitch: targetPitch,
          lookAtX: activeSandboxLookAtX,
          lookAtY: activeSandboxLookAtY,
          orthoBlend: 0.42,
          aspectRatio,
        })
      : null;

  const CARD_W = 228;
  const CARD_H = 82;
  const nodeEntries: DeterministicNodeWorldEntry[] = [];

  visibleNodes.forEach(({ n, territoryKey }, globalIdx) => {
    const tinfo = territories.get(territoryKey)!;
    const localIdx = territoryCounter.get(territoryKey) ?? 0;
    territoryCounter.set(territoryKey, localIdx + 1);
    const totalInTerritory = territoryTotals.get(territoryKey) ?? 1;
    const cleanId = n.node_id.replace(/^#/, "");
    const customKey = getCustomNodePosKey(cleanId, n.branch_id, mode);
    const customPos = customNodePosMap.get(customKey);
    const offset = computeTargetNodeOffsetInTerritory(
      n,
      localIdx,
      totalInTerritory,
      globalIdx,
      mode,
      spatialLayout.nodeOffsets,
    );
    const wx = customPos ? customPos.wx : tinfo.originX + offset.dx;
    const wy = customPos ? customPos.wy : tinfo.originY + offset.dy;
    const bnd = territoryGroundBounds.get(territoryKey);
    if (bnd) {
      if (mode === "2d") {
        bnd.minX = Math.min(bnd.minX, wx - padCfg.padX);
        bnd.minY = Math.min(bnd.minY, wy - padCfg.padTop);
        bnd.maxX = Math.max(bnd.maxX, wx + CARD_W + padCfg.padX);
        bnd.maxY = Math.max(bnd.maxY, wy + CARD_H + padCfg.padBottom);
      } else {
        bnd.minX = Math.min(bnd.minX, wx - 84 - padCfg.padX);
        bnd.minY = Math.min(bnd.minY, wy - 56 - padCfg.padTop);
        bnd.maxX = Math.max(bnd.maxX, wx + 84 + padCfg.padX);
        bnd.maxY = Math.max(bnd.maxY, wy + 52 + padCfg.padBottom);
      }
    }

    let projectedBounds: WorldBoundsBox;
    if (mode === "2d" || !targetRig) {
      projectedBounds = {
        minX: wx,
        minY: wy,
        maxX: wx + CARD_W,
        maxY: wy + CARD_H,
        centerX: wx + CARD_W * 0.5,
        centerY: wy + CARD_H * 0.5,
      };
    } else {
      const anchor = targetRig.projectPoint(wx, wy, 0);
      const pts = [
        targetRig.projectPoint(wx - 92, wy - 58, 0),
        targetRig.projectPoint(wx + 92, wy - 58, 0),
        targetRig.projectPoint(wx + 92, wy + 58, 0),
        targetRig.projectPoint(wx - 92, wy + 58, 0),
        targetRig.projectPoint(wx - 56, wy - 40, 36),
        targetRig.projectPoint(wx + 56, wy + 40, 36),
        targetRig.projectPoint(wx, wy + 58, -10),
      ];
      let nMinX = Number.POSITIVE_INFINITY;
      let nMinY = Number.POSITIVE_INFINITY;
      let nMaxX = Number.NEGATIVE_INFINITY;
      let nMaxY = Number.NEGATIVE_INFINITY;
      for (const pt of pts) {
        nMinX = Math.min(nMinX, pt.x);
        nMinY = Math.min(nMinY, pt.y);
        nMaxX = Math.max(nMaxX, pt.x);
        nMaxY = Math.max(nMaxY, pt.y);
      }
      projectedBounds = {
        minX: nMinX,
        minY: nMinY,
        maxX: nMaxX,
        maxY: nMaxY,
        centerX: anchor.x,
        centerY: anchor.y,
      };
    }

    nodeEntries.push({
      node: n,
      cleanId,
      territoryKey,
      wx,
      wy,
      projectedBounds,
    });
  });

  const territoryMap = new Map<string, DeterministicTerritoryWorldEntry>();
  for (const [tid, bnd] of territoryGroundBounds.entries()) {
    if (!Number.isFinite(bnd.minX)) {
      continue;
    }
    const resolvedGround = {
      minX: bnd.minX,
      minY: bnd.minY,
      maxX: Math.max(bnd.minX + (mode === "3d" ? 220 : 280), bnd.maxX),
      maxY: Math.max(bnd.minY + (mode === "3d" ? 160 : 180), bnd.maxY),
    };

    let projBnd: WorldBoundsBox;
    if (mode === "2d" || !targetRig) {
      projBnd = {
        minX: resolvedGround.minX,
        minY: resolvedGround.minY,
        maxX: resolvedGround.maxX,
        maxY: resolvedGround.maxY,
        centerX: (resolvedGround.minX + resolvedGround.maxX) * 0.5,
        centerY: (resolvedGround.minY + resolvedGround.maxY) * 0.5,
      };
    } else {
      const corners = [
        targetRig.projectPoint(resolvedGround.minX, resolvedGround.minY, 0),
        targetRig.projectPoint(resolvedGround.maxX, resolvedGround.minY, 0),
        targetRig.projectPoint(resolvedGround.maxX, resolvedGround.maxY, 0),
        targetRig.projectPoint(resolvedGround.minX, resolvedGround.maxY, 0),
        targetRig.projectPoint(resolvedGround.minX, resolvedGround.minY, 36),
        targetRig.projectPoint(resolvedGround.maxX, resolvedGround.minY, 36),
        targetRig.projectPoint(resolvedGround.maxX, resolvedGround.maxY, -12),
        targetRig.projectPoint(resolvedGround.minX, resolvedGround.maxY, -12),
      ];
      let tMinX = Number.POSITIVE_INFINITY;
      let tMinY = Number.POSITIVE_INFINITY;
      let tMaxX = Number.NEGATIVE_INFINITY;
      let tMaxY = Number.NEGATIVE_INFINITY;
      for (const pt of corners) {
        tMinX = Math.min(tMinX, pt.x);
        tMinY = Math.min(tMinY, pt.y);
        tMaxX = Math.max(tMaxX, pt.x);
        tMaxY = Math.max(tMaxY, pt.y);
      }
      projBnd = {
        minX: tMinX,
        minY: tMinY,
        maxX: tMaxX,
        maxY: tMaxY,
        centerX: (tMinX + tMaxX) * 0.5,
        centerY: (tMinY + tMaxY) * 0.5,
      };
    }

    territoryMap.set(tid, {
      info: bnd.info,
      groundBounds: resolvedGround,
      projectedBounds: projBnd,
    });
  }

  return { nodes: nodeEntries, territories: territoryMap };
}

function unionWorldBounds(boxes: WorldBoundsBox[]): WorldBoundsBox | null {
  if (boxes.length === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const b of boxes) {
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  if (!Number.isFinite(minX)) return null;
  return {
    minX,
    minY,
    maxX,
    maxY,
    centerX: (minX + maxX) * 0.5,
    centerY: (minY + maxY) * 0.5,
  };
}

/**
 * Computes the deterministic world-space bounding box and geometric center of the scene
 * at the specified `mode` (`"2d"` or `"3d"`) and target 3D camera angles (`targetYaw, targetPitch`).
 * Uses target layout coordinates directly (never affected by in-flight pan, zoom, or old orbit state).
 */
export function computeSceneTargetWorldBounds(
  mode: "2d" | "3d" = activeViewMode,
  targetYaw = targetCameraYaw,
  targetPitch = targetCameraPitch,
  aspectRatio = 16 / 9,
): WorldBoundsBox {
  const geom = collectDeterministicSceneWorldGeometry({
    mode,
    targetYaw,
    targetPitch,
    aspectRatio,
  });
  if (!geom || !SNAP) {
    return { minX: 0, minY: 0, maxX: 1240, maxY: 640, centerX: 620, centerY: 320 };
  }

  const allEntries = Array.from(geom.territories.values());
  const activeScoped =
    canvasScope === "file"
      ? allEntries.filter(
          (entry) =>
            evaluateCanvasDocScopeItem(
              canvasScope,
              entry.info.case_id,
              entry.info.rel_path,
              SNAP!.active_file_path,
              SNAP!.vault_files,
              sourceReturnBreadcrumb?.caseId,
            ).isSelectable,
        )
      : allEntries;
  const targets = activeScoped.length > 0 ? activeScoped : allEntries;
  return (
    unionWorldBounds(targets.map((entry) => entry.projectedBounds)) ?? {
      minX: 0,
      minY: 0,
      maxX: 1240,
      maxY: 640,
      centerX: 620,
      centerY: 320,
    }
  );
}

function applyCameraBoundsFocus(
  bounds: WorldBoundsBox,
  options?: {
    fitZoom?: boolean;
    fixedZoom?: number;
    minZoom?: number;
    maxZoom?: number;
    padX?: number;
    padY?: number;
    overrideViewportW?: number;
    overrideViewportH?: number;
    bottomDockOpen?: boolean;
    overrideStageWidth?: number;
  },
): { targetPanX: number; targetPanY: number; targetZoom: number } {
  // Disable cursor-anchor zoom pivoting and orbit-delta pan shifting during programmatic framing
  zoomPivotAroundCursor = false;
  isCameraResettingOrbit = true;
  orbitPivotLock = null;
  panVelX = 0;
  panVelY = 0;
  logZoomVelocity = 0;

  const vp = resolveSettledCanvasViewportMetrics(
    options?.overrideViewportW,
    options?.overrideViewportH,
    options?.bottomDockOpen,
    options?.overrideStageWidth,
  );

  if (vp.width > 0 && vp.height > 0) {
    if (options?.fitZoom !== false) {
      const fitted = computeFitCameraTargetForBounds(bounds, vp.width, vp.height, {
        minZoom: options?.minZoom ?? 0.1,
        maxZoom: options?.maxZoom ?? 0.92,
        padX: options?.padX ?? 36,
        padY: options?.padY ?? 36,
        bottomDockInset: vp.bottomDockInset,
      });
      targetZoom = fitted.targetZoom;
      targetPanX = fitted.targetPanX;
      targetPanY = fitted.targetPanY;
    } else {
      const desiredZoom =
        typeof options?.fixedZoom === "number"
          ? options.fixedZoom
          : Math.max(options?.minZoom ?? 0.1, Math.min(options?.maxZoom ?? 2.1, targetZoom));
      targetZoom = Math.round(Math.max(0.1, Math.min(2.1, desiredZoom)) * 10000) / 10000;
      targetPanX = Math.round(vp.centerX - bounds.centerX * targetZoom);
      targetPanY = Math.round(vp.centerY - bounds.centerY * targetZoom);
    }

    // Clamp extreme off-screen starting glide radius so the target immediately enters view smoothly
    const dist = Math.hypot(panX - targetPanX, panY - targetPanY);
    const maxGlide = Math.max(540, Math.hypot(vp.width, vp.unobstructedHeight) * 0.58);
    if (dist > maxGlide) {
      const scale = maxGlide / dist;
      panX = targetPanX + (panX - targetPanX) * scale;
      panY = targetPanY + (panY - targetPanY) * scale;
    }
  } else {
    targetZoom = options?.fixedZoom ?? 0.92;
    targetPanX = 54;
    targetPanY = 38;
  }

  cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.65);
  if (typeof document !== "undefined") {
    const zoomLabel = document.getElementById("canvas-zoom-label");
    if (zoomLabel) zoomLabel.textContent = `${Math.round(targetZoom * 100)}%`;
  }
  saveCanvasViewportStateToStorage();
  return { targetPanX, targetPanY, targetZoom };
}

/**
 * Resets 3D camera orbit (`yaw = -0.14, pitch = 0.72` when `resetOrbit === true`), adaptively
 * computes fit-to-viewport zoom (`[10%, 92%]`), and centers the scene's deterministic bounding box
 * inside the settled unobstructed `<canvas>` viewport without cursor-anchor or drawer-transition drift.
 */
export function resetCameraViewAndFit(
  resetOrbit = true,
  overrideViewportW?: number,
  overrideViewportH?: number,
  bottomDockOpenOverride?: boolean,
  overrideStageWidth?: number,
): { targetPanX: number; targetPanY: number; targetZoom: number } {
  if (resetOrbit && activeViewMode === "3d") {
    activeViewPreset = "3d_iso";
    targetCameraYaw = -0.14;
    targetCameraPitch = 0.72;
    if (typeof document !== "undefined") {
      syncUnifiedToolbarDropdownUi();
    }
  }

  const vp = resolveSettledCanvasViewportMetrics(
    overrideViewportW,
    overrideViewportH,
    bottomDockOpenOverride,
    overrideStageWidth,
  );
  const aspect =
    vp.width > 0 && vp.unobstructedHeight > 0 ? vp.width / Math.max(1, vp.unobstructedHeight) : 16 / 9;
  const bounds = computeSceneTargetWorldBounds(
    activeViewMode,
    targetCameraYaw,
    targetCameraPitch,
    aspect,
  );

  return applyCameraBoundsFocus(bounds, {
    fitZoom: true,
    minZoom: 0.1,
    maxZoom: 0.92,
    padX: 36,
    padY: 36,
    overrideViewportW,
    overrideViewportH,
    bottomDockOpen: bottomDockOpenOverride,
    overrideStageWidth,
  });
}

export function centerCameraOnTerritory(
  caseId: string,
  options?: {
    fitZoom?: boolean;
    overrideViewportW?: number;
    overrideViewportH?: number;
    bottomDockOpen?: boolean;
    overrideStageWidth?: number;
  },
): { targetPanX: number; targetPanY: number; targetZoom: number } | null {
  const vp = resolveSettledCanvasViewportMetrics(
    options?.overrideViewportW,
    options?.overrideViewportH,
    options?.bottomDockOpen,
    options?.overrideStageWidth,
  );
  const aspect =
    vp.width > 0 && vp.unobstructedHeight > 0 ? vp.width / Math.max(1, vp.unobstructedHeight) : 16 / 9;
  const geom = collectDeterministicSceneWorldGeometry({
    mode: activeViewMode,
    targetYaw: targetCameraYaw,
    targetPitch: targetCameraPitch,
    aspectRatio: aspect,
  });

  let targetBounds = geom?.territories.get(caseId)?.projectedBounds ?? null;
  if (!targetBounds && geom) {
    const matched = Array.from(geom.territories.values()).find(
      (entry) => entry.info.case_id === caseId || entry.info.rel_path === `cases/${caseId}.md`,
    );
    if (matched) targetBounds = matched.projectedBounds;
  }
  if (!targetBounds) {
    const fallbackBox = renderedTerritoryHitBoxes.find((b) => b.case_id === caseId);
    if (fallbackBox) {
      targetBounds = {
        minX: fallbackBox.wx,
        minY: fallbackBox.wy,
        maxX: fallbackBox.wx + fallbackBox.ww,
        maxY: fallbackBox.wy + fallbackBox.wh,
        centerX: fallbackBox.wx + fallbackBox.ww * 0.5,
        centerY: fallbackBox.wy + fallbackBox.wh * 0.5,
      };
    }
  }
  if (!targetBounds) return null;

  return applyCameraBoundsFocus(targetBounds, {
    fitZoom: options?.fitZoom !== false,
    minZoom: 0.1,
    maxZoom: 0.92,
    padX: 40,
    padY: 40,
    overrideViewportW: options?.overrideViewportW,
    overrideViewportH: options?.overrideViewportH,
    bottomDockOpen: options?.bottomDockOpen,
    overrideStageWidth: options?.overrideStageWidth,
  });
}

export function centerCameraOnNode(
  nodeId: string,
  options?: {
    branchId?: string;
    adjustZoom?: boolean;
    overrideViewportW?: number;
    overrideViewportH?: number;
    bottomDockOpen?: boolean;
    overrideStageWidth?: number;
  },
): { targetPanX: number; targetPanY: number; targetZoom: number } | null {
  const cleanId = nodeId.replace(/^#/, "");
  const vp = resolveSettledCanvasViewportMetrics(
    options?.overrideViewportW,
    options?.overrideViewportH,
    options?.bottomDockOpen,
    options?.overrideStageWidth,
  );
  const aspect =
    vp.width > 0 && vp.unobstructedHeight > 0 ? vp.width / Math.max(1, vp.unobstructedHeight) : 16 / 9;
  const preferredBranch = options?.branchId ?? SNAP?.active_branch_id ?? "main";
  const geom = collectDeterministicSceneWorldGeometry({
    mode: activeViewMode,
    targetYaw: targetCameraYaw,
    targetPitch: targetCameraPitch,
    aspectRatio: aspect,
  });

  let nodeEntry =
    geom?.nodes.find((e) => e.cleanId === cleanId && e.node.branch_id === preferredBranch) ??
    geom?.nodes.find((e) => e.cleanId === cleanId && e.node.branch_id === "main") ??
    geom?.nodes.find((e) => e.cleanId === cleanId) ??
    null;

  let targetBounds = nodeEntry?.projectedBounds ?? null;
  if (!targetBounds) {
    const box = renderedNodeHitBoxes.find((b) => b.node_id === cleanId);
    if (box) {
      let cx = box.wx + box.ww * 0.5;
      let cy = box.wy + box.wh * 0.5;
      if (activeViewMode === "2d") {
        cx = box.nodeWx + 114;
        cy = box.nodeWy + 41;
      } else {
        const pt = activeSandboxCameraRig.projectPoint(box.nodeWx, box.nodeWy, 0);
        cx = pt.x;
        cy = pt.y;
      }
      targetBounds = {
        minX: cx - 114,
        minY: cy - 41,
        maxX: cx + 114,
        maxY: cy + 41,
        centerX: cx,
        centerY: cy,
      };
    }
  }
  if (!targetBounds) return null;

  if (
    nodeEntry &&
    SNAP &&
    canvasScope === "file" &&
    !evaluateCanvasDocScopeItem(
      canvasScope,
      nodeEntry.node.case_id,
      `cases/${nodeEntry.node.case_id}.md`,
      SNAP.active_file_path,
      SNAP.vault_files,
      sourceReturnBreadcrumb?.caseId,
    ).isSelectable
  ) {
    canvasScope = "project";
    if (typeof document !== "undefined") {
      syncUnifiedToolbarDropdownUi();
    }
  }

  return applyCameraBoundsFocus(targetBounds, {
    fitZoom: false,
    minZoom: options?.adjustZoom !== false ? 0.62 : 0.1,
    maxZoom: options?.adjustZoom !== false ? 1.28 : 2.1,
    overrideViewportW: options?.overrideViewportW,
    overrideViewportH: options?.overrideViewportH,
    bottomDockOpen: options?.bottomDockOpen,
    overrideStageWidth: options?.overrideStageWidth,
  });
}

export type WhatIfFocusTarget =
  | { kind: "branch"; branchId: string; pivotNodeId?: string }
  | { kind: "compare-all" }
  | { kind: "main"; pivotNodeId?: string; fromCompareAll?: boolean };

/**
 * Deterministic auto-locator & adaptive zoom framer for Parallel Deduction (`平行推演` / `what-if`):
 * - `branch`: Frames the combined bounding box of the mainline `pivotNode` AND all counterfactual
 *   `what-if/<slug>` swimlane nodes (plus swimlane header clearance) inside the unobstructed canvas
 *   above the open Bottom Dock Layer 2.
 * - `compare-all`: Frames all `what-if/*` swimlanes and their mainline pivot nodes together.
 * - `main`: Re-anchors cleanly on the pivot's mainline territory (or fits the mainline scene when
 *   exiting multi-branch comparison) so the camera never stares at empty space below shrunk territories.
 */
export function focusWhatIfScenarioOnCanvas(
  target: WhatIfFocusTarget,
  options?: {
    overrideViewportW?: number;
    overrideViewportH?: number;
    bottomDockOpen?: boolean;
    overrideStageWidth?: number;
  },
): { targetPanX: number; targetPanY: number; targetZoom: number } | null {
  if (!SNAP || !SNAP.scene) return null;
  if (activeStageMode === "preview" && typeof document !== "undefined") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  }

  const vp = resolveSettledCanvasViewportMetrics(
    options?.overrideViewportW,
    options?.overrideViewportH,
    options?.bottomDockOpen,
    options?.overrideStageWidth,
  );
  const aspect =
    vp.width > 0 && vp.unobstructedHeight > 0 ? vp.width / Math.max(1, vp.unobstructedHeight) : 16 / 9;

  if (target.kind === "branch") {
    if (target.branchId === "main") {
      return focusWhatIfScenarioOnCanvas(
        { kind: "main", pivotNodeId: target.pivotNodeId },
        options,
      );
    }
    const details = getResolvedWhatIfDetails();
    const matchedDetail = details.find((d) => d.branch_id === target.branchId);
    let cleanPivot = (target.pivotNodeId || matchedDetail?.pivot_node_id || "").replace(/^#/, "");
    if (!cleanPivot) {
      const bridgeEdge = SNAP.scene.edges.find(
        (ed) =>
          ed.branch_id === target.branchId &&
          SNAP!.scene.nodes.some(
            (mn) => mn.branch_id === "main" && mn.node_id.replace(/^#/, "") === ed.source_id.replace(/^#/, ""),
          ),
      );
      if (bridgeEdge) {
        cleanPivot = bridgeEdge.source_id.replace(/^#/, "");
      }
    }

    const geom = collectDeterministicSceneWorldGeometry({
      mode: activeViewMode,
      targetYaw: targetCameraYaw,
      targetPitch: targetCameraPitch,
      aspectRatio: aspect,
      activeBranchId: target.branchId,
      showAllBranches: showAllWhatIfBranches,
    });
    if (!geom) return null;

    const branchEntries = geom.nodes.filter((e) => e.node.branch_id === target.branchId);
    const pivotEntry = cleanPivot
      ? geom.nodes.find((e) => e.node.branch_id === "main" && e.cleanId === cleanPivot)
      : undefined;
    const focusEntries = pivotEntry ? [pivotEntry, ...branchEntries] : branchEntries;

    if (
      canvasScope === "file" &&
      focusEntries.some(
        (e) =>
          !evaluateCanvasDocScopeItem(
            canvasScope,
            e.node.case_id,
            `cases/${e.node.case_id}.md`,
            SNAP!.active_file_path,
            SNAP!.vault_files,
            sourceReturnBreadcrumb?.caseId,
          ).isSelectable,
      )
    ) {
      canvasScope = "project";
      if (typeof document !== "undefined") {
        syncUnifiedToolbarDropdownUi();
      }
    }

    const selectionId = cleanPivot || branchEntries[0]?.cleanId || "";
    if (selectionId) {
      setSingleCanvasNodeSelection(selectionId, false);
    }
    for (const entry of branchEntries) {
      const cur = nodeTemporalStateMap.get(`${entry.cleanId}::${entry.node.branch_id}`);
      if (cur) cur.pulse = Math.max(cur.pulse, 0.92);
    }

    const rawUnion = unionWorldBounds(focusEntries.map((e) => e.projectedBounds));
    if (!rawUnion) {
      if (matchedDetail?.case_id) {
        return centerCameraOnTerritory(matchedDetail.case_id, options);
      }
      return resetCameraViewAndFit(
        false,
        options?.overrideViewportW,
        options?.overrideViewportH,
        options?.bottomDockOpen,
        options?.overrideStageWidth,
      );
    }

    const paddedUnion: WorldBoundsBox = {
      minX: rawUnion.minX - 32,
      minY: rawUnion.minY - 46,
      maxX: rawUnion.maxX + 32,
      maxY: rawUnion.maxY + 28,
      centerX: rawUnion.centerX,
      centerY: (rawUnion.minY - 46 + (rawUnion.maxY + 28)) * 0.5,
    };
    return applyCameraBoundsFocus(paddedUnion, {
      fitZoom: true,
      minZoom: 0.1,
      maxZoom: 0.92,
      padX: 44,
      padY: 40,
      overrideViewportW: options?.overrideViewportW,
      overrideViewportH: options?.overrideViewportH,
      bottomDockOpen: options?.bottomDockOpen,
      overrideStageWidth: options?.overrideStageWidth,
    });
  }

  if (target.kind === "compare-all") {
    const geom = collectDeterministicSceneWorldGeometry({
      mode: activeViewMode,
      targetYaw: targetCameraYaw,
      targetPitch: targetCameraPitch,
      aspectRatio: aspect,
      activeBranchId: SNAP.active_branch_id,
      showAllBranches: true,
    });
    if (!geom) return null;

    const pivotIds = new Set(
      getResolvedWhatIfDetails()
        .map((d) => d.pivot_node_id.replace(/^#/, ""))
        .filter(Boolean),
    );
    for (const ed of SNAP.scene.edges) {
      if (ed.branch_id !== "main") {
        pivotIds.add(ed.source_id.replace(/^#/, ""));
      }
    }

    const whatIfEntries = geom.nodes.filter((e) => e.node.branch_id !== "main");
    const pivotEntries = geom.nodes.filter(
      (e) => e.node.branch_id === "main" && pivotIds.has(e.cleanId),
    );
    const focusEntries = [...pivotEntries, ...whatIfEntries];

    if (
      canvasScope === "file" &&
      focusEntries.some(
        (e) =>
          !evaluateCanvasDocScopeItem(
            canvasScope,
            e.node.case_id,
            `cases/${e.node.case_id}.md`,
            SNAP!.active_file_path,
            SNAP!.vault_files,
            sourceReturnBreadcrumb?.caseId,
          ).isSelectable,
      )
    ) {
      canvasScope = "project";
      if (typeof document !== "undefined") {
        syncUnifiedToolbarDropdownUi();
      }
    }

    const rawUnion = unionWorldBounds(focusEntries.map((e) => e.projectedBounds));
    if (!rawUnion) {
      return resetCameraViewAndFit(
        false,
        options?.overrideViewportW,
        options?.overrideViewportH,
        options?.bottomDockOpen,
        options?.overrideStageWidth,
      );
    }

    const paddedUnion: WorldBoundsBox = {
      minX: rawUnion.minX - 36,
      minY: rawUnion.minY - 48,
      maxX: rawUnion.maxX + 36,
      maxY: rawUnion.maxY + 32,
      centerX: rawUnion.centerX,
      centerY: (rawUnion.minY - 48 + (rawUnion.maxY + 32)) * 0.5,
    };
    return applyCameraBoundsFocus(paddedUnion, {
      fitZoom: true,
      minZoom: 0.1,
      maxZoom: 0.92,
      padX: 44,
      padY: 40,
      overrideViewportW: options?.overrideViewportW,
      overrideViewportH: options?.overrideViewportH,
      bottomDockOpen: options?.bottomDockOpen,
      overrideStageWidth: options?.overrideStageWidth,
    });
  }

  // `target.kind === "main"`
  if (!target.fromCompareAll) {
    const anchorClean = (target.pivotNodeId || focusedNodeId || "").replace(/^#/, "");
    if (anchorClean) {
      const geom = collectDeterministicSceneWorldGeometry({
        mode: activeViewMode,
        targetYaw: targetCameraYaw,
        targetPitch: targetCameraPitch,
        aspectRatio: aspect,
        activeBranchId: "main",
        showAllBranches: false,
      });
      const anchorEntry = geom?.nodes.find(
        (e) => e.node.branch_id === "main" && e.cleanId === anchorClean,
      );
      if (anchorEntry) {
        return centerCameraOnTerritory(anchorEntry.territoryKey, options);
      }
    }
  }
  return resetCameraViewAndFit(
    false,
    options?.overrideViewportW,
    options?.overrideViewportH,
    options?.bottomDockOpen,
    options?.overrideStageWidth,
  );
}

export function focusEntityThreadOnCanvas(
  entityName: string,
  options?: {
    overrideViewportW?: number;
    overrideViewportH?: number;
    bottomDockOpen?: boolean;
    overrideStageWidth?: number;
  },
): { targetPanX: number; targetPanY: number; targetZoom: number } | null {
  const cleanEntity = entityName.replace(/^@/, "").trim();
  if (!cleanEntity || !SNAP || !SNAP.scene) return null;

  const vp = resolveSettledCanvasViewportMetrics(
    options?.overrideViewportW,
    options?.overrideViewportH,
    options?.bottomDockOpen,
    options?.overrideStageWidth,
  );
  const aspect =
    vp.width > 0 && vp.unobstructedHeight > 0 ? vp.width / Math.max(1, vp.unobstructedHeight) : 16 / 9;
  const geom = collectDeterministicSceneWorldGeometry({
    mode: activeViewMode,
    targetYaw: targetCameraYaw,
    targetPitch: targetCameraPitch,
    aspectRatio: aspect,
  });
  if (!geom) return null;

  const matched = geom.nodes.filter((e) => e.node.content.includes(cleanEntity));
  if (matched.length === 0) return null;

  if (
    canvasScope === "file" &&
    matched.some(
      (e) =>
        !evaluateCanvasDocScopeItem(
          canvasScope,
          e.node.case_id,
          `cases/${e.node.case_id}.md`,
          SNAP!.active_file_path,
          SNAP!.vault_files,
          sourceReturnBreadcrumb?.caseId,
        ).isSelectable,
    )
  ) {
    canvasScope = "project";
    if (typeof document !== "undefined") {
      syncUnifiedToolbarDropdownUi();
    }
  }

  if (matched.length === 1) {
    return centerCameraOnNode(matched[0].cleanId, {
      branchId: matched[0].node.branch_id,
      ...options,
    });
  }

  const union = unionWorldBounds(matched.map((e) => e.projectedBounds));
  if (!union) return null;
  const padded: WorldBoundsBox = {
    minX: union.minX - 36,
    minY: union.minY - 36,
    maxX: union.maxX + 36,
    maxY: union.maxY + 36,
    centerX: union.centerX,
    centerY: union.centerY,
  };
  return applyCameraBoundsFocus(padded, {
    fitZoom: true,
    minZoom: 0.1,
    maxZoom: 0.92,
    padX: 48,
    padY: 44,
    overrideViewportW: options?.overrideViewportW,
    overrideViewportH: options?.overrideViewportH,
    bottomDockOpen: options?.bottomDockOpen,
    overrideStageWidth: options?.overrideStageWidth,
  });
}

function truncateTextToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (maxWidth <= 12) return "";
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${text.slice(0, mid)}…`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${text.slice(0, lo)}…` : "…";
}

/**
 * Dual-Mode Spatial Renderer with Unified World-Space Affine Transform (Zero Zoom Text Jitter!):
 * - Mode 3D (`activeViewMode === "3d"`): 2.5D Isometric Low-Poly Simulation Sandbox Diorama
 *   with unified tilted ground-layer territories, free node dragging, and camera-reactive soft splines.
 * - Mode 2D (`activeViewMode === "2d"`): Authoritative Node-Port Workflow Graph UI/UX.
 */
function startDioramaAndBoardLoop() {
  const canvas = document.getElementById("bitemporal-graph-canvas") as HTMLCanvasElement | null;
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  let isDragging = false;
  let isOrbitDragging = false;
  let dragMoved = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let orbitDownClientX = 0;
  let orbitDownClientY = 0;

  // Item 4: Free Node & Territory Dragging State (works in both 2D and 2.5D/3D modes & auto-saves to localStorage)
  let draggingNode: {
    nodeId: string;
    branchId: string;
    caseId: string;
    lineNumber: number;
    startClientX: number;
    startClientY: number;
    startNodeWx: number;
    startNodeWy: number;
    moved: boolean;
  } | null = null;

  let draggingTerritory: {
    caseId: string;
    relPath: string;
    title: string;
    startClientX: number;
    startClientY: number;
    snapshot: TerritoryDragSnapshot;
    moved: boolean;
  } | null = null;

  let draggingSwimlane: {
    key: string;
    caseId: string;
    branchId: string;
    pivotNodeId: string;
    startClientX: number;
    startClientY: number;
    snapshot: SwimlaneDragSnapshot;
    moved: boolean;
  } | null = null;

  const collectSwimlaneDragSnapshot = (
    caseId: string,
    branchId: string,
    mode: "2d" | "3d",
  ): SwimlaneDragSnapshot => {
    const nodes: Array<{
      cleanId: string;
      customKey: string;
      startWx: number;
      startWy: number;
    }> = [];
    if (SNAP && SNAP.scene) {
      const spatialLayout = computeProjectSpatialLayout({ mode });
      const territories = spatialLayout.territories;
      const territoryTotals = new Map<string, number>();
      const territoryCounter = new Map<string, number>();
      const filteredDrag = filterAndOverlayCounterfactualScene(
        SNAP.scene.nodes,
        SNAP.scene.edges,
        SNAP.active_branch_id,
        showAllWhatIfBranches,
      );
      const mapped: Array<{
        n: NodeSpatialLayout;
        territoryKey: string;
        isBranchVisible: boolean;
      }> = [];
      for (const n of filteredDrag.renderableNodes) {
        let territoryKey = n.case_id;
        if (!territories.has(territoryKey)) {
          const matched = Array.from(territories.values()).find(
            (tItem) =>
              tItem.case_id === n.case_id ||
              (tItem.kind === "principle" && (n.layer === 5 || n.node_type === "principle")),
          );
          if (matched) {
            territoryKey = matched.case_id;
          }
        }
        if (!territories.has(territoryKey)) continue;
        const isBranchVisible = shouldShowNodeInBranchView(
          n.branch_id,
          SNAP.active_branch_id,
          showAllWhatIfBranches,
        );
        mapped.push({ n, territoryKey, isBranchVisible });
        if (isBranchVisible) {
          territoryTotals.set(territoryKey, (territoryTotals.get(territoryKey) ?? 0) + 1);
        }
      }

      mapped.forEach(({ n, territoryKey, isBranchVisible }, globalIdx) => {
        const localIdx = territoryCounter.get(territoryKey) ?? 0;
        if (isBranchVisible) {
          territoryCounter.set(territoryKey, localIdx + 1);
        }
        if (territoryKey !== caseId || n.branch_id !== branchId) return;
        const tinfo = territories.get(territoryKey);
        if (!tinfo) return;
        const cleanId = n.node_id.replace(/^#/, "");
        const customKey = getCustomNodePosKey(cleanId, n.branch_id, mode);
        const existingCustom = customNodePosMap.get(customKey);
        if (existingCustom) {
          nodes.push({
            cleanId,
            customKey,
            startWx: existingCustom.wx,
            startWy: existingCustom.wy,
          });
          return;
        }
        const hitBox = renderedNodeHitBoxes.find(
          (b) => b.node_id === cleanId && b.branch_id === n.branch_id,
        );
        if (hitBox) {
          nodes.push({
            cleanId,
            customKey,
            startWx: Math.round(hitBox.nodeWx),
            startWy: Math.round(hitBox.nodeWy),
          });
          return;
        }
        const totalInTerritory = territoryTotals.get(territoryKey) ?? 1;
        const offset = computeTargetNodeOffsetInTerritory(
          n,
          localIdx,
          totalInTerritory,
          globalIdx,
          mode,
          spatialLayout.nodeOffsets,
        );
        nodes.push({
          cleanId,
          customKey,
          startWx: Math.round(tinfo.originX + offset.dx),
          startWy: Math.round(tinfo.originY + offset.dy),
        });
      });
    }
    return {
      caseId,
      branchId,
      mode,
      nodes,
    };
  };

  const hitTestSwimlaneHeader = (
    worldX: number,
    worldY: number,
  ): WorldSwimlaneHeaderHitBox | null => {
    for (let i = renderedSwimlaneHeaderHitBoxes.length - 1; i >= 0; i--) {
      const sh = renderedSwimlaneHeaderHitBoxes[i];
      if (hitTestSwimlaneHeaderBox(sh, worldX, worldY, activeViewMode)) {
        return sh;
      }
    }
    return null;
  };

  const collectTerritoryCustomNodeSnapshot = (
    caseId: string,
    mode: "2d" | "3d",
  ): TerritoryDragSnapshot => {
    const territoryKey = getCustomTerritoryOffsetKey(caseId, mode);
    const curTerr = customTerritoryOffsetMap.get(territoryKey) ?? { dx: 0, dy: 0 };
    const startCustomNodes: Array<{ customKey: string; startWx: number; startWy: number }> = [];
    if (SNAP && SNAP.scene) {
      const territories = computeProjectTerritories(mode);
      for (const n of SNAP.scene.nodes) {
        let nodeTerritoryId = n.case_id;
        if (!territories.has(nodeTerritoryId)) {
          const matched = Array.from(territories.values()).find(
            (tItem) =>
              tItem.case_id === n.case_id ||
              (tItem.kind === "principle" && (n.layer === 5 || n.node_type === "principle")),
          );
          if (matched) {
            nodeTerritoryId = matched.case_id;
          }
        }
        if (nodeTerritoryId !== caseId) continue;
        const cleanId = n.node_id.replace(/^#/, "");
        const customKey = getCustomNodePosKey(cleanId, n.branch_id, mode);
        const existingPos = customNodePosMap.get(customKey);
        if (existingPos) {
          startCustomNodes.push({
            customKey,
            startWx: existingPos.wx,
            startWy: existingPos.wy,
          });
        }
      }
    }
    return {
      caseId,
      mode,
      startOffsetDx: curTerr.dx,
      startOffsetDy: curTerr.dy,
      startCustomNodes,
    };
  };

  const hitTestTerritoryHeader = (
    worldX: number,
    worldY: number,
  ): WorldTerritoryHitBox | null => {
    const groundPt =
      activeViewMode === "3d"
        ? activeSandboxCameraRig.unprojectPointToGround(worldX, worldY)
        : null;
    for (let i = renderedTerritoryHitBoxes.length - 1; i >= 0; i--) {
      const tb = renderedTerritoryHitBoxes[i];
      if (hitTestTerritoryHeaderBox(tb, worldX, worldY, activeViewMode, groundPt)) {
        return tb;
      }
    }
    return null;
  };

  const hitTestSourceChip = (
    worldX: number,
    worldY: number,
  ): WorldSourceChipHitBox | null => {
    for (let i = renderedSourceChipHitBoxes.length - 1; i >= 0; i--) {
      const chip = renderedSourceChipHitBoxes[i];
      if (
        worldX >= chip.wx &&
        worldX <= chip.wx + chip.ww &&
        worldY >= chip.wy &&
        worldY <= chip.wy + chip.wh
      ) {
        return chip;
      }
    }
    return null;
  };

  const hitTestWhatIfChip = (
    worldX: number,
    worldY: number,
  ): WorldWhatIfChipHitBox | null => {
    for (let i = renderedWhatIfChipHitBoxes.length - 1; i >= 0; i--) {
      const chip = renderedWhatIfChipHitBoxes[i];
      if (
        worldX >= chip.wx &&
        worldX <= chip.wx + chip.ww &&
        worldY >= chip.wy &&
        worldY <= chip.wy + chip.wh
      ) {
        return chip;
      }
    }
    return null;
  };

  const hitTestPluginChip = (
    worldX: number,
    worldY: number,
  ): WorldPluginChipHitBox | null => {
    for (let i = renderedPluginChipHitBoxes.length - 1; i >= 0; i--) {
      const chip = renderedPluginChipHitBoxes[i];
      if (
        worldX >= chip.wx &&
        worldX <= chip.wx + chip.ww &&
        worldY >= chip.wy &&
        worldY <= chip.wy + chip.wh
      ) {
        return chip;
      }
    }
    return null;
  };

  const syncCanvasCursor = () => {
    const isAnyDrag =
      isDragging ||
      isOrbitDragging ||
      Boolean(draggingNode) ||
      Boolean(draggingTerritory) ||
      Boolean(draggingSwimlane);
    const cursorStyle = resolveCanvasCursorStyle({
      isDraggingCanvas: isDragging,
      isOrbitDragging,
      isDraggingNode: Boolean(draggingNode),
      isDraggingTerritory: Boolean(draggingTerritory),
      isDraggingSwimlane: Boolean(draggingSwimlane),
      isHoveringSourceChip:
        hoveredSourceChipKey !== null ||
        hoveredWhatIfChipKey !== null ||
        hoveredPluginChipKey !== null,
      isHoveringTerritoryHeader: hoveredTerritoryHeaderId !== null,
      isHoveringSwimlaneHeader: hoveredSwimlaneHeaderKey !== null,
      isHoveringNode: hoveredNodeId !== null,
    });
    canvas.style.cursor = cursorStyle;
    if (isAnyDrag) {
      canvas.setAttribute("data-dragging", "true");
      document.body.classList.add("ks-canvas-dragging");
    } else {
      canvas.removeAttribute("data-dragging");
      document.body.classList.remove("ks-canvas-dragging");
    }
  };

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  canvas.addEventListener("mousedown", (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const worldMouseX = (mx - panX) / zoom;
    const worldMouseY = (my - panY) / zoom;

    // Clicking a linked `@source` pill or `what-if` pill inside an expanded node card acts as a direct button click
    if (
      e.button === 0 &&
      !e.shiftKey &&
      (hitTestSourceChip(worldMouseX, worldMouseY) ||
        hitTestWhatIfChip(worldMouseX, worldMouseY) ||
        hitTestPluginChip(worldMouseX, worldMouseY))
    ) {
      dragMoved = false;
      syncCanvasCursor();
      return;
    }

    if (e.button === 2 || e.shiftKey) {
      isOrbitDragging = true;
      dragMoved = false;
      orbitDownClientX = e.clientX;
      orbitDownClientY = e.clientY;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      orbitPivotLock = null;
      syncCanvasCursor();
      return;
    }

    // Check if pointer pressed down on a node for free node dragging (Item 4)
    if (e.button === 0) {
      for (let i = renderedNodeHitBoxes.length - 1; i >= 0; i--) {
        const b = renderedNodeHitBoxes[i];
        if (!b.isSelectable) continue;
        if (
          worldMouseX >= b.wx &&
          worldMouseX <= b.wx + b.ww &&
          worldMouseY >= b.wy &&
          worldMouseY <= b.wy + b.wh
        ) {
          draggingNode = {
            nodeId: b.node_id,
            branchId: b.branch_id,
            caseId: b.case_id,
            lineNumber: b.line_number,
            startClientX: e.clientX,
            startClientY: e.clientY,
            startNodeWx: b.nodeWx,
            startNodeWy: b.nodeWy,
            moved: false,
          };
          dragMoved = false;
          syncCanvasCursor();
          return;
        }
      }

      // Check if pointer pressed down on a What-If swimlane's title header bar to drag all counterfactual nodes in that swimlane
      const hitSwimlaneHdr = hitTestSwimlaneHeader(worldMouseX, worldMouseY);
      if (hitSwimlaneHdr) {
        activelyDraggedSwimlaneKey = hitSwimlaneHdr.key;
        draggingSwimlane = {
          key: hitSwimlaneHdr.key,
          caseId: hitSwimlaneHdr.case_id,
          branchId: hitSwimlaneHdr.branch_id,
          pivotNodeId: hitSwimlaneHdr.pivot_node_id,
          startClientX: e.clientX,
          startClientY: e.clientY,
          snapshot: collectSwimlaneDragSnapshot(
            hitSwimlaneHdr.case_id,
            hitSwimlaneHdr.branch_id,
            activeViewMode,
          ),
          moved: false,
        };
        dragMoved = false;
        syncCanvasCursor();
        return;
      }

      // Check if pointer pressed down on a territory's title header bar to drag the entire territory
      const hitTerrHeader = hitTestTerritoryHeader(worldMouseX, worldMouseY);
      if (hitTerrHeader) {
        draggingTerritory = {
          caseId: hitTerrHeader.case_id,
          relPath: hitTerrHeader.rel_path,
          title: hitTerrHeader.title,
          startClientX: e.clientX,
          startClientY: e.clientY,
          snapshot: collectTerritoryCustomNodeSnapshot(hitTerrHeader.case_id, activeViewMode),
          moved: false,
        };
        dragMoved = false;
        syncCanvasCursor();
        return;
      }
    }

    isDragging = true;
    dragMoved = false;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    syncCanvasCursor();
  });

  window.addEventListener("mousemove", (e) => {
    const rect = canvas.getBoundingClientRect();

    // Active What-If Swimlane Header Dragging (moves all counterfactual nodes in the swimlane together)
    if (draggingSwimlane) {
      syncCanvasCursor();
      let dxScreen = e.clientX - draggingSwimlane.startClientX;
      let dyScreen = e.clientY - draggingSwimlane.startClientY;
      if (Math.hypot(dxScreen, dyScreen) > 4) {
        draggingSwimlane.moved = true;
        dragMoved = true;
      }
      if (draggingSwimlane.moved) {
        if (e.shiftKey) {
          if (Math.abs(dxScreen) >= Math.abs(dyScreen)) {
            dyScreen = 0;
          } else {
            dxScreen = 0;
          }
        }
        const px = dxScreen / zoom;
        const py = dyScreen / zoom;
        let dWx = px;
        let dWy = py;
        if (activeViewMode === "3d") {
          const startWorldX = (draggingSwimlane.startClientX - rect.left - panX) / zoom;
          const startWorldY = (draggingSwimlane.startClientY - rect.top - panY) / zoom;
          const startGround = activeSandboxCameraRig.unprojectPointToGround(
            startWorldX,
            startWorldY,
            1.2,
          );
          const curGround = activeSandboxCameraRig.unprojectPointToGround(
            startWorldX + px,
            startWorldY + py,
            1.2,
          );
          dWx = curGround.wx - startGround.wx;
          dWy = curGround.wy - startGround.wy;
        }
        applySwimlaneDragDelta(draggingSwimlane.snapshot, dWx, dWy, customNodePosMap);
        cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.35);
      }
      return;
    }

    // Active Territory Header Dragging (moves the entire document territory and all nodes inside it)
    if (draggingTerritory) {
      syncCanvasCursor();
      let dxScreen = e.clientX - draggingTerritory.startClientX;
      let dyScreen = e.clientY - draggingTerritory.startClientY;
      if (Math.hypot(dxScreen, dyScreen) > 4) {
        draggingTerritory.moved = true;
        dragMoved = true;
      }
      if (draggingTerritory.moved) {
        if (e.shiftKey) {
          if (Math.abs(dxScreen) >= Math.abs(dyScreen)) {
            dyScreen = 0;
          } else {
            dxScreen = 0;
          }
        }
        const px = dxScreen / zoom;
        const py = dyScreen / zoom;
        let dWx = px;
        let dWy = py;
        if (activeViewMode === "3d") {
          const startWorldX = (draggingTerritory.startClientX - rect.left - panX) / zoom;
          const startWorldY = (draggingTerritory.startClientY - rect.top - panY) / zoom;
          const startGround = activeSandboxCameraRig.unprojectPointToGround(
            startWorldX,
            startWorldY,
            0.5,
          );
          const curGround = activeSandboxCameraRig.unprojectPointToGround(
            startWorldX + px,
            startWorldY + py,
            0.5,
          );
          dWx = curGround.wx - startGround.wx;
          dWy = curGround.wy - startGround.wy;
        }
        applyTerritoryDragDelta(draggingTerritory.snapshot, dWx, dWy);
        cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.35);
      }
      return;
    }

    // Item 4: Active Free Node Dragging (1:1 cursor tracking in both 2D and 2.5D/3D; Shift locks dominant axis)
    if (draggingNode) {
      syncCanvasCursor();
      let dxScreen = e.clientX - draggingNode.startClientX;
      let dyScreen = e.clientY - draggingNode.startClientY;
      if (Math.hypot(dxScreen, dyScreen) > 4) {
        draggingNode.moved = true;
        dragMoved = true;
      }
      if (draggingNode.moved) {
        if (e.shiftKey) {
          // Best practice: holding Shift while dragging a node constrains movement to horizontal or vertical axis
          if (Math.abs(dxScreen) >= Math.abs(dyScreen)) {
            dyScreen = 0;
          } else {
            dxScreen = 0;
          }
        }
        const px = dxScreen / zoom;
        const py = dyScreen / zoom;
        let dWx = px;
        let dWy = py;
        if (activeViewMode === "3d") {
          // Invert the exact 3D perspective-blended ground projection so the 3D node slides 1:1 under cursor
          const startWorldX = (draggingNode.startClientX - rect.left - panX) / zoom;
          const startWorldY = (draggingNode.startClientY - rect.top - panY) / zoom;
          const startGround = activeSandboxCameraRig.unprojectPointToGround(
            startWorldX,
            startWorldY,
            0,
          );
          const curGround = activeSandboxCameraRig.unprojectPointToGround(
            startWorldX + px,
            startWorldY + py,
            0,
          );
          dWx = curGround.wx - startGround.wx;
          dWy = curGround.wy - startGround.wy;
        }
        const nextWx = Math.round(draggingNode.startNodeWx + dWx);
        const nextWy = Math.round(draggingNode.startNodeWy + dWy);
        const customKey = getCustomNodePosKey(
          draggingNode.nodeId,
          draggingNode.branchId,
          activeViewMode,
        );
        customNodePosMap.set(customKey, { wx: nextWx, wy: nextWy });
        cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.35);
      }
      return;
    }

    if (isOrbitDragging) {
      syncCanvasCursor();
      const totalDist = Math.hypot(e.clientX - orbitDownClientX, e.clientY - orbitDownClientY);
      // 5px deadzone from initial mousedown so `Shift + Click` on a node is never swallowed by micro-tremor
      if (!dragMoved && totalDist <= 5) {
        return;
      }
      if (!dragMoved) {
        dragMoved = true;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        // Lock 3D orbit pivot at start of gesture: prioritize selected node if visible, else viewport center
        if (activeViewMode === "3d") {
          const visCenterX = getVisibleCanvasCenterX(rect.width);
          const visCenterY = rect.height * 0.48;
          let lockedToSelected = false;
          if (focusedNodeId) {
            const cleanFocus = focusedNodeId.replace(/^#/, "");
            const focusBox = renderedNodeHitBoxes.find((b) => b.node_id === cleanFocus);
            if (focusBox) {
              const proj = activeSandboxCameraRig.projectPoint(
                focusBox.nodeWx,
                focusBox.nodeWy,
                0,
              );
              const sx = proj.x * zoom + panX;
              const sy = proj.y * zoom + panY;
              if (sx >= 40 && sx <= rect.width - 40 && sy >= 40 && sy <= rect.height - 40) {
                orbitPivotLock = {
                  wx: focusBox.nodeWx,
                  wy: focusBox.nodeWy,
                  wz: 0,
                  anchorScreenX: sx,
                  anchorScreenY: sy,
                };
                lockedToSelected = true;
              }
            }
          }
          if (!lockedToSelected) {
            const centerCanvasX = (visCenterX - panX) / zoom;
            const centerCanvasY = (visCenterY - panY) / zoom;
            const gPt = activeSandboxCameraRig.unprojectPointToGround(
              centerCanvasX,
              centerCanvasY,
            );
            orbitPivotLock = {
              wx: gPt.wx,
              wy: gPt.wy,
              wz: 0,
              anchorScreenX: visCenterX,
              anchorScreenY: visCenterY,
            };
          }
        }
      }

      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      dragStartX = e.clientX;
      dragStartY = e.clientY;

      if (activeViewMode === "2d" && e.shiftKey && e.button === 0) {
        // In 2D workflow mode, Shift + Left Drag pans locked to the dominant orthogonal axis
        const totalDx = Math.abs(e.clientX - orbitDownClientX);
        const totalDy = Math.abs(e.clientY - orbitDownClientY);
        if (totalDx >= totalDy) {
          panX += dx;
          targetPanX = panX;
        } else {
          panY += dy;
          targetPanY = panY;
        }
        panVelX = 0;
        panVelY = 0;
        cameraMotionEnergy = Math.min(1.0, cameraMotionEnergy + Math.hypot(dx, dy) * 0.025);
        return;
      }

      // Direct Turntable Manipulation (Three.js OrbitControls / Blender / Sketchfab convention):
      // - Horizontal (`-dx`): front/near side of the 3D turntable moves WITH the cursor (right drag -> front moves right).
      // - Vertical (`+dy` in elevation radians): uniform angular tilt speed across the entire [22°..72°] elevation range.
      targetCameraYaw -= dx * 0.0055;
      const minElev = Math.asin(0.38);
      const maxElev = Math.asin(0.95);
      const curElev = Math.asin(Math.max(0.38, Math.min(0.95, targetCameraPitch)));
      const nextElev = Math.max(minElev, Math.min(maxElev, curElev + dy * 0.0046));
      targetCameraPitch = Math.sin(nextElev);
      cameraMotionEnergy = Math.min(1.0, cameraMotionEnergy + Math.hypot(dx, dy) * 0.032);
      return;
    }

    if (isDragging) {
      syncCanvasCursor();
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        dragMoved = true;
      }
      panX += dx;
      panY += dy;
      targetPanX = panX;
      targetPanY = panY;
      panVelX = 0;
      panVelY = 0;
      cameraMotionEnergy = Math.min(1.0, cameraMotionEnergy + Math.hypot(dx, dy) * 0.025);
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      return;
    }

    // Convert screen cursor (mx, my) into world-space (wx, wy) for exact hit-testing
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      void tauriInvoke("wgpu_update_viewport_state", {
        x: e.clientX,
        y: e.clientY,
        width: window.innerWidth,
        height: window.innerHeight,
        dpr: window.devicePixelRatio || 1,
        theme: SNAP?.active_theme_id ?? "maquette",
      }).catch(() => {});
    }
    const worldMouseX = (mx - panX) / zoom;
    const worldMouseY = (my - panY) / zoom;

    const hitChip = hitTestSourceChip(worldMouseX, worldMouseY);
    hoveredSourceChipKey = hitChip ? hitChip.key : null;

    const hitWhatIf = hitChip ? null : hitTestWhatIfChip(worldMouseX, worldMouseY);
    hoveredWhatIfChipKey = hitWhatIf ? hitWhatIf.key : null;

    const hitPlugin = hitChip || hitWhatIf ? null : hitTestPluginChip(worldMouseX, worldMouseY);
    hoveredPluginChipKey = hitPlugin ? hitPlugin.key : null;

    let foundHover: string | null = hitChip
      ? hitChip.node_id
      : hitWhatIf
        ? hitWhatIf.node_id
        : hitPlugin
          ? hitPlugin.node_id
          : null;
    if (!foundHover) {
      for (let i = renderedNodeHitBoxes.length - 1; i >= 0; i--) {
        const b = renderedNodeHitBoxes[i];
        if (!b.isSelectable) continue;
        if (
          worldMouseX >= b.wx &&
          worldMouseX <= b.wx + b.ww &&
          worldMouseY >= b.wy &&
          worldMouseY <= b.wy + b.wh
        ) {
          foundHover = b.node_id;
          break;
        }
      }
    }
    const prevHoverNodeId = hoveredNodeId;
    hoveredNodeId = foundHover;
    if (prevHoverNodeId !== hoveredNodeId && pluginHost) {
      const hovId = hoveredNodeId;
      const hovNode = hovId
        ? (SNAP?.scene?.nodes.find((nd) => cleanNodeIdOf(nd.node_id) === cleanNodeIdOf(hovId)) ?? null)
        : null;
      pluginHost.emitNodeHover(hovNode);
    }

    // Track hovered swimlane header and document territory so their background & header highlight smoothly on focus
    const hitSwimlaneHdr = foundHover ? null : hitTestSwimlaneHeader(worldMouseX, worldMouseY);
    hoveredSwimlaneHeaderKey = hitSwimlaneHdr ? hitSwimlaneHdr.key : null;

    let foundTerritory: string | null = null;
    let foundTerritoryHeader: string | null = null;
    const hitHeaderTb =
      foundHover || hitSwimlaneHdr ? null : hitTestTerritoryHeader(worldMouseX, worldMouseY);
    if (hitSwimlaneHdr) {
      foundTerritory = hitSwimlaneHdr.case_id;
    } else if (hitHeaderTb) {
      foundTerritory = hitHeaderTb.case_id;
      foundTerritoryHeader = hitHeaderTb.case_id;
    } else {
      for (let i = renderedTerritoryHitBoxes.length - 1; i >= 0; i--) {
        const tb = renderedTerritoryHitBoxes[i];
        if (!tb.isSelectable) continue;
        if (
          worldMouseX >= tb.wx &&
          worldMouseX <= tb.wx + tb.ww &&
          worldMouseY >= tb.wy &&
          worldMouseY <= tb.wy + tb.wh
        ) {
          foundTerritory = tb.case_id;
          break;
        }
      }
    }
    hoveredTerritoryId = foundTerritory;
    hoveredTerritoryHeaderId = foundTerritoryHeader;
    syncCanvasCursor();
  });

  canvas.addEventListener("mouseleave", () => {
    if (
      !isDragging &&
      !isOrbitDragging &&
      !draggingNode &&
      !draggingTerritory &&
      !draggingSwimlane
    ) {
      const prevHoverNodeId = hoveredNodeId;
      hoveredNodeId = null;
      if (prevHoverNodeId !== null && pluginHost) {
        pluginHost.emitNodeHover(null);
      }
      hoveredTerritoryId = null;
      hoveredTerritoryHeaderId = null;
      hoveredSwimlaneHeaderKey = null;
      hoveredSourceChipKey = null;
      hoveredWhatIfChipKey = null;
      hoveredPluginChipKey = null;
      syncCanvasCursor();
    }
  });

  window.addEventListener("mouseup", () => {
    if (draggingSwimlane) {
      if (draggingSwimlane.moved) {
        saveCustomNodePositionsToStorage();
      }
      draggingSwimlane = null;
      activelyDraggedSwimlaneKey = null;
    }
    if (draggingTerritory) {
      if (draggingTerritory.moved) {
        saveCustomNodePositionsToStorage();
      }
      draggingTerritory = null;
    }
    if (draggingNode) {
      if (draggingNode.moved) {
        saveCustomNodePositionsToStorage();
      }
      draggingNode = null;
    }
    if ((isDragging || isOrbitDragging) && dragMoved) {
      saveCanvasViewportStateToStorage();
    }
    if (isOrbitDragging && dragMoved) {
      void callIpc("set_camera_orbit", {
        yaw: targetCameraYaw,
        pitch: targetCameraPitch,
      });
    }
    isDragging = false;
    isOrbitDragging = false;
    syncCanvasCursor();
  });

  window.addEventListener("blur", () => {
    draggingSwimlane = null;
    activelyDraggedSwimlaneKey = null;
    draggingTerritory = null;
    draggingNode = null;
    isDragging = false;
    isOrbitDragging = false;
    syncCanvasCursor();
  });

  // Zoom around mouse cursor position with continuous logarithmic impulse & critically-damped spring
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      zoomAnchorScreenX = mx;
      zoomAnchorScreenY = my;
      zoomPivotAroundCursor = true;
      isCameraResettingOrbit = false;
      const springState: ZoomDampingSpringState = {
        zoom,
        targetZoom,
        logZoomVelocity,
        panX,
        panY,
        targetPanX,
        targetPanY,
        panVelX,
        panVelY,
        anchorScreenX: zoomAnchorScreenX,
        anchorScreenY: zoomAnchorScreenY,
        pivotAroundAnchor: true,
      };
      targetZoom = applyWheelZoomImpulse(
        springState,
        e.deltaY,
        e.deltaMode,
        mx,
        my,
        e.ctrlKey || e.metaKey,
      );
      cameraMotionEnergy = Math.min(
        1.0,
        cameraMotionEnergy + Math.min(0.28, Math.abs(e.deltaY) * 0.006),
      );
      saveCanvasViewportStateToStorage();

      const zoomLabel = document.getElementById("canvas-zoom-label");
      if (zoomLabel) {
        zoomLabel.textContent = `${Math.round(targetZoom * 100)}%`;
      }
    },
    { passive: false },
  );

  canvas.addEventListener("click", (e) => {
    if (dragMoved) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    const worldMouseX = (mx - panX) / zoom;
    const worldMouseY = (my - panY) / zoom;

    // 1. Clicking a linked `@source` pill inside an expanded node card opens the source doc in the right drawer
    const hitChip = hitTestSourceChip(worldMouseX, worldMouseY);
    if (hitChip) {
      e.stopPropagation();
      void openSourceCitation(hitChip.raw_source, hitChip.node_id);
      return;
    }

    // 1.5 Clicking a `what-if` badge or expanded What-If action chip switches branch / opens bottom dock or modal
    const hitWhatIf = hitTestWhatIfChip(worldMouseX, worldMouseY);
    if (hitWhatIf) {
      e.stopPropagation();
      if (hitWhatIf.action === "append-step") {
        setActiveBottomDockTab("what-if");
        applyBottomDockOpenState("click_inside");
        openWhatIfStepModal({
          branchId: hitWhatIf.branch_id,
          defaultTargetNodeId: hitWhatIf.node_id,
        });
      } else if (hitWhatIf.action === "create-branch") {
        setActiveBottomDockTab("what-if");
        applyBottomDockOpenState("click_inside");
        openCreateWhatIfModal(hitWhatIf.node_id);
      } else if (hitWhatIf.action === "switch-main") {
        setActiveBottomDockTab("what-if");
        applyBottomDockOpenState("click_inside");
        showAllWhatIfBranches = false;
        void callIpc("set_active_branch", {
          branch_id: "main",
          compare_with_main: true,
        }).then(() => {
          renderWhatIfBottomDock(true);
          focusWhatIfScenarioOnCanvas({
            kind: "main",
            pivotNodeId: hitWhatIf.node_id,
          });
        });
        showToast(t("whatif.mainBranch"), "WHAT-IF");
      } else {
        setActiveBottomDockTab("what-if");
        applyBottomDockOpenState("click_inside");
        const nextBranch =
          !showAllWhatIfBranches && SNAP?.active_branch_id === hitWhatIf.branch_id
            ? "main"
            : hitWhatIf.branch_id;
        showAllWhatIfBranches = false;
        void callIpc("set_active_branch", {
          branch_id: nextBranch,
          compare_with_main: true,
        }).then(() => {
          renderWhatIfBottomDock(true);
          focusWhatIfScenarioOnCanvas(
            nextBranch === "main"
              ? { kind: "main", pivotNodeId: hitWhatIf.node_id }
              : { kind: "branch", branchId: nextBranch, pivotNodeId: hitWhatIf.node_id },
          );
        });
        showToast(
          nextBranch === "main"
            ? t("whatif.mainBranch")
            : `${t("whatif.branchSummaryPrefix")}${nextBranch}`,
          "WHAT-IF",
        );
      }
      return;
    }

    // 1.6 Clicking a plugin action chip on an expanded node card invokes the plugin's action
    const hitPlugin = hitTestPluginChip(worldMouseX, worldMouseY);
    if (hitPlugin) {
      e.stopPropagation();
      void hitPlugin.onActivate();
      return;
    }

    for (let i = renderedNodeHitBoxes.length - 1; i >= 0; i--) {
      const b = renderedNodeHitBoxes[i];
      if (!b.isSelectable) continue;
      if (
        worldMouseX >= b.wx &&
        worldMouseX <= b.wx + b.ww &&
        worldMouseY >= b.wy &&
        worldMouseY <= b.wy + b.wh
      ) {
        // Normal Click (`!e.shiftKey`) -> Selects ONLY the clicked node (`selectedNodeIds = [b.node_id]`),
        // without permanently pinning its detail card once hover leaves (`pinnedDetailNodeIds = []`).
        // `Shift + Click` (`e.shiftKey`) -> Multi-Select (`多选`): toggles/adds `b.node_id` in `selectedNodeIds`
        // AND pins all selected nodes' expanded detail cards open (`pinnedDetailNodeIds`), NEVER lighting up unselected nodes!
        const isShiftClick = Boolean(e.shiftKey);
        const nextSel = applyCanvasNodeSelection(
          getCurrentCanvasSelectionState(),
          b.node_id,
          isShiftClick,
        );
        syncCanvasSelectionState(nextSel);
        cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.52);
        if (nextSel.focusedNodeId === b.node_id.replace(/^#/, "")) {
          void selectNodeOnCanvas(b.case_id, b.line_number, b.node_id, false, isShiftClick, true);
        } else {
          renderSourceAndProvenanceBar();
          updateFloatingNodeInspector();
        }
        renderAgentContextBar();
        if (rightPanelView === "doc") {
          const count = selectedNodeIds.size;
          showToast(
            count > 1
              ? `${count} NODES · #${Array.from(selectedNodeIds).join(", #")}`
              : isShiftClick
                ? `#${b.node_id} · L${b.line_number} · PINNED`
                : `#${b.node_id} · L${b.line_number}`,
            count > 1 ? "MULTI" : "NODE",
          );
        }
        return;
      }
    }

    const clickedSwimlaneHeader = hitTestSwimlaneHeader(worldMouseX, worldMouseY);
    if (clickedSwimlaneHeader) {
      e.stopPropagation();
      setActiveBottomDockTab("what-if");
      applyBottomDockOpenState("click_inside");
      const nextBranch =
        !showAllWhatIfBranches && SNAP?.active_branch_id === clickedSwimlaneHeader.branch_id
          ? "main"
          : clickedSwimlaneHeader.branch_id;
      const swimlanePivot = getResolvedWhatIfDetails().find(
        (d) => d.branch_id === clickedSwimlaneHeader.branch_id,
      )?.pivot_node_id;
      showAllWhatIfBranches = false;
      void callIpc("set_active_branch", {
        branch_id: nextBranch,
        compare_with_main: true,
      }).then(() => {
        renderWhatIfBottomDock(true);
        focusWhatIfScenarioOnCanvas(
          nextBranch === "main"
            ? { kind: "main", pivotNodeId: swimlanePivot }
            : { kind: "branch", branchId: nextBranch, pivotNodeId: swimlanePivot },
        );
      });
      showToast(
        nextBranch === "main"
          ? t("whatif.mainBranch")
          : `${t("whatif.branchSummaryPrefix")}${nextBranch}`,
        "WHAT-IF",
      );
      return;
    }

    const clickedTerritoryHeader = hitTestTerritoryHeader(worldMouseX, worldMouseY);
    if (clickedTerritoryHeader) {
      pluginHost?.emitTerritoryClick({
        caseId: clickedTerritoryHeader.case_id,
        relPath: clickedTerritoryHeader.rel_path,
      });
      // Do not center or pan the camera on territory title click so zoomed viewports never lose context
      void callIpc("open_markdown_file", { rel_path: clickedTerritoryHeader.rel_path });
      expandRightDrawer();
      showToast(clickedTerritoryHeader.title, "DOCUMENT");
      return;
    }

    // Clicking empty canvas space clears node selection (`selectedNodeIds`, `pinnedDetailNodeIds`, `focusedNodeId`)
    // so highlight smoothly transitions back to neutral without collapsing the content-area right drawer.
    setSingleCanvasNodeSelection(null);
    renderAgentContextBar();
    renderSourceAndProvenanceBar();
  });

  let animTick = 0;
  let lastFrameTimeMs = 0;

  function renderFrame(nowMs = performance.now()) {
    if (systemTrayUiState.runtimeMode === "headless_mcp") {
      lastFrameTimeMs = nowMs;
      requestAnimationFrame(renderFrame);
      return;
    }
    const dt =
      lastFrameTimeMs > 0
        ? Math.max(0.004, Math.min(0.033, (nowMs - lastFrameTimeMs) * 0.001))
        : 1 / 60;
    lastFrameTimeMs = nowMs;
    animTick += dt;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas!.getBoundingClientRect();
    if (
      canvas!.width !== Math.floor(rect.width * dpr) ||
      canvas!.height !== Math.floor(rect.height * dpr)
    ) {
      canvas!.width = Math.floor(rect.width * dpr);
      canvas!.height = Math.floor(rect.height * dpr);
    }

    const w = rect.width;
    const h = rect.height;
    const visCenterX = getVisibleCanvasCenterX(w);
    const visCenterY = h * 0.48;

    // Measure camera velocity before updating spring positions to drive 3D edge & particle reveal/fade
    const panVel = Math.hypot(targetPanX - panX, targetPanY - panY);
    const zoomVel = Math.abs(targetZoom - zoom) * 320;
    const orbitVel =
      (Math.abs(targetCameraYaw - cameraYaw) + Math.abs(targetCameraPitch - cameraPitch)) * 480;
    const instantVel = Math.min(1.0, (panVel + zoomVel + orbitVel) * 0.025);
    cameraMotionEnergy = Math.max(instantVel, cameraMotionEnergy * 0.93);
    if (cameraMotionEnergy < 0.004) {
      cameraMotionEnergy = 0;
    }

    // Step critically-damped log-zoom spring & focal-anchor pan pivot (`ζ = 1.0`, zero cursor drift!)
    const springState: ZoomDampingSpringState = {
      zoom,
      targetZoom,
      logZoomVelocity,
      panX,
      panY,
      targetPanX,
      targetPanY,
      panVelX,
      panVelY,
      anchorScreenX: zoomAnchorScreenX,
      anchorScreenY: zoomAnchorScreenY,
      pivotAroundAnchor: zoomPivotAroundCursor,
    };
    const prevZoomBeforeStep = zoom;
    const { isZooming } = stepCriticallyDampedZoomSpring(springState, dt, 14.5, 16.0);
    zoom = springState.zoom;
    logZoomVelocity = springState.logZoomVelocity;
    panX = springState.panX;
    panY = springState.panY;
    targetPanX = springState.targetPanX;
    targetPanY = springState.targetPanY;
    panVelX = springState.panVelX;
    panVelY = springState.panVelY;

    if (isZooming || Math.round(prevZoomBeforeStep * 100) !== Math.round(zoom * 100)) {
      const zoomLabel = document.getElementById("canvas-zoom-label");
      if (zoomLabel) {
        zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
      }
    }

    // Step camera orbit yaw/pitch and keep the locked 3D pivot (selected node or viewport center) anchored at 0.00px drift
    const prevYaw = cameraYaw;
    const prevPitch = cameraPitch;
    const orbitAlpha = 1 - Math.exp(-10.5 * dt);
    cameraYaw += (targetCameraYaw - cameraYaw) * orbitAlpha;
    cameraPitch += (targetCameraPitch - cameraPitch) * orbitAlpha;

    const nextRig = new KeystaveCameraRig3D({
      yaw: cameraYaw,
      pitch: cameraPitch,
      lookAtX: activeSandboxLookAtX,
      lookAtY: activeSandboxLookAtY,
      orthoBlend: 0.42,
      aspectRatio: w / Math.max(1, h),
    });

    const isOrbitMoving =
      Math.abs(cameraYaw - prevYaw) > 1e-6 || Math.abs(cameraPitch - prevPitch) > 1e-6;
    if (activeViewMode === "3d" && isOrbitMoving && !isCameraResettingOrbit) {
      if (orbitPivotLock) {
        const nextProj = nextRig.projectPoint(
          orbitPivotLock.wx,
          orbitPivotLock.wy,
          orbitPivotLock.wz,
        );
        panX = orbitPivotLock.anchorScreenX - nextProj.x * zoom;
        panY = orbitPivotLock.anchorScreenY - nextProj.y * zoom;
        targetPanX = panX;
        targetPanY = panY;
        panVelX = 0;
        panVelY = 0;
      } else {
        const centerCanvasX = (visCenterX - panX) / zoom;
        const centerCanvasY = (visCenterY - panY) / zoom;
        const rawGround = activeSandboxCameraRig.unprojectPointToGround(
          centerCanvasX,
          centerCanvasY,
        );
        const clampedWx = Math.max(
          activeSandboxLookAtX - 1400,
          Math.min(activeSandboxLookAtX + 1400, rawGround.wx),
        );
        const clampedWy = Math.max(
          activeSandboxLookAtY - 1400,
          Math.min(activeSandboxLookAtY + 1400, rawGround.wy),
        );
        const prevProj = activeSandboxCameraRig.projectPoint(clampedWx, clampedWy, 0);
        const nextProj = nextRig.projectPoint(clampedWx, clampedWy, 0);
        const dxScreen = (nextProj.x - prevProj.x) * zoom;
        const dyScreen = (nextProj.y - prevProj.y) * zoom;
        panX -= dxScreen;
        panY -= dyScreen;
        targetPanX -= dxScreen;
        targetPanY -= dyScreen;
      }
    } else if (
      !isOrbitDragging &&
      Math.abs(targetCameraYaw - cameraYaw) < 1e-4 &&
      Math.abs(targetCameraPitch - cameraPitch) < 1e-4
    ) {
      orbitPivotLock = null;
      isCameraResettingOrbit = false;
    }
    activeSandboxCameraRig = nextRig;

    viewDimTransitionState = stepViewDimensionTransition(
      viewDimTransitionState,
      activeViewMode,
      dt,
      0.3,
    );
    modeMorph =
      activeViewMode === "3d"
        ? viewDimTransitionState.toAlpha
        : 1.0 - viewDimTransitionState.toAlpha;
    lastFrameDt = dt;

    const rawTheme = SNAP?.active_theme_id ?? "maquette";
    const { activeTheme: theme } = stepThemeTransition(rawTheme, dt);

    const renderModeLayerToCtx = (
      targetCtx: CanvasRenderingContext2D,
      mode: "2d" | "3d",
      layerPanX: number,
      layerPanY: number,
      layerZoom: number,
      layerRig: KeystaveCameraRig3D,
    ) => {
      const savedPanX = panX;
      const savedPanY = panY;
      const savedZoom = zoom;
      const savedRig = activeSandboxCameraRig;
      panX = layerPanX;
      panY = layerPanY;
      zoom = layerZoom;
      activeSandboxCameraRig = layerRig;
      try {
        targetCtx.save();
        targetCtx.scale(dpr, dpr);
        drawScreenBackdrop(targetCtx, w, h, theme, mode, animTick);
        targetCtx.save();
        targetCtx.translate(layerPanX, layerPanY);
        targetCtx.scale(layerZoom, layerZoom);
        if (SNAP && SNAP.scene) {
          if (mode === "2d") {
            render2DWorkflowScene(
              targetCtx,
              theme,
              animTick,
              draggingNode?.nodeId ?? null,
              w,
              h,
              draggingTerritory?.caseId ?? draggingSwimlane?.caseId ?? null,
            );
          } else {
            render3DIsometricSandboxScene(
              targetCtx,
              theme,
              animTick,
              w,
              h,
              draggingNode?.nodeId ?? null,
              draggingTerritory?.caseId ?? draggingSwimlane?.caseId ?? null,
            );
          }
        }
        targetCtx.restore();
        targetCtx.restore();
      } finally {
        panX = savedPanX;
        panY = savedPanY;
        zoom = savedZoom;
        activeSandboxCameraRig = savedRig;
      }
    };

    if (
      viewDimTransitionState.isTransitioning &&
      viewDimTransitionState.fromMode !== viewDimTransitionState.toMode
    ) {
      // Option C: Stage Depth Zoom-Through & Crossfade Transition (`景深缩放穿云过渡`)
      const outXf = computeZoomThroughLayerTransform(
        transitionOutgoingPanX,
        transitionOutgoingPanY,
        transitionOutgoingZoom,
        visCenterX,
        visCenterY,
        viewDimTransitionState.fromScale,
      );
      const inXf = computeZoomThroughLayerTransform(
        panX,
        panY,
        zoom,
        visCenterX,
        visCenterY,
        viewDimTransitionState.toScale,
      );

      // 1. Render receding/ascending outgoing dimension layer onto main canvas
      renderModeLayerToCtx(
        ctx!,
        viewDimTransitionState.fromMode,
        outXf.panX,
        outXf.panY,
        outXf.zoom,
        transitionOutgoingRig ?? activeSandboxCameraRig,
      );

      // 2. Render incoming dimension layer onto offscreen buffer and cross-dissolve on top
      if (!offscreenTransitionCanvas && typeof document !== "undefined") {
        offscreenTransitionCanvas = document.createElement("canvas");
        offscreenTransitionCtx = offscreenTransitionCanvas.getContext("2d");
      }
      if (offscreenTransitionCanvas && offscreenTransitionCtx) {
        const pxW = canvas!.width || Math.round(w * dpr);
        const pxH = canvas!.height || Math.round(h * dpr);
        if (
          offscreenTransitionCanvas.width !== pxW ||
          offscreenTransitionCanvas.height !== pxH
        ) {
          offscreenTransitionCanvas.width = pxW;
          offscreenTransitionCanvas.height = pxH;
        }
        offscreenTransitionCtx.setTransform(1, 0, 0, 1, 0, 0);
        offscreenTransitionCtx.clearRect(0, 0, pxW, pxH);
        renderModeLayerToCtx(
          offscreenTransitionCtx,
          viewDimTransitionState.toMode,
          inXf.panX,
          inXf.panY,
          inXf.zoom,
          activeSandboxCameraRig,
        );

        ctx!.save();
        ctx!.setTransform(1, 0, 0, 1, 0, 0);
        ctx!.globalAlpha = viewDimTransitionState.toAlpha;
        ctx!.drawImage(offscreenTransitionCanvas, 0, 0);
        ctx!.restore();
      } else {
        renderModeLayerToCtx(
          ctx!,
          viewDimTransitionState.toMode,
          inXf.panX,
          inXf.panY,
          inXf.zoom,
          activeSandboxCameraRig,
        );
      }

      // 3. Subtle radial atmospheric cloud/depth sheen (`穿云景深雾化光晕`) at peak zoom-through
      if (viewDimTransitionState.cloudVeilAlpha > 0.005) {
        ctx!.save();
        ctx!.scale(dpr, dpr);
        const veilR = Math.hypot(w, h) * 0.62;
        const grad = ctx!.createRadialGradient(
          visCenterX,
          visCenterY,
          veilR * 0.08,
          visCenterX,
          visCenterY,
          veilR,
        );
        const veilA = viewDimTransitionState.cloudVeilAlpha;
        grad.addColorStop(0.0, `rgba(129, 140, 248, ${(veilA * 0.45).toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(56, 189, 248, ${(veilA * 0.22).toFixed(3)})`);
        grad.addColorStop(1.0, `rgba(9, 11, 18, ${(veilA * 0.85).toFixed(3)})`);
        ctx!.fillStyle = grad;
        ctx!.fillRect(0, 0, w, h);
        ctx!.restore();
      }
    } else {
      renderModeLayerToCtx(ctx!, activeViewMode, panX, panY, zoom, activeSandboxCameraRig);
    }
    requestAnimationFrame(renderFrame);
  }

  requestAnimationFrame(renderFrame);
}

let themeTransitionFrom = "maquette";
let themeTransitionTo = "maquette";
let themeTransitionMix = 1.0;

function stepThemeTransition(
  targetTheme: string,
  dt: number,
): { prevTheme: string; activeTheme: string; mix: number } {
  if (targetTheme !== themeTransitionTo) {
    themeTransitionFrom = themeTransitionMix < 0.5 ? themeTransitionFrom : themeTransitionTo;
    themeTransitionTo = targetTheme;
    themeTransitionMix = 0.0;
  }
  if (themeTransitionMix < 1.0) {
    const safeDt = Number.isFinite(dt) ? Math.min(0.08, Math.max(0.008, dt)) : 0.016;
    themeTransitionMix = Math.min(1.0, themeTransitionMix + safeDt * 2.25);
  }
  return {
    prevTheme: themeTransitionFrom,
    activeTheme: themeTransitionTo,
    mix: themeTransitionMix,
  };
}

function lerpHexColor(hexA: string, hexB: string, t: number): string {
  if (t >= 0.999 || hexA === hexB) return hexB;
  if (t <= 0.001) return hexA;
  const smoothT = t * t * (3 - 2 * t);
  const a = hexA.replace("#", "").trim();
  const b = hexB.replace("#", "").trim();
  if (a.length !== 6 || b.length !== 6) return hexB;
  const rA = parseInt(a.slice(0, 2), 16);
  const gA = parseInt(a.slice(2, 4), 16);
  const bA = parseInt(a.slice(4, 6), 16);
  const rB = parseInt(b.slice(0, 2), 16);
  const gB = parseInt(b.slice(2, 4), 16);
  const bB = parseInt(b.slice(4, 6), 16);
  const r = Math.round(rA + (rB - rA) * smoothT);
  const g = Math.round(gA + (gB - gA) * smoothT);
  const bl = Math.round(bA + (bB - bA) * smoothT);
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${bl.toString(16).padStart(2, "0")}`;
}

let activeSandboxLookAtX = 620;
let activeSandboxLookAtY = 320;
let activeSandboxCameraRig = new KeystaveCameraRig3D({
  yaw: cameraYaw,
  pitch: cameraPitch,
  lookAtX: activeSandboxLookAtX,
  lookAtY: activeSandboxLookAtY,
  orthoBlend: 0.42,
});

export function getSandboxGroundBasis(yaw = cameraYaw, pitch = cameraPitch) {
  const rig = new KeystaveCameraRig3D({
    yaw,
    pitch,
    lookAtX: activeSandboxLookAtX,
    lookAtY: activeSandboxLookAtY,
    orthoBlend: 1.0,
  });
  return {
    ux: rig.rightAxis[0],
    uy: rig.screenDownAxis[0],
    vx: rig.rightAxis[1],
    vy: rig.screenDownAxis[1],
    pitch: rig.sinPitch,
    zScale: rig.cosPitch,
  };
}

export function projectSandbox3DPoint(
  wx: number,
  wy: number,
  wz = 0,
  yaw = cameraYaw,
  pitch = cameraPitch,
): { x: number; y: number } {
  const rig =
    yaw === cameraYaw && pitch === cameraPitch
      ? activeSandboxCameraRig
      : new KeystaveCameraRig3D({
          yaw,
          pitch,
          lookAtX: activeSandboxLookAtX,
          lookAtY: activeSandboxLookAtY,
          orthoBlend: 0.42,
        });
  const pt = rig.projectPoint(wx, wy, wz);
  return { x: pt.x, y: pt.y };
}

export function unprojectSandboxScreenDeltaToGround(
  dxWorld: number,
  dyWorld: number,
  yaw = cameraYaw,
  pitch = cameraPitch,
): { dWx: number; dWy: number } {
  const rig =
    yaw === cameraYaw && pitch === cameraPitch
      ? activeSandboxCameraRig
      : new KeystaveCameraRig3D({
          yaw,
          pitch,
          lookAtX: activeSandboxLookAtX,
          lookAtY: activeSandboxLookAtY,
          orthoBlend: 0.42,
        });
  return rig.unprojectDeltaToGround(dxWorld, dyWorld);
}

function getThemeFallbackBgHex(theme: string): string {
  return theme === "glass"
    ? "#081020"
    : theme === "tabletop"
      ? "#050710"
      : theme === "terrain"
        ? "#06141D"
        : "#060915";
}

function drawScreenBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  theme: string,
  viewMode: "2d" | "3d",
  animTick = 0,
) {
  const nativeWgpuUnderlay = isNativeTauriWindow();

  if (viewMode === "2d") {
    if (nativeWgpuUnderlay) {
      ctx.clearRect(0, 0, w, h);
    } else {
      ctx.fillStyle = "#090B12";
      ctx.fillRect(0, 0, w, h);
    }

    // Clean 2D Workflow Dot-Matrix Grid (world-locked floating-point step, zero zoom/pan drift)
    const worldStep = zoom < 0.35 ? 88 : zoom < 0.7 ? 44 : 22;
    const step = worldStep * zoom;
    const ox = ((panX % step) + step) % step;
    const oy = ((panY % step) + step) % step;
    ctx.fillStyle = "rgba(255, 255, 255, 0.055)";
    for (let x = ox; x < w; x += step) {
      for (let y = oy; y < h; y += step) {
        ctx.fillRect(x, y, 1.2, 1.2);
      }
    }
    return;
  }

  // In 3D mode, render the Unified 3D World-Space Stage Plane (Z = -22).
  // When SNAP.scene is active, render3DIsometricSandboxScene invokes renderBackdropPass(ctx, sdfScene)
  // with all territory slabs and 3D nodes so the world floor physically wraps around every island!
  if (nativeWgpuUnderlay) {
    ctx.clearRect(0, 0, w, h);
    return;
  }

  ctx.fillStyle = lerpHexColor(
    getThemeFallbackBgHex(themeTransitionFrom),
    getThemeFallbackBgHex(theme),
    themeTransitionMix,
  );
  ctx.fillRect(0, 0, w, h);

  if (!SNAP || !SNAP.scene) {
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    sharedSdfStudioRenderer.renderBackdropPass(ctx, {
      pixelWidth: ctx.canvas.width || Math.round(w * dpr),
      pixelHeight: ctx.canvas.height || Math.round(h * dpr),
      dpr,
      panX,
      panY,
      zoom,
      theme,
      prevTheme: themeTransitionFrom,
      themeMix: themeTransitionMix,
      rig: activeSandboxCameraRig,
      animTick,
      slabs: [],
      nodes: [],
    });
  }
}

// ============================================================================
// MODE A: 2D WORKFLOW GRAPH UI/UX
// (Multi-Layout + Free Dragging + Faded/Focus-Reactive Doc Territories + Selection-Only Chain Highlight)
// ============================================================================

function render2DWorkflowScene(
  ctx: CanvasRenderingContext2D,
  theme: string,
  animTick: number,
  activelyDraggedNodeId: string | null = null,
  viewportW = 1280,
  viewportH = 800,
  activelyDraggedTerritoryId: string | null = null,
) {
  if (!SNAP) return;
  const scrubDate = SNAP.scrubber_timestamp;
  const spatialLayout2d = computeProjectSpatialLayout({ mode: "2d" });
  const territories = spatialLayout2d.territories;

  const getTerritoryScope = (tinfo: TerritoryLayoutInfo) =>
    evaluateCanvasDocScopeItem(
      canvasScope,
      tinfo.case_id,
      tinfo.rel_path,
      SNAP!.active_file_path,
      SNAP!.vault_files,
      sourceReturnBreadcrumb?.caseId,
    );

  if (canvasScope === "file") {
    for (const selId of Array.from(selectedNodeIds)) {
      const sNode = SNAP.scene.nodes.find((nd) => nd.node_id.replace(/^#/, "") === selId);
      if (
        sNode &&
        !evaluateCanvasDocScopeItem(
          canvasScope,
          sNode.case_id,
          undefined,
          SNAP.active_file_path,
          SNAP.vault_files,
          sourceReturnBreadcrumb?.caseId,
        ).isSelectable
      ) {
        selectedNodeIds.delete(selId);
        pinnedDetailNodeIds.delete(selId);
      }
    }
    if (focusedNodeId) {
      const cleanFocus = focusedNodeId.replace(/^#/, "");
      const fNode = SNAP.scene.nodes.find((nd) => nd.node_id.replace(/^#/, "") === cleanFocus);
      if (
        fNode &&
        !evaluateCanvasDocScopeItem(
          canvasScope,
          fNode.case_id,
          undefined,
          SNAP.active_file_path,
          SNAP.vault_files,
          sourceReturnBreadcrumb?.caseId,
        ).isSelectable
      ) {
        const remaining = Array.from(selectedNodeIds);
        focusedNodeId = remaining.length > 0 ? remaining[remaining.length - 1] : null;
        focusedChainMode = pinnedDetailNodeIds.size > 0;
      }
    }
    if (hoveredNodeId) {
      const cleanHover = hoveredNodeId.replace(/^#/, "");
      const hNode = SNAP.scene.nodes.find((nd) => nd.node_id.replace(/^#/, "") === cleanHover);
      if (
        hNode &&
        !evaluateCanvasDocScopeItem(
          canvasScope,
          hNode.case_id,
          undefined,
          SNAP.active_file_path,
          SNAP.vault_files,
          sourceReturnBreadcrumb?.caseId,
        ).isSelectable
      ) {
        hoveredNodeId = null;
      }
    }
    if (hoveredTerritoryId) {
      const hTerr = territories.get(hoveredTerritoryId);
      if (hTerr && !getTerritoryScope(hTerr).isSelectable) {
        hoveredTerritoryId = null;
      }
    }
  }

  // Normal Click (`!shiftKey`) selects ONLY the clicked node (`selectedNodeIds = {id}`, unpinned detail card).
  // `Shift + Click` (`shiftKey`) performs Multi-Selection (`多选`): adds/toggles nodes in `selectedNodeIds`
  // and pins their expanded detail cards open (`pinnedDetailNodeIds`), NEVER lighting up unselected nodes!
  const selectedCleanId = focusedNodeId ? focusedNodeId.replace(/^#/, "") : null;
  const hasSelection = selectedNodeIds.size > 0 || selectedCleanId !== null;
  const isNodeSelected = (cleanId: string) =>
    selectedNodeIds.has(cleanId) || cleanId === selectedCleanId;
  const spotlightSet = computeActiveSpotlightSet(selectedCleanId);
  const padCfg = getTerritoryPaddingConfig("2d");

  const CARD_W = 228;
  const CARD_H = 82;
  const filteredScene2d = filterAndOverlayCounterfactualScene(
    SNAP.scene.nodes,
    SNAP.scene.edges,
    SNAP.active_branch_id,
    showAllWhatIfBranches,
  );
  const nodeWeightsMap = computeSceneNodeWeights(
    filteredScene2d.renderableNodes,
    filteredScene2d.renderableEdges,
  );

  const nodeWorkflowCoords = new Map<
    string,
    {
      nodeWx: number;
      nodeWy: number;
      wx: number;
      wy: number;
      restCardW: number;
      restCardH: number;
      nodeWeight: number;
      scale2d: number;
      inPortX: number;
      inPortY: number;
      outPortX: number;
      outPortY: number;
      node: NodeSpatialLayout;
      effectiveStatus: string;
      smoothAccent: string;
      temporalPresence: number;
      temporalPulse: number;
      branchFocus: NodeBranchFocusProfile;
      inSpotlight: boolean;
      spotMix: number;
      emphMix: number;
      expandMix: number;
      hoverLift: number;
      isActiveDoc: boolean;
      isOtherDoc: boolean;
      isSelectable: boolean;
    }
  >();

  const territoryTotals = new Map<string, number>();
  const territoryCounter = new Map<string, number>();
  const territoryBounds = new Map<
    string,
    {
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      info: TerritoryLayoutInfo;
      nodeCount: number;
      maxNodePresence: number;
      hasFocusedOrHoveredNode: boolean;
    }
  >();

  for (const [tid, tinfo] of territories.entries()) {
    territoryBounds.set(tid, {
      minX: Number.POSITIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
      info: tinfo,
      nodeCount: 0,
      maxNodePresence: 0,
      hasFocusedOrHoveredNode: false,
    });
  }

  const mappedNodes: Array<{
    n: NodeSpatialLayout;
    territoryKey: string;
    isReachedAtScrubber: boolean;
  }> = [];
  for (const n of filteredScene2d.renderableNodes) {
    let territoryKey = n.case_id;
    if (!territories.has(territoryKey)) {
      const matched = Array.from(territories.values()).find(
        (tItem) =>
          tItem.case_id === n.case_id ||
          (tItem.kind === "principle" && (n.layer === 5 || n.node_type === "principle")),
      );
      if (matched) {
        territoryKey = matched.case_id;
      }
    }
    if (!territories.has(territoryKey)) continue;
    const isBranchVisible = shouldShowNodeInBranchView(
      n.branch_id,
      SNAP.active_branch_id,
      showAllWhatIfBranches,
    );
    const isReachedAtScrubber =
      isBranchVisible &&
      !(
        scrubDate &&
        n.event_time &&
        n.event_time > scrubDate &&
        n.recorded_at > scrubDate
      );
    mappedNodes.push({ n, territoryKey, isReachedAtScrubber });
    if (isBranchVisible) {
      territoryTotals.set(territoryKey, (territoryTotals.get(territoryKey) ?? 0) + 1);
    }
  }

  const branchFocusCtx = buildBranchFocusContext();
  const whatIfDetailsByBranch = new Map(
    getResolvedWhatIfDetails().map((d) => [d.branch_id, d]),
  );
  const territoryWhatIfLanes = new Map<
    string,
    Map<string, { minX: number; minY: number; maxX: number; maxY: number; count: number }>
  >();

  mappedNodes.forEach(({ n, territoryKey, isReachedAtScrubber }, globalIdx) => {
    const tinfo = territories.get(territoryKey)!;
    const scopeInfo = getTerritoryScope(tinfo);
    const isOtherDoc = scopeInfo.isDimmedOtherDoc;
    const isBranchVisible = shouldShowNodeInBranchView(
      n.branch_id,
      SNAP?.active_branch_id,
      showAllWhatIfBranches,
    );
    const localIdx = territoryCounter.get(territoryKey) ?? 0;
    if (isBranchVisible) {
      territoryCounter.set(territoryKey, localIdx + 1);
    }
    const totalInTerritory = territoryTotals.get(territoryKey) ?? 1;

    let effectiveStatus = n.status;
    if (
      scrubDate &&
      n.status === "falsified" &&
      n.invalidated_at &&
      n.invalidated_at > scrubDate
    ) {
      effectiveStatus = "active";
    }

    const cleanId = n.node_id.replace(/^#/, "");
    const branchFocus = computeNodeBranchFocusProfile(cleanId, n.branch_id, branchFocusCtx);
    const targetAccentHex =
      themeTransitionMix < 0.999 && themeTransitionFrom !== theme
        ? lerpHexColor(
            statusAccentColor(effectiveStatus, n.branch_id, themeTransitionFrom),
            statusAccentColor(effectiveStatus, n.branch_id, theme),
            themeTransitionMix,
          )
        : statusAccentColor(effectiveStatus, n.branch_id, theme);
    const temporalKey = `${cleanId}::${n.branch_id}`;
    const temporalState = stepNodeTemporalTransition(
      nodeTemporalStateMap.get(temporalKey),
      isReachedAtScrubber,
      targetAccentHex,
      lastFrameDt,
    );
    nodeTemporalStateMap.set(temporalKey, temporalState);
    if (temporalState.presence < 0.012 && !isReachedAtScrubber) {
      return;
    }
    const smoothPresence =
      temporalState.presence * temporalState.presence * (3 - 2 * temporalState.presence);
    const slicePulseLift = Math.sin(temporalState.pulse * Math.PI) * 4.5;
    const entranceLift = (1.0 - smoothPresence) * 9.0;

    const isHovered = !isOtherDoc && isReachedAtScrubber && cleanId === hoveredNodeId;
    const isSelected = !isOtherDoc && isReachedAtScrubber && isNodeSelected(cleanId);
    const isShiftPinned = !isOtherDoc && isReachedAtScrubber && pinnedDetailNodeIds.has(cleanId);

    // Item 5: Single-node hover lift animation (only the hovered node itself floats upward!)
    const curLift = nodeHoverLiftMap.get(`2d::${cleanId}::${n.branch_id}`) ?? 0;
    const targetLift = isHovered ? 6.5 : isSelected ? 3.0 : 0;
    const nextLift = curLift + (targetLift - curLift) * 0.24;
    nodeHoverLiftMap.set(`2d::${cleanId}::${n.branch_id}`, nextLift);

    // Item 4: Check custom dragged node position first; otherwise use layout algorithm position
    const customKey = getCustomNodePosKey(cleanId, n.branch_id, "2d");
    const customPos = customNodePosMap.get(customKey);
    const offset = computeTargetNodeOffsetInTerritory(
      n,
      localIdx,
      totalInTerritory,
      globalIdx,
      "2d",
      spatialLayout2d.nodeOffsets,
    );
    const targetCardX = customPos ? customPos.wx : tinfo.originX + offset.dx;
    const targetCardY = customPos ? customPos.wy : tinfo.originY + offset.dy;
    const isBeingDragged =
      activelyDraggedNodeId === cleanId || activelyDraggedTerritoryId === territoryKey;
    const smoothPos = getInterpolatedNodeWorldPos(
      `2d::${cleanId}::${n.branch_id}`,
      targetCardX,
      targetCardY,
      isBeingDragged,
    );
    const baseCardX = smoothPos.wx;
    const baseCardY = smoothPos.wy;
    const cardX = baseCardX;
    const cardY = baseCardY - nextLift - slicePulseLift + entranceLift;

    const bnd = territoryBounds.get(territoryKey);
    if (bnd) {
      if (isReachedAtScrubber) {
        bnd.nodeCount++;
      }
      bnd.maxNodePresence = Math.max(bnd.maxNodePresence, smoothPresence);
      if (isHovered || isSelected || temporalState.pulse > 0.25) {
        bnd.hasFocusedOrHoveredNode = true;
      }
      const extraSwimlaneTop2d = n.branch_id && n.branch_id !== "main" ? 24 : 0;
      bnd.minX = Math.min(bnd.minX, baseCardX - padCfg.padX);
      bnd.minY = Math.min(bnd.minY, baseCardY - padCfg.padTop - extraSwimlaneTop2d);
      bnd.maxX = Math.max(bnd.maxX, baseCardX + CARD_W + padCfg.padX);
      bnd.maxY = Math.max(bnd.maxY, baseCardY + CARD_H + padCfg.padBottom);
    }

    if (n.branch_id && n.branch_id !== "main" && isReachedAtScrubber) {
      let byBranch = territoryWhatIfLanes.get(territoryKey);
      if (!byBranch) {
        byBranch = new Map();
        territoryWhatIfLanes.set(territoryKey, byBranch);
      }
      const laneBnd = byBranch.get(n.branch_id) ?? {
        minX: Number.POSITIVE_INFINITY,
        minY: Number.POSITIVE_INFINITY,
        maxX: Number.NEGATIVE_INFINITY,
        maxY: Number.NEGATIVE_INFINITY,
        count: 0,
      };
      laneBnd.minX = Math.min(laneBnd.minX, baseCardX);
      laneBnd.minY = Math.min(laneBnd.minY, baseCardY);
      laneBnd.maxX = Math.max(laneBnd.maxX, baseCardX + CARD_W);
      laneBnd.maxY = Math.max(laneBnd.maxY, baseCardY + CARD_H);
      laneBnd.count++;
      byBranch.set(n.branch_id, laneBnd);
    }

    const inSpotlight = !isOtherDoc && (!spotlightSet || spotlightSet.has(cleanId));
    const isHighlightedEntity =
      !isOtherDoc &&
      Boolean(SNAP?.highlighted_entity && n.content.includes(SNAP.highlighted_entity));
    const prevSpotMix = nodeSpotlightMixMap.get(`2d::${cleanId}::${n.branch_id}`) ?? 1.0;
    const targetSpotMix = isOtherDoc ? 0.0 : inSpotlight ? 1.0 : 0.0;
    const nextSpotMix = prevSpotMix + (targetSpotMix - prevSpotMix) * 0.20;
    nodeSpotlightMixMap.set(`2d::${cleanId}::${n.branch_id}`, nextSpotMix);

    const prevEmphMix = nodeEmphasisMixMap.get(`2d::${cleanId}::${n.branch_id}`) ?? 0.0;
    const baseTargetEmph = isSelected
      ? 1.0
      : isHovered
        ? 0.85
        : Boolean(spotlightSet) && inSpotlight
          ? 0.86
          : isHighlightedEntity
            ? 0.80
            : branchFocus.emphasisBoost;
    const targetEmphMix = Math.max(baseTargetEmph, isOtherDoc ? 0.0 : temporalState.pulse * 0.72);
    const nextEmphMix = prevEmphMix + (targetEmphMix - prevEmphMix) * 0.22;
    nodeEmphasisMixMap.set(`2d::${cleanId}::${n.branch_id}`, nextEmphMix);

    const prevExpandMix = nodeInfoExpandMap.get(`2d::${cleanId}::${n.branch_id}`) ?? 0.0;
    const targetExpandMix =
      shouldExpandNodeDetailCard({
        isSelectable: scopeInfo.isSelectable,
        isHovered,
        isSelected,
        isShiftPinned,
        isHighlightedEntity,
      }) ||
      (Boolean(SNAP?.highlighted_entity) && isSelected)
        ? 1.0
        : 0.0;
    const nextExpandMix = prevExpandMix + (targetExpandMix - prevExpandMix) * 0.20;
    nodeInfoExpandMap.set(`2d::${cleanId}::${n.branch_id}`, nextExpandMix);

    const weightProfile = nodeWeightsMap.get(cleanId);
    const nodeWeight = weightProfile?.weight ?? 0;
    const scale2d = weightProfile?.scale2d ?? 1.0;
    const restCardW = Math.round(CARD_W * scale2d);
    const restCardH = Math.round(CARD_H * (0.97 + 0.08 * nodeWeight));
    const restOffsetX = (CARD_W - restCardW) * 0.5;

    const entry = {
      nodeWx: baseCardX,
      nodeWy: baseCardY,
      wx: cardX,
      wy: cardY,
      restCardW,
      restCardH,
      nodeWeight,
      scale2d,
      inPortX: cardX + restOffsetX,
      inPortY: cardY + CARD_H * 0.5,
      outPortX: cardX + restOffsetX + restCardW,
      outPortY: cardY + CARD_H * 0.5,
      node: n,
      effectiveStatus,
      smoothAccent: temporalState.accentHex,
      temporalPresence: smoothPresence,
      temporalPulse: temporalState.pulse,
      branchFocus,
      inSpotlight,
      spotMix: nextSpotMix,
      emphMix: nextEmphMix,
      expandMix: nextExpandMix,
      hoverLift: nextLift + slicePulseLift,
      isActiveDoc: scopeInfo.isActiveDoc,
      isOtherDoc,
      isSelectable: scopeInfo.isSelectable && smoothPresence > 0.45,
    };

    nodeWorkflowCoords.set(`${cleanId}::${n.branch_id}`, entry);
    if (n.branch_id === "main") {
      nodeWorkflowCoords.set(cleanId, entry);
    }
  });

  const viewCenterWorldX = (viewportW * 0.44 - panX) / zoom;
  const viewCenterWorldY = (viewportH * 0.48 - panY) / zoom;

  // 1. Render 2D Document Territory Ranges (Item 3: Faded by default, Highlighted on Focus, Zero Header Overflow)
  const nextTerritoryBoxes: WorldTerritoryHitBox[] = [];
  const nextWhatIfChipHitBoxes: WorldWhatIfChipHitBox[] = [];
  const nextPluginChipHitBoxes: WorldPluginChipHitBox[] = [];
  const nextSwimlaneHeaderHitBoxes: WorldSwimlaneHeaderHitBox[] = [];
  for (const [tid, bnd] of territoryBounds.entries()) {
    if (!Number.isFinite(bnd.minX) || (bnd.nodeCount === 0 && bnd.maxNodePresence < 0.08)) {
      continue;
    }
    const smoothBnd = getInterpolatedTerritoryBounds(
      `2d::bnd::${tid}`,
      bnd.minX,
      bnd.minY,
      bnd.maxX,
      bnd.maxY,
      activelyDraggedTerritoryId === tid || Boolean(activelyDraggedNodeId),
    );
    const gx = smoothBnd.minX;
    const gy = smoothBnd.minY;
    const gw = Math.max(260, smoothBnd.maxX - smoothBnd.minX);
    const gh = Math.max(150, smoothBnd.maxY - smoothBnd.minY);
    const scopeInfo = getTerritoryScope(bnd.info);
    const isActiveDoc = scopeInfo.isActiveDoc;
    const isOtherDoc = scopeInfo.isDimmedOtherDoc;

    // Check if this territory is in viewport focus or hovered/selected
    const centerDist = Math.hypot(
      gx + gw * 0.5 - viewCenterWorldX,
      gy + gh * 0.5 - viewCenterWorldY,
    );
    const isViewportFocused = centerDist < 420 && zoom >= 0.85;
    const isTerritoryFocused =
      !isOtherDoc &&
      (bnd.hasFocusedOrHoveredNode ||
        hoveredTerritoryId === tid ||
        activelyDraggedTerritoryId === tid ||
        (hoveredTerritoryId === null && selectedCleanId === null && isActiveDoc && isViewportFocused));

    const prevFocus = territoryFocusAlphaMap.get(`2d::${tid}`) ?? 0.15;
    const targetFocus = isOtherDoc ? 0.0 : isTerritoryFocused ? 1.0 : isActiveDoc ? 0.25 : 0.0;
    const focusAlpha = prevFocus + (targetFocus - prevFocus) * 0.16;
    territoryFocusAlphaMap.set(`2d::${tid}`, focusAlpha);

    if (bnd.nodeCount > 0) {
      nextTerritoryBoxes.push({
        case_id: bnd.info.case_id,
        rel_path: bnd.info.rel_path,
        title: bnd.info.title,
        wx: gx,
        wy: gy,
        ww: gw,
        wh: gh,
        headerWx: gx + 6,
        headerWy: gy + 6,
        headerWw: Math.max(80, gw - 12),
        headerWh: 30,
        isActiveDoc,
        isSelectable: scopeInfo.isSelectable,
      });
    }

    ctx.save();
    ctx.globalAlpha = bnd.nodeCount > 0 ? 1.0 : bnd.maxNodePresence;
    // Clip to territory rounded rect so nothing ever bleeds outside the doc range
    drawRoundedRect(ctx, gx, gy, gw, gh, 10);
    ctx.fillStyle = isOtherDoc
      ? "rgba(12, 13, 18, 0.07)"
      : `rgba(14, 15, 22, ${(0.12 + focusAlpha * 0.28).toFixed(3)})`;
    ctx.fill();

    const isPrinciple = bnd.info.kind === "principle";
    ctx.strokeStyle = isOtherDoc
      ? "rgba(148, 163, 184, 0.032)"
      : isPrinciple
        ? `rgba(245, 158, 11, ${(0.07 + focusAlpha * 0.26).toFixed(3)})`
        : `rgba(255, 255, 255, ${(0.038 + focusAlpha * 0.14).toFixed(3)})`;
    ctx.lineWidth = isOtherDoc ? 1 : 1 + focusAlpha * 0.4;
    ctx.stroke();
    ctx.clip();

    // Top Info Bar inside 2D Doc Territory (strictly clipped & dynamically truncated -> zero overflow!)
    const hdrX = gx + 8;
    const hdrY = gy + 8;
    const hdrW = Math.max(80, gw - 16);
    const hdrH = 26;
    const isHeaderActive =
      !isOtherDoc && (hoveredTerritoryHeaderId === tid || activelyDraggedTerritoryId === tid);

    ctx.fillStyle = isOtherDoc
      ? "rgba(18, 19, 25, 0.12)"
      : isHeaderActive
        ? "rgba(38, 40, 58, 0.72)"
        : `rgba(22, 23, 33, ${(0.18 + focusAlpha * 0.42).toFixed(3)})`;
    drawRoundedRect(ctx, hdrX, hdrY, hdrW, hdrH, 6);
    ctx.fill();
    if (isHeaderActive) {
      ctx.strokeStyle = isPrinciple ? "rgba(245, 158, 11, 0.38)" : "rgba(255, 255, 255, 0.20)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    const contentAlpha = isOtherDoc ? 0.24 : 0.42 + focusAlpha * 0.52;
    ctx.save();
    ctx.beginPath();
    ctx.rect(hdrX + 4, hdrY, hdrW - 8, hdrH);
    ctx.clip();
    ctx.globalAlpha = contentAlpha;

    // 1) Compact Left Kind Badge Pill
    const badgeLabel = isPrinciple ? "PRINCIPLE" : "CASE";
    ctx.font = `600 9.5px "JetBrains Mono", "SF Mono", monospace`;
    const badgeW = ctx.measureText(badgeLabel).width + 12;
    ctx.fillStyle = isOtherDoc
      ? "rgba(148, 163, 184, 0.08)"
      : isPrinciple
        ? "rgba(245, 158, 11, 0.18)"
        : "rgba(255, 255, 255, 0.07)";
    drawRoundedRect(ctx, hdrX + 6, hdrY + 5, badgeW, 16, 4);
    ctx.fill();
    ctx.fillStyle = isOtherDoc ? "#64748B" : isPrinciple ? "#FBBF24" : "#A1A1AA";
    ctx.fillText(badgeLabel, hdrX + 12, hdrY + 16);

    // 2) Right Metadata (only show path if territory is wide enough, otherwise compact node count)
    const rightMetaText =
      hdrW > 430 ? `${bnd.info.rel_path} · ${bnd.nodeCount}` : `${bnd.nodeCount}N`;
    ctx.font = `500 10px "JetBrains Mono", "SF Mono", monospace`;
    const rightMetaW = ctx.measureText(rightMetaText).width;
    ctx.fillStyle = "#71717A";
    ctx.fillText(rightMetaText, hdrX + hdrW - rightMetaW - 8, hdrY + 16.5);

    // 3) Truncated Document Title in between (guaranteed zero overlap / zero overflow)
    const titleStartX = hdrX + 6 + badgeW + 8;
    const maxTitleW = Math.max(24, hdrX + hdrW - rightMetaW - 18 - titleStartX);
    ctx.fillStyle = isOtherDoc ? "#71717A" : "#F4F4F6";
    ctx.font = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    const fittedTitle = truncateTextToWidth(ctx, bnd.info.title, maxTitleW);
    ctx.fillText(fittedTitle, titleStartX, hdrY + 16.8);

    ctx.restore();

    // 4) Counterfactual Parallel Swimlane Sub-Zones (`what-if/*`) inside 2D Territory
    const lanesForTerr = territoryWhatIfLanes.get(tid);
    if (lanesForTerr && lanesForTerr.size > 0) {
      for (const [branchId, laneBnd] of lanesForTerr.entries()) {
        if (!Number.isFinite(laneBnd.minX)) continue;
        const wiToken = getWhatIfBranchVisualToken(branchId);
        const wiDetail = whatIfDetailsByBranch.get(branchId);
        const laneHeaderKey = `whatif-lane-2d::${tid}::${branchId}`;
        const isLaneHovered =
          hoveredWhatIfBranchId === branchId ||
          hoveredSwimlaneHeaderKey === laneHeaderKey ||
          hoveredWhatIfChipKey === laneHeaderKey ||
          activelyDraggedSwimlaneKey === laneHeaderKey;
        const laneFocusProfile = computeNodeBranchFocusProfile("", branchId, branchFocusCtx);

        const lx = Math.max(gx + 8, laneBnd.minX - 14);
        const ly = Math.max(gy + 40, laneBnd.minY - 38);
        const lw = Math.min(gx + gw - 8 - lx, Math.max(236, laneBnd.maxX - laneBnd.minX + 28));
        const lh = Math.min(gy + gh - 8 - ly, Math.max(124, laneBnd.maxY - laneBnd.minY + 50));

        ctx.save();
        ctx.globalAlpha = (isOtherDoc ? 0.25 : 0.88) * laneFocusProfile.alphaMultiplier;
        ctx.fillStyle = isOtherDoc ? "rgba(18, 18, 26, 0.22)" : wiToken.laneFill;
        ctx.strokeStyle = isOtherDoc
          ? "rgba(148, 163, 184, 0.14)"
          : isLaneHovered
            ? wiToken.accentHex
            : wiToken.laneBorder;
        ctx.lineWidth = isLaneHovered ? 1.45 : 1.15;
        ctx.setLineDash([7, 4]);
        drawRoundedRect(ctx, lx, ly, lw, lh, 8);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);

        // Swimlane Header Bar aligned with 2D Territory Header Typography (`[● WHAT-IF]` + `Plus Jakarta Sans` Title + Right Meta)
        const laneHdrX = lx + 6;
        const laneHdrY = ly + 5;
        const laneHdrW = Math.max(80, lw - 12);
        const laneHdrH = 24;
        if (isLaneHovered && !isOtherDoc) {
          ctx.fillStyle = hexToRgba(wiToken.accentHex, 0.14);
          ctx.strokeStyle = hexToRgba(wiToken.accentHex, 0.42);
          ctx.lineWidth = 1;
          drawRoundedRect(ctx, laneHdrX, laneHdrY, laneHdrW, laneHdrH, 5.5);
          ctx.fill();
          ctx.stroke();
        }

        ctx.save();
        ctx.beginPath();
        ctx.rect(laneHdrX + 2, laneHdrY, laneHdrW - 4, laneHdrH);
        ctx.clip();

        // 1) Compact Left `[● WHAT-IF]` Badge Pill
        const laneBadgeLabel = "WHAT-IF";
        ctx.font = `600 9.5px "JetBrains Mono", "SF Mono", monospace`;
        const laneBadgeW = ctx.measureText(laneBadgeLabel).width + 19;
        ctx.fillStyle = isOtherDoc
          ? "rgba(148, 163, 184, 0.08)"
          : isLaneHovered
            ? hexToRgba(wiToken.accentHex, 0.28)
            : wiToken.badgeBg;
        ctx.strokeStyle = isOtherDoc
          ? "rgba(148, 163, 184, 0.16)"
          : isLaneHovered
            ? wiToken.accentHex
            : wiToken.badgeBorder;
        ctx.lineWidth = 0.9;
        drawRoundedRect(ctx, laneHdrX + 4, laneHdrY + 4, laneBadgeW, 16, 4);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = isOtherDoc ? "#64748B" : wiToken.accentHex;
        ctx.beginPath();
        ctx.arc(laneHdrX + 10.5, laneHdrY + 12, 2.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = isOtherDoc ? "#64748B" : isLaneHovered ? "#FFFFFF" : wiToken.textHex;
        ctx.fillText(laneBadgeLabel, laneHdrX + 16.5, laneHdrY + 15);

        // 2) Right Metadata (`#<pivot> · <N>N` or `<N>N`)
        const pivotClean = wiDetail?.pivot_node_id?.replace(/^#/, "");
        const laneRightMeta =
          pivotClean && laneHdrW > 300
            ? `#${pivotClean} · ${laneBnd.count}N`
            : `${laneBnd.count}N`;
        ctx.font = `500 10px "JetBrains Mono", "SF Mono", monospace`;
        const laneRightMetaW = ctx.measureText(laneRightMeta).width;
        ctx.fillStyle = isOtherDoc ? "#64748B" : "#94A3B8";
        ctx.fillText(
          laneRightMeta,
          laneHdrX + laneHdrW - laneRightMetaW - 6,
          laneHdrY + 15.5,
        );

        // 3) Truncated Swimlane Title in between (`600 12px Plus Jakarta Sans` matching Territory Title)
        const friendlyName = formatWhatIfFriendlyName(branchId, wiDetail?.title);
        const laneTitleStartX = laneHdrX + 4 + laneBadgeW + 8;
        const maxLaneTitleW = Math.max(
          24,
          laneHdrX + laneHdrW - laneRightMetaW - 14 - laneTitleStartX,
        );
        ctx.fillStyle = isOtherDoc ? "#71717A" : isLaneHovered ? "#FFFFFF" : "#F4F4F6";
        ctx.font = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
        ctx.fillText(
          truncateTextToWidth(ctx, friendlyName, maxLaneTitleW),
          laneTitleStartX,
          laneHdrY + 15.8,
        );
        ctx.restore();

        nextSwimlaneHeaderHitBoxes.push({
          key: laneHeaderKey,
          case_id: tid,
          branch_id: branchId,
          pivot_node_id: pivotClean || "",
          wx: laneHdrX,
          wy: laneHdrY,
          ww: laneHdrW,
          wh: laneHdrH,
          isSelectable: scopeInfo.isSelectable,
        });
        ctx.restore();
      }
    }

    ctx.restore();
  }
  renderedTerritoryHitBoxes = nextTerritoryBoxes;

  const nodePos2d = new Map<string, { wx: number; wy: number; wz: number }>();
  for (const [, item] of nodeWorkflowCoords.entries()) {
    const cleanId = item.node.node_id.replace(/^#/, "");
    if (!nodePos2d.has(cleanId) || item.node.branch_id === "main") {
      nodePos2d.set(cleanId, { wx: item.wx, wy: item.wy, wz: 0 });
    }
  }
  pluginHost?.drawCanvasOverlays("under-nodes", {
    ctx,
    mode: "2d",
    zoom,
    panX,
    panY,
    animTick,
    snapshot: SNAP,
    nodePositions: nodePos2d,
    projectPoint: (wx, wy) => ({ x: wx, y: wy }),
  });

  // 2. Render Obstacle-Aware & Port-Fanned 2D Workflow Splines (Zero Card Body Pass-Through)
  const sceneCardObstacles2D: CardObstacleBox2D[] = [];
  const cardObstacleByCleanId = new Map<string, CardObstacleBox2D>();
  const seenObstacleKeys = new Set<string>();
  for (const [, item] of nodeWorkflowCoords.entries()) {
    const cleanId = item.node.node_id.replace(/^#/, "");
    const dedupKey = `${cleanId}::${item.node.branch_id}`;
    if (seenObstacleKeys.has(dedupKey) || item.temporalPresence < 0.15) continue;
    seenObstacleKeys.add(dedupKey);
    const restOffsetX = (CARD_W - item.restCardW) * 0.5;
    const restOffsetY = (CARD_H - item.restCardH) * 0.5;
    const box: CardObstacleBox2D = {
      id: cleanId,
      x: item.wx + restOffsetX,
      y: item.wy + restOffsetY,
      w: item.restCardW,
      h: item.restCardH,
    };
    sceneCardObstacles2D.push(box);
    if (!cardObstacleByCleanId.has(cleanId) || item.node.branch_id === "main") {
      cardObstacleByCleanId.set(cleanId, box);
    }
  }

  // Precompute canonical Left-Input / Right-Output edge port pairs and per-port tangent fan-out offsets
  const resolvedPortPairByEdge = new Map<string, AdaptiveEdgePortPair2D>();
  const outgoingEdgesByNodePort = new Map<string, Array<{ edgeId: string; sortCoord: number }>>();
  const incomingEdgesByNodePort = new Map<string, Array<{ edgeId: string; sortCoord: number }>>();

  for (const e of filteredScene2d.renderableEdges) {
    const sClean = e.source_id.replace(/^#/, "");
    const tClean = e.target_id.replace(/^#/, "");
    if (
      e.branch_id !== "main" &&
      !shouldShowNodeInBranchView(e.branch_id, SNAP.active_branch_id, showAllWhatIfBranches) &&
      !nodeWorkflowCoords.has(`${sClean}::${e.branch_id}`) &&
      !nodeWorkflowCoords.has(`${tClean}::${e.branch_id}`)
    ) {
      continue;
    }
    const s = nodeWorkflowCoords.get(`${sClean}::${e.branch_id}`) ?? nodeWorkflowCoords.get(sClean);
    const tNode =
      nodeWorkflowCoords.get(`${tClean}::${e.branch_id}`) ?? nodeWorkflowCoords.get(tClean);
    if (!s || !tNode) continue;
    const edgeId = `${sClean}->${tClean}::${e.branch_id}`;
    const sBox = cardObstacleByCleanId.get(sClean) ?? {
      id: sClean,
      x: s.wx + (CARD_W - s.restCardW) * 0.5,
      y: s.wy + (CARD_H - s.restCardH) * 0.5,
      w: s.restCardW,
      h: s.restCardH,
    };
    const tBox = cardObstacleByCleanId.get(tClean) ?? {
      id: tClean,
      x: tNode.wx + (CARD_W - tNode.restCardW) * 0.5,
      y: tNode.wy + (CARD_H - tNode.restCardH) * 0.5,
      w: tNode.restCardW,
      h: tNode.restCardH,
    };
    const portPair = resolveAdaptive2DEdgePorts(sBox, tBox, activeLayoutAlgo);
    resolvedPortPairByEdge.set(edgeId, portPair);

    const outKey = `${sClean}::${portPair.sourceSide}`;
    const outList = outgoingEdgesByNodePort.get(outKey) ?? [];
    outList.push({ edgeId, sortCoord: portPair.ty });
    outgoingEdgesByNodePort.set(outKey, outList);

    const inKey = `${tClean}::${portPair.targetSide}`;
    const inList = incomingEdgesByNodePort.get(inKey) ?? [];
    inList.push({ edgeId, sortCoord: portPair.sy });
    incomingEdgesByNodePort.set(inKey, inList);
  }

  const outFanOffsetMap = new Map<string, number>();
  for (const [, list] of outgoingEdgesByNodePort.entries()) {
    if (list.length <= 1) continue;
    list.sort((a, b) => a.sortCoord - b.sortCoord);
    list.forEach((item, idx) => {
      const rankOffset = idx - (list.length - 1) * 0.5;
      outFanOffsetMap.set(item.edgeId, Math.max(-22, Math.min(22, rankOffset * 12)));
    });
  }
  const inFanOffsetMap = new Map<string, number>();
  for (const [, list] of incomingEdgesByNodePort.entries()) {
    if (list.length <= 1) continue;
    list.sort((a, b) => a.sortCoord - b.sortCoord);
    list.forEach((item, idx) => {
      const rankOffset = idx - (list.length - 1) * 0.5;
      inFanOffsetMap.set(item.edgeId, Math.max(-22, Math.min(22, rankOffset * 12)));
    });
  }

  const effectiveSelectedCount2d =
    selectedNodeIds.size > 0 ? selectedNodeIds.size : selectedCleanId ? 1 : 0;
  const preparedEdges2d: Array<{
    orderIdx: number;
    drawRank: number;
    e: EdgeCurveLayout;
    s: NonNullable<ReturnType<typeof nodeWorkflowCoords.get>>;
    tNode: NonNullable<ReturnType<typeof nodeWorkflowCoords.get>>;
    sClean: string;
    tClean: string;
    touchesOtherDoc: boolean;
    isNeg: boolean;
    isWhatIf: boolean;
    wiEdgeToken: ReturnType<typeof getWhatIfBranchVisualToken> | null;
    isCrossDoc: boolean;
    edgeSalience: ReturnType<typeof computeEdgeWeightSalience>;
    edgeKey: string;
    edgeProfile: CanvasEdgeHighlightProfileResult;
  }> = [];

  filteredScene2d.renderableEdges.forEach((e, orderIdx) => {
    const sClean = e.source_id.replace(/^#/, "");
    const tClean = e.target_id.replace(/^#/, "");
    if (
      e.branch_id !== "main" &&
      !shouldShowNodeInBranchView(e.branch_id, SNAP!.active_branch_id, showAllWhatIfBranches) &&
      !nodeWorkflowCoords.has(`${sClean}::${e.branch_id}`) &&
      !nodeWorkflowCoords.has(`${tClean}::${e.branch_id}`)
    ) {
      return;
    }
    const s = nodeWorkflowCoords.get(`${sClean}::${e.branch_id}`) ?? nodeWorkflowCoords.get(sClean);
    const tNode =
      nodeWorkflowCoords.get(`${tClean}::${e.branch_id}`) ?? nodeWorkflowCoords.get(tClean);
    if (!s || !tNode) return;

    const touchesOtherDoc = s.isOtherDoc || tNode.isOtherDoc;
    const bothOtherDoc = s.isOtherDoc && tNode.isOtherDoc;
    const isNeg = e.polarity === "negative" || e.polarity === "-";
    const isWhatIf = e.branch_id !== "main";
    const wiEdgeToken = isWhatIf ? getWhatIfBranchVisualToken(e.branch_id) : null;
    const isCrossDoc = s.node.case_id !== tNode.node.case_id;
    const isSourceSelected = isNodeSelected(sClean);
    const isTargetSelected = isNodeSelected(tClean);
    const isSourceHovered = !touchesOtherDoc && hoveredNodeId !== null && sClean === hoveredNodeId;
    const isTargetHovered = !touchesOtherDoc && hoveredNodeId !== null && tClean === hoveredNodeId;

    const edgeBranchAlpha = Math.min(
      s.branchFocus.alphaMultiplier,
      tNode.branchFocus.alphaMultiplier,
    );
    const edgeSalience = computeEdgeWeightSalience(s.nodeWeight, tNode.nodeWeight);
    const edgeKey = `2d::${sClean}->${tClean}::${e.branch_id}`;
    const edgeProfile = evaluateCanvasEdgeHighlightProfile({
      mode: "2d",
      isDimmedOtherDoc: touchesOtherDoc,
      bothOtherDoc,
      hasSelection,
      selectedCount: effectiveSelectedCount2d,
      isSourceSelected,
      isTargetSelected,
      isSourceHovered,
      isTargetHovered,
      hasActiveSpotlight: Boolean(spotlightSet),
      sourceInSpotlight: s.inSpotlight,
      targetInSpotlight: tNode.inSpotlight,
      sourceSpotMix: s.spotMix,
      targetSpotMix: tNode.spotMix,
      sourceEmphMix: s.emphMix,
      targetEmphMix: tNode.emphMix,
      sourceTemporalPresence: s.temporalPresence,
      targetTemporalPresence: tNode.temporalPresence,
      sourceTemporalPulse: s.temporalPulse,
      targetTemporalPulse: tNode.temporalPulse,
      edgeBranchAlpha,
      backboneWeight: edgeSalience.backboneWeight,
      idleHighlightBoost: edgeSalience.idleHighlightBoost,
      isWhatIf,
      edgeIntensity: activeEdgeIntensity,
      sourceNodeWeight: s.nodeWeight,
      targetNodeWeight: tNode.nodeWeight,
      prevHighlight: edgeHighlightMixMap.get(edgeKey),
      prevParticle: edgeParticleMixMap.get(edgeKey),
    });
    edgeHighlightMixMap.set(edgeKey, edgeProfile.smoothHighlight);
    edgeParticleMixMap.set(edgeKey, edgeProfile.smoothParticle);

    preparedEdges2d.push({
      orderIdx,
      drawRank: edgeProfile.drawRank,
      e,
      s,
      tNode,
      sClean,
      tClean,
      touchesOtherDoc,
      isNeg,
      isWhatIf,
      wiEdgeToken,
      isCrossDoc,
      edgeSalience,
      edgeKey,
      edgeProfile,
    });
  });

  // Sort edges so highlighted incident edges draw cleanly above dimmed background crossings
  preparedEdges2d.sort((a, b) => a.drawRank - b.drawRank || a.orderIdx - b.orderIdx);

  for (const item of preparedEdges2d) {
    const {
      e,
      s,
      tNode,
      sClean,
      tClean,
      touchesOtherDoc,
      isNeg,
      isWhatIf,
      wiEdgeToken,
      isCrossDoc,
      edgeSalience,
      edgeKey,
      edgeProfile,
    } = item;
    const { smoothHighlight, smoothParticle, edgeTemporalPresence, fadeProfile } = edgeProfile;

    const edgeColors = resolveEdgeEndpointColors({
      theme,
      prevTheme: themeTransitionFrom,
      themeMix: themeTransitionMix,
      isDimmed: touchesOtherDoc,
      isNeg,
      isWhatIf,
      branchId: e.branch_id,
      sourceAccentHex: s.smoothAccent,
      targetAccentHex: tNode.smoothAccent,
    });
    const wireColor = edgeColors.midHex;

    const fanEdgeId = `${sClean}->${tClean}::${e.branch_id}`;
    const portPair = resolvedPortPairByEdge.get(fanEdgeId);
    const sx = portPair ? portPair.sx : s.outPortX;
    const sy = portPair ? portPair.sy : s.outPortY;
    const tx = portPair ? portPair.tx : tNode.inPortX;
    const ty = portPair ? portPair.ty : tNode.inPortY;

    const ctrlCacheKey = `${SNAP.active_project_id ?? "default"}::${edgeKey}`;
    const prevOffsets = edgeSplineControlCache2D.get(ctrlCacheKey);
    const targetCtrl = computeObstacleAware2DSpline({
      sourceId: sClean,
      targetId: tClean,
      sx,
      sy,
      tx,
      ty,
      algo: activeLayoutAlgo,
      sourceSide: portPair?.sourceSide ?? "right",
      targetSide: portPair?.targetSide ?? "left",
      obstacles: sceneCardObstacles2D,
      outFanOffsetY: outFanOffsetMap.get(fanEdgeId) ?? 0,
      inFanOffsetY: inFanOffsetMap.get(fanEdgeId) ?? 0,
      prevOffsets,
    });
    const smoothedCtrl = stepEdgeSplineOffsets2D(
      prevOffsets,
      { sx, sy, tx, ty },
      targetCtrl,
      lastFrameDt,
    );
    const { c1x, c1y, c2x, c2y } = smoothedCtrl;
    edgeSplineControlCache2D.set(ctrlCacheKey, {
      dC1x: smoothedCtrl.dC1x,
      dC1y: smoothedCtrl.dC1y,
      dC2x: smoothedCtrl.dC2x,
      dC2y: smoothedCtrl.dC2y,
    });

    ctx.save();
    ctx.globalAlpha = 1.0;

    // Pass 1: Soft Optical Bloom Halo when edge is highlighted (selected, spotlighted, or hovered)
    if (smoothHighlight > 0.18 && edgeTemporalPresence > 0.08) {
      ctx.strokeStyle = createEdgeGradientOrColor(
        ctx,
        sx,
        sy,
        tx,
        ty,
        edgeColors,
        fadeProfile,
        0.14 + smoothHighlight * 0.14,
      );
      ctx.lineWidth =
        2.8 +
        edgeSalience.widthBoost2d * 1.5 +
        smoothHighlight * 2.5 +
        (isCrossDoc ? 0.5 : 0);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(c1x, c1y, c2x, c2y, tx, ty);
      ctx.stroke();
    }

    // Pass 2: Crisp Luminous Core Wire
    ctx.strokeStyle = createEdgeGradientOrColor(
      ctx,
      sx,
      sy,
      tx,
      ty,
      edgeColors,
      fadeProfile,
      1.0,
    );
    ctx.lineWidth =
      1.15 +
      edgeSalience.widthBoost2d +
      smoothHighlight * 1.15 +
      (isCrossDoc ? 0.25 : 0) +
      (isWhatIf ? 0.2 : 0);
    if (isNeg) {
      ctx.setLineDash([5, 4]);
    } else if (wiEdgeToken) {
      ctx.setLineDash(wiEdgeToken.edgeDashPattern);
      ctx.lineDashOffset = -(animTick * 18);
    }
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.bezierCurveTo(c1x, c1y, c2x, c2y, tx, ty);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;

    // Directional Chevron on highlighted 2D splines (respecting endpoint fade profile)
    if (smoothHighlight > 0.25 && edgeTemporalPresence > 0.1) {
      const pNear = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, 0.82);
      const pPrev = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, 0.78);
      const tangAngle = Math.atan2(pNear.y - pPrev.y, pNear.x - pPrev.x);
      const chevLen = 4.0 + smoothHighlight * 1.6;
      ctx.save();
      ctx.globalAlpha = sampleEdgeFadeAlphaAtT(fadeProfile, 0.82);
      ctx.strokeStyle = edgeColors.endHex;
      ctx.lineWidth = 1.15 + smoothHighlight * 0.45;
      ctx.beginPath();
      ctx.moveTo(
        pNear.x - Math.cos(tangAngle - 0.48) * chevLen,
        pNear.y - Math.sin(tangAngle - 0.48) * chevLen,
      );
      ctx.lineTo(pNear.x, pNear.y);
      ctx.lineTo(
        pNear.x - Math.cos(tangAngle + 0.48) * chevLen,
        pNear.y - Math.sin(tangAngle + 0.48) * chevLen,
      );
      ctx.stroke();
      ctx.restore();
    }

    // Fork Origin Ring (`◎`) when a counterfactual edge diverges from a mainline pivot card
    if (wiEdgeToken && s.node.branch_id === "main" && edgeTemporalPresence > 0.15) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.95, fadeProfile.startAlpha * 1.25);
      ctx.strokeStyle = edgeColors.startHex;
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      ctx.arc(sx, sy, 6.2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (smoothParticle > 0.03 && edgeTemporalPresence > 0.05) {
      const tPulse = (animTick * (0.20 + smoothHighlight * 0.12)) % 1.0;
      const pWeight = sampleEdgeParticleWeightAtT(fadeProfile, tPulse);
      const particleAlpha =
        Math.min(0.96, smoothParticle * 0.96) * edgeTemporalPresence * pWeight;
      if (particleAlpha > 0.02) {
        const p = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, tPulse);
        const pulseTint = wiEdgeToken
          ? wiEdgeToken.textHex
          : lerpHexColor(
              lerpHexColor(edgeColors.startHex, edgeColors.endHex, tPulse),
              "#F8FAFC",
              0.45,
            );
        ctx.save();
        ctx.globalAlpha = particleAlpha;
        ctx.fillStyle = pulseTint;
        ctx.beginPath();
        ctx.arc(
          p.x,
          p.y,
          (2.0 + smoothHighlight * 1.15) * (0.65 + 0.35 * pWeight),
          0,
          Math.PI * 2,
        );
        ctx.fill();
        ctx.restore();
      }
    }

    if (smoothHighlight > 0.52 && edgeTemporalPresence > 0.15) {
      const mid = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, 0.5);
      const relLabel = isNeg
        ? `! ${e.relation}`
        : wiEdgeToken
          ? `⑂ ${e.relation}`
          : e.relation;
      const midWeight =
        fadeProfile.fadesTowardSource || fadeProfile.fadesTowardTarget ? 0.72 : 1.0;
      ctx.save();
      ctx.globalAlpha =
        Math.min(1.0, (smoothHighlight - 0.52) * 2.1) * edgeTemporalPresence * midWeight;
      ctx.font = `600 9.5px "JetBrains Mono", "SF Mono", monospace`;
      const tw = ctx.measureText(relLabel).width + 10;
      ctx.fillStyle = "#0D0D12";
      ctx.strokeStyle = wireColor;
      ctx.lineWidth = 1;
      drawRoundedRect(ctx, mid.x - tw * 0.5, mid.y - 7.5, tw, 15, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isNeg ? "#FDA4AF" : wiEdgeToken ? wiEdgeToken.textHex : "#E4E4E7";
      ctx.fillText(relLabel, mid.x - tw * 0.5 + 5, mid.y + 3);
      ctx.restore();
    }
    ctx.restore();
  }

  // 3. Render 2D Workflow Node Cards with Smooth Full-Info Expansion & Top-Layer Focus Ordering
  const nextHitBoxes: WorldNodeHitBox[] = [];
  const nextSourceChipHitBoxes: WorldSourceChipHitBox[] = [];
  const whatIfByPivotMap = resolveWhatIfBranchesByPivot(
    SNAP.overview.branches ?? [],
    SNAP.overview.what_if_details,
    SNAP.scene.nodes,
  ).byPivotNodeId;
  const orderedWorkflowEntries = Array.from(nodeWorkflowCoords.entries())
    .filter(
      ([key, item]) =>
        !(
          item.node.branch_id === "main" &&
          key === item.node.node_id.replace(/^#/, "") &&
          nodeWorkflowCoords.has(`${key}::main`)
        ),
    )
    .sort((a, b) => {
      const aClean = a[1].node.node_id.replace(/^#/, "");
      const bClean = b[1].node.node_id.replace(/^#/, "");
      const rankA = computeNodeCanvasLayerRank({
        isSelectable: a[1].isSelectable,
        isOtherDoc: a[1].isOtherDoc,
        isSelected: !a[1].isOtherDoc && isNodeSelected(aClean),
        isFocused: !a[1].isOtherDoc && aClean === selectedCleanId,
        isHovered: !a[1].isOtherDoc && aClean === hoveredNodeId,
        isHighlightedEntity: Boolean(
          !a[1].isOtherDoc &&
            SNAP?.highlighted_entity &&
            a[1].node.content.includes(SNAP.highlighted_entity),
        ),
        inSpotlight: a[1].inSpotlight,
        expandMix: a[1].expandMix,
        spotMix: a[1].spotMix,
      });
      const rankB = computeNodeCanvasLayerRank({
        isSelectable: b[1].isSelectable,
        isOtherDoc: b[1].isOtherDoc,
        isSelected: !b[1].isOtherDoc && isNodeSelected(bClean),
        isFocused: !b[1].isOtherDoc && bClean === selectedCleanId,
        isHovered: !b[1].isOtherDoc && bClean === hoveredNodeId,
        isHighlightedEntity: Boolean(
          !b[1].isOtherDoc &&
            SNAP?.highlighted_entity &&
            b[1].node.content.includes(SNAP.highlighted_entity),
        ),
        inSpotlight: b[1].inSpotlight,
        expandMix: b[1].expandMix,
        spotMix: b[1].spotMix,
      });
      return rankA - rankB;
    });

  for (const [, item] of orderedWorkflowEntries) {
    const cleanId = item.node.node_id.replace(/^#/, "");
    const nodeBranchToken = getWhatIfBranchVisualToken(item.node.branch_id);
    const pivotBranches =
      item.node.branch_id === "main" ? (whatIfByPivotMap.get(cleanId) ?? []) : [];
    const isOtherDoc = item.isOtherDoc;
    const isSelected = !isOtherDoc && isNodeSelected(cleanId);
    const isHovered = !isOtherDoc && hoveredNodeId === cleanId;
    const isEmphasized = isSelected || isHovered || item.emphMix > 0.35;
    const accent = isOtherDoc ? "#52525B" : item.smoothAccent;

    const smoothExpand = item.expandMix * item.expandMix * (3 - 2 * item.expandMix);
    const localScale = computeAdaptiveDetailCardScale(zoom, smoothExpand);
    ctx.font = `450 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    const expandedW = 288;
    const fullLines = wrapCjkTextCached(ctx, item.node.content, expandedW - 24, 6);
    const linkedSources = resolveNodeLinkedSources(item.node);
    const sourcesBlockH = computeLinkedSourcesBlockHeight(linkedSources.length);
    const whatIfBlockH = 24;
    const pluginChips = pluginHost?.evaluateCardActionChips(item.node) ?? [];
    const pluginChipsH = computePluginChipsBlockHeight(pluginChips.length);
    const expandedH = Math.max(
      CARD_H + 18,
      48 + fullLines.length * 16.5 + sourcesBlockH + whatIfBlockH + pluginChipsH + 24,
    );
    const drawW = item.restCardW + (expandedW - item.restCardW) * smoothExpand;
    const drawH = item.restCardH + (expandedH - item.restCardH) * smoothExpand;

    const baseCenterX = item.wx + CARD_W * 0.5;
    const baseTopY = item.wy + (CARD_H - item.restCardH) * 0.5 * (1 - smoothExpand);
    const worldCardW = drawW * localScale;
    const worldCardH = drawH * localScale;
    const clampedBox = clampExpandedCardBoxInWorld(
      baseCenterX,
      baseTopY - (worldCardH - item.restCardH) * 0.35 * smoothExpand,
      worldCardW,
      worldCardH,
      smoothExpand,
      viewportW,
      viewportH,
    );
    const worldBoxX = clampedBox.centerX - worldCardW * 0.5;
    const worldBoxY = clampedBox.topY;

    const hitMinX = Math.min(item.wx, worldBoxX);
    const hitMinY = Math.min(item.wy, worldBoxY);
    const hitMaxX = Math.max(item.wx + CARD_W, worldBoxX + worldCardW);
    const hitMaxY = Math.max(item.wy + CARD_H, worldBoxY + worldCardH);

    if (item.temporalPresence > 0.45) {
      nextHitBoxes.push({
        node_id: cleanId,
        branch_id: item.node.branch_id,
        case_id: item.node.case_id,
        line_number: item.node.line_number,
        nodeWx: item.nodeWx,
        nodeWy: item.nodeWy,
        wx: hitMinX,
        wy: hitMinY,
        ww: hitMaxX - hitMinX,
        wh: hitMaxY - hitMinY,
        isActiveDoc: item.isActiveDoc,
        isSelectable: item.isSelectable,
      });
    }

    ctx.save();
    // Smooth spotlight, counterfactual branch focus & temporal presence alpha transition
    // Selected/focused nodes always render at 100% full opacity on the top z-layer
    ctx.globalAlpha =
      (isOtherDoc
        ? 0.28
        : isSelected
          ? 1.0
          : Math.max(
              (hasSelection && SNAP?.highlighted_entity ? 0.12 : 0.18) + item.spotMix * 0.82,
              smoothExpand,
            )) *
      item.temporalPresence *
      item.branchFocus.alphaMultiplier;

    // Left Input Port Handle (○) & Right Output Port Handle (●) anchored to workflow spline ports
    const portR = 4.2 + item.nodeWeight * 1.5;
    ctx.fillStyle = "#09090C";
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.6 + item.nodeWeight * 0.5;
    ctx.beginPath();
    ctx.arc(item.inPortX, item.inPortY, portR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(item.outPortX, item.outPortY, portR, 0, Math.PI * 2);
    ctx.fill();

    // Apply zoom-matched local scale so expanded detail card is always clear and legible at any zoom level
    ctx.save();
    ctx.translate(clampedBox.centerX, clampedBox.topY);
    ctx.scale(localScale, localScale);
    const drawX = -drawW * 0.5;
    const drawY = 0;

    // Subtle elevation drop shadow when a single node is hovered or selected
    if (!isOtherDoc && (item.hoverLift > 0.4 || smoothExpand > 0.05 || item.nodeWeight > 0.55)) {
      ctx.save();
      ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(0.76, item.hoverLift * 0.08 + smoothExpand * 0.34 + item.nodeWeight * 0.16).toFixed(3)})`;
      drawRoundedRect(ctx, drawX + 2, drawY + 5, drawW, drawH, 7.5);
      ctx.fill();
      ctx.restore();
    }

    // Workflow Card Body (Mainline solid dark vs Counterfactual tinted surface + dashed sandbox border)
    ctx.fillStyle = isOtherDoc
      ? "#0E0E13"
      : nodeBranchToken.isWhatIf
        ? nodeBranchToken.cardSurfaceTint
        : isEmphasized
          ? "#181824"
          : "#12121A";
    drawRoundedRect(ctx, drawX, drawY, drawW, drawH, 7.5);
    ctx.fill();

    if (nodeBranchToken.isWhatIf && !isOtherDoc) {
      // Subtle solid base rim + high-contrast dashed sandbox perimeter
      ctx.strokeStyle = "rgba(255, 255, 255, 0.09)";
      ctx.lineWidth = 0.9;
      ctx.stroke();
      ctx.save();
      ctx.setLineDash(nodeBranchToken.dashPattern2d);
      ctx.strokeStyle = hexToRgba(nodeBranchToken.accentHex, 0.68 + item.emphMix * 0.32);
      ctx.lineWidth = 1.35 + item.emphMix * 0.85;
      drawRoundedRect(ctx, drawX, drawY, drawW, drawH, 7.5);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.strokeStyle = isOtherDoc
        ? "rgba(255, 255, 255, 0.06)"
        : item.emphMix > 0.15
          ? accent
          : item.nodeWeight > 0.55
            ? hexToRgba(accent, 0.28 + item.nodeWeight * 0.28)
            : `rgba(255, 255, 255, ${(0.11 + item.nodeWeight * 0.14).toFixed(3)})`;
      ctx.lineWidth = 1 + item.nodeWeight * 0.42 + item.emphMix * 0.9;
      ctx.stroke();
    }

    ctx.save();
    drawRoundedRect(ctx, drawX, drawY, drawW, drawH, 7.5);
    ctx.clip();

    // Top Workflow Node Category Band
    const hdrH = 22 + smoothExpand * 3;
    ctx.fillStyle = isOtherDoc
      ? "#13131A"
      : nodeBranchToken.isWhatIf
        ? nodeBranchToken.cardHeaderTint
        : "#191924";
    drawRoundedRect(ctx, drawX + 1, drawY + 1, drawW - 2, hdrH, 6.5);
    ctx.fill();

    // Category Color Dot + #ID + Type + Layer + Date
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(drawX + 11.5, drawY + hdrH * 0.5 + 0.5, 3.3 + item.nodeWeight * 1.1, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = isOtherDoc ? "#71717A" : "#FAF9F5";
    ctx.font = `600 10.8px "JetBrains Mono", "SF Mono", monospace`;
    ctx.fillText(`#${cleanId}`, drawX + 20, drawY + 16);

    const idTextW = ctx.measureText(`#${cleanId}`).width;
    ctx.fillStyle = isOtherDoc
      ? "#52525B"
      : nodeBranchToken.isWhatIf
        ? nodeBranchToken.textHex
        : "#CBD5E1";
    ctx.font = `500 9.8px "JetBrains Mono", "SF Mono", "PingFang SC", monospace`;
    const activeProjMode2d =
      SNAP?.projects.find((p) => p.project_id === SNAP?.active_project_id)?.mode ?? "decision_os";
    const resolvedType2d =
      currentLang === "zh"
        ? resolveChineseNodeTypeLabel(item.node.node_type, activeProjMode2d)
        : item.node.node_type.toUpperCase();
    const typeAndLayer =
      smoothExpand > 0.35
        ? `${resolvedType2d} · L${item.node.layer}`
        : resolvedType2d;
    ctx.fillText(typeAndLayer, drawX + 26 + idTextW, drawY + 16);

    const dateLabel =
      smoothExpand > 0.35
        ? item.node.event_time || item.node.recorded_at
        : item.node.event_time
          ? item.node.event_time.slice(5)
          : "";
    if (dateLabel) {
      ctx.fillStyle = "#94A3B8";
      const dw = ctx.measureText(dateLabel).width;
      ctx.fillText(dateLabel, drawX + drawW - dw - 9, drawY + 16);
    }

    // Body Text: Smoothly transition from 2-line preview to complete multi-line content
    ctx.fillStyle =
      isOtherDoc || item.effectiveStatus === "falsified" ? "#71717A" : "#F8FAFC";
    ctx.font =
      smoothExpand > 0.25
        ? `450 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`
        : `450 11.5px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    const displayLines =
      smoothExpand > 0.15
        ? fullLines
        : wrapCjkTextCached(ctx, item.node.content, CARD_W - 22, 2);
    const bodyLineH = 14.8 + smoothExpand * 1.7;
    displayLines.forEach((ln, idx) => {
      const ly = drawY + 39 + smoothExpand * 2 + idx * bodyLineH;
      if (ly < drawY + drawH - 19) {
        ctx.fillText(ln, drawX + 12, ly);
      }
    });

    // Clickable @source citation pills inside expanded detail card
    const sourcesTopY = drawY + 36 + fullLines.length * bodyLineH;
    if (smoothExpand > 0.25 && linkedSources.length > 0) {
      ctx.save();
      ctx.globalAlpha = Math.min(1.0, (smoothExpand - 0.25) / 0.75);
      drawExpandedCardLinkedSources(
        ctx,
        cleanId,
        item.node.case_id,
        linkedSources,
        drawX,
        sourcesTopY,
        drawW,
        clampedBox.centerX,
        clampedBox.topY,
        localScale,
        smoothExpand,
        item.isSelectable,
        nextSourceChipHitBoxes,
      );
      ctx.restore();
    }

    // Clickable What-If counterfactual action chip inside expanded detail card
    if (smoothExpand > 0.25) {
      const whatIfTopY = sourcesTopY + sourcesBlockH;
      ctx.save();
      ctx.globalAlpha = Math.min(1.0, (smoothExpand - 0.25) / 0.75);
      drawExpandedCardWhatIfChip(
        ctx,
        cleanId,
        item.node.branch_id,
        pivotBranches,
        drawX,
        whatIfTopY,
        drawW,
        clampedBox.centerX,
        clampedBox.topY,
        localScale,
        smoothExpand,
        item.isSelectable,
        nextWhatIfChipHitBoxes,
      );
      ctx.restore();

      const pluginChipsTopY = whatIfTopY + whatIfBlockH;
      ctx.save();
      ctx.globalAlpha = Math.min(1.0, (smoothExpand - 0.25) / 0.75);
      drawExpandedCardPluginChips(
        ctx,
        item.node,
        drawX,
        pluginChipsTopY,
        drawW,
        clampedBox.centerX,
        clampedBox.topY,
        localScale,
        smoothExpand,
        item.isSelectable,
        nextPluginChipHitBoxes,
      );
      ctx.restore();
    }

    const nodeDecorators2d = pluginHost?.evaluateNodeDecorators(item.node) ?? [];
    for (const dec of nodeDecorators2d) {
      const badgeText = dec.badgeText ?? dec.badge?.text;
      const badgeAccent = dec.colorHex ?? dec.badge?.accentHex ?? accent;
      if (badgeText) {
        ctx.save();
        ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
        const bW = ctx.measureText(badgeText).width + 12;
        const bX = drawX + drawW - bW - 44;
        const bY = drawY + 3.5;
        ctx.fillStyle = hexToRgba(badgeAccent, 0.24);
        ctx.strokeStyle = badgeAccent;
        ctx.lineWidth = 0.85;
        drawRoundedRect(ctx, bX, bY, bW, 15, 3.5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = dec.colorHex ?? dec.badge?.accentHex ?? "#FAF9F5";
        ctx.fillText(badgeText, bX + 6, bY + 11);
        ctx.restore();
      }
      if (dec.ringPulse || dec.ring) {
        ctx.save();
        ctx.strokeStyle = dec.ring?.colorHex ?? dec.colorHex ?? accent;
        ctx.lineWidth = dec.ring?.width ?? 1.5;
        if (dec.ring?.dashed ?? dec.ringPulse) ctx.setLineDash([4, 3]);
        drawRoundedRect(ctx, drawX - 3, drawY - 3, drawW + 6, drawH + 6, 9.5);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Footer Status, Case/Degree Metadata, @source Provenance Indicator & Line Number
    ctx.fillStyle = accent;
    ctx.font = `600 9.8px "JetBrains Mono", "SF Mono", monospace`;
    const statusFooter =
      smoothExpand > 0.45
        ? `${item.effectiveStatus.toUpperCase()} · ${computeNodeDegreeStats(cleanId).total}E`
        : item.effectiveStatus.toUpperCase();
    ctx.fillText(statusFooter, drawX + 12, drawY + drawH - 6.5);

    let footerRightTagX = drawX + drawW - 36;
    const srcCount = linkedSources.length;
    if (srcCount > 0) {
      const srcTag = srcCount > 1 ? `SRC×${srcCount}` : "SRC";
      footerRightTagX -= 38;
      ctx.fillStyle = isOtherDoc ? "rgba(113, 113, 122, 0.14)" : "rgba(129, 140, 248, 0.18)";
      drawRoundedRect(ctx, footerRightTagX, drawY + drawH - 17, 36, 13.5, 3);
      ctx.fill();
      ctx.fillStyle = isOtherDoc ? "#71717A" : "#A5B4FC";
      ctx.font = `600 8.8px "JetBrains Mono", "SF Mono", monospace`;
      ctx.fillText(srcTag, footerRightTagX + 5, drawY + drawH - 7);
    }

    // Permanent Branch Identity Pill on Counterfactual Nodes (`⑂ <shortLabel>`) OR Pivot Count Badge (`⑂ N`) on Mainline Pivot Nodes
    if (nodeBranchToken.isWhatIf) {
      ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
      const wiLabel = nodeBranchToken.badgeText;
      const pillW = Math.min(92, Math.max(38, ctx.measureText(wiLabel).width + 17));
      footerRightTagX -= pillW + 4;
      ctx.fillStyle = isOtherDoc ? "rgba(113, 113, 122, 0.14)" : nodeBranchToken.badgeBg;
      ctx.strokeStyle = isOtherDoc ? "rgba(113, 113, 122, 0.25)" : nodeBranchToken.badgeBorder;
      ctx.lineWidth = 0.85;
      drawRoundedRect(ctx, footerRightTagX, drawY + drawH - 17, pillW, 13.5, 3.5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isOtherDoc ? "#71717A" : nodeBranchToken.accentHex;
      ctx.beginPath();
      ctx.arc(footerRightTagX + 6, drawY + drawH - 10.2, 2.0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = isOtherDoc ? "#71717A" : nodeBranchToken.textHex;
      ctx.fillText(
        truncateTextToWidth(ctx, wiLabel, pillW - 12),
        footerRightTagX + 10.5,
        drawY + drawH - 7,
      );
      if (item.isSelectable && smoothExpand <= 0.45) {
        nextWhatIfChipHitBoxes.push({
          key: `whatif-node-badge-2d::${cleanId}::${item.node.branch_id}`,
          node_id: cleanId,
          branch_id: item.node.branch_id,
          action: "switch-branch",
          wx: clampedBox.centerX + footerRightTagX * localScale,
          wy: clampedBox.topY + (drawY + drawH - 17) * localScale,
          ww: pillW * localScale,
          wh: 13.5 * localScale,
        });
      }
    } else if (pivotBranches.length > 0) {
      const primaryPivotToken = getWhatIfBranchVisualToken(pivotBranches[0].branch_id);
      const wiTag = `⑂ ${pivotBranches.length}`;
      footerRightTagX -= 32;
      ctx.fillStyle = isOtherDoc ? "rgba(113, 113, 122, 0.14)" : primaryPivotToken.badgeBg;
      ctx.strokeStyle = isOtherDoc ? "rgba(113, 113, 122, 0.25)" : primaryPivotToken.badgeBorder;
      ctx.lineWidth = 0.85;
      drawRoundedRect(ctx, footerRightTagX, drawY + drawH - 17, 29, 13.5, 3.5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = isOtherDoc ? "#71717A" : primaryPivotToken.textHex;
      ctx.font = `600 8.8px "JetBrains Mono", "SF Mono", monospace`;
      ctx.fillText(wiTag, footerRightTagX + 5, drawY + drawH - 7);
      if (item.isSelectable && smoothExpand <= 0.45) {
        nextWhatIfChipHitBoxes.push({
          key: `whatif-badge-2d::${cleanId}`,
          node_id: cleanId,
          branch_id: pivotBranches[0].branch_id,
          action: "switch-branch",
          wx: clampedBox.centerX + footerRightTagX * localScale,
          wy: clampedBox.topY + (drawY + drawH - 17) * localScale,
          ww: 29 * localScale,
          wh: 13.5 * localScale,
        });
      }
    }

    ctx.fillStyle = "#94A3B8";
    ctx.font = `600 9.8px "JetBrains Mono", "SF Mono", monospace`;
    ctx.fillText(`L${item.node.line_number}`, drawX + drawW - 30, drawY + drawH - 6.5);
    ctx.restore();
    ctx.restore();
    ctx.restore();
  }
  renderedNodeHitBoxes = nextHitBoxes;
  renderedSourceChipHitBoxes = nextSourceChipHitBoxes;
  renderedWhatIfChipHitBoxes = nextWhatIfChipHitBoxes;
  renderedPluginChipHitBoxes = nextPluginChipHitBoxes;
  renderedSwimlaneHeaderHitBoxes = nextSwimlaneHeaderHitBoxes;

  pluginHost?.drawCanvasOverlays("over-nodes", {
    ctx,
    mode: "2d",
    zoom,
    panX,
    panY,
    animTick,
    snapshot: SNAP,
    nodePositions: nodePos2d,
    projectPoint: (wx, wy) => ({ x: wx, y: wy }),
  });
}

// ============================================================================
// MODE B: 3D ISOMETRIC LOW-POLY SIMULATION SANDBOX DIORAMA
// (一体倾斜底层范围层 + 聚焦高亮/默认淡化 + 自由拖拽自动保存 + 仅选中按链路高亮)
// ============================================================================

function render3DIsometricSandboxScene(
  ctx: CanvasRenderingContext2D,
  theme: string,
  animTick: number,
  viewportW = 1280,
  viewportH = 800,
  activelyDraggedNodeId: string | null = null,
  activelyDraggedTerritoryId: string | null = null,
) {
  if (!SNAP) return;
  const scrubDate = SNAP.scrubber_timestamp;
  const spatialLayout3d = computeProjectSpatialLayout({ mode: "3d" });
  const territories = spatialLayout3d.territories;
  const rig = activeSandboxCameraRig;

  const getTerritoryScope = (tinfo: TerritoryLayoutInfo) =>
    evaluateCanvasDocScopeItem(
      canvasScope,
      tinfo.case_id,
      tinfo.rel_path,
      SNAP!.active_file_path,
      SNAP!.vault_files,
      sourceReturnBreadcrumb?.caseId,
    );

  if (canvasScope === "file") {
    for (const selId of Array.from(selectedNodeIds)) {
      const sNode = SNAP.scene.nodes.find((nd) => nd.node_id.replace(/^#/, "") === selId);
      if (
        sNode &&
        !evaluateCanvasDocScopeItem(
          canvasScope,
          sNode.case_id,
          undefined,
          SNAP.active_file_path,
          SNAP.vault_files,
          sourceReturnBreadcrumb?.caseId,
        ).isSelectable
      ) {
        selectedNodeIds.delete(selId);
        pinnedDetailNodeIds.delete(selId);
      }
    }
    if (focusedNodeId) {
      const cleanFocus = focusedNodeId.replace(/^#/, "");
      const fNode = SNAP.scene.nodes.find((nd) => nd.node_id.replace(/^#/, "") === cleanFocus);
      if (
        fNode &&
        !evaluateCanvasDocScopeItem(
          canvasScope,
          fNode.case_id,
          undefined,
          SNAP.active_file_path,
          SNAP.vault_files,
          sourceReturnBreadcrumb?.caseId,
        ).isSelectable
      ) {
        const remaining = Array.from(selectedNodeIds);
        focusedNodeId = remaining.length > 0 ? remaining[remaining.length - 1] : null;
        focusedChainMode = pinnedDetailNodeIds.size > 0;
      }
    }
    if (hoveredNodeId) {
      const cleanHover = hoveredNodeId.replace(/^#/, "");
      const hNode = SNAP.scene.nodes.find((nd) => nd.node_id.replace(/^#/, "") === cleanHover);
      if (
        hNode &&
        !evaluateCanvasDocScopeItem(
          canvasScope,
          hNode.case_id,
          undefined,
          SNAP.active_file_path,
          SNAP.vault_files,
          sourceReturnBreadcrumb?.caseId,
        ).isSelectable
      ) {
        hoveredNodeId = null;
      }
    }
    if (hoveredTerritoryId) {
      const hTerr = territories.get(hoveredTerritoryId);
      if (hTerr && !getTerritoryScope(hTerr).isSelectable) {
        hoveredTerritoryId = null;
      }
    }
  }

  // Normal Click (`!shiftKey`) selects ONLY the clicked node (`selectedNodeIds = {id}`, unpinned detail card).
  // `Shift + Click` (`shiftKey`) performs Multi-Selection (`多选`): adds/toggles nodes in `selectedNodeIds`
  // and pins their expanded detail cards open (`pinnedDetailNodeIds`), NEVER lighting up unselected nodes!
  const selectedCleanId = focusedNodeId ? focusedNodeId.replace(/^#/, "") : null;
  const hasSelection = selectedNodeIds.size > 0 || selectedCleanId !== null;
  const isNodeSelected = (cleanId: string) =>
    selectedNodeIds.has(cleanId) || cleanId === selectedCleanId;
  const spotlightSet = computeActiveSpotlightSet(selectedCleanId);
  const padCfg = getTerritoryPaddingConfig("3d");

  const isoProject = (wx: number, wy: number, wz: number) => rig.projectPoint(wx, wy, wz);
  const filteredScene3d = filterAndOverlayCounterfactualScene(
    SNAP.scene.nodes,
    SNAP.scene.edges,
    SNAP.active_branch_id,
    showAllWhatIfBranches,
  );
  const nodeWeightsMap = computeSceneNodeWeights(
    filteredScene3d.renderableNodes,
    filteredScene3d.renderableEdges,
  );

  const sandboxNodes = new Map<
    string,
    {
      wx: number;
      wy: number;
      wz: number;
      nodeWeight: number;
      scale3d: number;
      depth: number;
      tileX: number;
      tileY: number;
      topX: number;
      topY: number;
      roofX: number;
      roofY: number;
      node: NodeSpatialLayout;
      effectiveStatus: string;
      smoothAccent: string;
      temporalPresence: number;
      temporalPulse: number;
      branchFocus: NodeBranchFocusProfile;
      inSpotlight: boolean;
      spotMix: number;
      emphMix: number;
      expandMix: number;
      visualOpacity: number;
      isDimmedOtherDoc: boolean;
      isActiveDoc: boolean;
      isSelectable: boolean;
    }
  >();

  const territoryTotals = new Map<string, number>();
  const territoryCounter = new Map<string, number>();
  const territoryBounds = new Map<
    string,
    {
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      info: TerritoryLayoutInfo;
      nodeCount: number;
      maxNodePresence: number;
      hasFocusedOrHoveredNode: boolean;
    }
  >();

  for (const [tid, tinfo] of territories.entries()) {
    territoryBounds.set(tid, {
      minX: Number.POSITIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
      info: tinfo,
      nodeCount: 0,
      maxNodePresence: 0,
      hasFocusedOrHoveredNode: false,
    });
  }

  const mappedNodes: Array<{
    n: NodeSpatialLayout;
    territoryKey: string;
    isReachedAtScrubber: boolean;
  }> = [];
  for (const n of filteredScene3d.renderableNodes) {
    let territoryKey = n.case_id;
    if (!territories.has(territoryKey)) {
      const matched = Array.from(territories.values()).find(
        (tItem) =>
          tItem.case_id === n.case_id ||
          (tItem.kind === "principle" && (n.layer === 5 || n.node_type === "principle")),
      );
      if (matched) {
        territoryKey = matched.case_id;
      }
    }
    if (!territories.has(territoryKey)) continue;
    const isBranchVisible = shouldShowNodeInBranchView(
      n.branch_id,
      SNAP.active_branch_id,
      showAllWhatIfBranches,
    );
    const isReachedAtScrubber =
      isBranchVisible &&
      !(
        scrubDate &&
        n.event_time &&
        n.event_time > scrubDate &&
        n.recorded_at > scrubDate
      );
    mappedNodes.push({ n, territoryKey, isReachedAtScrubber });
    if (isBranchVisible) {
      territoryTotals.set(territoryKey, (territoryTotals.get(territoryKey) ?? 0) + 1);
    }
  }

  const branchFocusCtx3d = buildBranchFocusContext();
  const whatIfDetailsByBranch3d = new Map(
    getResolvedWhatIfDetails().map((d) => [d.branch_id, d]),
  );
  const territoryWhatIfLanes3d = new Map<
    string,
    Map<string, { minX: number; minY: number; maxX: number; maxY: number; count: number }>
  >();

  mappedNodes.forEach(({ n, territoryKey, isReachedAtScrubber }, globalIdx) => {
    const tinfo = territories.get(territoryKey)!;
    const isBranchVisible = shouldShowNodeInBranchView(
      n.branch_id,
      SNAP?.active_branch_id,
      showAllWhatIfBranches,
    );
    const localIdx = territoryCounter.get(territoryKey) ?? 0;
    if (isBranchVisible) {
      territoryCounter.set(territoryKey, localIdx + 1);
    }
    const totalInTerritory = territoryTotals.get(territoryKey) ?? 1;

    let effectiveStatus = n.status;
    if (
      scrubDate &&
      n.status === "falsified" &&
      n.invalidated_at &&
      n.invalidated_at > scrubDate
    ) {
      effectiveStatus = "active";
    }

    const docScopeState = getTerritoryScope(tinfo);
    const cleanId = n.node_id.replace(/^#/, "");
    const branchFocus = computeNodeBranchFocusProfile(cleanId, n.branch_id, branchFocusCtx3d);
    const targetAccentHex = lerpHexColor(
      statusAccentColor(effectiveStatus, n.branch_id, themeTransitionFrom),
      statusAccentColor(effectiveStatus, n.branch_id, theme),
      themeTransitionMix,
    );
    const temporalKey = `${cleanId}::${n.branch_id}`;
    const temporalState = stepNodeTemporalTransition(
      nodeTemporalStateMap.get(temporalKey),
      isReachedAtScrubber,
      targetAccentHex,
      lastFrameDt,
    );
    nodeTemporalStateMap.set(temporalKey, temporalState);
    if (temporalState.presence < 0.012 && !isReachedAtScrubber) {
      return;
    }
    const smoothPresence =
      temporalState.presence * temporalState.presence * (3 - 2 * temporalState.presence);
    const slicePulseLift = Math.sin(temporalState.pulse * Math.PI) * 9.5;
    const entranceLift = (1.0 - smoothPresence) * -14.0;

    const isHovered = docScopeState.isSelectable && isReachedAtScrubber && cleanId === hoveredNodeId;
    const isSelected =
      docScopeState.isSelectable && isReachedAtScrubber && isNodeSelected(cleanId);
    const isShiftPinned =
      docScopeState.isSelectable && isReachedAtScrubber && pinnedDetailNodeIds.has(cleanId);

    // Item 5: Hovering a single node lifts ONLY that node (`+14px`); selecting lifts `+7px`
    const curLift = nodeHoverLiftMap.get(`${cleanId}::${n.branch_id}`) ?? 0;
    const targetLift = isHovered ? 14 : isSelected ? 7 : 0;
    const nextLift = curLift + (targetLift - curLift) * 0.22;
    nodeHoverLiftMap.set(`${cleanId}::${n.branch_id}`, nextLift);

    // Item 4: Check custom dragged node position first; otherwise use layout algorithm position
    const customKey = getCustomNodePosKey(cleanId, n.branch_id, "3d");
    const customPos = customNodePosMap.get(customKey);
    const offset = computeTargetNodeOffsetInTerritory(
      n,
      localIdx,
      totalInTerritory,
      globalIdx,
      "3d",
      spatialLayout3d.nodeOffsets,
    );
    const targetWx = customPos ? customPos.wx : tinfo.originX + offset.dx;
    const targetWy = customPos ? customPos.wy : tinfo.originY + offset.dy;
    const isBeingDragged =
      activelyDraggedNodeId === cleanId || activelyDraggedTerritoryId === territoryKey;
    const smoothPos = getInterpolatedNodeWorldPos(
      `3d::${cleanId}::${n.branch_id}`,
      targetWx,
      targetWy,
      isBeingDragged,
    );
    const wx = smoothPos.wx;
    const wy = smoothPos.wy;
    const wz = nextLift + slicePulseLift + entranceLift;

    const weightProfile = nodeWeightsMap.get(cleanId);
    const nodeWeight = weightProfile?.weight ?? 0;
    const scale3d = weightProfile?.scale3d ?? 1.0;

    const tilePt = isoProject(wx, wy, 0);
    const topPt = isoProject(wx, wy, wz);
    const roofPt = isoProject(wx, wy, wz + 32 * scale3d);

    // Expand 3D document territory boundary with generous redundant padding around every 3D model & nameplate
    const bnd = territoryBounds.get(territoryKey);
    if (bnd) {
      if (isReachedAtScrubber) {
        bnd.nodeCount++;
      }
      bnd.maxNodePresence = Math.max(bnd.maxNodePresence, smoothPresence);
      if (isHovered || isSelected || temporalState.pulse > 0.25) {
        bnd.hasFocusedOrHoveredNode = true;
      }
      const extraSwimlaneTop3d = n.branch_id && n.branch_id !== "main" ? 28 : 0;
      bnd.minX = Math.min(bnd.minX, wx - 84 - padCfg.padX);
      bnd.minY = Math.min(bnd.minY, wy - 56 - padCfg.padTop - extraSwimlaneTop3d);
      bnd.maxX = Math.max(bnd.maxX, wx + 84 + padCfg.padX);
      bnd.maxY = Math.max(bnd.maxY, wy + 52 + padCfg.padBottom);
    }

    if (n.branch_id && n.branch_id !== "main" && isReachedAtScrubber) {
      let byBranch = territoryWhatIfLanes3d.get(territoryKey);
      if (!byBranch) {
        byBranch = new Map();
        territoryWhatIfLanes3d.set(territoryKey, byBranch);
      }
      const laneBnd = byBranch.get(n.branch_id) ?? {
        minX: Number.POSITIVE_INFINITY,
        minY: Number.POSITIVE_INFINITY,
        maxX: Number.NEGATIVE_INFINITY,
        maxY: Number.NEGATIVE_INFINITY,
        count: 0,
      };
      laneBnd.minX = Math.min(laneBnd.minX, wx - 72);
      laneBnd.minY = Math.min(laneBnd.minY, wy - 48);
      laneBnd.maxX = Math.max(laneBnd.maxX, wx + 72);
      laneBnd.maxY = Math.max(laneBnd.maxY, wy + 48);
      laneBnd.count++;
      byBranch.set(n.branch_id, laneBnd);
    }

    const inSpotlight = docScopeState.isSelectable && (!spotlightSet || spotlightSet.has(cleanId));
    const isHighlightedEntity =
      docScopeState.isSelectable &&
      Boolean(SNAP?.highlighted_entity && n.content.includes(SNAP.highlighted_entity));

    const prevSpotMix = nodeSpotlightMixMap.get(`3d::${cleanId}::${n.branch_id}`) ?? 1.0;
    const targetSpotMix = !docScopeState.isSelectable ? 0.0 : inSpotlight ? 1.0 : 0.0;
    const nextSpotMix = prevSpotMix + (targetSpotMix - prevSpotMix) * 0.20;
    nodeSpotlightMixMap.set(`3d::${cleanId}::${n.branch_id}`, nextSpotMix);

    const prevEmphMix = nodeEmphasisMixMap.get(`3d::${cleanId}::${n.branch_id}`) ?? 0.0;
    const baseTargetEmph = isSelected
      ? 1.0
      : isHovered
        ? 0.88
        : Boolean(spotlightSet) && inSpotlight
          ? 0.86
          : isHighlightedEntity
            ? 0.82
            : branchFocus.emphasisBoost;
    const targetEmphMix = Math.max(
      baseTargetEmph,
      docScopeState.isSelectable ? temporalState.pulse * 0.76 : 0.0,
    );
    const nextEmphMix = prevEmphMix + (targetEmphMix - prevEmphMix) * 0.22;
    nodeEmphasisMixMap.set(`3d::${cleanId}::${n.branch_id}`, nextEmphMix);

    const prevExpandMix = nodeInfoExpandMap.get(`3d::${cleanId}::${n.branch_id}`) ?? 0.0;
    const targetExpandMix =
      shouldExpandNodeDetailCard({
        isSelectable: docScopeState.isSelectable,
        isHovered,
        isSelected,
        isShiftPinned,
        isHighlightedEntity,
      }) ||
      (Boolean(SNAP?.highlighted_entity) && isSelected)
        ? 1.0
        : 0.0;
    const nextExpandMix = prevExpandMix + (targetExpandMix - prevExpandMix) * 0.20;
    nodeInfoExpandMap.set(`3d::${cleanId}::${n.branch_id}`, nextExpandMix);

    const isDimmedOtherDoc = docScopeState.isDimmedOtherDoc;
    const visualOpacity = compute3DNodeVisualOpacity({
      isOtherDoc: isDimmedOtherDoc,
      isSelected,
      hasSelection,
      hasHighlightedEntity: Boolean(SNAP?.highlighted_entity),
      spotMix: nextSpotMix,
      expandMix: nextExpandMix,
      temporalPresence: smoothPresence,
      branchAlphaMultiplier: branchFocus.alphaMultiplier,
    });

    const entry = {
      wx,
      wy,
      wz,
      nodeWeight,
      scale3d,
      depth: topPt.depth,
      tileX: tilePt.x,
      tileY: tilePt.y,
      topX: topPt.x,
      topY: topPt.y,
      roofX: roofPt.x,
      roofY: roofPt.y,
      node: n,
      effectiveStatus,
      smoothAccent: temporalState.accentHex,
      temporalPresence: smoothPresence,
      temporalPulse: temporalState.pulse,
      branchFocus,
      inSpotlight,
      spotMix: nextSpotMix,
      emphMix: nextEmphMix,
      expandMix: nextExpandMix,
      visualOpacity,
      isDimmedOtherDoc,
      isActiveDoc: docScopeState.isActiveDoc,
      isSelectable: docScopeState.isSelectable && smoothPresence > 0.45,
    };

    sandboxNodes.set(`${cleanId}::${n.branch_id}`, entry);
    if (n.branch_id === "main") {
      sandboxNodes.set(cleanId, entry);
    }
  });

  // World-space center of the current visible viewport
  const viewCenterWorldX = (getVisibleCanvasCenterX(viewportW) - panX) / zoom;
  const viewCenterWorldY = (viewportH * 0.48 - panY) / zoom;

  // ── Layer 1: Draw True 3D Rounded-Slab Territory Islands (Sorted Back-to-Front by 3D View Depth) ──
  const nextTerritoryBoxes: WorldTerritoryHitBox[] = [];
  const preparedTerritories: Array<{
    tid: string;
    bnd: {
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      info: TerritoryLayoutInfo;
      nodeCount: number;
      maxNodePresence: number;
      hasFocusedOrHoveredNode: boolean;
    };
    smoothBnd: { minX: number; minY: number; maxX: number; maxY: number };
    focusAlpha: number;
    centerDepth: number;
    isDimmed: boolean;
    isActiveDoc: boolean;
    isSelectable: boolean;
    boxWx: number;
    boxWy: number;
    boxWw: number;
    boxWh: number;
    clampedMaxX: number;
    clampedMaxY: number;
    captionLayout: TerritoryCaptionLayout3D;
  }> = [];

  for (const [tid, bnd] of territoryBounds.entries()) {
    if (!Number.isFinite(bnd.minX) || (bnd.nodeCount === 0 && bnd.maxNodePresence < 0.08)) {
      continue;
    }
    const smoothBnd = getInterpolatedTerritoryBounds(
      `3d::bnd::${tid}`,
      bnd.minX,
      bnd.minY,
      bnd.maxX,
      bnd.maxY,
      activelyDraggedTerritoryId === tid || Boolean(activelyDraggedNodeId),
    );
    const clampedMaxX = Math.max(smoothBnd.minX + 220, smoothBnd.maxX);
    const clampedMaxY = Math.max(smoothBnd.minY + 160, smoothBnd.maxY);

    const pNW = isoProject(smoothBnd.minX, smoothBnd.minY, 0);
    const pNE = isoProject(clampedMaxX, smoothBnd.minY, 0);
    const pSE = isoProject(clampedMaxX, clampedMaxY, 0);
    const pSW = isoProject(smoothBnd.minX, clampedMaxY, 0);

    const boxWx = Math.min(pNW.x, pNE.x, pSE.x, pSW.x);
    const boxWy = Math.min(pNW.y, pNE.y, pSE.y, pSW.y);
    const boxWw = Math.max(pNW.x, pNE.x, pSE.x, pSW.x) - boxWx;
    const boxWh = Math.max(pNW.y, pNE.y, pSE.y, pSW.y) - boxWy;

    const captionLayout = computeTerritoryCaptionLayout3D(
      ctx,
      smoothBnd.minX,
      smoothBnd.minY,
      clampedMaxX,
      rig,
      bnd.info.title,
      bnd.nodeCount,
    );

    const docScopeState = getTerritoryScope(bnd.info);
    const isActiveDoc = docScopeState.isActiveDoc;
    const isTerritorySelectable = docScopeState.isSelectable;
    const isOtherDocDimmed = docScopeState.isDimmedOtherDoc;

    const centerPt = isoProject(
      (smoothBnd.minX + clampedMaxX) * 0.5,
      (smoothBnd.minY + clampedMaxY) * 0.5,
      0,
    );
    const centerDist = Math.hypot(
      centerPt.x - viewCenterWorldX,
      centerPt.y - viewCenterWorldY,
    );
    const isViewportFocused = centerDist < 520 && zoom >= 0.8;
    const isTerritoryFocused =
      !isOtherDocDimmed &&
      (bnd.hasFocusedOrHoveredNode ||
        hoveredTerritoryId === tid ||
        activelyDraggedTerritoryId === tid ||
        (hoveredTerritoryId === null && selectedCleanId === null && isActiveDoc && isViewportFocused));

    const prevFocus = territoryFocusAlphaMap.get(`3d::${tid}`) ?? 0.15;
    const targetFocus = isOtherDocDimmed ? 0.0 : isTerritoryFocused ? 1.0 : isActiveDoc ? 0.25 : 0.0;
    const focusAlpha = prevFocus + (targetFocus - prevFocus) * 0.16;
    territoryFocusAlphaMap.set(`3d::${tid}`, focusAlpha);

    preparedTerritories.push({
      tid,
      bnd,
      smoothBnd,
      focusAlpha,
      centerDepth: centerPt.depth,
      isDimmed: isOtherDocDimmed,
      isActiveDoc,
      isSelectable: isTerritorySelectable,
      boxWx,
      boxWy,
      boxWw,
      boxWh,
      clampedMaxX,
      clampedMaxY,
      captionLayout,
    });
  }

  // Sort territory islands back-to-front by 3D camera depth (`b.centerDepth - a.centerDepth`)
  preparedTerritories.sort((a, b) => b.centerDepth - a.centerDepth);
  for (const t of preparedTerritories) {
    nextTerritoryBoxes.push({
      case_id: t.bnd.info.case_id,
      rel_path: t.bnd.info.rel_path,
      title: t.bnd.info.title,
      wx: t.boxWx,
      wy: t.boxWy,
      ww: t.boxWw,
      wh: t.boxWh,
      headerWx: t.captionLayout.headerWx,
      headerWy: t.captionLayout.headerWy,
      headerWw: t.captionLayout.headerWw,
      headerWh: t.captionLayout.headerWh,
      headerOriginX: t.captionLayout.originX,
      headerOriginY: t.captionLayout.originY,
      headerTx: t.captionLayout.tx,
      headerTy: t.captionLayout.ty,
      headerBx: t.captionLayout.bx,
      headerBy: t.captionLayout.by,
      headerLocalMinX: t.captionLayout.localMinX,
      headerLocalMaxX: t.captionLayout.localMaxX,
      headerLocalMinY: t.captionLayout.localMinY,
      headerLocalMaxY: t.captionLayout.localMaxY,
      groundMinX: t.smoothBnd.minX,
      groundMinY: t.smoothBnd.minY,
      groundMaxX: t.clampedMaxX,
      groundMaxY: t.clampedMaxY,
      isActiveDoc: t.isActiveDoc,
      isSelectable: t.isSelectable,
    });
  }
  renderedTerritoryHitBoxes = nextTerritoryBoxes;

  // Prepare sorted 3D node models and GPU SDF input descriptors
  const sortedModels = Array.from(sandboxNodes.entries())
    .filter(
      ([key, item]) =>
        !(
          item.node.branch_id === "main" &&
          key === item.node.node_id.replace(/^#/, "") &&
          sandboxNodes.has(`${key}::main`)
        ),
    )
    .sort((a, b) => b[1].depth - a[1].depth);

  const hexToRgb01 = (hex: string): [number, number, number] => {
    const c = hex.replace("#", "").trim();
    if (c.length !== 6) return [0.06, 0.73, 0.51];
    return [
      parseInt(c.slice(0, 2), 16) / 255,
      parseInt(c.slice(2, 4), 16) / 255,
      parseInt(c.slice(4, 6), 16) / 255,
    ];
  };

  const sdfSlabs: SdfTerritorySlabInput[] = preparedTerritories.map((t) => ({
    minX: t.smoothBnd.minX,
    minY: t.smoothBnd.minY,
    maxX: Math.max(t.smoothBnd.minX + 220, t.smoothBnd.maxX),
    maxY: Math.max(t.smoothBnd.minY + 160, t.smoothBnd.maxY),
    isPrinciple: t.bnd.info.kind === "principle",
    focusAlpha: t.focusAlpha,
    isDimmed: t.isDimmed,
  }));

  const sdfNodes: SdfNodeSculptureInput[] = sortedModels.map(([, item]) => {
    const cleanId = item.node.node_id.replace(/^#/, "");
    const isOtherDoc = item.isDimmedOtherDoc;
    const branchAlpha = item.branchFocus.alphaMultiplier;
    const archetype = selectNodeMeshArchetype(
      item.node.node_type,
      item.effectiveStatus,
      item.node.layer,
    );
    const archetypeCode =
      archetype === "note_prism_gem"
        ? 1
        : archetype === "decision_citadel"
          ? 2
          : archetype === "principle_sanctuary"
            ? 3
            : archetype === "falsified_relic"
              ? 4
              : 0;
    const accentHex = isOtherDoc ? "#52525B" : item.smoothAccent;
    return {
      wx: item.wx,
      wy: item.wy,
      wz: item.wz,
      archetypeCode,
      statusRgb: hexToRgb01(accentHex),
      isFocused: !isOtherDoc && isNodeSelected(cleanId),
      isHovered: !isOtherDoc && hoveredNodeId === cleanId,
      isStale: item.effectiveStatus === "stale",
      inSpotlight: !isOtherDoc ? item.inSpotlight && branchAlpha >= 0.55 : false,
      emphasisMix: !isOtherDoc
        ? Math.max(item.emphMix, item.nodeWeight * 0.36) * item.temporalPresence * branchAlpha
        : 0.0,
      spotlightMix: !isOtherDoc ? item.spotMix * item.temporalPresence * branchAlpha : 0.0,
      opacity: item.visualOpacity,
      sculptureScale: item.scale3d,
      isDimmed: isOtherDoc,
      animPhase: computeNodeAnimPhase(cleanId),
    };
  });

  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const sdfScene = {
    pixelWidth: ctx.canvas.width || Math.round(viewportW * dpr),
    pixelHeight: ctx.canvas.height || Math.round(viewportH * dpr),
    dpr,
    panX,
    panY,
    zoom,
    theme,
    prevTheme: themeTransitionFrom,
    themeMix: themeTransitionMix,
    rig,
    animTick,
    slabs: sdfSlabs,
    nodes: sdfNodes,
  };

  // ── Layer 0: Unified 3D World-Space Stage Plane (Z = -22) physically coupled to all Territory Islands & Nodes ──
  if (!isNativeTauriWindow()) {
    sharedSdfStudioRenderer.renderBackdropPass(ctx, sdfScene);
  }

  // ── Layer 1: GPU Per-Pixel SDF Raymarched Multi-Tiered Territory Islands + 3D Corner Props ──
  const nextWhatIfChipHitBoxes: WorldWhatIfChipHitBox[] = [];
  const nextPluginChipHitBoxes: WorldPluginChipHitBox[] = [];
  const nextSwimlaneHeaderHitBoxes: WorldSwimlaneHeaderHitBox[] = [];
  const gpuSlabsRendered = sharedSdfStudioRenderer.renderSlabsPass(ctx, sdfScene);
  for (const t of preparedTerritories) {
    const clampedMaxX = t.clampedMaxX;
    const clampedMaxY = t.clampedMaxY;
    const isBeingDragged = activelyDraggedTerritoryId === t.bnd.info.case_id;
    if (!gpuSlabsRendered) {
      drawLowPolySandboxIsland(
        ctx,
        theme,
        t.smoothBnd.minX,
        t.smoothBnd.minY,
        clampedMaxX,
        clampedMaxY,
        rig,
        t.bnd.info,
        t.bnd.nodeCount,
        t.focusAlpha,
        animTick,
        t.isDimmed,
        isBeingDragged,
      );
    } else {
      drawMinimalTerritoryCaption3D(
        ctx,
        theme,
        t.smoothBnd.minX,
        t.smoothBnd.minY,
        clampedMaxX,
        rig,
        t.bnd.info,
        t.bnd.nodeCount,
        t.focusAlpha,
        t.isDimmed,
        isBeingDragged,
      );
    }
    if (themeTransitionMix < 0.999 && themeTransitionFrom !== theme) {
      const smoothMix =
        themeTransitionMix * themeTransitionMix * (3.0 - 2.0 * themeTransitionMix);
      if (1.0 - smoothMix > 0.02) {
        ctx.save();
        ctx.globalAlpha = 1.0 - smoothMix;
        drawTerritorySceneProps3D(
          ctx,
          themeTransitionFrom,
          t.smoothBnd.minX,
          t.smoothBnd.minY,
          clampedMaxX,
          clampedMaxY,
          rig,
          t.focusAlpha,
          animTick,
          t.isDimmed,
        );
        ctx.restore();
      }
      if (smoothMix > 0.02) {
        ctx.save();
        ctx.globalAlpha = smoothMix;
        drawTerritorySceneProps3D(
          ctx,
          theme,
          t.smoothBnd.minX,
          t.smoothBnd.minY,
          clampedMaxX,
          clampedMaxY,
          rig,
          t.focusAlpha,
          animTick,
          t.isDimmed,
        );
        ctx.restore();
      }
    } else {
      drawTerritorySceneProps3D(
        ctx,
        theme,
        t.smoothBnd.minX,
        t.smoothBnd.minY,
        clampedMaxX,
        clampedMaxY,
        rig,
        t.focusAlpha,
        animTick,
        t.isDimmed,
      );
    }

    // ── Layer 1.5: 3D Counterfactual Parallel Swimlane Zones (`what-if/*`) on Territory Slab Deck ──
    const lanes3d = territoryWhatIfLanes3d.get(t.tid);
    if (lanes3d && lanes3d.size > 0) {
      for (const [branchId, laneBnd] of lanes3d.entries()) {
        if (!Number.isFinite(laneBnd.minX)) continue;
        const wiToken = getWhatIfBranchVisualToken(branchId);
        const wiDetail = whatIfDetailsByBranch3d.get(branchId);
        const laneFocusProfile = computeNodeBranchFocusProfile("", branchId, branchFocusCtx3d);
        const laneHeaderKey3d = `whatif-lane-3d::${t.tid}::${branchId}`;
        const isLaneBeingDragged = activelyDraggedSwimlaneKey === laneHeaderKey3d;
        const isLaneHovered =
          hoveredWhatIfBranchId === branchId ||
          hoveredSwimlaneHeaderKey === laneHeaderKey3d ||
          hoveredWhatIfChipKey === laneHeaderKey3d ||
          isLaneBeingDragged;

        const lx0 = Math.max(t.smoothBnd.minX + 18, laneBnd.minX);
        const ly0 = Math.max(t.smoothBnd.minY + 42, laneBnd.minY - 36);
        const lx1 = Math.min(clampedMaxX - 18, Math.max(lx0 + 188, laneBnd.maxX));
        const ly1 = Math.min(clampedMaxY - 18, Math.max(ly0 + 118, laneBnd.maxY + 8));

        const p0 = isoProject(lx0, ly0, 1.2);
        const p1 = isoProject(lx1, ly0, 1.2);
        const p2 = isoProject(lx1, ly1, 1.2);
        const p3 = isoProject(lx0, ly1, 1.2);

        ctx.save();
        ctx.globalAlpha = (t.isDimmed ? 0.22 : 0.88) * laneFocusProfile.alphaMultiplier;
        ctx.fillStyle = t.isDimmed ? "rgba(18, 18, 26, 0.22)" : wiToken.laneFill;
        ctx.strokeStyle = t.isDimmed
          ? "rgba(148, 163, 184, 0.14)"
          : isLaneHovered
            ? wiToken.accentHex
            : wiToken.laneBorder;
        ctx.lineWidth = isLaneHovered ? 1.45 : 1.15;
        ctx.setLineDash([7, 4]);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.lineTo(p3.x, p3.y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        // Planar 3D Swimlane Title projected onto the tilted `Z = 1.2` swimlane deck (0.00px drift, visual parity with Territory Captions)
        const friendlyName = formatWhatIfFriendlyName(branchId, wiDetail?.title);
        const pivotClean = wiDetail?.pivot_node_id?.replace(/^#/, "") || "";
        const laneBadgeText = pivotClean
          ? `· #${pivotClean} · ${laneBnd.count}`
          : `· ${laneBnd.count}`;
        const laneCaptionLayout = computeSwimlaneCaptionLayout3D(
          ctx,
          lx0,
          ly0,
          lx1,
          rig,
          friendlyName,
          laneBadgeText,
        );

        ctx.save();
        ctx.globalAlpha *= laneFocusProfile.alphaMultiplier;
        drawMinimalSwimlaneCaption3D(
          ctx,
          laneCaptionLayout,
          wiToken,
          t.focusAlpha,
          isLaneHovered,
          t.isDimmed,
          isLaneBeingDragged,
        );
        ctx.restore();

        nextSwimlaneHeaderHitBoxes.push({
          key: laneHeaderKey3d,
          case_id: t.tid,
          branch_id: branchId,
          pivot_node_id: pivotClean,
          wx: laneCaptionLayout.headerWx,
          wy: laneCaptionLayout.headerWy,
          ww: laneCaptionLayout.headerWw,
          wh: laneCaptionLayout.headerWh,
          isSelectable: t.isSelectable,
          headerOriginX: laneCaptionLayout.originX,
          headerOriginY: laneCaptionLayout.originY,
          headerTx: laneCaptionLayout.tx,
          headerTy: laneCaptionLayout.ty,
          headerBx: laneCaptionLayout.bx,
          headerBy: laneCaptionLayout.by,
          headerLocalMinX: laneCaptionLayout.localMinX,
          headerLocalMaxX: laneCaptionLayout.localMaxX,
          headerLocalMinY: laneCaptionLayout.localMinY,
          headerLocalMaxY: laneCaptionLayout.localMaxY,
        });
      }
    }
  }

  // Draw Dashed 3D Counterfactual Plinth Ring on slab floor beneath `what-if/*` sculptures
  for (const [, item] of sortedModels) {
    if (!item.node.branch_id || item.node.branch_id === "main" || item.temporalPresence < 0.15) {
      continue;
    }
    const wiToken = getWhatIfBranchVisualToken(item.node.branch_id);
    const rWorld = 30 * item.scale3d;
    ctx.save();
    ctx.globalAlpha =
      (item.isSelectable ? 0.68 + item.emphMix * 0.30 : 0.22) *
      item.temporalPresence *
      item.branchFocus.alphaMultiplier;
    ctx.strokeStyle = wiToken.accentHex;
    ctx.lineWidth = 1.25 + item.emphMix * 0.55;
    ctx.setLineDash([5, 3.5]);
    ctx.beginPath();
    for (let sIdx = 0; sIdx <= 24; sIdx++) {
      const ang = (sIdx / 24) * Math.PI * 2;
      const pt = isoProject(
        item.wx + Math.cos(ang) * rWorld,
        item.wy + Math.sin(ang) * rWorld,
        1.5,
      );
      if (sIdx === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // ── Layer 2: Shadowless 3D Causal Light-Threads (无地面投影 · 纯净悬空流光能量弧) ──
  const sceneSculptureObstacles3D: SculptureObstacle3D[] = sortedModels
    .filter(([, item]) => item.temporalPresence >= 0.15)
    .map(([, item]) => ({
      id: item.node.node_id.replace(/^#/, ""),
      wx: item.wx,
      wy: item.wy,
      wz: item.wz,
      scale3d: item.scale3d,
    }));

  const effectiveSelectedCount3d =
    selectedNodeIds.size > 0 ? selectedNodeIds.size : selectedCleanId ? 1 : 0;
  const preparedEdges3d: Array<{
    edgeIdx: number;
    drawRank: number;
    e: EdgeCurveLayout;
    s: NonNullable<ReturnType<typeof sandboxNodes.get>>;
    tNode: NonNullable<ReturnType<typeof sandboxNodes.get>>;
    sClean: string;
    tClean: string;
    isEdgeOutsideActiveFile: boolean;
    isNeg: boolean;
    isWhatIf: boolean;
    wiEdgeToken: ReturnType<typeof getWhatIfBranchVisualToken> | null;
    isCrossDoc: boolean;
    edgeSalience: ReturnType<typeof computeEdgeWeightSalience>;
    edgeKey: string;
    edgeProfile: CanvasEdgeHighlightProfileResult;
  }> = [];

  let rawEdgeIdx = 0;
  for (const e of filteredScene3d.renderableEdges) {
    rawEdgeIdx++;
    const sClean = e.source_id.replace(/^#/, "");
    const tClean = e.target_id.replace(/^#/, "");
    if (
      e.branch_id !== "main" &&
      !shouldShowNodeInBranchView(e.branch_id, SNAP.active_branch_id, showAllWhatIfBranches) &&
      !sandboxNodes.has(`${sClean}::${e.branch_id}`) &&
      !sandboxNodes.has(`${tClean}::${e.branch_id}`)
    ) {
      continue;
    }
    const s = sandboxNodes.get(`${sClean}::${e.branch_id}`) ?? sandboxNodes.get(sClean);
    const tNode = sandboxNodes.get(`${tClean}::${e.branch_id}`) ?? sandboxNodes.get(tClean);
    if (!s || !tNode) continue;

    const edgeBranchAlpha = Math.min(
      s.branchFocus.alphaMultiplier,
      tNode.branchFocus.alphaMultiplier,
    );
    const isNeg = e.polarity === "negative" || e.polarity === "-";
    const isWhatIf = e.branch_id !== "main";
    const wiEdgeToken = isWhatIf ? getWhatIfBranchVisualToken(e.branch_id) : null;
    const isCrossDoc = s.node.case_id !== tNode.node.case_id;
    const isEdgeOutsideActiveFile =
      canvasScope === "file" && (!s.isSelectable || !tNode.isSelectable);
    const isSourceSelected = isNodeSelected(sClean);
    const isTargetSelected = isNodeSelected(tClean);
    const isSourceHovered =
      !isEdgeOutsideActiveFile && hoveredNodeId !== null && sClean === hoveredNodeId;
    const isTargetHovered =
      !isEdgeOutsideActiveFile && hoveredNodeId !== null && tClean === hoveredNodeId;

    const edgeSalience = computeEdgeWeightSalience(s.nodeWeight, tNode.nodeWeight);
    const edgeKey = `3d::${sClean}->${tClean}::${e.branch_id}`;
    const edgeProfile = evaluateCanvasEdgeHighlightProfile({
      mode: "3d",
      isDimmedOtherDoc: isEdgeOutsideActiveFile,
      hasSelection,
      selectedCount: effectiveSelectedCount3d,
      isSourceSelected,
      isTargetSelected,
      isSourceHovered,
      isTargetHovered,
      hasActiveSpotlight: Boolean(spotlightSet),
      sourceInSpotlight: s.inSpotlight,
      targetInSpotlight: tNode.inSpotlight,
      sourceSpotMix: s.spotMix,
      targetSpotMix: tNode.spotMix,
      sourceEmphMix: s.emphMix,
      targetEmphMix: tNode.emphMix,
      sourceTemporalPresence: s.temporalPresence,
      targetTemporalPresence: tNode.temporalPresence,
      sourceTemporalPulse: s.temporalPulse,
      targetTemporalPulse: tNode.temporalPulse,
      edgeBranchAlpha,
      backboneWeight: edgeSalience.backboneWeight,
      idleHighlightBoost: edgeSalience.idleHighlightBoost,
      isWhatIf,
      edgeIntensity: activeEdgeIntensity,
      sourceNodeWeight: s.nodeWeight,
      targetNodeWeight: tNode.nodeWeight,
      prevHighlight: edgeHighlightMixMap.get(edgeKey),
      prevParticle: edgeParticleMixMap.get(edgeKey),
    });
    edgeHighlightMixMap.set(edgeKey, edgeProfile.smoothHighlight);
    edgeParticleMixMap.set(edgeKey, edgeProfile.smoothParticle);

    preparedEdges3d.push({
      edgeIdx: rawEdgeIdx,
      drawRank: edgeProfile.drawRank,
      e,
      s,
      tNode,
      sClean,
      tClean,
      isEdgeOutsideActiveFile,
      isNeg,
      isWhatIf,
      wiEdgeToken,
      isCrossDoc,
      edgeSalience,
      edgeKey,
      edgeProfile,
    });
  }

  // Sort 3D elevated arch edges so highlighted incident arches draw above dimmed background arches
  preparedEdges3d.sort((a, b) => a.drawRank - b.drawRank || a.edgeIdx - b.edgeIdx);

  for (const item of preparedEdges3d) {
    const {
      edgeIdx,
      e,
      s,
      tNode,
      sClean,
      tClean,
      isEdgeOutsideActiveFile,
      isNeg,
      isWhatIf,
      wiEdgeToken,
      isCrossDoc,
      edgeSalience,
      edgeKey,
      edgeProfile,
    } = item;
    const { smoothHighlight, smoothParticle, edgeTemporalPresence, fadeProfile } = edgeProfile;

    const edgeColors = resolveEdgeEndpointColors({
      theme,
      prevTheme: themeTransitionFrom,
      themeMix: themeTransitionMix,
      isDimmed: isEdgeOutsideActiveFile,
      isNeg,
      isWhatIf,
      branchId: e.branch_id,
      sourceAccentHex: s.smoothAccent,
      targetAccentHex: tNode.smoothAccent,
    });
    const pipeColor = edgeColors.midHex;

    ctx.save();

    // Pure Elevated 3D World-Space Arch Spline between Sculpture Crowns (roofX, roofY) — Zero Ground Projection & Zero Intermediate Sculpture Pierce!
    const startX = s.roofX;
    const startY = s.roofY;
    const endX = tNode.roofX;
    const endY = tNode.roofY;
    const ctrlCacheKey3D = `${SNAP.active_project_id ?? "default"}::${edgeKey}`;
    const prevArch3D = edgeSplineControlCache3D.get(ctrlCacheKey3D);
    const roofSpline = compute3DElevatedArchSpline({
      sourceId: sClean,
      targetId: tClean,
      sWx: s.wx,
      sWy: s.wy,
      sWz: s.wz,
      sScale3d: s.scale3d,
      tWx: tNode.wx,
      tWy: tNode.wy,
      tWz: tNode.wz,
      tScale3d: tNode.scale3d,
      algo: activeLayoutAlgo,
      isCrossDoc,
      backboneWeight: edgeSalience.backboneWeight,
      obstacles3d: sceneSculptureObstacles3D,
      prevState: prevArch3D,
      dtSeconds: lastFrameDt,
      projectPoint: (wx, wy, wz) => isoProject(wx, wy, wz),
    });
    edgeSplineControlCache3D.set(ctrlCacheKey3D, {
      archLiftZ: roofSpline.archLiftZ,
      lateralShift: roofSpline.lateralShift,
    });

    // Pass 1: Soft Optical Bloom Halo (fades out toward unhighlighted endpoint)
    ctx.globalAlpha = 1.0;
    ctx.strokeStyle = createEdgeGradientOrColor(
      ctx,
      startX,
      startY,
      endX,
      endY,
      edgeColors,
      fadeProfile,
      0.18 + smoothHighlight * 0.10,
    );
    ctx.lineWidth =
      2.3 + edgeSalience.widthBoost3d * 1.6 + smoothHighlight * 2.5 + (isCrossDoc ? 0.6 : 0);
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.bezierCurveTo(
      roofSpline.c1x,
      roofSpline.c1y,
      roofSpline.c2x,
      roofSpline.c2y,
      endX,
      endY,
    );
    ctx.stroke();

    // Pass 2: Crisp Luminous Core Energy Filament (fades out toward unhighlighted endpoint)
    ctx.globalAlpha = 1.0;
    ctx.strokeStyle = createEdgeGradientOrColor(
      ctx,
      startX,
      startY,
      endX,
      endY,
      edgeColors,
      fadeProfile,
      1.0,
    );
    ctx.lineWidth =
      1.1 + edgeSalience.widthBoost3d + smoothHighlight * 0.90 + (isCrossDoc ? 0.25 : 0);
    if (isNeg) {
      ctx.setLineDash([6, 4]);
      ctx.lineDashOffset = -(animTick * 22);
    } else if (wiEdgeToken) {
      ctx.setLineDash(wiEdgeToken.edgeDashPattern);
      ctx.lineDashOffset = -(animTick * 18);
    }
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.bezierCurveTo(
      roofSpline.c1x,
      roofSpline.c1y,
      roofSpline.c2x,
      roofSpline.c2y,
      endX,
      endY,
    );
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;

    // Fork Origin Ring (`◎`) on mainline pivot sculpture crown when a counterfactual edge diverges
    if (wiEdgeToken && s.node.branch_id === "main" && edgeTemporalPresence > 0.15) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.95, fadeProfile.startAlpha * 1.25);
      ctx.strokeStyle = edgeColors.startHex;
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      ctx.arc(startX, startY, 5.8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Pass 3: Theme-Coordinated 3D Emitter/Receiver Terminals, Relation Badge & Directional Chevron
    if (smoothHighlight > 0.20 && edgeTemporalPresence > 0.1) {
      const termR = 1.6 + smoothHighlight * 0.75;
      ctx.fillStyle = edgeColors.startHex;
      ctx.globalAlpha = fadeProfile.startAlpha;
      ctx.beginPath();
      ctx.arc(startX, startY, termR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = edgeColors.endHex;
      ctx.globalAlpha = fadeProfile.endAlpha;
      ctx.beginPath();
      ctx.arc(endX, endY, termR, 0, Math.PI * 2);
      ctx.fill();

      const pNear = evalCubicBezier(
        startX,
        startY,
        roofSpline.c1x,
        roofSpline.c1y,
        roofSpline.c2x,
        roofSpline.c2y,
        endX,
        endY,
        0.82,
      );
      const pPrev = evalCubicBezier(
        startX,
        startY,
        roofSpline.c1x,
        roofSpline.c1y,
        roofSpline.c2x,
        roofSpline.c2y,
        endX,
        endY,
        0.78,
      );
      const tangAngle = Math.atan2(pNear.y - pPrev.y, pNear.x - pPrev.x);
      const chevLen = 3.8 + smoothHighlight * 1.5;
      ctx.globalAlpha = sampleEdgeFadeAlphaAtT(fadeProfile, 0.82);
      ctx.strokeStyle = edgeColors.endHex;
      ctx.lineWidth = 1.1 + smoothHighlight * 0.45;
      ctx.beginPath();
      ctx.moveTo(
        pNear.x - Math.cos(tangAngle - 0.48) * chevLen,
        pNear.y - Math.sin(tangAngle - 0.48) * chevLen,
      );
      ctx.lineTo(pNear.x, pNear.y);
      ctx.lineTo(
        pNear.x - Math.cos(tangAngle + 0.48) * chevLen,
        pNear.y - Math.sin(tangAngle + 0.48) * chevLen,
      );
      ctx.stroke();

      if (smoothHighlight > 0.56) {
        const mid = evalCubicBezier(
          startX,
          startY,
          roofSpline.c1x,
          roofSpline.c1y,
          roofSpline.c2x,
          roofSpline.c2y,
          endX,
          endY,
          0.5,
        );
        const relLabel = isNeg
          ? `! ${e.relation}`
          : wiEdgeToken
            ? `⑂ ${e.relation}`
            : e.relation;
        const midWeight =
          fadeProfile.fadesTowardSource || fadeProfile.fadesTowardTarget ? 0.72 : 1.0;
        ctx.save();
        ctx.globalAlpha =
          Math.min(0.95, (smoothHighlight - 0.56) * 2.2) * edgeTemporalPresence * midWeight;
        ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
        const tw = ctx.measureText(relLabel).width + 10;
        ctx.fillStyle = "rgba(10, 14, 26, 0.90)";
        ctx.strokeStyle = pipeColor;
        ctx.lineWidth = 0.95;
        drawRoundedRect(ctx, mid.x - tw * 0.5, mid.y - 7, tw, 14, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = isNeg ? "#FDA4AF" : wiEdgeToken ? wiEdgeToken.textHex : "#F1F5F9";
        ctx.fillText(relLabel, mid.x - tw * 0.5 + 5, mid.y + 2.8);
        ctx.restore();
      }
    }

    // Pass 4: Graduated Multi-Sample Comet Pulse Stream (smoothly fades out toward unhighlighted endpoint)
    if (smoothParticle > 0.03 && edgeTemporalPresence > 0.05) {
      const particleAlpha = Math.min(0.96, smoothParticle * 0.96) * edgeTemporalPresence;
      const speed = 0.19 + smoothHighlight * 0.13;
      const headPhase = (animTick * speed + edgeIdx * 0.19) % 1.0;

      const trailOffsets = [0, 0.026, 0.052];
      trailOffsets.forEach((off, tIdx) => {
        const pPhase = (headPhase - off + 1.0) % 1.0;
        const pWeight = sampleEdgeParticleWeightAtT(fadeProfile, pPhase);
        const weightedParticleAlpha = particleAlpha * pWeight;
        if (weightedParticleAlpha <= 0.02) return;
        const orb = evalCubicBezier(
          startX,
          startY,
          roofSpline.c1x,
          roofSpline.c1y,
          roofSpline.c2x,
          roofSpline.c2y,
          endX,
          endY,
          pPhase,
        );
        const sampleColor = lerpHexColor(edgeColors.startHex, edgeColors.endHex, pPhase);
        const falloff = tIdx === 0 ? 1.0 : tIdx === 1 ? 0.52 : 0.24;
        const rCore =
          (1.75 + smoothHighlight * 0.80) * (1 - tIdx * 0.24) * (0.65 + 0.35 * pWeight);

        ctx.save();
        if (tIdx === 0) {
          ctx.globalAlpha = weightedParticleAlpha * 0.32;
          ctx.fillStyle = sampleColor;
          ctx.beginPath();
          ctx.arc(
            orb.x,
            orb.y,
            (3.6 + smoothHighlight * 1.6) * (0.65 + 0.35 * pWeight),
            0,
            Math.PI * 2,
          );
          ctx.fill();
        }
        ctx.globalAlpha = weightedParticleAlpha * falloff;
        ctx.fillStyle = tIdx === 0 ? "#FAF9F5" : sampleColor;
        ctx.beginPath();
        ctx.arc(orb.x, orb.y, rCore, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });
    }

    ctx.restore();
  }

  // Order caption pass so focused/selected/hovered cards always draw on the highest z-layer above overlapping cards
  const captionModels = [...sortedModels].sort((a, b) => {
    const aClean = a[1].node.node_id.replace(/^#/, "");
    const bClean = b[1].node.node_id.replace(/^#/, "");
    const rankA = computeNodeCanvasLayerRank({
      isSelectable: a[1].isSelectable,
      isOtherDoc: a[1].isDimmedOtherDoc,
      isSelected: a[1].isSelectable && isNodeSelected(aClean),
      isFocused: a[1].isSelectable && aClean === selectedCleanId,
      isHovered: a[1].isSelectable && aClean === hoveredNodeId,
      isHighlightedEntity: Boolean(
        a[1].isSelectable &&
          SNAP?.highlighted_entity &&
          a[1].node.content.includes(SNAP.highlighted_entity),
      ),
      inSpotlight: a[1].inSpotlight,
      expandMix: a[1].expandMix,
      spotMix: a[1].spotMix,
    });
    const rankB = computeNodeCanvasLayerRank({
      isSelectable: b[1].isSelectable,
      isOtherDoc: b[1].isDimmedOtherDoc,
      isSelected: b[1].isSelectable && isNodeSelected(bClean),
      isFocused: b[1].isSelectable && bClean === selectedCleanId,
      isHovered: b[1].isSelectable && bClean === hoveredNodeId,
      isHighlightedEntity: Boolean(
        b[1].isSelectable &&
          SNAP?.highlighted_entity &&
          b[1].node.content.includes(SNAP.highlighted_entity),
      ),
      inSpotlight: b[1].inSpotlight,
      expandMix: b[1].expandMix,
      spotMix: b[1].spotMix,
    });
    return rankA - rankB || b[1].depth - a[1].depth;
  });
  const nodePos3d = new Map<string, { wx: number; wy: number; wz: number }>();
  for (const [, item] of captionModels) {
    const cleanId = item.node.node_id.replace(/^#/, "");
    if (!nodePos3d.has(cleanId) || item.node.branch_id === "main") {
      nodePos3d.set(cleanId, { wx: item.wx, wy: item.wy, wz: item.wz });
    }
  }
  pluginHost?.drawCanvasOverlays("under-nodes", {
    ctx,
    mode: "3d",
    zoom,
    panX,
    panY,
    animTick,
    snapshot: SNAP,
    nodePositions: nodePos3d,
    projectPoint: (wx, wy, wz = 0) => rig.projectPoint(wx, wy, wz),
  });

  // ── Layer 3: GPU Per-Pixel SDF Raymarched 3D Sculptures + Smoothly Expanding Full-Info Captions ──
  const gpuNodesRendered = sharedSdfStudioRenderer.renderNodesPass(ctx, sdfScene);
  const nextHitBoxes: WorldNodeHitBox[] = [];
  const nextSourceChipHitBoxes: WorldSourceChipHitBox[] = [];
  const whatIfByPivotMap = resolveWhatIfBranchesByPivot(
    SNAP.overview.branches ?? [],
    SNAP.overview.what_if_details,
    SNAP.scene.nodes,
  ).byPivotNodeId;

  for (const [, item] of captionModels) {
    const cleanId = item.node.node_id.replace(/^#/, "");
    const pivotBranches =
      item.node.branch_id === "main" ? (whatIfByPivotMap.get(cleanId) ?? []) : [];
    const isOtherDoc = item.isDimmedOtherDoc;
    const isEmphasized =
      !isOtherDoc &&
      (isNodeSelected(cleanId) ||
        hoveredNodeId === cleanId ||
        item.temporalPulse > 0.28 ||
        (Boolean(spotlightSet) && item.inSpotlight));
    const isHighlightedEntity =
      !isOtherDoc &&
      Boolean(SNAP.highlighted_entity && item.node.content.includes(SNAP.highlighted_entity));

    const smoothExpand = item.expandMix * item.expandMix * (3 - 2 * item.expandMix);
    const localScale = computeAdaptiveDetailCardScale(zoom, smoothExpand);
    ctx.font = `450 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    const estFullLines = wrapCjkTextCached(ctx, item.node.content, 288 - 24, 6);
    const estLinkedSources = resolveNodeLinkedSources(item.node);
    const estSourcesBlockH = computeLinkedSourcesBlockHeight(estLinkedSources.length);
    const estWhatIfBlockH = 24;
    const estPluginChips = pluginHost?.evaluateCardActionChips(item.node) ?? [];
    const estPluginChipsH = computePluginChipsBlockHeight(estPluginChips.length);
    const estPlateTargetH = Math.max(
      76,
      30 + estFullLines.length * 16.5 + estSourcesBlockH + estWhatIfBlockH + estPluginChipsH + 26,
    );
    const estCardW = (132 + (288 - 132) * smoothExpand) * localScale;
    const estCardH = (21 + (estPlateTargetH - 21) * smoothExpand) * localScale;
    const clampedCard = clampExpandedCardBoxInWorld(
      item.topX,
      item.topY + 13,
      estCardW,
      estCardH,
      smoothExpand,
      viewportW,
      viewportH,
    );
    const sculptureHalfW = 28 * item.scale3d;
    const sculptureTopY = Math.min(item.roofY, item.topY - 26 * item.scale3d) - 6;
    const hitMinX = Math.min(item.topX - sculptureHalfW, clampedCard.centerX - estCardW * 0.5);
    const hitMaxX = Math.max(item.topX + sculptureHalfW, clampedCard.centerX + estCardW * 0.5);
    const hitMinY = Math.min(sculptureTopY, clampedCard.topY);
    const hitMaxY = Math.max(item.topY + 36, clampedCard.topY + estCardH);

    if (item.temporalPresence > 0.45) {
      nextHitBoxes.push({
        node_id: cleanId,
        branch_id: item.node.branch_id,
        case_id: item.node.case_id,
        line_number: item.node.line_number,
        nodeWx: item.wx,
        nodeWy: item.wy,
        wx: hitMinX,
        wy: hitMinY,
        ww: hitMaxX - hitMinX,
        wh: hitMaxY - hitMinY,
        isActiveDoc: item.isActiveDoc,
        isSelectable: item.isSelectable,
      });
    }

    ctx.save();
    // Apply the exact same unified visualOpacity used by the 3D SDF sculpture pass above
    ctx.globalAlpha = item.visualOpacity;

    if (!gpuNodesRendered) {
      drawSkeuomorphicLowPolyNodeModel(
        ctx,
        rig,
        theme,
        item,
        cleanId,
        isEmphasized,
        isHighlightedEntity,
        animTick,
        isOtherDoc,
        viewportW,
        viewportH,
        nextSourceChipHitBoxes,
        pivotBranches,
        nextWhatIfChipHitBoxes,
        nextPluginChipHitBoxes,
      );
    } else {
      drawNodeSandboxCaption3D(
        ctx,
        theme,
        item,
        cleanId,
        isEmphasized,
        isHighlightedEntity,
        isOtherDoc,
        viewportW,
        viewportH,
        nextSourceChipHitBoxes,
        pivotBranches,
        nextWhatIfChipHitBoxes,
        nextPluginChipHitBoxes,
      );
    }

    ctx.restore();
  }
  renderedNodeHitBoxes = nextHitBoxes;
  renderedSourceChipHitBoxes = nextSourceChipHitBoxes;
  renderedWhatIfChipHitBoxes = nextWhatIfChipHitBoxes;
  renderedPluginChipHitBoxes = nextPluginChipHitBoxes;
  renderedSwimlaneHeaderHitBoxes = nextSwimlaneHeaderHitBoxes;

  pluginHost?.drawCanvasOverlays("over-nodes", {
    ctx,
    mode: "3d",
    zoom,
    panX,
    panY,
    animTick,
    snapshot: SNAP,
    nodePositions: nodePos3d,
    projectPoint: (wx, wy, wz = 0) => rig.projectPoint(wx, wy, wz),
  });
}

/**
 * Subtle, low-relief (`Z = 0..6`) peripheral architectural watermarks rendered on the corners
 * of each territory island (`propAlpha = 0.16..0.28`, with an extra `0.72` attenuation on the
 * top-right `NE` corner so decorative elements never compete with or resemble interactive 3D nodes):
 * - `maquette` (宇宙星轨 Deep Cosmos): Low ground-level Astrolabe Calibration Dial + Muted Slate Shards
 * - `glass` (天空浮岛 Celestial Sky): Whisper-faint Mist Cushion Wisp + Low Celadon Terrace Shrub
 * - `tabletop` (赛博夜城 Cyber Metropolis): Ground-level Chamfered Cyber Hatch Pad + SW Helipad `H`
 * - `terrain` (纪念碑绿洲 Monument Oasis): Sunken 2-Step Sandstone Courtyard Plinth + SW Oasis Basin
 */
export function computeTerritoryCornerPropAlpha(focusAlpha: number, isDimmed = false): {
  baseAlpha: number;
  topRightNeAlpha: number;
} {
  const clampedFocus = Math.max(0, Math.min(1, Number.isFinite(focusAlpha) ? focusAlpha : 0));
  const baseAlpha = isDimmed ? 0.06 : 0.16 + clampedFocus * 0.12;
  return {
    baseAlpha,
    topRightNeAlpha: baseAlpha * 0.72,
  };
}

function drawTerritorySceneProps3D(
  ctx: CanvasRenderingContext2D,
  theme: string,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  rig: KeystaveCameraRig3D,
  focusAlpha: number,
  animTick: number,
  isDimmed = false,
) {
  const { baseAlpha: propAlpha } = computeTerritoryCornerPropAlpha(focusAlpha, isDimmed);
  ctx.save();
  ctx.globalAlpha *= propAlpha;

  const neX = maxX - 34;
  const neY = minY + 30;
  const swX = minX + 34;
  const swY = maxY - 30;
  const seX = maxX - 36;
  const seY = maxY - 32;

  if (theme === "glass") {
    // ── 天空浮岛 (Celestial Sky Sanctuary): Whisper-faint Mist Wisp & Low Terrace Bonsai (zero bright floating lantern) ──
    const drawCloudCluster = (wx: number, wy: number, wz: number, scale: number) => {
      const c0 = rig.projectPoint(wx, wy, wz);
      const cL = rig.projectPoint(wx - 10 * scale, wy + 3 * scale, wz - 1);
      const cR = rig.projectPoint(wx + 11 * scale, wy - 2.5 * scale, wz - 0.5);
      ctx.fillStyle = "rgba(42, 98, 116, 0.34)";
      ctx.beginPath();
      ctx.arc(c0.x, c0.y + 2 * scale, 8.5 * scale, 0, Math.PI * 2);
      ctx.arc(cL.x, cL.y + 1.5 * scale, 6.4 * scale, 0, Math.PI * 2);
      ctx.arc(cR.x, cR.y + 1.5 * scale, 6.8 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(136, 184, 196, 0.46)";
      ctx.beginPath();
      ctx.arc(c0.x, c0.y, 8.8 * scale, 0, Math.PI * 2);
      ctx.arc(cL.x, cL.y, 6.6 * scale, 0, Math.PI * 2);
      ctx.arc(cR.x, cR.y, 7.0 * scale, 0, Math.PI * 2);
      ctx.fill();
    };

    const bob1 = Math.sin(animTick * 0.9 + minX * 0.01) * 1.5;
    const bob2 = Math.cos(animTick * 0.8 + minY * 0.01) * 1.5;
    ctx.save();
    ctx.globalAlpha *= 0.72;
    drawCloudCluster(neX, neY, 2 + bob1, 0.72);
    ctx.restore();
    drawCloudCluster(swX, swY, 2 + bob2, 0.76);

    // Low Celadon Bonsai Shrub on SE terrace corner (capped at Z <= 8)
    const bBase = rig.projectPoint(seX, seY, 0);
    const bTrunk = rig.projectPoint(seX + 2, seY - 1.5, 6);
    const bCanopy1 = rig.projectPoint(seX + 3.5, seY - 2, 8);
    const bCanopy2 = rig.projectPoint(seX - 3, seY + 1.5, 6);
    ctx.strokeStyle = "rgba(108, 84, 68, 0.65)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(bBase.x, bBase.y);
    ctx.quadraticCurveTo(bBase.x - 2, (bBase.y + bTrunk.y) * 0.5, bTrunk.x, bTrunk.y);
    ctx.stroke();
    ctx.fillStyle = "rgba(16, 148, 120, 0.55)";
    ctx.beginPath();
    ctx.ellipse(bCanopy1.x, bCanopy1.y, 8.5, 4.2, 0, 0, Math.PI * 2);
    ctx.ellipse(bCanopy2.x, bCanopy2.y, 6.8, 3.4, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (theme === "tabletop") {
    // ── 赛博夜城 (Cyber Metropolis): Ground-level Chamfered Cyber Hatch Pad (NE) & SW Helipad `H` (zero tall NE towers/billboards) ──
    ctx.save();
    ctx.globalAlpha *= 0.72;
    const padR = 9.5;
    const ne0 = rig.projectPoint(neX - padR, neY - padR, 0.8);
    const ne1 = rig.projectPoint(neX + padR, neY - padR, 0.8);
    const ne2 = rig.projectPoint(neX + padR, neY + padR, 0.8);
    const ne3 = rig.projectPoint(neX - padR, neY + padR, 0.8);
    ctx.fillStyle = "rgba(15, 23, 42, 0.55)";
    ctx.strokeStyle = "rgba(6, 182, 212, 0.42)";
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    ctx.moveTo(ne0.x, ne0.y);
    ctx.lineTo(ne1.x, ne1.y);
    ctx.lineTo(ne2.x, ne2.y);
    ctx.lineTo(ne3.x, ne3.y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    const ventL = rig.projectPoint(neX - 5, neY, 1.2);
    const ventR = rig.projectPoint(neX + 5, neY, 1.2);
    ctx.strokeStyle = "rgba(56, 189, 248, 0.35)";
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(ventL.x, ventL.y);
    ctx.lineTo(ventR.x, ventR.y);
    ctx.stroke();
    ctx.restore();

    // Square Chamfered Cyber Helipad `H` on SW Plaza Corner
    const hp0 = rig.projectPoint(swX - 10, swY - 10, 0.6);
    const hp1 = rig.projectPoint(swX + 10, swY - 10, 0.6);
    const hp2 = rig.projectPoint(swX + 10, swY + 10, 0.6);
    const hp3 = rig.projectPoint(swX - 10, swY + 10, 0.6);
    ctx.strokeStyle = "rgba(6, 182, 212, 0.45)";
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(hp0.x, hp0.y);
    ctx.lineTo(hp1.x, hp1.y);
    ctx.lineTo(hp2.x, hp2.y);
    ctx.lineTo(hp3.x, hp3.y);
    ctx.closePath();
    ctx.stroke();
    const hCenter = rig.projectPoint(swX, swY, 0.8);
    ctx.fillStyle = "rgba(6, 182, 212, 0.58)";
    ctx.font = `700 7.5px "JetBrains Mono", monospace`;
    ctx.textAlign = "center";
    ctx.fillText("H", hCenter.x, hCenter.y + 2.8);
    ctx.textAlign = "start";
  } else if (theme === "terrain") {
    // ── 纪念碑绿洲 (Monument Oasis): Low 2-Step Sunken Sandstone Courtyard Plinth (NE) + SW Oasis Basin (zero tall pyramid/sun-orb) ──
    const drawStepTier = (wx: number, wy: number, r: number, z0: number, z1: number, color: string) => {
      const p0 = rig.projectPoint(wx - r, wy + r, z0);
      const p1 = rig.projectPoint(wx + r, wy + r, z0);
      const p2 = rig.projectPoint(wx + r, wy - r, z1);
      const p3 = rig.projectPoint(wx - r, wy - r, z1);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.closePath();
      ctx.fill();
    };
    ctx.save();
    ctx.globalAlpha *= 0.72;
    drawStepTier(neX, neY, 10, 0, 2.2, "rgba(110, 66, 54, 0.62)");
    drawStepTier(neX, neY, 6.2, 2.2, 4.2, "rgba(133, 82, 67, 0.68)");
    ctx.restore();

    // Diamond-shaped Oasis Turquoise Basin & Low Palm Shrub on SW Courtyard Corner
    const bp0 = rig.projectPoint(swX, swY - 9, 0.5);
    const bp1 = rig.projectPoint(swX + 9, swY, 0.5);
    const bp2 = rig.projectPoint(swX, swY + 9, 0.5);
    const bp3 = rig.projectPoint(swX - 9, swY, 0.5);
    ctx.fillStyle = "rgba(20, 184, 166, 0.22)";
    ctx.strokeStyle = "rgba(45, 212, 191, 0.50)";
    ctx.lineWidth = 0.95;
    ctx.beginPath();
    ctx.moveTo(bp0.x, bp0.y);
    ctx.lineTo(bp1.x, bp1.y);
    ctx.lineTo(bp2.x, bp2.y);
    ctx.lineTo(bp3.x, bp3.y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    const palmBase = rig.projectPoint(swX + 4, swY - 2.5, 0.5);
    const palmTop = rig.projectPoint(swX + 6, swY - 3.5, 9.5);
    ctx.strokeStyle = "rgba(124, 76, 56, 0.68)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(palmBase.x, palmBase.y);
    ctx.quadraticCurveTo(palmBase.x + 3, (palmBase.y + palmTop.y) * 0.5, palmTop.x, palmTop.y);
    ctx.stroke();
    ctx.fillStyle = "rgba(20, 184, 166, 0.62)";
    for (const ang of [-2.3, -1.1, 0.1, 1.2, 2.3]) {
      ctx.beginPath();
      ctx.ellipse(
        palmTop.x + Math.cos(ang) * 4.8,
        palmTop.y + Math.sin(ang) * 2.4,
        4.8,
        1.8,
        ang * 0.35,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
  } else {
    // ── 宇宙星轨 (Deep Cosmos / Astral Orrery — Default `maquette`):
    //    Low Ground-Level Astrolabe Calibration Dial (NE) + Muted Slate Shards (SW) (zero tall dish spire or bright orb) ──
    ctx.save();
    ctx.globalAlpha *= 0.72;
    const dialCenter = rig.projectPoint(neX, neY, 1.2);
    const dialAxisA = rig.projectPoint(neX - 8, neY, 1.2);
    const dialAxisB = rig.projectPoint(neX + 8, neY, 1.2);
    ctx.fillStyle = "rgba(30, 41, 59, 0.58)";
    ctx.strokeStyle = "rgba(100, 116, 139, 0.52)";
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.ellipse(dialCenter.x, dialCenter.y, 8.5, 4.6, -0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = "rgba(56, 189, 248, 0.38)";
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(dialAxisA.x, dialAxisA.y);
    ctx.lineTo(dialAxisB.x, dialAxisB.y);
    ctx.stroke();
    ctx.restore();

    // SW Corner: Low Muted Astral Slate Shard (capped at Z <= 6, no yellow dots)
    const floatZ = 4.5 + Math.sin(animTick * 1.1 + minX * 0.02) * 1.2;
    const ast1 = rig.projectPoint(swX, swY, floatZ);
    ctx.fillStyle = "rgba(56, 189, 248, 0.48)";
    ctx.beginPath();
    ctx.moveTo(ast1.x, ast1.y - 4.5);
    ctx.lineTo(ast1.x + 3.8, ast1.y);
    ctx.lineTo(ast1.x, ast1.y + 4.5);
    ctx.lineTo(ast1.x - 3.8, ast1.y);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

export interface TerritoryCaptionLayout3D {
  hdrMinX: number;
  hdrMinY: number;
  hdrW: number;
  hdrH: number;
  maxTitleW: number;
  fittedTitle: string;
  titleW: number;
  badgeText: string;
  badgeW: number;
  pillW: number;
  originX: number;
  originY: number;
  tx: number;
  ty: number;
  bx: number;
  by: number;
  localMinX: number;
  localMaxX: number;
  localMinY: number;
  localMaxY: number;
  headerWx: number;
  headerWy: number;
  headerWw: number;
  headerWh: number;
}

/**
 * Computes the exact 2D canvas affine basis `(originX, originY, tx, ty, bx, by)` and local pill
 * bounds `[localMinX .. localMaxX] × [localMinY .. localMaxY]` used by `drawMinimalTerritoryCaption3D`
 * and `hitTestTerritoryHeaderBox` so rendering and pointer hit-testing share a single 0.00px-drift frame.
 */
export function computeTerritoryCaptionLayout3D(
  ctx: CanvasRenderingContext2D | null,
  minX: number,
  minY: number,
  maxX: number,
  rig: KeystaveCameraRig3D,
  title: string,
  nodeCount: number,
): TerritoryCaptionLayout3D {
  const localW = Math.max(220, maxX - minX);
  const hdrMinX = minX + 22;
  const hdrMinY = minY + 16;
  const hdrW = Math.max(120, localW - 44);
  const hdrH = 26;
  const maxTitleW = Math.max(60, hdrW - 64);

  let fittedTitle = title;
  let titleW = Math.min(maxTitleW, Math.max(24, title.length * 9));
  const badgeText = `· ${nodeCount}`;
  let badgeW = Math.max(18, badgeText.length * 6.2);

  if (ctx) {
    ctx.save();
    ctx.font = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    fittedTitle = truncateTextToWidth(ctx, title, maxTitleW);
    titleW = ctx.measureText(fittedTitle).width;
    ctx.font = `500 10px "JetBrains Mono", "SF Mono", monospace`;
    badgeW = ctx.measureText(badgeText).width;
    ctx.restore();
  }

  const pillW = Math.min(hdrW + 8, Math.max(64, Math.ceil(19 + titleW + badgeW + 12)));
  const basisSpanX = Math.max(80, Math.min(hdrW, pillW));

  const pOrigin = rig.projectPoint(hdrMinX, hdrMinY, 0.5);
  const pRight = rig.projectPoint(hdrMinX + basisSpanX, hdrMinY, 0.5);
  const pDown = rig.projectPoint(hdrMinX, hdrMinY + hdrH, 0.5);
  const tx = (pRight.x - pOrigin.x) / basisSpanX;
  const ty = (pRight.y - pOrigin.y) / basisSpanX;
  const bx = (pDown.x - pOrigin.x) / hdrH;
  const by = (pDown.y - pOrigin.y) / hdrH;

  const localMinX = -7;
  const localMaxX = -4 + pillW + 3;
  const localMinY = -2;
  const localMaxY = 26.5;

  const c0x = pOrigin.x + tx * localMinX + bx * localMinY;
  const c0y = pOrigin.y + ty * localMinX + by * localMinY;
  const c1x = pOrigin.x + tx * localMaxX + bx * localMinY;
  const c1y = pOrigin.y + ty * localMaxX + by * localMinY;
  const c2x = pOrigin.x + tx * localMaxX + bx * localMaxY;
  const c2y = pOrigin.y + ty * localMaxX + by * localMaxY;
  const c3x = pOrigin.x + tx * localMinX + bx * localMaxY;
  const c3y = pOrigin.y + ty * localMinX + by * localMaxY;

  const headerWx = Math.min(c0x, c1x, c2x, c3x);
  const headerWy = Math.min(c0y, c1y, c2y, c3y);
  const headerWw = Math.max(c0x, c1x, c2x, c3x) - headerWx;
  const headerWh = Math.max(24, Math.max(c0y, c1y, c2y, c3y) - headerWy);

  return {
    hdrMinX,
    hdrMinY,
    hdrW,
    hdrH,
    maxTitleW,
    fittedTitle,
    titleW,
    badgeText,
    badgeW,
    pillW,
    originX: pOrigin.x,
    originY: pOrigin.y,
    tx,
    ty,
    bx,
    by,
    localMinX,
    localMaxX,
    localMinY,
    localMaxY,
    headerWx,
    headerWy,
    headerWw,
    headerWh,
  };
}

/**
 * Minimalist frameless architectural engraving on the top-left of a 3D territory slab (Scheme 3).
 * Replaces bulky boxed header bars with whisper-quiet museum typography projected onto the slab plane.
 */
function drawMinimalTerritoryCaption3D(
  ctx: CanvasRenderingContext2D,
  theme: string,
  minX: number,
  minY: number,
  maxX: number,
  rig: KeystaveCameraRig3D,
  info: TerritoryLayoutInfo,
  nodeCount: number,
  focusAlpha: number,
  isDimmed = false,
  isBeingDragged = false,
) {
  const layout = computeTerritoryCaptionLayout3D(
    ctx,
    minX,
    minY,
    maxX,
    rig,
    info.title,
    nodeCount,
  );

  const isPrinciple = info.kind === "principle";
  const resolveTerritoryDotColor = (th: string): string =>
    statusAccentColor("active", "main", th);
  const dotColor = isDimmed
    ? "#52525B"
    : isPrinciple
      ? "#FBBF24"
      : themeTransitionMix < 0.999 && themeTransitionFrom !== theme
        ? lerpHexColor(
            resolveTerritoryDotColor(themeTransitionFrom),
            resolveTerritoryDotColor(theme),
            themeTransitionMix,
          )
        : resolveTerritoryDotColor(theme);

  const isHeaderHovered =
    !isDimmed && (hoveredTerritoryHeaderId === info.case_id || isBeingDragged);
  ctx.save();
  ctx.transform(layout.tx, layout.ty, layout.bx, layout.by, layout.originX, layout.originY);
  ctx.globalAlpha = isDimmed ? 0.28 : isHeaderHovered ? 1.0 : 0.68 + focusAlpha * 0.32;

  if (isHeaderHovered) {
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = 0.85;
    drawRoundedRect(ctx, -4, 1.5, layout.pillW, 23, 5);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
  ctx.shadowBlur = 4;

  ctx.fillStyle = dotColor;
  ctx.beginPath();
  ctx.arc(4, 13, 2.6, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = isDimmed ? "#71717A" : isHeaderHovered ? "#FFFFFF" : "#FAF9F5";
  ctx.font = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  ctx.fillText(layout.fittedTitle, 13, 17);

  ctx.fillStyle = isDimmed ? "rgba(113, 113, 122, 0.65)" : "rgba(226, 232, 240, 0.82)";
  ctx.font = `500 10px "JetBrains Mono", "SF Mono", monospace`;
  ctx.fillText(layout.badgeText, 19 + layout.titleW, 16.5);

  ctx.restore();
}

export type SwimlaneCaptionLayout3D = TerritoryCaptionLayout3D;

/**
 * Computes the exact 2D canvas affine basis `(originX, originY, tx, ty, bx, by)` projected onto
 * the counterfactual swimlane plane (`Z = 1.2`) and local pill bounds `[localMinX .. localMaxX] × [localMinY .. localMaxY]`
 * so What-If swimlane titles tilt identically with the 3D swimlane deck and share a 0.00px-drift hit-test frame
 * with `hitTestSwimlaneHeaderBox`.
 */
export function computeSwimlaneCaptionLayout3D(
  ctx: CanvasRenderingContext2D | null,
  minX: number,
  minY: number,
  maxX: number,
  rig: KeystaveCameraRig3D,
  title: string,
  badgeText: string,
): SwimlaneCaptionLayout3D {
  const localW = Math.max(180, maxX - minX);
  const hdrMinX = minX + 16;
  const hdrMinY = minY + 10;
  const hdrW = Math.max(110, localW - 32);
  const hdrH = 26;

  let badgeW = Math.max(18, badgeText.length * 6.2);
  if (ctx) {
    ctx.save();
    ctx.font = `500 10px "JetBrains Mono", "SF Mono", monospace`;
    badgeW = ctx.measureText(badgeText).width;
    ctx.restore();
  }

  const maxTitleW = Math.max(48, hdrW - badgeW - 34);
  let fittedTitle = title;
  let titleW = Math.min(maxTitleW, Math.max(24, title.length * 9));

  if (ctx) {
    ctx.save();
    ctx.font = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    fittedTitle = truncateTextToWidth(ctx, title, maxTitleW);
    titleW = ctx.measureText(fittedTitle).width;
    ctx.restore();
  }

  const pillW = Math.min(hdrW + 8, Math.max(64, Math.ceil(19 + titleW + badgeW + 12)));
  const basisSpanX = Math.max(80, Math.min(hdrW, pillW));

  const pOrigin = rig.projectPoint(hdrMinX, hdrMinY, 1.2);
  const pRight = rig.projectPoint(hdrMinX + basisSpanX, hdrMinY, 1.2);
  const pDown = rig.projectPoint(hdrMinX, hdrMinY + hdrH, 1.2);
  const tx = (pRight.x - pOrigin.x) / basisSpanX;
  const ty = (pRight.y - pOrigin.y) / basisSpanX;
  const bx = (pDown.x - pOrigin.x) / hdrH;
  const by = (pDown.y - pOrigin.y) / hdrH;

  const localMinX = -7;
  const localMaxX = -4 + pillW + 3;
  const localMinY = -2;
  const localMaxY = 26.5;

  const c0x = pOrigin.x + tx * localMinX + bx * localMinY;
  const c0y = pOrigin.y + ty * localMinX + by * localMinY;
  const c1x = pOrigin.x + tx * localMaxX + bx * localMinY;
  const c1y = pOrigin.y + ty * localMaxX + by * localMinY;
  const c2x = pOrigin.x + tx * localMaxX + bx * localMaxY;
  const c2y = pOrigin.y + ty * localMaxX + by * localMaxY;
  const c3x = pOrigin.x + tx * localMinX + bx * localMaxY;
  const c3y = pOrigin.y + ty * localMinX + by * localMaxY;

  const headerWx = Math.min(c0x, c1x, c2x, c3x);
  const headerWy = Math.min(c0y, c1y, c2y, c3y);
  const headerWw = Math.max(c0x, c1x, c2x, c3x) - headerWx;
  const headerWh = Math.max(24, Math.max(c0y, c1y, c2y, c3y) - headerWy);

  return {
    hdrMinX,
    hdrMinY,
    hdrW,
    hdrH,
    maxTitleW,
    fittedTitle,
    titleW,
    badgeText,
    badgeW,
    pillW,
    originX: pOrigin.x,
    originY: pOrigin.y,
    tx,
    ty,
    bx,
    by,
    localMinX,
    localMaxX,
    localMinY,
    localMaxY,
    headerWx,
    headerWy,
    headerWw,
    headerWh,
  };
}

/**
 * Architectural planar engraving for a 3D What-If counterfactual swimlane (`Z = 1.2`),
 * matching `drawMinimalTerritoryCaption3D` typography (`600 12px Plus Jakarta Sans` + `2.6px` accent dot +
 * `500 10px JetBrains Mono` metadata) and tilting seamlessly with the swimlane plane.
 */
function drawMinimalSwimlaneCaption3D(
  ctx: CanvasRenderingContext2D,
  layout: SwimlaneCaptionLayout3D,
  wiToken: { accentHex: string; textHex: string; badgeBg: string; badgeBorder: string },
  focusAlpha: number,
  isHovered = false,
  isDimmed = false,
  isBeingDragged = false,
) {
  const isHeaderActive = !isDimmed && (isHovered || isBeingDragged);
  ctx.save();
  ctx.transform(layout.tx, layout.ty, layout.bx, layout.by, layout.originX, layout.originY);
  ctx.globalAlpha = isDimmed ? 0.28 : isHeaderActive ? 1.0 : 0.72 + focusAlpha * 0.28;

  if (isHeaderActive) {
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.fillStyle = wiToken.badgeBg;
    ctx.strokeStyle = wiToken.accentHex;
    ctx.lineWidth = 0.9;
    drawRoundedRect(ctx, -4, 1.5, layout.pillW, 23, 5);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
  ctx.shadowBlur = 4;

  ctx.fillStyle = isDimmed ? "#52525B" : wiToken.accentHex;
  ctx.beginPath();
  ctx.arc(4, 13, 2.6, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = isDimmed ? "#71717A" : isHeaderActive ? "#FFFFFF" : "#FAF9F5";
  ctx.font = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  ctx.fillText(layout.fittedTitle, 13, 17);

  ctx.fillStyle = isDimmed ? "rgba(113, 113, 122, 0.65)" : wiToken.textHex;
  ctx.font = `500 10px "JetBrains Mono", "SF Mono", monospace`;
  ctx.fillText(layout.badgeText, 19 + layout.titleW, 16.5);

  ctx.restore();
}

/**
 * De-noised floating micro-caption below a 3D node sculpture (Scheme 3):
 * - At rest (`expandMix -> 0.0`): ultra-clean pill capsule with status dot + concise 1-line title.
 * - On hover/focus (`expandMix -> 1.0`): smoothly expands & cross-fades into a zoom-compensated
 *   inspection card (`computeAdaptiveDetailCardScale`) displaying `#id · TYPE · L<layer> · @date`,
 *   full wrapped `content` (no truncation), `STATUS` badge, connected edge count, `@source` citations,
 *   and `case_id · L<line>`, guaranteed to be clearly readable at any canvas zoom level.
 */
function drawNodeSandboxCaption3D(
  ctx: CanvasRenderingContext2D,
  theme: string,
  item: {
    topX: number;
    topY: number;
    node: NodeSpatialLayout;
    effectiveStatus: string;
    smoothAccent?: string;
    expandMix?: number;
    nodeWeight?: number;
  },
  cleanId: string,
  isFocused: boolean,
  isHighlightedEntity: boolean,
  isDimmed = false,
  viewportW = 1280,
  viewportH = 800,
  targetSourceChipHitBoxes: WorldSourceChipHitBox[] = [],
  pivotBranches: WhatIfBranchDetail[] = [],
  targetWhatIfChipHitBoxes: WorldWhatIfChipHitBox[] = [],
  targetPluginChipHitBoxes: WorldPluginChipHitBox[] = [],
) {
  const accent = isDimmed
    ? "#52525B"
    : (item.smoothAccent ?? statusAccentColor(item.effectiveStatus, item.node.branch_id, theme));
  const bx = item.topX;
  const by = item.topY;
  const nodeW = Math.max(0, Math.min(1, item.nodeWeight ?? 0));
  const rawExpand = isDimmed
    ? 0.0
    : (item.expandMix ?? (isFocused || isHighlightedEntity ? 1.0 : 0.0));
  const smoothExpand = rawExpand * rawExpand * (3 - 2 * rawExpand);

  const isWhatIfNode = item.node.branch_id !== "main";
  const wiToken = isWhatIfNode ? getWhatIfBranchVisualToken(item.node.branch_id) : null;
  const wiSelfBadgeText = wiToken ? `⑂ ${wiToken.shortLabel.slice(0, 8)}` : "";

  // Measure rest pill dimensions
  const maxRestTextW = Math.round(104 + nodeW * 24);
  ctx.font = `${nodeW > 0.55 ? 600 : 500} ${(10.3 + nodeW * 0.8).toFixed(1)}px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  const shortLine = wrapCjkTextCached(ctx, item.node.content, maxRestTextW, 1)[0] ?? `#${cleanId}`;
  const textW = Math.min(maxRestTextW, ctx.measureText(shortLine).width);
  const wiBadgeExtraW = isWhatIfNode ? 52 : pivotBranches.length > 0 ? 32 : 0;
  const pillW = Math.max(58, textW + 24 + wiBadgeExtraW);
  const pillH = Math.round(20.5 + nodeW * 2.0);

  if (smoothExpand <= 0.01) {
    // Whisper-quiet floating museum pill at rest (weighted by structural centrality)
    const pillX = bx - pillW * 0.5;
    const pillY = by + 13;

    ctx.fillStyle = isDimmed
      ? "rgba(12, 12, 16, 0.68)"
      : theme === "glass"
        ? "rgba(10, 20, 35, 0.90)"
        : theme === "tabletop"
          ? "rgba(7, 10, 22, 0.92)"
          : theme === "terrain"
            ? "rgba(28, 19, 38, 0.84)"
            : "rgba(10, 15, 32, 0.84)";
    ctx.strokeStyle = isDimmed
      ? "rgba(113, 113, 122, 0.14)"
      : isWhatIfNode && wiToken
        ? wiToken.badgeBorder
        : nodeW > 0.55
          ? hexToRgba(accent, 0.28 + nodeW * 0.26)
          : theme === "tabletop"
            ? "rgba(6, 182, 212, 0.26)"
            : theme === "glass"
              ? "rgba(16, 185, 129, 0.22)"
              : `rgba(255, 255, 255, ${(0.09 + nodeW * 0.12).toFixed(3)})`;
    ctx.lineWidth = isWhatIfNode ? 1.15 : 0.82 + nodeW * 0.45;
    drawRoundedRect(ctx, pillX, pillY, pillW, pillH, pillH * 0.5);
    ctx.fill();
    if (!isDimmed && isWhatIfNode && wiToken) {
      ctx.fillStyle = wiToken.laneFill;
      ctx.fill();
      ctx.save();
      ctx.setLineDash([4.5, 2.5]);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.stroke();
    }

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(pillX + 9, pillY + pillH * 0.5, 2.4 + nodeW * 1.35, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = isDimmed
      ? "#71717A"
      : item.effectiveStatus === "falsified"
        ? "#94A3B8"
        : `rgba(248, 250, 252, ${(0.84 + nodeW * 0.16).toFixed(3)})`;
    ctx.fillText(shortLine, pillX + 16, pillY + pillH * 0.68);

    if (isWhatIfNode && wiToken) {
      const wiW = 46;
      const wiX = pillX + pillW - wiW - 5;
      const wiY = pillY + (pillH - 13) * 0.5;
      ctx.fillStyle = isDimmed ? "rgba(113, 113, 122, 0.16)" : wiToken.badgeBg;
      drawRoundedRect(ctx, wiX, wiY, wiW, 13, 4);
      ctx.fill();
      ctx.fillStyle = isDimmed ? "#71717A" : wiToken.textHex;
      ctx.font = `600 8px "JetBrains Mono", "SF Mono", monospace`;
      ctx.fillText(wiSelfBadgeText, wiX + 3.5, wiY + 9.5);
    } else if (pivotBranches.length > 0) {
      const firstToken = getWhatIfBranchVisualToken(pivotBranches[0].branch_id);
      const wiX = pillX + pillW - 31;
      const wiY = pillY + (pillH - 13) * 0.5;
      ctx.fillStyle = isDimmed ? "rgba(113, 113, 122, 0.16)" : firstToken.badgeBg;
      drawRoundedRect(ctx, wiX, wiY, 26, 13, 4);
      ctx.fill();
      ctx.fillStyle = isDimmed ? "#71717A" : firstToken.textHex;
      ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
      ctx.fillText(`⑂ ${pivotBranches.length}`, wiX + 4, wiY + 9.5);
      if (!isDimmed) {
        targetWhatIfChipHitBoxes.push({
          key: `whatif-pill-3d::${cleanId}`,
          node_id: cleanId,
          branch_id: pivotBranches[0].branch_id,
          action: "switch-branch",
          wx: wiX,
          wy: wiY,
          ww: 26,
          wh: 13,
        });
      }
    }
    return;
  }

  // Measure full expanded multi-line card dimensions in fixed logical units (zero reflow jitter!)
  const plateTargetW = 288;
  ctx.font = `450 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  const fullLines = wrapCjkTextCached(ctx, item.node.content, plateTargetW - 24, 6);
  const linkedSources = resolveNodeLinkedSources(item.node);
  const sourcesBlockH = computeLinkedSourcesBlockHeight(linkedSources.length);
  const whatIfBlockH = 24;
  const pluginChips = pluginHost?.evaluateCardActionChips(item.node) ?? [];
  const pluginChipsH = computePluginChipsBlockHeight(pluginChips.length);
  const lineH = 16.5;
  const plateTargetH = Math.max(
    76,
    30 + fullLines.length * lineH + sourcesBlockH + whatIfBlockH + pluginChipsH + 26,
  );

  // Smoothly interpolate card box & corner radius from compact rest pill to full inspection card
  const curW = pillW + (plateTargetW - pillW) * smoothExpand;
  const curH = pillH + (plateTargetH - pillH) * smoothExpand;
  const curR = 10.5 + (8.0 - 10.5) * smoothExpand;

  // Apply zoom-compensating local scale & viewport clamping so expanded details are always crisp
  const localScale = computeAdaptiveDetailCardScale(zoom, smoothExpand);
  const worldCardW = curW * localScale;
  const worldCardH = curH * localScale;
  const clamped = clampExpandedCardBoxInWorld(
    bx,
    by + 13,
    worldCardW,
    worldCardH,
    smoothExpand,
    viewportW,
    viewportH,
  );

  // Subtle leader tether from 3D sculpture plinth to expanded detail plaque
  if (smoothExpand > 0.08) {
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.globalAlpha = smoothExpand * 0.48;
    ctx.lineWidth = Math.max(1, 1.15 / Math.max(0.35, zoom));
    ctx.beginPath();
    ctx.moveTo(bx, by + 6);
    ctx.lineTo(clamped.centerX, clamped.topY);
    ctx.stroke();
    ctx.restore();
  }

  ctx.save();
  ctx.translate(clamped.centerX, clamped.topY);
  ctx.scale(localScale, localScale);
  const curX = -curW * 0.5;
  const curY = 0;

  // Soft elevation shadow beneath expanding inspection plaque (boosted when focused over overlapping entity cards)
  ctx.fillStyle = `rgba(0, 0, 0, ${(isFocused ? 0.42 + smoothExpand * 0.42 : 0.20 + smoothExpand * 0.42).toFixed(3)})`;
  drawRoundedRect(ctx, curX + 1.5, curY + (isFocused ? 5.5 : 4.0), curW, curH, curR);
  ctx.fill();

  const cardSurfaceAlpha = isFocused ? 0.99 : 0.84 + smoothExpand * 0.14;
  ctx.fillStyle =
    theme === "glass"
      ? `rgba(14, 26, 44, ${(isFocused ? 0.99 : 0.82 + smoothExpand * 0.15).toFixed(3)})`
      : theme === "tabletop"
        ? `rgba(9, 12, 26, ${(isFocused ? 0.99 : 0.85 + smoothExpand * 0.13).toFixed(3)})`
        : theme === "terrain"
          ? `rgba(26, 18, 36, ${(isFocused ? 0.99 : 0.84 + smoothExpand * 0.13).toFixed(3)})`
          : `rgba(10, 15, 32, ${cardSurfaceAlpha.toFixed(3)})`;
  ctx.strokeStyle =
    smoothExpand > 0.2 ? accent : isWhatIfNode && wiToken ? wiToken.badgeBorder : "rgba(255, 255, 255, 0.18)";
  ctx.lineWidth = (isFocused ? 1.35 : 0.85) + smoothExpand * 0.55;
  drawRoundedRect(ctx, curX, curY, curW, curH, curR);
  ctx.fill();
  if (isWhatIfNode && wiToken) {
    ctx.fillStyle = wiToken.laneFill;
    ctx.fill();
    ctx.save();
    ctx.setLineDash([6, 3.5]);
    ctx.stroke();
    ctx.restore();
  } else {
    ctx.stroke();
  }

  // Clip inner contents during smooth 0 -> 1 expansion / 1 -> 0 collapse
  drawRoundedRect(ctx, curX, curY, curW, curH, curR);
  ctx.clip();

  // Cross-fade out rest pill text during early expansion
  if (smoothExpand < 0.45) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - smoothExpand * 2.3);
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(curX + 9, curY + 10.5, 2.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(248, 250, 252, 0.92)";
    ctx.font = `500 10.5px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    ctx.fillText(shortLine, curX + 16, curY + 14.2);
    ctx.restore();
  }

  // Cross-fade in full multi-line node inspection content
  if (smoothExpand > 0.15) {
    const contentAlpha = Math.min(1.0, (smoothExpand - 0.15) / 0.85);
    ctx.save();
    ctx.globalAlpha = contentAlpha;

    // 1) Top Header Band: Status Dot + #id + TYPE · L<layer> + @event_time
    ctx.fillStyle = "rgba(255, 255, 255, 0.045)";
    ctx.fillRect(curX, curY, curW, 24);

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(curX + 11, curY + 12, 3.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#FAF9F5";
    ctx.font = `600 10.5px "JetBrains Mono", "SF Mono", monospace`;
    ctx.fillText(`#${cleanId}`, curX + 19, curY + 15.8);

    const idW = ctx.measureText(`#${cleanId}`).width;
    ctx.fillStyle = "#94A3B8";
    ctx.font = `500 9.5px "JetBrains Mono", "SF Mono", "PingFang SC", monospace`;
    const activeProjMode3d =
      SNAP?.projects.find((p) => p.project_id === SNAP?.active_project_id)?.mode ?? "decision_os";
    const resolvedType3d =
      currentLang === "zh"
        ? resolveChineseNodeTypeLabel(item.node.node_type, activeProjMode3d)
        : item.node.node_type.toUpperCase();
    ctx.fillText(
      `${resolvedType3d} · L${item.node.layer}`,
      curX + 25 + idW,
      curY + 15.8,
    );

    const dateStr = item.node.event_time || item.node.recorded_at || "";
    if (dateStr) {
      const dw = ctx.measureText(dateStr).width;
      ctx.fillStyle = "#94A3B8";
      ctx.fillText(dateStr, curX + curW - dw - 11, curY + 15.8);
    }

    // 2) Full Multi-Line Wrapped Body Content (No 1-line truncation!)
    ctx.fillStyle = item.effectiveStatus === "falsified" ? "#94A3B8" : "#F8FAFC";
    ctx.font = `450 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    fullLines.forEach((ln, idx) => {
      const ly = curY + 40 + idx * lineH;
      ctx.fillText(ln, curX + 12, ly);
    });

    // 2.5) Clickable @source Citation Pills (click to open in Document Preview right drawer)
    const sourcesTopY = curY + 34 + fullLines.length * lineH;
    if (smoothExpand > 0.25 && linkedSources.length > 0) {
      drawExpandedCardLinkedSources(
        ctx,
        cleanId,
        item.node.case_id,
        linkedSources,
        curX,
        sourcesTopY,
        curW,
        clamped.centerX,
        clamped.topY,
        localScale,
        smoothExpand,
        !isDimmed,
        targetSourceChipHitBoxes,
      );
    }

    // 2.6) Clickable What-If Counterfactual Action Chip
    if (smoothExpand > 0.25) {
      const whatIfTopY = sourcesTopY + sourcesBlockH;
      drawExpandedCardWhatIfChip(
        ctx,
        cleanId,
        item.node.branch_id,
        pivotBranches,
        curX,
        whatIfTopY,
        curW,
        clamped.centerX,
        clamped.topY,
        localScale,
        smoothExpand,
        !isDimmed,
        targetWhatIfChipHitBoxes,
      );

      const pluginChipsTopY = whatIfTopY + whatIfBlockH;
      ctx.save();
      ctx.globalAlpha = Math.min(1.0, (smoothExpand - 0.25) / 0.75);
      drawExpandedCardPluginChips(
        ctx,
        item.node,
        curX,
        pluginChipsTopY,
        curW,
        clamped.centerX,
        clamped.topY,
        localScale,
        smoothExpand,
        !isDimmed,
        targetPluginChipHitBoxes,
      );
      ctx.restore();
    }

    // 3) Bottom Metadata Footer: STATUS · Edge Degree · @source Citations · Case & Line
    const footY = curY + plateTargetH - 8;
    const deg = computeNodeDegreeStats(cleanId);
    ctx.fillStyle = accent;
    ctx.font = `600 9.5px "JetBrains Mono", "SF Mono", monospace`;
    const statusText = `${item.effectiveStatus.toUpperCase()} · ${deg.total}E`;
    ctx.fillText(statusText, curX + 12, footY);

    const srcCount = linkedSources.length;
    let rightOffset = curX + curW - 11;
    const locLabel = `${item.node.case_id.slice(0, 16)} · L${item.node.line_number}`;
    ctx.font = `500 9.2px "JetBrains Mono", "SF Mono", monospace`;
    const locW = ctx.measureText(locLabel).width;
    ctx.fillStyle = "#94A3B8";
    ctx.fillText(locLabel, rightOffset - locW, footY);
    rightOffset -= locW + 6;

    if (srcCount > 0) {
      const srcTag = srcCount > 1 ? `SRC×${srcCount}` : "SRC";
      ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
      const stW = ctx.measureText(srcTag).width + 9;
      ctx.fillStyle = "rgba(129, 140, 248, 0.22)";
      drawRoundedRect(ctx, rightOffset - stW, footY - 10, stW, 13, 3.5);
      ctx.fill();
      ctx.fillStyle = "#A5B4FC";
      ctx.fillText(srcTag, rightOffset - stW + 4.5, footY - 0.5);
      rightOffset -= stW + 5;
    }

    if (isWhatIfNode && wiToken) {
      const wiSelfTag = `⑂ ${wiToken.shortLabel}`;
      ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
      const wtW = ctx.measureText(wiSelfTag).width + 9;
      ctx.fillStyle = wiToken.badgeBg;
      drawRoundedRect(ctx, rightOffset - wtW, footY - 10, wtW, 13, 3.5);
      ctx.fill();
      ctx.fillStyle = wiToken.textHex;
      ctx.fillText(wiSelfTag, rightOffset - wtW + 4.5, footY - 0.5);
      rightOffset -= wtW + 5;
    } else if (pivotBranches.length > 0) {
      const firstToken = getWhatIfBranchVisualToken(pivotBranches[0].branch_id);
      const wiTag = `⑂ ${pivotBranches.length}`;
      ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
      const wtW = ctx.measureText(wiTag).width + 9;
      ctx.fillStyle = firstToken.badgeBg;
      drawRoundedRect(ctx, rightOffset - wtW, footY - 10, wtW, 13, 3.5);
      ctx.fill();
      ctx.fillStyle = firstToken.textHex;
      ctx.fillText(wiTag, rightOffset - wtW + 4.5, footY - 0.5);
      rightOffset -= wtW + 5;
    }

    const nodeDecorators3d = pluginHost?.evaluateNodeDecorators(item.node) ?? [];
    for (const dec of nodeDecorators3d) {
      const badgeText = dec.badgeText ?? dec.badge?.text;
      const badgeAccent = dec.colorHex ?? dec.badge?.color ?? dec.badge?.accentHex ?? "#C084FC";
      if (badgeText) {
        ctx.save();
        ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
        const bW = ctx.measureText(badgeText).width + 9;
        ctx.fillStyle = dec.badge?.bgColor ?? hexToRgba(badgeAccent, 0.22);
        drawRoundedRect(ctx, rightOffset - bW, footY - 10, bW, 13, 3.5);
        ctx.fill();
        ctx.strokeStyle = dec.badge?.borderColor ?? hexToRgba(badgeAccent, 0.42);
        ctx.stroke();
        ctx.fillStyle = badgeAccent;
        ctx.fillText(badgeText, rightOffset - bW + 4.5, footY - 0.5);
        rightOffset -= bW + 5;
        ctx.restore();
      }
    }

    ctx.restore();
  }

  ctx.restore();
}

/**
 * Fallback 2D Canvas Territory Slab renderer (used only when WebGL2 is unavailable).
 */
function drawLowPolySandboxIsland(
  ctx: CanvasRenderingContext2D,
  theme: string,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  rig: KeystaveCameraRig3D,
  info: TerritoryLayoutInfo,
  nodeCount: number,
  focusAlpha: number,
  animTick: number,
  isDimmed = false,
  isBeingDragged = false,
) {
  const localW = Math.max(220, maxX - minX);
  const localH = Math.max(160, maxY - minY);
  const maxXClamped = minX + localW;
  const maxYClamped = minY + localH;
  const isPrinciple = info.kind === "principle";
  const slabThickness = 10;
  const basePlateAlpha = isDimmed ? 0.10 : 0.22 + focusAlpha * 0.28;

  const perim3D = buildRoundedRectPerimeter3D(minX, minY, maxXClamped, maxYClamped, 18, 6);
  const topRing = perim3D.map((p) => rig.projectPoint(p.x, p.y, 0));
  const botRing = perim3D.map((p) => rig.projectPoint(p.x, p.y, -slabThickness));
  const shadowRing = perim3D.map((p) =>
    rig.projectPoint(p.x + 6, p.y + 8, -slabThickness - 8),
  );

  const traceProjectedRing = (ring: Array<{ x: number; y: number }>) => {
    if (ring.length === 0) return;
    ctx.beginPath();
    ctx.moveTo(ring[0].x, ring[0].y);
    for (let i = 1; i < ring.length; i++) {
      ctx.lineTo(ring[i].x, ring[i].y);
    }
    ctx.closePath();
  };

  ctx.save();
  ctx.save();
  ctx.globalAlpha = basePlateAlpha * 0.45;
  ctx.fillStyle = "rgba(0, 0, 0, 0.48)";
  traceProjectedRing(shadowRing);
  ctx.fill();
  ctx.restore();

  const resolveWallHex = (t: string) =>
    t === "glass"
      ? "#152338"
      : t === "tabletop"
        ? "#0F172A"
        : t === "terrain"
          ? "#24191E"
          : isPrinciple
            ? "#1E1B4B"
            : "#0F172A";
  const resolveDeckHex = (t: string) =>
    t === "glass"
      ? "#1B273A"
      : t === "tabletop"
        ? "#0B1120"
        : t === "terrain"
          ? "#2A1F24"
          : isPrinciple
            ? "#161B36"
            : "#10172E";

  const wallBaseHex = isDimmed
    ? "#14141A"
    : themeTransitionMix < 0.999 && themeTransitionFrom !== theme
      ? lerpHexColor(resolveWallHex(themeTransitionFrom), resolveWallHex(theme), themeTransitionMix)
      : resolveWallHex(theme);

  ctx.save();
  ctx.globalAlpha = basePlateAlpha * 0.94;
  for (let i = 0; i < perim3D.length; i++) {
    const next = (i + 1) % perim3D.length;
    const nx = (perim3D[i].nx + perim3D[next].nx) * 0.5;
    const ny = (perim3D[i].ny + perim3D[next].ny) * 0.5;
    const dotCam = nx * rig.depthAxis[0] + ny * rig.depthAxis[1];
    if (dotCam < 0.08) {
      const camNx = nx * rig.rightAxis[0] + ny * rig.rightAxis[1];
      const shade = 0.86 + camNx * -0.18;
      const wallColor = shadeHexColor(wallBaseHex, shade);
      ctx.fillStyle = wallColor;
      ctx.strokeStyle = wallColor;
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(topRing[i].x, topRing[i].y);
      ctx.lineTo(topRing[next].x, topRing[next].y);
      ctx.lineTo(botRing[next].x, botRing[next].y);
      ctx.lineTo(botRing[i].x, botRing[i].y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();

  ctx.save();
  ctx.globalAlpha = basePlateAlpha;
  ctx.fillStyle = isDimmed
    ? "#121218"
    : themeTransitionMix < 0.999 && themeTransitionFrom !== theme
      ? lerpHexColor(resolveDeckHex(themeTransitionFrom), resolveDeckHex(theme), themeTransitionMix)
      : resolveDeckHex(theme);
  traceProjectedRing(topRing);
  ctx.fill();
  ctx.strokeStyle = `rgba(255, 255, 255, ${(isDimmed ? 0.04 : 0.09 + focusAlpha * 0.22).toFixed(3)})`;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  drawMinimalTerritoryCaption3D(
    ctx,
    theme,
    minX,
    minY,
    maxXClamped,
    rig,
    info,
    nodeCount,
    focusAlpha,
    isDimmed,
    isBeingDragged,
  );

  void animTick;
  ctx.restore();
}

function computeNodeAnimPhase(cleanId: string): number {
  let h = 2166136261;
  for (let i = 0; i < cleanId.length; i++) {
    h ^= cleanId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 628) * 0.01;
}

/**
 * Fallback 2D Canvas Node Model renderer (used only when WebGL2 is unavailable).
 */
function drawSkeuomorphicLowPolyNodeModel(
  ctx: CanvasRenderingContext2D,
  rig: KeystaveCameraRig3D,
  theme: string,
  item: {
    wx: number;
    wy: number;
    wz: number;
    tileX: number;
    tileY: number;
    topX: number;
    topY: number;
    node: NodeSpatialLayout;
    effectiveStatus: string;
    expandMix?: number;
  },
  cleanId: string,
  isFocused: boolean,
  isHighlightedEntity: boolean,
  animTick: number,
  isDimmed = false,
  viewportW = 1280,
  viewportH = 800,
  targetSourceChipHitBoxes: WorldSourceChipHitBox[] = [],
  pivotBranches: WhatIfBranchDetail[] = [],
  targetWhatIfChipHitBoxes: WorldWhatIfChipHitBox[] = [],
  targetPluginChipHitBoxes: WorldPluginChipHitBox[] = [],
) {
  const { wx, wy, wz } = item;
  const phase = computeNodeAnimPhase(cleanId);
  const archetype = selectNodeMeshArchetype(
    item.node.node_type,
    item.effectiveStatus,
    item.node.layer,
  );
  const asset = resolveThemeNodeMesh(theme, archetype) ?? PREBUILT_3D_NODE_MESHES[archetype];
  const palette = resolveMeshMaterialPalette(
    theme,
    archetype,
    item.effectiveStatus,
    item.node.branch_id,
    !isDimmed && (isFocused || isHighlightedEntity),
  );

  // Soft radial Gaussian contact shadow instead of a hard polygon
  const shadowPt = rig.projectPoint(wx + 2, wy + 3, 0);
  const grad = ctx.createRadialGradient(
    shadowPt.x,
    shadowPt.y,
    2,
    shadowPt.x,
    shadowPt.y,
    28,
  );
  grad.addColorStop(
    0,
    isDimmed
      ? "rgba(0, 0, 0, 0.18)"
      : theme === "glass"
        ? palette.ambientFloorGlow
        : "rgba(0, 0, 0, 0.42)",
  );
  grad.addColorStop(1, "rgba(0, 0, 0, 0.0)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(shadowPt.x, shadowPt.y, 28, 0, Math.PI * 2);
  ctx.fill();

  renderPrebuilt3DMesh(ctx, rig, asset, palette, wx, wy, wz, animTick, phase, 1.0);
  drawNodeSandboxCaption3D(
    ctx,
    theme,
    item,
    cleanId,
    isFocused,
    isHighlightedEntity,
    isDimmed,
    viewportW,
    viewportH,
    targetSourceChipHitBoxes,
    pivotBranches,
    targetWhatIfChipHitBoxes,
    targetPluginChipHitBoxes,
  );
}

function drawSandboxGimbalCompass(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  theme: string,
) {
  // `<canvas>` sits inside `.obsidian-graph-pane`, which already excludes the right drawer width.
  const rightSafeMargin = 16;
  const gx = w - rightSafeMargin - 32;
  const gy = 48;
  const gr = 24;
  gimbalHitRect = { x: gx, y: gy, r: gr + 6 };

  ctx.save();
  ctx.fillStyle = "#0C0C12";
  ctx.strokeStyle =
    theme === "glass" || theme === "terrain"
      ? "rgba(56, 189, 248, 0.36)"
      : "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(gx, gy, gr, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // True 3D Orthonormal CameraRig Basis Axes inside Gimbal
  const rig = activeSandboxCameraRig;
  const xVecX = rig.rightAxis[0] * 14;
  const xVecY = rig.screenDownAxis[0] * 14;
  const yVecX = rig.rightAxis[1] * 14;
  const yVecY = rig.screenDownAxis[1] * 14;
  const zVecY = rig.screenDownAxis[2] * 15 * modeMorph;

  ctx.strokeStyle = "#F43F5E";
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(gx, gy);
  ctx.lineTo(gx + xVecX, gy + xVecY);
  ctx.stroke();

  ctx.strokeStyle = "#10B981";
  ctx.beginPath();
  ctx.moveTo(gx, gy);
  ctx.lineTo(gx + yVecX, gy + yVecY);
  ctx.stroke();

  ctx.strokeStyle = "#38BDF8";
  ctx.beginPath();
  ctx.moveTo(gx, gy);
  ctx.lineTo(gx, gy + zVecY);
  ctx.stroke();

  const degNorm = ((((cameraYaw * 180) / Math.PI) % 360) + 360) % 360;
  ctx.fillStyle = "#A1A1AA";
  ctx.font = `600 9px "JetBrains Mono", "SF Mono", monospace`;
  ctx.textAlign = "center";
  ctx.fillText(
    activeViewMode === "3d" ? `3D ${Math.round(degNorm)}°` : "2D FLOW",
    gx,
    gy + gr + 11,
  );
  ctx.textAlign = "start";
  ctx.restore();
}

export function statusAccentColor(status: string, branchId: string, theme = "maquette"): string {
  if (status === "falsified") return "#F43F5E";
  if (status === "stale") return "#F59E0B";
  if (branchId && branchId !== "main") return getWhatIfBranchVisualToken(branchId).accentHex;
  if (theme === "maquette") return "#38BDF8"; // Deep Cosmos: Astral Cyan-Blue
  if (theme === "tabletop") return "#06B6D4"; // Cyber Metropolis: Electric Neon Cyan
  if (theme === "terrain") return "#14B8A6"; // Monument Oasis: Oasis Turquoise-Jade
  return "#10B981"; // Celestial Sky (`glass`): Serene Celadon-Emerald
}

function evalCubicBezier(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  tVal: number,
): { x: number; y: number } {
  const mt = 1 - tVal;
  const x =
    mt * mt * mt * x0 + 3 * mt * mt * tVal * x1 + 3 * mt * tVal * tVal * x2 + tVal * tVal * tVal * x3;
  const y =
    mt * mt * mt * y0 + 3 * mt * mt * tVal * y1 + 3 * mt * tVal * tVal * y2 + tVal * tVal * tVal * y3;
  return { x, y };
}

/**
 * Memoized CJK text wrapper at fixed logical width -> 100% prevents line-break oscillation during zoom!
 */
function wrapCjkTextCached(
  ctx: CanvasRenderingContext2D,
  text: string,
  logicalMaxWidth: number,
  maxLines: number,
): string[] {
  const cacheKey = `${text}::${logicalMaxWidth}::${maxLines}`;
  const cached = textWrapCache.get(cacheKey);
  if (cached) return cached;

  const lines: string[] = [];
  let current = "";
  for (const ch of text) {
    const test = current + ch;
    if (ctx.measureText(test).width > logicalMaxWidth && current.length > 0) {
      lines.push(current);
      if (lines.length >= maxLines) {
        const last = lines[lines.length - 1];
        lines[lines.length - 1] = `${last.slice(0, Math.max(1, last.length - 1))}…`;
        textWrapCache.set(cacheKey, lines);
        return lines;
      }
      current = ch;
    } else {
      current = test;
    }
  }
  if (current) {
    lines.push(current);
  }
  textWrapCache.set(cacheKey, lines);
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ── Item 1: Real-Width Content Container Drawer & Persistent Top-Right Toggle Interactions ──
function initPureDocumentDrawerInteractions() {
  const editorPane = document.getElementById("obsidian-editor-pane");
  const gripEl = editorPane?.querySelector<HTMLElement>(".drawer-edge-grip") ?? null;
  const collapsePeekBtn = document.getElementById("drawer-collapse-peek-btn");
  const fullPreviewBtn = document.getElementById("drawer-full-preview-btn");
  const topRightToggleBtn = document.getElementById("toggle-right-drawer-btn");

  const clearRightDrawerHoverCloseTimer = () => {
    if (rightDrawerHoverCloseTimer) {
      clearTimeout(rightDrawerHoverCloseTimer);
      rightDrawerHoverCloseTimer = null;
    }
  };

  const scheduleRightDrawerHoverClose = () => {
    clearRightDrawerHoverCloseTimer();
    if (!rightDrawerState.hoverOpen || rightDrawerState.hoverClickedInside) return;
    rightDrawerHoverCloseTimer = setTimeout(() => {
      rightDrawerHoverCloseTimer = null;
      applyRightDrawerState("hover_leave_timeout");
    }, 150);
  };

  if (topRightToggleBtn) {
    topRightToggleBtn.addEventListener("mouseenter", () => {
      clearRightDrawerHoverCloseTimer();
      if (!suppressRightDrawerHoverUntilLeave && activeStageMode === "canvas" && canvasDrawerState === "closed") {
        applyRightDrawerState("hover_enter", false);
      }
      showRightDrawerToggleTooltip();
    });
    topRightToggleBtn.addEventListener("mouseleave", () => {
      suppressRightDrawerHoverUntilLeave = false;
      hideRightDrawerToggleTooltip();
      scheduleRightDrawerHoverClose();
    });
    topRightToggleBtn.onclick = (ev) => {
      ev.stopPropagation();
      toggleRightDrawer();
      showRightDrawerToggleTooltip();
    };
  }

  if (editorPane) {
    // `false` while a width drag is in flight: the trailing click must not toggle the drawer.
    let suppressDrawerClick = false;

    editorPane.addEventListener("mouseenter", () => {
      clearRightDrawerHoverCloseTimer();
    });
    editorPane.addEventListener("mouseleave", () => {
      scheduleRightDrawerHoverClose();
    });

    // Capture-phase inside click/mousedown: when the drawer is hover-shown, clicking anywhere inside
    // `#obsidian-editor-pane` locks it open in `lastExpandMode` so mouse-leave no longer closes it.
    editorPane.addEventListener(
      "mousedown",
      () => {
        clearRightDrawerHoverCloseTimer();
        if (rightDrawerState.hoverOpen) {
          applyRightDrawerState("click_inside");
        }
      },
      true,
    );
    editorPane.addEventListener(
      "click",
      () => {
        clearRightDrawerHoverCloseTimer();
        if (rightDrawerState.hoverOpen) {
          applyRightDrawerState("click_inside");
        }
      },
      true,
    );

    // A click on the expanded container's left drag grip collapses it to `closed` only in `temporary` mode
    // (in `pinned` mode, closing requires manually clicking `#toggle-right-drawer-btn`).
    editorPane.addEventListener("click", (ev) => {
      if (suppressDrawerClick) {
        suppressDrawerClick = false;
        return;
      }
      if (activeStageMode !== "canvas") return;
      if (canvasDrawerState !== "expanded") {
        ev.stopPropagation();
        expandRightDrawer();
        return;
      }
      if (
        rightDrawerState.expandMode === "temporary" &&
        ev.clientX - editorPane.getBoundingClientRect().left <= DRAWER_GRIP_HIT_ZONE
      ) {
        ev.stopPropagation();
        closeRightDrawer();
      }
    });

    // ── Drag-resizable width (300-920px) with live collapse snapping ──
    let dragStartClientX = 0;
    let dragStartWidth = 0;
    let dragMoved = false;

    const hitDrawerResizeZone = (clientX: number): boolean => {
      if (activeStageMode !== "canvas") return false;
      if (canvasDrawerState !== "expanded") return false;
      return clientX - editorPane.getBoundingClientRect().left <= DRAWER_GRIP_HIT_ZONE;
    };

    editorPane.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0 || !hitDrawerResizeZone(ev.clientX)) return;
      ev.preventDefault();
      suppressDrawerClick = false; // a fresh gesture always clears a stale drag trail
      isResizingDrawer = true;
      dragMoved = false;
      dragStartClientX = ev.clientX;
      dragStartWidth = canvasDrawerVisibleWidth();
      editorPane.setAttribute("data-drawer-resizing", "true");
      document.body.classList.add("ks-drawer-resizing");
    });

    window.addEventListener("mousemove", (ev) => {
      if (!isResizingDrawer) return;
      const deltaX = dragStartClientX - ev.clientX; // dragging left widens the drawer
      if (!dragMoved && Math.abs(deltaX) < 3) return;
      dragMoved = true;
      document.body.classList.add("ks-drawer-resizing");
      const nextWidth = Math.max(0, Math.min(canvasDrawerMaxWidth(), dragStartWidth + deltaX));
      const staysExpanded =
        canvasDrawerState === "expanded" ? nextWidth >= DRAWER_MIN_WIDTH : nextWidth >= DRAWER_EXPAND_AT;
      if (staysExpanded) {
        if (canvasDrawerState !== "expanded") expandRightDrawer();
        applyCanvasDrawerWidth(nextWidth);
      } else if (rightDrawerState.expandMode === "temporary") {
        if (canvasDrawerState !== "closed") closeRightDrawer();
      } else {
        applyCanvasDrawerWidth(DRAWER_MIN_WIDTH);
      }
    });

    window.addEventListener("mouseup", () => {
      if (!isResizingDrawer) return;
      isResizingDrawer = false;
      editorPane.removeAttribute("data-drawer-resizing");
      document.body.classList.remove("ks-drawer-resizing");
      if (!dragMoved) return;
      // A finished width drag swallows the click that follows `mouseup`.
      suppressDrawerClick = true;
      saveRightDrawerStateToStorage();
      requestAnimationFrame(() => editorView?.requestMeasure());
    });

    // Highlight the left border only when hovering directly over the 8px left border / drag grip zone.
    gripEl?.addEventListener("mouseenter", () => {
      editorPane.setAttribute("data-grip-hover", "true");
    });
    gripEl?.addEventListener("mouseleave", () => {
      editorPane.removeAttribute("data-grip-hover");
    });

    // Double-clicking the grip restores the default 560px container (mirrors the left sidebar handle).
    gripEl?.addEventListener("dblclick", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      applyCanvasDrawerWidth(DRAWER_DEFAULT_WIDTH);
      saveRightDrawerStateToStorage();
      requestAnimationFrame(() => editorView?.requestMeasure());
    });
  }

  // Outside-click dismissal for `temporary` expand mode (or unpinned hover preview):
  // Clicking outside `#obsidian-editor-pane` and `#toggle-right-drawer-btn` automatically closes the drawer
  // when in `temporary` mode, while `pinned` mode requires manually clicking `#toggle-right-drawer-btn`.
  document.addEventListener(
    "mousedown",
    (ev) => {
      if (activeStageMode !== "canvas" || canvasDrawerState !== "expanded") return;
      if (rightDrawerState.expandMode !== "temporary" && !rightDrawerState.hoverOpen) return;
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      if (editorPane?.contains(target) || topRightToggleBtn?.contains(target)) return;
      if (
        target.closest("#ks-custom-select-portal") ||
        target.closest(".ks-modal-backdrop") ||
        target.closest("#stage-toggle-preview") ||
        target.closest("#vault-file-list .tree-item") ||
        target.closest("#sidebar-mutation-list .mutation-card:not(.mut-undo-btn)") ||
        target.closest(".ks-plugin-list-card") ||
        target.closest("#aeon-scrubber-dock") ||
        target.closest("#canvas-zoom-hud") ||
        target.closest(".pane-tab-bar") ||
        target.closest(".proj-doc-card-slot")
      ) {
        return;
      }
      clearRightDrawerHoverCloseTimer();
      applyRightDrawerState("click_outside");
    },
    true,
  );

  if (collapsePeekBtn) {
    collapsePeekBtn.onclick = (ev) => {
      ev.stopPropagation();
      closeRightDrawer({ exitPreviewToCanvas: true });
    };
  }

  if (fullPreviewBtn) {
    fullPreviewBtn.onclick = (ev) => {
      ev.stopPropagation();
      if (activeStageMode === "preview") {
        expandRightDrawer({ exitPreviewToCanvas: true });
      } else {
        setRightPanelView("doc");
        setStageMode("preview");
      }
    };
  }
}

// ── Item 2: Left Sidebar Width Drag-Resize + Far-Left Ribbon 3-Tab Switcher, Active Toggle & Out-of-Flow Hover ──
function initLeftSidebarAndRibbonInteractions() {
  const workspaceEl = document.getElementById("obsidian-workspace");
  const ribbonEl = document.getElementById("obsidian-ribbon");
  const sidebarEl = document.getElementById("obsidian-sidebar");
  const resizeHandleEl = document.getElementById("sidebar-resize-handle");

  let hoverHideTimer: ReturnType<typeof setTimeout> | null = null;
  let suppressHoverUntilLeave = false;

  const clearHoverHideTimer = () => {
    if (hoverHideTimer) {
      clearTimeout(hoverHideTimer);
      hoverHideTimer = null;
    }
  };

  const scheduleHoverHide = () => {
    clearHoverHideTimer();
    hoverHideTimer = setTimeout(() => {
      hoverHideTimer = null;
      if (!sidebarPinnedOpen && !isResizingSidebar) {
        setSidebarHoverState(false);
      }
    }, 110);
  };

  // 1. Dedicated Multi-Tab Sidebar Switcher (`docs` | `entities` | `mutations` | dynamic plugin tabs):
  //    - Uses event delegation on `#obsidian-ribbon` so dynamically mounted plugin ribbon buttons
  //      automatically inherit repeat-click collapse and collapsed hover-preview (`data-sidebar-hover="true"`).
  if (ribbonEl && ribbonEl.dataset.delegationBound !== "true") {
    ribbonEl.dataset.delegationBound = "true";

    ribbonEl.addEventListener("click", (ev) => {
      const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>(
        ".ribbon-icon[data-sidebar-tab]",
      );
      if (!target) return;
      const tabId = target.dataset.sidebarTab as SidebarTabId | undefined;
      if (!tabId) return;
      ev.stopPropagation();
      if (sidebarPinnedOpen && activeSidebarTab === tabId) {
        setSidebarPinnedState(false);
        suppressHoverUntilLeave = true;
        setSidebarHoverState(false);
      } else {
        setActiveSidebarTab(tabId, true);
        setSidebarPinnedState(true);
      }
    });

    ribbonEl.addEventListener("mouseover", (ev) => {
      const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>(
        ".ribbon-icon[data-sidebar-tab]",
      );
      if (!target) return;
      const related = (ev as MouseEvent).relatedTarget as Node | null;
      if (related && target.contains(related)) return;
      const tabId = target.dataset.sidebarTab as SidebarTabId | undefined;
      if (!tabId) return;
      clearHoverHideTimer();
      if (!sidebarPinnedOpen && !suppressHoverUntilLeave) {
        setActiveSidebarTab(tabId, false);
        setSidebarHoverState(true);
      }
    });

    ribbonEl.addEventListener("mouseout", (ev) => {
      const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>(
        ".ribbon-icon[data-sidebar-tab]",
      );
      if (!target) return;
      const related = (ev as MouseEvent).relatedTarget as Node | null;
      if (related && target.contains(related)) return;
      suppressHoverUntilLeave = false;
      if (!sidebarPinnedOpen) {
        scheduleHoverHide();
      }
    });
  }

  if (sidebarEl) {
    sidebarEl.addEventListener("mouseenter", () => {
      clearHoverHideTimer();
      if (!sidebarPinnedOpen) {
        setSidebarHoverState(true);
      }
    });
    sidebarEl.addEventListener("mouseleave", () => {
      if (!sidebarPinnedOpen && !isResizingSidebar) {
        scheduleHoverHide();
      }
    });
  }

  // 2. Drag-resize left sidebar width within [180px, 420px]
  if (resizeHandleEl && workspaceEl && sidebarEl) {
    let startClientX = 0;
    let startWidth = sidebarWidthPx;

    resizeHandleEl.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      isResizingSidebar = true;
      startClientX = ev.clientX;
      startWidth = sidebarEl.getBoundingClientRect().width || sidebarWidthPx;
      workspaceEl.setAttribute("data-sidebar-resizing", "true");
      document.body.classList.add("ks-drawer-resizing");
    });

    resizeHandleEl.addEventListener("dblclick", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      setSidebarWidth(SIDEBAR_DEFAULT_WIDTH, true);
      requestAnimationFrame(() => editorView?.requestMeasure());
    });

    window.addEventListener("mousemove", (ev) => {
      if (!isResizingSidebar) return;
      const deltaX = ev.clientX - startClientX;
      setSidebarWidth(startWidth + deltaX, false);
    });

    window.addEventListener("mouseup", (ev) => {
      if (!isResizingSidebar) return;
      isResizingSidebar = false;
      workspaceEl.removeAttribute("data-sidebar-resizing");
      document.body.classList.remove("ks-drawer-resizing");
      saveSidebarStateToStorage();
      requestAnimationFrame(() => editorView?.requestMeasure());
      if (!sidebarPinnedOpen) {
        const sbRect = sidebarEl.getBoundingClientRect();
        const rbRect = ribbonEl?.getBoundingClientRect();
        const insideSidebar =
          ev.clientX >= sbRect.left &&
          ev.clientX <= sbRect.right &&
          ev.clientY >= sbRect.top &&
          ev.clientY <= sbRect.bottom;
        const insideRibbon =
          rbRect &&
          ev.clientX >= rbRect.left &&
          ev.clientX <= rbRect.right &&
          ev.clientY >= rbRect.top &&
          ev.clientY <= rbRect.bottom;
        if (!insideSidebar && !insideRibbon) {
          scheduleHoverHide();
        }
      }
    });
  }
}

// ── Item 3: Smooth Sliding Hover Highlight Pill & Progressive-Enhanced Custom Select Controls ──

interface CustomSelectInstance {
  selectEl: HTMLSelectElement;
  wrapEl: HTMLElement;
  btnEl: HTMLButtonElement;
  labelEl: HTMLElement;
}

const customSelectRegistry = new Map<HTMLSelectElement, CustomSelectInstance>();
let activeCustomSelect: CustomSelectInstance | null = null;
let sharedSelectPortalEl: HTMLElement | null = null;

function ensureMenuHoverPill(menuEl: HTMLElement): HTMLElement {
  let pill = menuEl.querySelector<HTMLElement>(":scope > .ks-menu-hover-pill");
  if (!pill) {
    pill = document.createElement("div");
    pill.className = "ks-menu-hover-pill";
    pill.setAttribute("aria-hidden", "true");
    menuEl.prepend(pill);
  }
  return pill;
}

function snapMenuHoverPillToItem(menuEl: HTMLElement, itemEl: HTMLElement | null) {
  const pill = ensureMenuHoverPill(menuEl);
  pill.style.transition = "none";
  pill.style.opacity = "0";
  if (itemEl) {
    pill.style.height = `${itemEl.offsetHeight}px`;
    pill.style.transform = `translate3d(0, ${itemEl.offsetTop}px, 0)`;
  }
  void pill.offsetHeight;
  pill.style.transition = "";
}

function attachMenuHoverPill(menuEl: HTMLElement, itemSelector: string) {
  ensureMenuHoverPill(menuEl);
  menuEl.setAttribute("data-has-hover-pill", "true");

  const movePillToItem = (item: HTMLElement | null) => {
    const pill = ensureMenuHoverPill(menuEl);
    if (!item) {
      pill.style.opacity = "0";
      return;
    }
    const top = item.offsetTop;
    const h = item.offsetHeight;
    pill.style.height = `${h}px`;
    pill.style.transform = `translate3d(0, ${top}px, 0)`;
    pill.style.opacity = "1";
  };

  const handleHover = (ev: Event) => {
    const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>(itemSelector);
    if (target && menuEl.contains(target)) {
      movePillToItem(target);
    }
  };

  menuEl.addEventListener("pointerover", handleHover);
  menuEl.addEventListener("mouseover", handleHover);

  menuEl.addEventListener("mouseleave", () => {
    movePillToItem(null);
  });
}

export function closeActiveCustomSelect() {
  if (activeCustomSelect) {
    activeCustomSelect.wrapEl.classList.remove("open");
    activeCustomSelect.btnEl.setAttribute("aria-expanded", "false");
    activeCustomSelect = null;
  }
  if (sharedSelectPortalEl) {
    sharedSelectPortalEl.classList.remove("open");
    const pill = sharedSelectPortalEl.querySelector<HTMLElement>(":scope > .ks-menu-hover-pill");
    if (pill) pill.style.opacity = "0";
  }
}

export function refreshAllCustomSelects() {
  for (const [sel, inst] of customSelectRegistry.entries()) {
    if (!sel.isConnected) {
      customSelectRegistry.delete(sel);
      continue;
    }
    const selectedOpt =
      inst.selectEl.options[inst.selectEl.selectedIndex] ?? inst.selectEl.options[0];
    inst.labelEl.textContent = selectedOpt?.textContent?.trim() || "";
  }
}

function renderAndOpenCustomSelectPortal(inst: CustomSelectInstance) {
  if (typeof document === "undefined") return;
  if (!sharedSelectPortalEl) {
    sharedSelectPortalEl = document.createElement("div");
    sharedSelectPortalEl.className = "ks-custom-select-portal";
    sharedSelectPortalEl.id = "ks-custom-select-portal";
    sharedSelectPortalEl.setAttribute("role", "listbox");
    document.body.appendChild(sharedSelectPortalEl);
    attachMenuHoverPill(sharedSelectPortalEl, ".ks-cs-option");
    sharedSelectPortalEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const optBtn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>(".ks-cs-option");
      if (!optBtn || !activeCustomSelect) return;
      const nextVal = optBtn.dataset.optValue ?? "";
      const sel = activeCustomSelect.selectEl;
      if (sel.value !== nextVal) {
        sel.value = nextVal;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }
      refreshAllCustomSelects();
      closeActiveCustomSelect();
    });
  }

  if (activeCustomSelect && activeCustomSelect !== inst) {
    activeCustomSelect.wrapEl.classList.remove("open");
    activeCustomSelect.btnEl.setAttribute("aria-expanded", "false");
  }

  activeCustomSelect = inst;
  inst.wrapEl.classList.add("open");
  inst.btnEl.setAttribute("aria-expanded", "true");

  const options = Array.from(inst.selectEl.options);
  const currentVal = inst.selectEl.value;
  const checkSvg = `<svg class="ks-cs-option-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;

  const optionsHtml = options
    .map((opt) => {
      const isSelected = opt.value === currentVal;
      const text = opt.textContent?.trim() ?? "";
      return `<button type="button" role="option" aria-selected="${isSelected}" class="ks-cs-option ${isSelected ? "selected" : ""}" data-opt-value="${escapeHtml(opt.value)}">
        <span class="ks-cs-option-label">${escapeHtml(text)}</span>
        ${checkSvg}
      </button>`;
    })
    .join("");

  sharedSelectPortalEl.innerHTML = `<div class="ks-menu-hover-pill" aria-hidden="true"></div>${optionsHtml}`;

  const rect = inst.btnEl.getBoundingClientRect();
  const minW = Math.max(Math.round(rect.width), 192);
  sharedSelectPortalEl.style.minWidth = `${minW}px`;
  sharedSelectPortalEl.style.maxWidth = `${Math.max(minW, 380)}px`;

  const spaceBelow = window.innerHeight - rect.bottom;
  const estHeight = Math.min(280, options.length * 34 + 14);
  const topPx =
    spaceBelow < estHeight && rect.top > estHeight
      ? Math.max(8, Math.round(rect.top - estHeight - 5))
      : Math.round(rect.bottom + 5);
  const leftPx = Math.max(8, Math.min(window.innerWidth - minW - 12, Math.round(rect.left)));

  sharedSelectPortalEl.style.top = `${topPx}px`;
  sharedSelectPortalEl.style.left = `${leftPx}px`;
  sharedSelectPortalEl.classList.add("open");

  const selectedBtn = sharedSelectPortalEl.querySelector<HTMLElement>(".ks-cs-option.selected");
  snapMenuHoverPillToItem(sharedSelectPortalEl, selectedBtn);
}

export type ProjectThemeTabId = "universal" | "humanistic" | "strategy" | "creative";

export interface HumanisticProjectModePreset {
  modeId:
    | "universal_core"
    | "decision_os"
    | "self_mastery"
    | "relationship_bond"
    | "kinship_chronicle"
    | "venture_decision"
    | "research_inquiry"
    | "knowledge_inquiry"
    | "narrative_engine";
  themeTab: ProjectThemeTabId;
  titleKey: string;
  descKey: string;
  entityScopeKey: string;
  tagsZh: readonly [string, string, string, string, string];
  sampleNameZh: string;
  sampleNameEn: string;
  sampleSlug: string;
  sampleDescZh: string;
  sampleDescEn: string;
}

export const HUMANISTIC_PROJECT_MODES: readonly HumanisticProjectModePreset[] = [
  {
    modeId: "universal_core",
    themeTab: "universal",
    titleKey: "mode.universalCore",
    descKey: "mode.universalDesc",
    entityScopeKey: "mode.universalEntity",
    tagsZh: ["记录", "剖析", "灵感", "定夺", "准则"],
    sampleNameZh: "2026 个人万象主库与人生复盘",
    sampleNameEn: "2026 Personal Panorama & Life Vault",
    sampleSlug: "proj-2026-life-panorama",
    sampleDescZh: "不设限记录个人经历的所有重要事件、思考、关系与决策，沉淀长期经验准则",
    sampleDescEn: "Record any life event, reflection, relationship, or decision into a unified personal vault",
  },
  {
    modeId: "decision_os",
    themeTab: "humanistic",
    titleKey: "mode.decisionOs",
    descKey: "mode.decisionOsDesc",
    entityScopeKey: "mode.decisionOsEntity",
    tagsZh: ["痛点", "盲区", "实验", "验证", "内化"],
    sampleNameZh: "2026 知行破局与心智习惯重塑",
    sampleNameEn: "2026 Habit & Mindset Breakthrough",
    sampleSlug: "proj-2026-self-mastery",
    sampleDescZh: "捕捉反复出现的行为卡点与认知盲区，通过最小破局实验完成知行内化",
    sampleDescEn: "Overcome behavioral blind spots through micro-experiments and habit internalization",
  },
  {
    modeId: "relationship_bond",
    themeTab: "humanistic",
    titleKey: "mode.relationshipBond",
    descKey: "mode.relationshipDesc",
    entityScopeKey: "mode.relationshipEntity",
    tagsZh: ["言行", "底色", "磨合", "分寸", "识人经"],
    sampleNameZh: "核心人际观察与亲密关系经营",
    sampleNameEn: "Core Relationships & People Insight",
    sampleSlug: "proj-relationship-trust",
    sampleDescZh: "通过具体言行细节看清品性底色，把控伴侣、挚友与重要合作者的交往边界与默契",
    sampleDescEn: "Discern character through deeds and words to cultivate healthy boundaries and deep trust",
  },
  {
    modeId: "kinship_chronicle",
    themeTab: "humanistic",
    titleKey: "mode.kinshipChronicle",
    descKey: "mode.kinshipDesc",
    entityScopeKey: "mode.kinshipEntity",
    tagsZh: ["口述", "渊源", "疑云", "考证", "家训"],
    sampleNameZh: "三代家族口述史与世系寻根",
    sampleNameEn: "Three-Generation Family Oral Chronicle",
    sampleSlug: "proj-family-chronicle",
    sampleDescZh: "抢救式记录长辈口述往事、核实家族迁徙疑云，传承世代门风与家训",
    sampleDescEn: "Preserve elders' oral histories, verify family lore, and pass down multi-generation heritage",
  },
  {
    modeId: "venture_decision",
    themeTab: "strategy",
    titleKey: "mode.ventureDecision",
    descKey: "mode.ventureDesc",
    entityScopeKey: "mode.ventureEntity",
    tagsZh: ["局势", "推演", "变数", "拍板", "纪律"],
    sampleNameZh: "2026 商业合作与资产配置操盘",
    sampleNameEn: "2026 Venture & Capital Strategy",
    sampleSlug: "proj-2026-venture-strategy",
    sampleDescZh: "盘点客观局势与筹码，推演利弊赔率与潜在变数，严守拍板止损纪律",
    sampleDescEn: "Assess market signals, game out risks and odds, and enforce strict execution discipline",
  },
  {
    modeId: "research_inquiry",
    themeTab: "strategy",
    titleKey: "mode.researchInquiry",
    descKey: "mode.researchDesc",
    entityScopeKey: "mode.researchEntity",
    tagsZh: ["线索", "推论", "疑点", "定论", "模型"],
    sampleNameZh: "深度背调与抽丝剥茧求真档案",
    sampleNameEn: "Deep Due Diligence & Investigation",
    sampleSlug: "proj-deep-investigation",
    sampleDescZh: "汇总一手访谈与实证线索，交叉排查逻辑疑点，用硬核证据链得出可靠定论",
    sampleDescEn: "Cross-check primary clues, expose anomalies, and establish verified conclusions",
  },
  {
    modeId: "knowledge_inquiry",
    themeTab: "creative",
    titleKey: "mode.knowledgeInquiry",
    descKey: "mode.inquiryDesc",
    entityScopeKey: "mode.inquiryEntity",
    tagsZh: ["摘录", "思辨", "存疑", "新解", "通识"],
    sampleNameZh: "人文经典精读与认知演进漫游",
    sampleNameEn: "Philosophical Reading & Cognitive Evolution",
    sampleSlug: "proj-reading-inquiry",
    sampleDescZh: "追踪跨书目阅读摘录、存疑思辨与观念重构，沉淀跨学科底层通识模型",
    sampleDescEn: "Map book excerpts, philosophical doubts, and shifting mental models over time",
  },
  {
    modeId: "narrative_engine",
    themeTab: "creative",
    titleKey: "mode.narrativeEngine",
    descKey: "mode.narrativeDesc",
    entityScopeKey: "mode.narrativeEntity",
    tagsZh: ["设定", "伏笔", "脑洞", "名场面", "法则"],
    sampleNameZh: "奥瑞恩群星纪元：世界观与伏笔手账",
    sampleNameEn: "Orion Chronicle: Worldbuilding & Story Engine",
    sampleSlug: "proj-orion-story",
    sampleDescZh: "编织角色命运、时代设定、草稿脑洞与伏笔回收，防止长篇叙事吃书与时间线穿帮",
    sampleDescEn: "Weave character arcs, canon lore, foreshadowing, and climax scenes without continuity holes",
  },
];

let createProjFieldsManuallyEdited = false;

export type ImportedFileCategory =
  | "keystave_case"
  | "keystave_principle"
  | "raw_source_md"
  | "asset_image"
  | "asset_document"
  | "asset_data"
  | "asset_binary";

export interface ProjectAssetDescriptor {
  relPath: string;
  originalName: string;
  category: "asset_image" | "asset_document" | "asset_data" | "asset_binary";
  mimeType: string;
  byteSize: number;
  dataRef?: string;
}

export interface ClassifiedImportFileInfo {
  originalName: string;
  relPath: string;
  slug: string;
  category: ImportedFileCategory;
  isReadableMarkdown: boolean;
  needsAiConversion: boolean;
  targetRelPath: string;
  caseRelPath: string | null;
  mimeType: string;
  byteSize: number;
}

export interface ImportedMarkdownTransformResult {
  slug: string;
  title: string;
  hasNativeNodes: boolean;
  casePath: string;
  caseContent: string;
  sourcePath: string | null;
  sourceContent: string | null;
  aiConverted: boolean;
  linkedAssetPaths: string[];
}

export interface BatchImportInputFile {
  name: string;
  webkitRelativePath?: string;
  content?: string | null;
  type?: string;
  size?: number;
  dataRef?: string;
}

export interface BatchProjectImportPlan {
  inferredProjectName: string;
  inferredProjectSlug: string;
  sourceFiles: Array<{
    relPath: string;
    slug: string;
    title: string;
    content: string;
  }>;
  caseFiles: Array<{
    relPath: string;
    slug: string;
    title: string;
    content: string;
    fromSourceRelPath: string | null;
    aiConverted: boolean;
    overwritesExisting: boolean;
  }>;
  principleFiles: Array<{
    relPath: string;
    slug: string;
    title: string;
    content: string;
  }>;
  assetFiles: ProjectAssetDescriptor[];
  conflictCasePaths: string[];
  conflictSourcePaths: string[];
  requiresOverwriteConfirmation: boolean;
}

export interface AiConversionTargetItem {
  sourceRelPath: string;
  caseRelPath: string;
  slug: string;
  title: string;
  sourceContent: string;
  generatedCaseContent: string;
  alreadyExists: boolean;
}

export interface AiConversionPlan {
  modeId: string;
  targets: AiConversionTargetItem[];
  conflictCasePaths: string[];
  newCasePaths: string[];
  requiresOverwriteConfirmation: boolean;
}

const projectAssetRegistryByProject = new Map<string, ProjectAssetDescriptor[]>();
const projectFileContentCacheByProject = new Map<string, Map<string, string>>();

export function getProjectAssets(projectId: string): ProjectAssetDescriptor[] {
  return projectAssetRegistryByProject.get(projectId) ?? [];
}

export function registerProjectAssets(projectId: string, assets: ProjectAssetDescriptor[]): void {
  const existing = projectAssetRegistryByProject.get(projectId) ?? [];
  const byPath = new Map<string, ProjectAssetDescriptor>();
  for (const item of existing) {
    byPath.set(item.relPath, item);
  }
  for (const item of assets) {
    byPath.set(item.relPath, item);
  }
  projectAssetRegistryByProject.set(projectId, Array.from(byPath.values()));
}

export function cacheProjectFileContent(projectId: string, relPath: string, content: string): void {
  let map = projectFileContentCacheByProject.get(projectId);
  if (!map) {
    map = new Map<string, string>();
    projectFileContentCacheByProject.set(projectId, map);
  }
  map.set(relPath, content);
}

export function getCachedProjectFileContent(projectId: string, relPath: string): string | undefined {
  return projectFileContentCacheByProject.get(projectId)?.get(relPath);
}

export function classifyImportedFile(
  fileNameOrRelPath: string,
  rawContent?: string | null,
  mimeType = "",
  byteSize = 0,
): ClassifiedImportFileInfo {
  const normalizedPath = fileNameOrRelPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const baseName = normalizedPath.split("/").pop() || "imported-file";
  const extMatch = baseName.match(/\.([a-zA-Z0-9]+)$/);
  const ext = extMatch ? extMatch[1].toLowerCase() : "";

  const rawStem = baseName.replace(/\.[^.]+$/, "").trim() || "imported-doc";
  const slug =
    rawStem
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "imported-doc";

  const isMarkdownOrText =
    ext === "md" ||
    ext === "markdown" ||
    ext === "txt" ||
    mimeType.startsWith("text/markdown") ||
    (ext === "" && typeof rawContent === "string" && rawContent.length > 0);

  if (isMarkdownOrText) {
    const text = rawContent ?? "";
    const split = splitMarkdownFrontmatterAndBody(text);
    const kindProp = typeof split.properties.kind === "string" ? split.properties.kind.trim().toLowerCase() : "";
    const hasNativeNodes = /^-\s*\[[^\]]+\]\s+#[a-zA-Z0-9_-]+/m.test(split.bodyMarkdown);

    if (kindProp === "principle" || normalizedPath.startsWith("principles/")) {
      return {
        originalName: baseName,
        relPath: normalizedPath,
        slug,
        category: "keystave_principle",
        isReadableMarkdown: true,
        needsAiConversion: false,
        targetRelPath: `principles/${slug}.md`,
        caseRelPath: null,
        mimeType: mimeType || "text/markdown",
        byteSize: byteSize || text.length,
      };
    }

    if (hasNativeNodes || kindProp === "case") {
      return {
        originalName: baseName,
        relPath: normalizedPath,
        slug,
        category: "keystave_case",
        isReadableMarkdown: true,
        needsAiConversion: false,
        targetRelPath: `cases/${slug}.md`,
        caseRelPath: `cases/${slug}.md`,
        mimeType: mimeType || "text/markdown",
        byteSize: byteSize || text.length,
      };
    }

    return {
      originalName: baseName,
      relPath: normalizedPath,
      slug,
      category: "raw_source_md",
      isReadableMarkdown: true,
      needsAiConversion: true,
      targetRelPath: `sources/${slug}.md`,
      caseRelPath: `cases/${slug}.md`,
      mimeType: mimeType || "text/markdown",
      byteSize: byteSize || text.length,
    };
  }

  // Non-MD / attachment asset compatibility (images, PDFs, structured data, or binary files)
  const imageExts = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico"]);
  const docExts = new Set(["pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "epub"]);
  const dataExts = new Set(["csv", "tsv", "json", "yaml", "yml", "toml", "xml"]);

  let assetCategory: "asset_image" | "asset_document" | "asset_data" | "asset_binary" = "asset_binary";
  let resolvedMime = mimeType || "application/octet-stream";

  if (imageExts.has(ext) || mimeType.startsWith("image/")) {
    assetCategory = "asset_image";
    resolvedMime = mimeType || `image/${ext === "svg" ? "svg+xml" : ext || "png"}`;
  } else if (docExts.has(ext) || mimeType === "application/pdf") {
    assetCategory = "asset_document";
    resolvedMime = mimeType || (ext === "pdf" ? "application/pdf" : "application/octet-stream");
  } else if (dataExts.has(ext) || mimeType.startsWith("application/json") || mimeType.startsWith("text/csv")) {
    assetCategory = "asset_data";
    resolvedMime = mimeType || "application/json";
  }

  const safeAssetName = baseName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]+/g, "-");
  return {
    originalName: baseName,
    relPath: normalizedPath,
    slug,
    category: assetCategory,
    isReadableMarkdown: false,
    needsAiConversion: false,
    targetRelPath: `assets/${safeAssetName}`,
    caseRelPath: null,
    mimeType: resolvedMime,
    byteSize,
  };
}

export function transformImportedMarkdownToProjectFiles(
  fileName: string,
  rawContent: string,
  modeId = "universal_core",
  linkedAssetPaths: string[] = [],
  slugOverride?: string,
): ImportedMarkdownTransformResult {
  const classified = classifyImportedFile(fileName, rawContent);
  const slug = slugOverride || classified.slug;

  const split = splitMarkdownFrontmatterAndBody(rawContent);
  const firstHeadingMatch = split.bodyMarkdown.match(/^#\s+(.+)$/m);
  const rawStem = fileName.replace(/\\/g, "/").split("/").pop()?.replace(/\.[^.]+$/, "").trim() || slug;
  const title =
    (typeof split.properties.title === "string" && split.properties.title.trim()) ||
    firstHeadingMatch?.[1]?.trim() ||
    rawStem;

  const hasNativeNodes = /^-\s*\[[^\]]+\]\s+#[a-zA-Z0-9_-]+/m.test(split.bodyMarkdown);
  const casePath = `cases/${slug}.md`;

  if (hasNativeNodes) {
    const caseContent = split.rawFrontmatterBlock
      ? rawContent
      : [
          "---",
          `case_id: ${slug}`,
          `title: "${title.replace(/"/g, '\\"')}"`,
          `mode: ${modeId}`,
          "status: active",
          "---",
          "",
          rawContent.trim(),
          "",
        ].join("\n");
    return {
      slug,
      title,
      hasNativeNodes: true,
      casePath,
      caseContent,
      sourcePath: null,
      sourceContent: null,
      aiConverted: false,
      linkedAssetPaths,
    };
  }

  // Raw source Markdown: preserve verbatim in sources/<slug>.md and run AI semantic structuring into cases/<slug>.md
  const sourcePath = `sources/${slug}.md`;
  const preset =
    HUMANISTIC_PROJECT_MODES.find((m) => m.modeId === (modeId === "self_mastery" ? "decision_os" : modeId)) ??
    HUMANISTIC_PROJECT_MODES[0];
  const [l1Tag, l2Tag, l3Tag, l4Tag, l5Tag] = preset.tagsZh;

  // Detect any inline Markdown image/attachment links ![alt](path) for non-MD asset compatibility
  const inlineAssetRefs: string[] = [...linkedAssetPaths];
  const mdLinkRegex = /!\[[^\]]*\]\(([^)]+)\)/g;
  let linkMatch: RegExpExecArray | null = null;
  while ((linkMatch = mdLinkRegex.exec(split.bodyMarkdown)) !== null) {
    const refRaw = linkMatch[1].trim().split(/\s+/)[0];
    if (refRaw && !refRaw.startsWith("http://") && !refRaw.startsWith("https://")) {
      const cleanAsset = refRaw.startsWith("assets/")
        ? refRaw
        : `assets/${refRaw.split("/").pop() || refRaw}`;
      if (!inlineAssetRefs.includes(cleanAsset)) {
        inlineAssetRefs.push(cleanAsset);
      }
    }
  }

  const candidateLines = split.bodyMarkdown
    .split(/\r?\n/)
    .map((line, idx) => ({
      text: line
        .replace(/^[-*+]\s+/, "")
        .replace(/^#+\s+/, "")
        .replace(/^>\s+/, "")
        .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
        .trim(),
      lineNum: split.frontmatterLineCount + idx + 1,
    }))
    .filter((item) => item.text.length >= 4 && !item.text.startsWith("```") && !item.text.startsWith("---"))
    .slice(0, 6);

  const today = new Date().toISOString().slice(0, 10);
  const idPrefix = slug.replace(/[^a-z0-9]/g, "").slice(0, 6) || "imp";
  const nodeBlocks: string[] = [];

  const inferLayerTagForSentence = (sentence: string, idx: number, total: number): string => {
    if (/(原则|铁律|准则|纪律|家训|定律|法则|通识|心法|界限)/.test(sentence)) return l5Tag;
    if (/(决定|定夺|拍板|结论|定论|验证|结果|采纳|方案|转折)/.test(sentence)) return l4Tag;
    if (/(也许|待办|假设|灵感|脑洞|疑点|存疑|尝试|实验|如果)/.test(sentence)) return l3Tag;
    if (/(原因|因为|剖析|分析|推演|思考|洞察|盲区|底色|归因)/.test(sentence)) return l2Tag;
    if (idx === 0) return l1Tag;
    if (idx === total - 1 && total >= 3) return l4Tag;
    return l2Tag;
  };

  if (candidateLines.length === 0) {
    nodeBlocks.push(
      `- [${l1Tag}] #${idPrefix}-101 @${today} AI 提炼自《${title}》的初始记录`,
      `  - @source: ${sourcePath}#L1-L1`,
    );
  } else {
    candidateLines.forEach((item, idx) => {
      const nodeId = `${idPrefix}-${101 + idx}`;
      const tag = inferLayerTagForSentence(item.text, idx, candidateLines.length);
      nodeBlocks.push(`- [${tag}] #${nodeId} @${today} ${item.text}`);
      nodeBlocks.push(`  - @source: ${sourcePath}#L${item.lineNum}-L${item.lineNum}`);
      if (idx === 0 && inlineAssetRefs.length > 0) {
        for (const assetPath of inlineAssetRefs.slice(0, 3)) {
          nodeBlocks.push(`  - @source: ${assetPath}#L1-L1`);
        }
      }
      if (idx > 0) {
        nodeBlocks.push(`  <- causes: #${idPrefix}-${100 + idx}`);
      }
    });
  }

  const caseContent = [
    "---",
    `case_id: ${slug}`,
    `title: "${title.replace(/"/g, '\\"')}"`,
    `mode: ${modeId}`,
    "tags: [ai-converted, imported]",
    "status: active",
    `summary: "AI 转化自源文件 ${sourcePath}"`,
    "---",
    "",
    `# ${title}`,
    "",
    ...nodeBlocks,
    "",
  ].join("\n");

  return {
    slug,
    title,
    hasNativeNodes: false,
    casePath,
    caseContent,
    sourcePath,
    sourceContent: rawContent,
    aiConverted: true,
    linkedAssetPaths: inlineAssetRefs,
  };
}

export function planBatchProjectImport(
  files: BatchImportInputFile[],
  modeId = "universal_core",
  existingRelPaths: string[] = [],
): BatchProjectImportPlan {
  const existingSet = new Set(existingRelPaths.map((p) => p.replace(/^\/+/, "")));
  const usedSlugs = new Set<string>();

  const assetFiles: ProjectAssetDescriptor[] = [];
  const markdownInputs: Array<{ input: BatchImportInputFile; classified: ClassifiedImportFileInfo }> = [];

  let folderNameCandidate = "";
  for (const file of files) {
    const rel = (file.webkitRelativePath || file.name || "").replace(/\\/g, "/");
    if (rel.includes("/") && !folderNameCandidate) {
      folderNameCandidate = rel.split("/")[0].trim();
    }
    const classified = classifyImportedFile(rel || file.name, file.content, file.type, file.size);
    if (classified.isReadableMarkdown) {
      markdownInputs.push({ input: file, classified });
    } else if (
      classified.category === "asset_image" ||
      classified.category === "asset_document" ||
      classified.category === "asset_data" ||
      classified.category === "asset_binary"
    ) {
      assetFiles.push({
        relPath: classified.targetRelPath,
        originalName: classified.originalName,
        category: classified.category,
        mimeType: classified.mimeType,
        byteSize: classified.byteSize,
        dataRef: file.dataRef,
      });
    }
  }

  const linkedAssetPaths = assetFiles.map((a) => a.relPath);
  const sourceFiles: BatchProjectImportPlan["sourceFiles"] = [];
  const caseFiles: BatchProjectImportPlan["caseFiles"] = [];
  const principleFiles: BatchProjectImportPlan["principleFiles"] = [];
  const conflictCasePaths: string[] = [];
  const conflictSourcePaths: string[] = [];

  for (const { input, classified } of markdownInputs) {
    let uniqueSlug = classified.slug;
    let counter = 2;
    while (usedSlugs.has(uniqueSlug)) {
      uniqueSlug = `${classified.slug}-${counter}`;
      counter += 1;
    }
    usedSlugs.add(uniqueSlug);

    const rawText = input.content ?? "";
    if (classified.category === "keystave_principle") {
      const relPath = `principles/${uniqueSlug}.md`;
      principleFiles.push({
        relPath,
        slug: uniqueSlug,
        title: classified.originalName.replace(/\.[^.]+$/, ""),
        content: rawText,
      });
      continue;
    }

    const transformed = transformImportedMarkdownToProjectFiles(
      input.name,
      rawText,
      modeId,
      linkedAssetPaths,
      uniqueSlug,
    );

    if (transformed.sourcePath && transformed.sourceContent !== null) {
      if (existingSet.has(transformed.sourcePath)) {
        conflictSourcePaths.push(transformed.sourcePath);
      }
      sourceFiles.push({
        relPath: transformed.sourcePath,
        slug: uniqueSlug,
        title: transformed.title,
        content: transformed.sourceContent,
      });
    }

    const overwritesExisting = existingSet.has(transformed.casePath);
    if (overwritesExisting) {
      conflictCasePaths.push(transformed.casePath);
    }
    caseFiles.push({
      relPath: transformed.casePath,
      slug: uniqueSlug,
      title: transformed.title,
      content: transformed.caseContent,
      fromSourceRelPath: transformed.sourcePath,
      aiConverted: transformed.aiConverted,
      overwritesExisting,
    });
  }

  // If the user imported only non-MD assets (e.g. a folder of images/PDFs), synthesize an asset index source & case
  if (markdownInputs.length === 0 && assetFiles.length > 0) {
    const slug = "imported-assets-index";
    const sourcePath = `sources/${slug}.md`;
    const assetLines = assetFiles.map(
      (a, idx) => `${idx + 1}. ![${a.originalName}](${a.relPath}) (${a.category} · ${a.mimeType})`,
    );
    const sourceMd = [
      "---",
      "kind: source",
      `title: "导入资源索引 (${assetFiles.length} 项)"`,
      "---",
      "",
      `# 导入资源清单`,
      "",
      ...assetLines,
      "",
    ].join("\n");
    const transformed = transformImportedMarkdownToProjectFiles(
      `${slug}.md`,
      sourceMd,
      modeId,
      linkedAssetPaths,
      slug,
    );
    sourceFiles.push({
      relPath: sourcePath,
      slug,
      title: transformed.title,
      content: sourceMd,
    });
    const overwritesExisting = existingSet.has(transformed.casePath);
    if (overwritesExisting) {
      conflictCasePaths.push(transformed.casePath);
    }
    caseFiles.push({
      relPath: transformed.casePath,
      slug,
      title: transformed.title,
      content: transformed.caseContent,
      fromSourceRelPath: sourcePath,
      aiConverted: true,
      overwritesExisting,
    });
  }

  const inferredProjectName =
    folderNameCandidate ||
    caseFiles[0]?.title ||
    sourceFiles[0]?.title ||
    assetFiles[0]?.originalName.replace(/\.[^.]+$/, "") ||
    "导入项目";
  const inferredProjectSlug = `proj-${
    inferredProjectName
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "imported"
  }`;

  return {
    inferredProjectName,
    inferredProjectSlug,
    sourceFiles,
    caseFiles,
    principleFiles,
    assetFiles,
    conflictCasePaths,
    conflictSourcePaths,
    requiresOverwriteConfirmation: conflictCasePaths.length > 0,
  };
}

export function evaluateAiConversionPlan(
  snapshot: ProjectExportSnapshotInput | null,
  fileContentsByPath: Record<string, string> = {},
  modeIdOverride?: string,
): AiConversionPlan {
  const activeProjId = snapshot?.active_project_id || "keystave-project";
  const activeProj = snapshot?.projects?.find((p) => p.project_id === activeProjId);
  const modeId = modeIdOverride || activeProj?.mode || snapshot?.active_mode || "universal_core";
  const vaultFiles = snapshot?.vault_files ?? [];

  const existingCasePaths = new Set(
    vaultFiles
      .filter((f) => f.kind === "case" || f.rel_path.startsWith("cases/"))
      .map((f) => f.rel_path),
  );
  const sourceEntries = vaultFiles.filter(
    (f) => f.kind === "source" || f.rel_path.startsWith("sources/"),
  );

  const projectAssets = getProjectAssets(activeProjId).map((a) => a.relPath);
  const targets: AiConversionTargetItem[] = [];
  const conflictCasePaths: string[] = [];
  const newCasePaths: string[] = [];

  for (const srcEntry of sourceEntries) {
    const relPath = srcEntry.rel_path;
    const rawContent =
      fileContentsByPath[relPath] ??
      (snapshot?.active_file_path === relPath ? snapshot?.active_file_content : undefined) ??
      getCachedProjectFileContent(activeProjId, relPath) ??
      `# ${srcEntry.title || relPath}\n\n- 原始记录来自 ${relPath}`;

    const baseName = relPath.split("/").pop() || "source.md";
    const transformed = transformImportedMarkdownToProjectFiles(
      baseName,
      rawContent,
      modeId,
      projectAssets,
    );
    const alreadyExists = existingCasePaths.has(transformed.casePath);
    if (alreadyExists) {
      conflictCasePaths.push(transformed.casePath);
    } else {
      newCasePaths.push(transformed.casePath);
    }
    targets.push({
      sourceRelPath: relPath,
      caseRelPath: transformed.casePath,
      slug: transformed.slug,
      title: transformed.title,
      sourceContent: rawContent,
      generatedCaseContent: transformed.caseContent,
      alreadyExists,
    });
  }

  return {
    modeId,
    targets,
    conflictCasePaths,
    newCasePaths,
    requiresOverwriteConfirmation: conflictCasePaths.length > 0,
  };
}

export interface AiConversionReadinessInput {
  byok_configured?: boolean;
  byok_config?: {
    enabled?: boolean;
    api_key_set?: boolean;
    models?: string[];
    model?: string;
  } | null;
  byok?: {
    byok_configured?: boolean;
    effective_config?: {
      enabled?: boolean;
      api_key_set?: boolean;
      models?: string[];
      model?: string;
    } | null;
  } | null;
}

export function isAiConversionReady(
  snapshot: AiConversionReadinessInput | null | undefined,
): boolean {
  if (!snapshot) return false;
  if (typeof snapshot.byok_configured === "boolean") {
    return snapshot.byok_configured;
  }
  if (snapshot.byok && typeof snapshot.byok.byok_configured === "boolean") {
    return snapshot.byok.byok_configured;
  }
  const cfg = snapshot.byok_config ?? snapshot.byok?.effective_config;
  if (!cfg || cfg.enabled === false) return false;
  const hasModels =
    (Array.isArray(cfg.models) && cfg.models.some((m) => m.trim().length > 0)) ||
    Boolean(cfg.model && cfg.model.trim().length > 0);
  return Boolean(cfg.api_key_set && hasModels);
}

export interface AiConvertConfirmPopoverState {
  isOpen: boolean;
  byokReady: boolean;
  targetCount: number;
  conflictCount: number;
  newCount: number;
}

export type AiConvertConfirmPopoverAction =
  | {
      type: "toggle";
      byokReady: boolean;
      plan: Pick<AiConversionPlan, "targets" | "conflictCasePaths" | "newCasePaths">;
    }
  | {
      type: "open";
      byokReady: boolean;
      plan: Pick<AiConversionPlan, "targets" | "conflictCasePaths" | "newCasePaths">;
    }
  | { type: "close" | "confirm" | "cancel" };

export function stepAiConvertConfirmPopoverState(
  prev: AiConvertConfirmPopoverState,
  action: AiConvertConfirmPopoverAction,
): AiConvertConfirmPopoverState {
  if (action.type !== "toggle" && action.type !== "open") {
    return {
      ...prev,
      isOpen: false,
    };
  }
  if (!action.byokReady) {
    return {
      isOpen: false,
      byokReady: false,
      targetCount: action.plan.targets.length,
      conflictCount: action.plan.conflictCasePaths.length,
      newCount: action.plan.newCasePaths.length,
    };
  }
  const nextOpen = action.type === "toggle" ? !prev.isOpen : true;
  return {
    isOpen: nextOpen,
    byokReady: true,
    targetCount: action.plan.targets.length,
    conflictCount: action.plan.conflictCasePaths.length,
    newCount: action.plan.newCasePaths.length,
  };
}

export type ProjectExportScope = "sources_only" | "project_bundle" | "active_doc";

export interface ProjectExportOptions {
  includeSources?: boolean;
  includeDerived?: boolean;
  includeAssets?: boolean;
  fileContentsByPath?: Record<string, string>;
  assets?: ProjectAssetDescriptor[];
}

export interface ProjectExportFileEntry {
  relPath: string;
  fileName: string;
  category:
    | "source_md"
    | "derived_case_md"
    | "derived_principle_md"
    | "non_md_asset"
    | "manifest_json";
  mimeType: string;
  isBinaryAsset: boolean;
  content: string;
}

export interface ProjectExportPackage {
  projectId: string;
  projectName: string;
  scope: ProjectExportScope;
  includeSources: boolean;
  includeDerived: boolean;
  includeAssets: boolean;
  files: ProjectExportFileEntry[];
  summaryMarkdown: string;
}

export interface ProjectExportSnapshotInput {
  active_project_id?: string;
  active_file_path?: string;
  active_file_content?: string;
  active_mode?: string;
  projects?: Array<{
    project_id: string;
    name: string;
    mode: string;
  }>;
  vault_files?: Array<{
    rel_path: string;
    kind: string;
    title?: string;
    node_count?: number;
  }>;
}

export function buildProjectExportPackage(
  snapshot: ProjectExportSnapshotInput | null,
  scope: ProjectExportScope = "sources_only",
  options: ProjectExportOptions = {},
): ProjectExportPackage {
  const activeProjId = snapshot?.active_project_id || "keystave-project";
  const activeFilePath = snapshot?.active_file_path || "cases/01-kickoff.md";
  const activeContent = snapshot?.active_file_content || "";
  const activeProj = snapshot?.projects?.find((p) => p.project_id === activeProjId);
  const projTitle = activeProj?.name || activeProjId;
  const projMode = activeProj?.mode || snapshot?.active_mode || "universal_core";
  const fileList = snapshot?.vault_files ?? [];
  const extraContents = options.fileContentsByPath ?? {};

  const resolveDocContent = (relPath: string, title?: string, kind?: string): string => {
    if (typeof extraContents[relPath] === "string") {
      return extraContents[relPath];
    }
    if (relPath === activeFilePath && activeContent) {
      return activeContent;
    }
    const cached = getCachedProjectFileContent(activeProjId, relPath);
    if (typeof cached === "string") {
      return cached;
    }
    return `---\ntitle: "${(title || relPath).replace(/"/g, '\\"')}"\nkind: ${kind || "source"}\n---\n\n# ${title || relPath}\n`;
  };

  if (scope === "active_doc") {
    const baseName = activeFilePath.split("/").pop() || "document.md";
    const fileName = baseName.endsWith(".md") ? baseName : `${baseName}.md`;
    const isSource = activeFilePath.startsWith("sources/");
    const entry: ProjectExportFileEntry = {
      relPath: activeFilePath,
      fileName,
      category: isSource ? "source_md" : "derived_case_md",
      mimeType: "text/markdown",
      isBinaryAsset: false,
      content: activeContent,
    };
    return {
      projectId: activeProjId,
      projectName: projTitle,
      scope,
      includeSources: isSource,
      includeDerived: !isSource,
      includeAssets: false,
      files: [entry],
      summaryMarkdown: activeContent,
    };
  }

  const includeSources = options.includeSources ?? true;
  const includeDerived =
    typeof options.includeDerived === "boolean"
      ? options.includeDerived
      : scope === "project_bundle";
  const includeAssets = options.includeAssets ?? true;

  const files: ProjectExportFileEntry[] = [];

  if (includeSources) {
    const sourceDocs = fileList.filter(
      (f) => f.kind === "source" || f.rel_path.startsWith("sources/"),
    );
    if (sourceDocs.length > 0) {
      for (const src of sourceDocs) {
        const baseName = src.rel_path.split("/").pop() || "source.md";
        files.push({
          relPath: src.rel_path,
          fileName: baseName.endsWith(".md") ? baseName : `${baseName}.md`,
          category: "source_md",
          mimeType: "text/markdown",
          isBinaryAsset: false,
          content: resolveDocContent(src.rel_path, src.title, "source"),
        });
      }
    } else if (!includeDerived) {
      // Fallback if project only has cases/*.md and user requested sources_only: extract clean source markdown
      const fallbackSlug = (activeFilePath.split("/").pop() || "01-kickoff.md").replace(/\.md$/i, "");
      const cleanRelPath = `sources/${fallbackSlug}.md`;
      files.push({
        relPath: cleanRelPath,
        fileName: `${fallbackSlug}.md`,
        category: "source_md",
        mimeType: "text/markdown",
        isBinaryAsset: false,
        content: activeContent || `# ${projTitle}\n`,
      });
    }
  }

  if (includeDerived) {
    const derivedDocs = fileList.filter(
      (f) => f.kind !== "source" && !f.rel_path.startsWith("sources/"),
    );
    for (const doc of derivedDocs) {
      const baseName = doc.rel_path.split("/").pop() || "case.md";
      const isPrinciple = doc.kind === "principle" || doc.rel_path.startsWith("principles/");
      files.push({
        relPath: doc.rel_path,
        fileName: baseName.endsWith(".md") ? baseName : `${baseName}.md`,
        category: isPrinciple ? "derived_principle_md" : "derived_case_md",
        mimeType: "text/markdown",
        isBinaryAsset: false,
        content: resolveDocContent(doc.rel_path, doc.title, doc.kind),
      });
    }
  }

  const projectAssets = options.assets ?? getProjectAssets(activeProjId);
  if (includeAssets && projectAssets.length > 0) {
    for (const asset of projectAssets) {
      files.push({
        relPath: asset.relPath,
        fileName: asset.originalName,
        category: "non_md_asset",
        mimeType: asset.mimeType,
        isBinaryAsset: true,
        content:
          asset.dataRef ||
          `[Binary/Media Asset Placeholder: ${asset.relPath} (${asset.mimeType}, ${asset.byteSize} bytes)]`,
      });
    }
  }

  if (includeDerived) {
    const manifestObj = {
      project_id: activeProjId,
      project_name: projTitle,
      mode: projMode,
      exported_at: new Date().toISOString(),
      include_sources: includeSources,
      include_derived: includeDerived,
      include_assets: includeAssets,
      files: files.map((f) => ({
        rel_path: f.relPath,
        category: f.category,
        mime_type: f.mimeType,
        is_binary_asset: f.isBinaryAsset,
      })),
    };
    files.push({
      relPath: ".keystave/export-manifest.json",
      fileName: `${activeProjId}-manifest.json`,
      category: "manifest_json",
      mimeType: "application/json",
      isBinaryAsset: false,
      content: JSON.stringify(manifestObj, null, 2),
    });
  }

  const summarySections: string[] = [
    "---",
    `project_id: ${activeProjId}`,
    `project_name: "${projTitle.replace(/"/g, '\\"')}"`,
    `mode: ${projMode}`,
    `export_scope: ${scope}`,
    `include_sources: ${includeSources}`,
    `include_derived: ${includeDerived}`,
    `include_assets: ${includeAssets}`,
    `exported_file_count: ${files.length}`,
    "---",
    "",
    `# ${projTitle} (${activeProjId})`,
    "",
    "## 导出文件清单 (Exported Files)",
    ...files.map((f) => `- \`${f.relPath}\` (${f.category} · ${f.mimeType})`),
    "",
  ];

  for (const f of files) {
    if (!f.isBinaryAsset && f.category !== "manifest_json") {
      summarySections.push(`## 文件：\`${f.relPath}\``, "", f.content.trim(), "");
    }
  }

  return {
    projectId: activeProjId,
    projectName: projTitle,
    scope,
    includeSources,
    includeDerived,
    includeAssets,
    files,
    summaryMarkdown: summarySections.join("\n"),
  };
}

export function buildProjectExportMarkdown(
  snapshot: ProjectExportSnapshotInput | null,
  scope: ProjectExportScope = "active_doc",
  options: ProjectExportOptions = {},
): { fileName: string; markdown: string; files: ProjectExportFileEntry[] } {
  const pkg = buildProjectExportPackage(snapshot, scope, options);
  if (scope === "active_doc" && pkg.files.length === 1) {
    return {
      fileName: pkg.files[0].fileName,
      markdown: pkg.files[0].content,
      files: pkg.files,
    };
  }
  const suffix = scope === "sources_only" && !pkg.includeDerived ? "sources" : "export";
  return {
    fileName: `${pkg.projectId}-${suffix}.md`,
    markdown: pkg.summaryMarkdown,
    files: pkg.files,
  };
}

export function switchCreateProjectThemeTab(
  tabId: ProjectThemeTabId,
  selectFirstInTab = true,
): ProjectThemeTabId {
  const validTab: ProjectThemeTabId =
    tabId === "humanistic" || tabId === "strategy" || tabId === "creative" ? tabId : "universal";
  if (typeof document === "undefined") {
    return validTab;
  }

  const modalEl = document.getElementById("create-project-modal");
  modalEl?.setAttribute("data-active-theme-tab", validTab);

  document
    .querySelectorAll<HTMLElement>("#new-proj-theme-tabs [data-proj-theme-tab]")
    .forEach((btn) => {
      const isMatch = btn.dataset.projThemeTab === validTab;
      btn.classList.toggle("active", isMatch);
      btn.setAttribute("aria-selected", isMatch ? "true" : "false");
    });

  document
    .querySelectorAll<HTMLElement>("#new-proj-mode-cards [data-proj-mode-card]")
    .forEach((cardEl) => {
      const group = cardEl.dataset.projThemeGroup || "universal";
      cardEl.hidden = group !== validTab;
    });

  if (selectFirstInTab) {
    const firstInTab = HUMANISTIC_PROJECT_MODES.find((m) => m.themeTab === validTab);
    if (firstInTab) {
      applyCreateProjectModeSelection(firstInTab.modeId, true);
    }
  }
  return validTab;
}

export function applyCreateProjectModeSelection(
  modeId: string,
  updateSampleInputs = false,
): HumanisticProjectModePreset {
  const normalizedId = modeId === "self_mastery" ? "decision_os" : modeId;
  const preset =
    HUMANISTIC_PROJECT_MODES.find((m) => m.modeId === normalizedId) ?? HUMANISTIC_PROJECT_MODES[0];
  if (typeof document === "undefined") {
    return preset;
  }

  switchCreateProjectThemeTab(preset.themeTab, false);

  const modeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
  if (modeSelect && modeSelect.value !== preset.modeId) {
    modeSelect.value = preset.modeId;
  }

  document
    .querySelectorAll<HTMLElement>("#new-proj-mode-cards [data-proj-mode-card]")
    .forEach((cardEl) => {
      const isSelected = cardEl.dataset.projModeCard === preset.modeId;
      cardEl.classList.toggle("active", isSelected);
      cardEl.setAttribute("aria-checked", isSelected ? "true" : "false");
    });

  if (updateSampleInputs && !createProjFieldsManuallyEdited) {
    const nameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
    const idInput = document.getElementById("new-proj-id") as HTMLInputElement | null;
    const descInput = document.getElementById("new-proj-desc") as HTMLInputElement | null;
    if (nameInput) {
      nameInput.value = currentLang === "zh" ? preset.sampleNameZh : preset.sampleNameEn;
    }
    if (idInput) {
      idInput.value = preset.sampleSlug;
    }
    if (descInput) {
      descInput.value = currentLang === "zh" ? preset.sampleDescZh : preset.sampleDescEn;
    }
  }

  return preset;
}

function upgradeSelectToCustomSelect(selectEl: HTMLSelectElement | null) {
  if (!selectEl || customSelectRegistry.has(selectEl)) return;
  if (selectEl.style.display === "none" || selectEl.classList.contains("ks-sr-only")) return;

  const wrapEl = document.createElement("div");
  wrapEl.className = `ks-custom-select${selectEl.classList.contains("ks-select") ? " ks-cs-inline" : ""}`;
  if (selectEl.id) {
    wrapEl.dataset.selectFor = selectEl.id;
  }

  const btnEl = document.createElement("button");
  btnEl.type = "button";
  btnEl.className = "ks-custom-select-btn";
  btnEl.setAttribute("aria-haspopup", "listbox");
  btnEl.setAttribute("aria-expanded", "false");
  if (selectEl.title) btnEl.title = selectEl.title;

  const labelEl = document.createElement("span");
  labelEl.className = "ks-cs-label";

  btnEl.innerHTML = `<svg class="ks-cs-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>`;
  btnEl.prepend(labelEl);

  const parent = selectEl.parentNode;
  if (!parent) return;
  parent.insertBefore(wrapEl, selectEl);
  wrapEl.appendChild(selectEl);
  wrapEl.appendChild(btnEl);

  const inst: CustomSelectInstance = { selectEl, wrapEl, btnEl, labelEl };
  customSelectRegistry.set(selectEl, inst);

  const selectedOpt = selectEl.options[selectEl.selectedIndex] ?? selectEl.options[0];
  labelEl.textContent = selectedOpt?.textContent?.trim() || "";

  btnEl.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (activeCustomSelect === inst) {
      closeActiveCustomSelect();
    } else {
      renderAndOpenCustomSelectPortal(inst);
    }
  });

  selectEl.addEventListener("change", () => {
    refreshAllCustomSelects();
  });
}

function initCustomSelectsAndMenuHoverTransitions() {
  // 1. Attach smooth sliding hover indicator pill to toolbar droplists
  document.querySelectorAll<HTMLElement>(".ks-toolbar-droplist").forEach((menuEl) => {
    attachMenuHoverPill(menuEl, ".ks-droplist-item");
    const activeItem = menuEl.querySelector<HTMLElement>(".ks-droplist-item.active");
    snapMenuHoverPillToItem(menuEl, activeItem);
  });

  // 2. Progressively enhance visible <select> elements with Editorial Obsidian custom select + portal
  const selectIds = [
    "project-select",
    "tray-project-select",
    "whatif-pivot-select",
    "new-doc-linked-case",
    "lang-select",
    "settings-theme-select",
    "settings-layout-select",
    "settings-edge-intensity-select",
    "settings-territory-padding-select",
    "byok-catalog-model-select",
    "settings-follow-select",
    "source-extract-case-select",
  ];

  for (const id of selectIds) {
    const selectEl = document.getElementById(id) as HTMLSelectElement | null;
    upgradeSelectToCustomSelect(selectEl);
  }

  refreshAllCustomSelects();

  window.addEventListener("click", () => {
    if (activeCustomSelect) {
      closeActiveCustomSelect();
    }
  });
  window.addEventListener("resize", () => {
    if (activeCustomSelect) {
      closeActiveCustomSelect();
    }
  });
}

if (typeof window !== "undefined") {
  window.addEventListener("DOMContentLoaded", () => {
    registerPiWebUiCustomElements();
    loadCustomNodePositionsFromStorage();
    loadCanvasViewportStateFromStorage();
    loadSidebarStateFromStorage();
    setActiveSidebarTab(activeSidebarTab, false);
    window.addEventListener("beforeunload", () => {
      saveCanvasViewportStateToStorage();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        saveCanvasViewportStateToStorage();
      }
    });

  const cmMount = document.getElementById("cm6-editor-host");
  if (cmMount) {
    initCodeMirrorEditor(cmMount, "# Loading Keystave Project...\n");
  }

  initPureDocumentDrawerInteractions();
  initLeftSidebarAndRibbonInteractions();
  initCustomSelectsAndMenuHoverTransitions();
  initSystemTrayAndLightweightInteractions();
  initKeystavePluginSystem();
  initSettingsPluginsInteractions();
  loadRightDrawerStateFromStorage();

  // A narrower window can shrink the drag ceiling below the stored width — re-clamp on resize.
  window.addEventListener("resize", () => {
    applyCanvasDrawerWidth(canvasDrawerWidth);
  });

  // Item 3: Left Sidebar Bottom Settings Button & Settings Modal (`#ks-settings-modal`)
  const sidebarSettingsBtn = document.getElementById("sidebar-settings-btn");
  const settingsModal = document.getElementById("ks-settings-modal");
  const closeSettingsModalBtn = document.getElementById("close-settings-modal-btn");

  if (sidebarSettingsBtn && settingsModal) {
    sidebarSettingsBtn.onclick = () => {
      hideSidebarHoverTooltip();
      syncByokSettingsAndRuntimeUi(true);
      if (activeSettingsTab === "plugins") {
        renderSettingsPluginsManager();
      }
      settingsModal.classList.add("open");
    };
    // The ribbon gear mirrors the sidebar button (inline `onclick` is blocked by the CSP).
    document.getElementById("ribbon-settings-btn")?.addEventListener("click", () => {
      sidebarSettingsBtn.click();
    });
  }
  if (closeSettingsModalBtn && settingsModal) {
    closeSettingsModalBtn.onclick = () => {
      settingsModal.classList.remove("open");
    };
  }
  if (settingsModal) {
    settingsModal.addEventListener("click", (ev) => {
      if (ev.target === settingsModal) {
        settingsModal.classList.remove("open");
      }
    });
  }

  // Item 6: Compact Collapsible Mutation Log Toggle at Bottom of Left Sidebar
  const mutToggleBtn = document.getElementById("sidebar-mutation-toggle-btn");
  const mutWrap = document.getElementById("sidebar-mutation-compact-wrap");
  if (mutToggleBtn && mutWrap) {
    mutToggleBtn.onclick = () => {
      sidebarMutationExpanded = !sidebarMutationExpanded;
      mutWrap.classList.toggle("expanded", sidebarMutationExpanded);
    };
  }

  // Language Switcher (`zh` ⇄ `en`) inside Settings Modal
  const langSelect = document.getElementById("lang-select") as HTMLSelectElement | null;
  if (langSelect) {
    langSelect.onchange = () => {
      const nextLang = langSelect.value === "en" ? "en" : "zh";
      applyLanguage(nextLang);
      showToast(nextLang === "en" ? "Language: English" : "语言：简体中文", "I18N");
    };
  }

  // Item 1 (New): Unified Layout Switch Button (Hover opens Droplist, Click directly cycles Layout)
  const layoutCycleBtn = document.getElementById("layout-cycle-btn");
  if (layoutCycleBtn) {
    layoutCycleBtn.onclick = (ev) => {
      ev.stopPropagation();
      cycleSpatialLayoutAlgorithm();
    };
  }
  document
    .querySelectorAll<HTMLButtonElement>("#layout-droplist-menu [data-layout-opt]")
    .forEach((btn) => {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        const algo = btn.getAttribute("data-layout-opt") as LayoutAlgorithmId | null;
        if (algo) {
          setSpatialLayoutAlgorithm(algo, true);
        }
      };
    });

  // Settings Modal Layout Select
  const settingsLayoutSelect = document.getElementById(
    "settings-layout-select",
  ) as HTMLSelectElement | null;
  if (settingsLayoutSelect) {
    settingsLayoutSelect.onchange = () => {
      setSpatialLayoutAlgorithm(settingsLayoutSelect.value as LayoutAlgorithmId, true);
    };
  }

  // Item 1 (New): Unified 2D/3D/Viewport Switch Button (Hover opens Droplist, Click directly switches)
  const viewModeCycleBtn = document.getElementById("view-mode-cycle-btn");
  if (viewModeCycleBtn) {
    viewModeCycleBtn.onclick = (ev) => {
      ev.stopPropagation();
      cycleViewPresetOrMode();
    };
  }
  document
    .querySelectorAll<HTMLButtonElement>("#view-mode-droplist-menu [data-view-preset]")
    .forEach((btn) => {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        const preset = btn.getAttribute("data-view-preset") as ViewPresetId | null;
        if (preset) {
          applyViewPreset(preset, true);
        }
      };
    });

  // External Canvas Theme Style Switcher Button (`#theme-dropdown-wrap` on canvas toolbar)
  const themeCycleBtn = document.getElementById("theme-cycle-btn");
  if (themeCycleBtn) {
    themeCycleBtn.onclick = (ev) => {
      ev.stopPropagation();
      cycleVisualTheme();
    };
  }
  document
    .querySelectorAll<HTMLButtonElement>("#theme-droplist-menu [data-theme-opt]")
    .forEach((btn) => {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        const nextTheme = btn.getAttribute("data-theme-opt");
        if (nextTheme) {
          applyVisualTheme(nextTheme, true);
        }
      };
    });


  // Edge & Particle Anti-Fatigue Mode + 3D Territory Padding in Settings Modal
  const edgeIntensitySelect = document.getElementById(
    "settings-edge-intensity-select",
  ) as HTMLSelectElement | null;
  if (edgeIntensitySelect) {
    edgeIntensitySelect.onchange = () => {
      activeEdgeIntensity = edgeIntensitySelect.value as EdgeIntensityMode;
      cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.55);
      showToast(
        edgeIntensitySelect.options[edgeIntensitySelect.selectedIndex]?.text ?? activeEdgeIntensity,
        "EDGES",
      );
    };
  }

  const paddingSelect = document.getElementById(
    "settings-territory-padding-select",
  ) as HTMLSelectElement | null;
  if (paddingSelect) {
    paddingSelect.onchange = () => {
      activeTerritoryPadding = paddingSelect.value as TerritoryPaddingMode;
      cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.45);
      showToast(
        paddingSelect.options[paddingSelect.selectedIndex]?.text ?? activeTerritoryPadding,
        "PADDING",
      );
    };
  }

  // Unified 3-Tab Stage Mode Toggle (Spatial Canvas ⇄ Document Preview ⇄ AI Assistant)
  const stageBtnCanvas = document.getElementById("stage-toggle-canvas");
  const stageBtnPreview = document.getElementById("stage-toggle-preview");
  if (stageBtnCanvas) {
    stageBtnCanvas.onclick = () => {
      setStageMode("canvas");
    };
  }
  if (stageBtnPreview) {
    stageBtnPreview.onclick = () => {
      setRightPanelView("doc");
      setStageMode("preview");
    };
  }

  // Project Switcher & New Project Modal
  const projSelect = document.getElementById("project-select") as HTMLSelectElement | null;
  if (projSelect) {
    projSelect.onchange = async () => {
      const prevProjId = SNAP?.active_project_id;
      if (prevProjId) {
        saveCanvasViewportStateToStorage(prevProjId);
      }
      const pid = projSelect.value;
      stopTimelinePlayback();
      showAllWhatIfBranches = false;
      await callIpc("switch_project", { project_id: pid });
      restoreOrFitProjectCanvasViewport(pid);
      const proj = SNAP?.projects.find((p) => p.project_id === pid);
      showToast(proj?.name ?? pid, "PROJECT");
    };
  }

  const newProjBtn = document.getElementById("new-project-btn");
  const createProjModal = document.getElementById("create-project-modal");
  const closeProjModalBtn = document.getElementById("close-project-modal-btn");
  const cancelProjModalBtn = document.getElementById("cancel-project-modal-btn");
  const createProjForm = document.getElementById("create-project-form") as HTMLFormElement | null;
  const newProjNameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
  const newProjIdInput = document.getElementById("new-proj-id") as HTMLInputElement | null;
  const newProjDescInput = document.getElementById("new-proj-desc") as HTMLInputElement | null;
  const newProjModeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
  const importMdZone = document.getElementById("new-proj-import-md-zone");
  const importMdInput = document.getElementById("new-proj-import-md-input") as HTMLInputElement | null;
  const importDirInput = document.getElementById("new-proj-import-dir-input") as HTMLInputElement | null;
  const importMdBtn = document.getElementById("new-proj-import-md-btn");
  const importDirBtn = document.getElementById("new-proj-import-dir-btn");
  const importMdStatus = document.getElementById("new-proj-import-md-status");
  const importMdClearBtn = document.getElementById("new-proj-import-md-clear-btn") as HTMLButtonElement | null;
  const importFileListEl = document.getElementById("new-proj-import-file-list");

  let pendingBatchImportFiles: BatchImportInputFile[] = [];

  const syncPendingImportedMdUi = () => {
    if (!importMdStatus) return;
    if (pendingBatchImportFiles.length === 0) {
      importMdZone?.classList.remove("has-files");
      importMdStatus.setAttribute("data-i18n", "modal.projImportMdEmpty");
      importMdStatus.textContent = t("modal.projImportMdEmpty");
      if (importMdClearBtn) importMdClearBtn.hidden = true;
      if (importFileListEl) {
        importFileListEl.hidden = true;
        importFileListEl.innerHTML = "";
      }
      if (importMdInput) importMdInput.value = "";
      if (importDirInput) importDirInput.value = "";
      return;
    }
    importMdZone?.classList.add("has-files");
    importMdStatus.removeAttribute("data-i18n");
    const names = pendingBatchImportFiles
      .slice(0, 4)
      .map((f) => f.webkitRelativePath || f.name)
      .join(", ");
    importMdStatus.textContent = tf("modal.projImportMdReady", {
      n: pendingBatchImportFiles.length,
      names: pendingBatchImportFiles.length > 4 ? `${names} ...` : names,
    });
    if (importMdClearBtn) importMdClearBtn.hidden = false;

    if (importFileListEl) {
      const curMode = newProjModeSelect?.value || "universal_core";
      const plan = planBatchProjectImport(pendingBatchImportFiles, curMode);
      const rows: string[] = [];
      for (const s of plan.sourceFiles) {
        rows.push(
          `<div class="ks-import-file-row"><span>${s.relPath} → cases/${s.slug}.md</span><span class="ks-file-badge is-source">源文件 · AI 自动转化</span></div>`,
        );
      }
      for (const c of plan.caseFiles.filter((x) => !x.aiConverted)) {
        rows.push(
          `<div class="ks-import-file-row"><span>${c.relPath}</span><span class="ks-file-badge is-case">结构化卷宗</span></div>`,
        );
      }
      for (const p of plan.principleFiles) {
        rows.push(
          `<div class="ks-import-file-row"><span>${p.relPath}</span><span class="ks-file-badge is-case">经验准则</span></div>`,
        );
      }
      for (const a of plan.assetFiles) {
        rows.push(
          `<div class="ks-import-file-row"><span>${a.relPath} (${a.mimeType})</span><span class="ks-file-badge is-asset">非MD资源兼容</span></div>`,
        );
      }
      importFileListEl.innerHTML = rows.join("");
      importFileListEl.hidden = rows.length === 0;
    }
  };

  const readFileListToBatchInput = async (
    fileList: FileList | null | undefined,
  ): Promise<BatchImportInputFile[]> => {
    if (!fileList || fileList.length === 0) return [];
    const loaded: BatchImportInputFile[] = [];
    for (const file of Array.from(fileList)) {
      const relPath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      if (relPath.split("/").some((part) => part.startsWith("."))) {
        continue;
      }
      const classified = classifyImportedFile(relPath, null, file.type, file.size);
      if (classified.isReadableMarkdown) {
        const content = await file.text();
        loaded.push({
          name: file.name,
          webkitRelativePath: relPath !== file.name ? relPath : undefined,
          content,
          type: file.type,
          size: file.size,
        });
      } else {
        loaded.push({
          name: file.name,
          webkitRelativePath: relPath !== file.name ? relPath : undefined,
          content: null,
          type: file.type,
          size: file.size,
          dataRef: `asset://${relPath} (${file.size} bytes)`,
        });
      }
    }
    return loaded;
  };

  const handleSelectedBatchFiles = async (fileList: FileList | null | undefined, append = false) => {
    const loaded = await readFileListToBatchInput(fileList);
    if (loaded.length === 0) return;
    pendingBatchImportFiles = append ? [...pendingBatchImportFiles, ...loaded] : loaded;
    syncPendingImportedMdUi();

    if (!createProjFieldsManuallyEdited) {
      const curMode = newProjModeSelect?.value || "universal_core";
      const plan = planBatchProjectImport(pendingBatchImportFiles, curMode);
      if (newProjNameInput) {
        newProjNameInput.value = plan.inferredProjectName;
      }
      if (newProjIdInput) {
        newProjIdInput.value = plan.inferredProjectSlug;
      }
    }
  };

  importMdBtn?.addEventListener("click", () => {
    importMdInput?.click();
  });
  importDirBtn?.addEventListener("click", () => {
    importDirInput?.click();
  });
  importMdInput?.addEventListener("change", () => {
    void handleSelectedBatchFiles(importMdInput.files, true);
  });
  importDirInput?.addEventListener("change", () => {
    void handleSelectedBatchFiles(importDirInput.files, true);
  });
  importMdClearBtn?.addEventListener("click", () => {
    pendingBatchImportFiles = [];
    syncPendingImportedMdUi();
  });
  importMdZone?.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    importMdZone.classList.add("drag-over");
  });
  importMdZone?.addEventListener("dragleave", () => {
    importMdZone.classList.remove("drag-over");
  });
  importMdZone?.addEventListener("drop", (ev) => {
    ev.preventDefault();
    importMdZone.classList.remove("drag-over");
    void handleSelectedBatchFiles(ev.dataTransfer?.files, true);
  });

  [newProjNameInput, newProjIdInput, newProjDescInput].forEach((inp) => {
    inp?.addEventListener("input", () => {
      createProjFieldsManuallyEdited = true;
    });
  });

  document
    .querySelectorAll<HTMLElement>("#new-proj-theme-tabs [data-proj-theme-tab]")
    .forEach((tabBtn) => {
      tabBtn.addEventListener("click", () => {
        const tabId = (tabBtn.dataset.projThemeTab || "universal") as ProjectThemeTabId;
        switchCreateProjectThemeTab(tabId, true);
      });
    });

  document
    .querySelectorAll<HTMLElement>("#new-proj-mode-cards [data-proj-mode-card]")
    .forEach((cardEl) => {
      cardEl.addEventListener("click", () => {
        const modeId = cardEl.dataset.projModeCard || "universal_core";
        applyCreateProjectModeSelection(modeId, true);
      });
    });

  newProjModeSelect?.addEventListener("change", () => {
    applyCreateProjectModeSelection(newProjModeSelect.value || "universal_core", true);
  });

  if (newProjBtn && createProjModal) {
    newProjBtn.onclick = () => {
      createProjFieldsManuallyEdited = false;
      pendingBatchImportFiles = [];
      syncPendingImportedMdUi();
      const curMode = newProjModeSelect?.value || "universal_core";
      applyCreateProjectModeSelection(curMode, true);
      createProjModal.classList.add("open");
      newProjNameInput?.focus();
    };
  }
  if (closeProjModalBtn && createProjModal) {
    closeProjModalBtn.onclick = () => createProjModal.classList.remove("open");
  }
  if (cancelProjModalBtn && createProjModal) {
    cancelProjModalBtn.onclick = () => createProjModal.classList.remove("open");
  }

  const applyBatchPlanToActiveProject = async (
    projectId: string,
    plan: BatchProjectImportPlan,
    strategy: "overwrite" | "skip_existing" = "overwrite",
  ) => {
    if (plan.assetFiles.length > 0) {
      registerProjectAssets(projectId, plan.assetFiles);
    }
    for (const src of plan.sourceFiles) {
      cacheProjectFileContent(projectId, src.relPath, src.content);
      await callIpc("save_markdown_file", {
        rel_path: src.relPath,
        content: src.content,
      });
    }
    for (const prin of plan.principleFiles) {
      cacheProjectFileContent(projectId, prin.relPath, prin.content);
      await callIpc("save_markdown_file", {
        rel_path: prin.relPath,
        content: prin.content,
      });
    }
    let firstCasePath: string | null = null;
    for (const c of plan.caseFiles) {
      if (strategy === "skip_existing" && c.overwritesExisting) {
        continue;
      }
      cacheProjectFileContent(projectId, c.relPath, c.content);
      await callIpc("save_markdown_file", {
        rel_path: c.relPath,
        content: c.content,
      });
      if (!firstCasePath) {
        firstCasePath = c.relPath;
      }
    }
    if (firstCasePath) {
      await callIpc("open_markdown_file", { rel_path: firstCasePath });
    }
  };

  if (createProjForm && createProjModal) {
    createProjForm.onsubmit = async (ev) => {
      ev.preventDefault();
      const idInput = document.getElementById("new-proj-id") as HTMLInputElement | null;
      const nameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
      const modeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
      const descInput = document.getElementById("new-proj-desc") as HTMLInputElement | null;

      const project_id = idInput?.value.trim() || `proj-${Date.now()}`;
      const name = nameInput?.value.trim() || "New Keystave Project";
      const mode = modeSelect?.value || "universal_core";
      const description =
        descInput?.value.trim() || "Multi-document bi-temporal causal project";

      const filesToImport = [...pendingBatchImportFiles];
      pendingBatchImportFiles = [];
      syncPendingImportedMdUi();

      createProjModal.classList.remove("open");
      showAllWhatIfBranches = false;
      await callIpc("create_project", { project_id, name, mode, description });

      if (filesToImport.length > 0) {
        const plan = planBatchProjectImport(filesToImport, mode, []);
        await applyBatchPlanToActiveProject(project_id, plan, "overwrite");
      }

      resetCameraViewAndFit(true);
      showToast(name, "NEW PROJECT");
    };
  }

  // Repeatable In-App AI Auto-Conversion Button (#ai-convert-sources-btn), Secondary Confirm Popover (#ai-convert-confirm-popover), & Overwrite Prompt Modal (#ai-convert-overwrite-modal)
  const aiConvertBtn = document.getElementById("ai-convert-sources-btn") as HTMLButtonElement | null;
  const aiConvertConfirmPopoverEl = document.getElementById("ai-convert-confirm-popover");
  const aiConvertModal = document.getElementById("ai-convert-overwrite-modal");
  const closeAiConvertModalBtn = document.getElementById("close-ai-convert-modal-btn");
  const cancelAiConvertModalBtn = document.getElementById("cancel-ai-convert-modal-btn");
  const skipOverwriteAiConvertBtn = document.getElementById("skip-overwrite-ai-convert-btn") as HTMLButtonElement | null;
  const confirmOverwriteAiConvertBtn = document.getElementById("confirm-overwrite-ai-convert-btn") as HTMLButtonElement | null;
  const aiConvertWarningEl = document.getElementById("ai-convert-overwrite-warning");
  const aiConvertTargetListEl = document.getElementById("ai-convert-target-list");
  const aiConvertImportFilesBtn = document.getElementById("ai-convert-import-files-btn");
  const aiConvertImportDirBtn = document.getElementById("ai-convert-import-dir-btn");

  let activeAiConversionPlan: AiConversionPlan | null = null;
  let aiConvertPopoverState: AiConvertConfirmPopoverState = {
    isOpen: false,
    byokReady: false,
    targetCount: 0,
    conflictCount: 0,
    newCount: 0,
  };

  const closeAiConvertConfirmPopover = (reason: "close" | "confirm" | "cancel" = "close") => {
    aiConvertPopoverState = stepAiConvertConfirmPopoverState(aiConvertPopoverState, {
      type: reason,
    });
    if (aiConvertConfirmPopoverEl) {
      aiConvertConfirmPopoverEl.classList.remove("open");
      aiConvertConfirmPopoverEl.setAttribute("data-confirm-open", "false");
      aiConvertConfirmPopoverEl.hidden = true;
    }
    if (aiConvertBtn) {
      aiConvertBtn.classList.remove("active");
      aiConvertBtn.setAttribute("aria-expanded", "false");
    }
  };

  const renderAiConversionModalTargets = (plan: AiConversionPlan) => {
    if (aiConvertWarningEl) {
      aiConvertWarningEl.hidden = !plan.requiresOverwriteConfirmation;
    }
    if (skipOverwriteAiConvertBtn) {
      skipOverwriteAiConvertBtn.hidden = plan.newCasePaths.length === 0 || !plan.requiresOverwriteConfirmation;
    }
    if (aiConvertTargetListEl) {
      if (plan.targets.length === 0) {
        aiConvertTargetListEl.innerHTML = `<div class="ks-ai-convert-row"><span>当前项目暂无 sources/*.md 源文件，可点击上方按钮追加导入文件或目录</span></div>`;
      } else {
        aiConvertTargetListEl.innerHTML = plan.targets
          .map(
            (tItem) =>
              `<div class="ks-ai-convert-row"><span>${tItem.sourceRelPath} → ${tItem.caseRelPath}</span><span class="ks-file-badge ${tItem.alreadyExists ? "is-conflict" : "is-case"}">${tItem.alreadyExists ? "已存在 · 覆盖提醒" : "新增 AI 转化"}</span></div>`,
          )
          .join("");
      }
    }
  };

  const executeAiConversionTargets = async (
    plan: AiConversionPlan,
    strategy: "overwrite" | "skip_existing",
  ) => {
    closeAiConvertConfirmPopover("confirm");
    const projId = SNAP?.active_project_id || "default";
    const itemsToWrite =
      strategy === "skip_existing"
        ? plan.targets.filter((tItem) => !tItem.alreadyExists)
        : plan.targets;
    if (itemsToWrite.length === 0) {
      aiConvertModal?.classList.remove("open");
      showToast(t("modal.aiConvertNoSourcesToast"), "AI CONVERT");
      return;
    }
    let lastCasePath: string | null = null;
    for (const item of itemsToWrite) {
      cacheProjectFileContent(projId, item.sourceRelPath, item.sourceContent);
      cacheProjectFileContent(projId, item.caseRelPath, item.generatedCaseContent);
      await callIpc("save_markdown_file", {
        rel_path: item.caseRelPath,
        content: item.generatedCaseContent,
      });
      lastCasePath = item.caseRelPath;
    }
    if (lastCasePath) {
      await callIpc("open_markdown_file", { rel_path: lastCasePath });
    }
    aiConvertModal?.classList.remove("open");
    showToast(t("modal.aiConvertSuccessToast"), "AI CONVERT");
  };

  const renderAndOpenAiConvertConfirmPopover = (plan: AiConversionPlan) => {
    if (!aiConvertConfirmPopoverEl || !aiConvertBtn) return;
    const rect = aiConvertBtn.getBoundingClientRect();
    const popW = 284;
    const left = Math.max(12, Math.min(window.innerWidth - popW - 12, rect.left));
    const top = Math.max(44, rect.bottom + 6);
    aiConvertConfirmPopoverEl.style.left = `${Math.round(left)}px`;
    aiConvertConfirmPopoverEl.style.top = `${Math.round(top)}px`;

    const hasTargets = plan.targets.length > 0;
    const hasConflicts = plan.conflictCasePaths.length > 0;
    const canSkipExisting = hasConflicts && plan.newCasePaths.length > 0;
    const previewHtml = hasTargets
      ? `<div class="ai-convert-confirm-popover-meta">${plan.targets
          .slice(0, 4)
          .map(
            (tItem) =>
              `<div class="ai-convert-confirm-target-row"><span>${escapeHtml(tItem.sourceRelPath)} → ${escapeHtml(tItem.caseRelPath)}</span><span class="ks-file-badge ${tItem.alreadyExists ? "is-conflict" : "is-case"}">${tItem.alreadyExists ? "覆盖" : "新增"}</span></div>`,
          )
          .join("")}${plan.targets.length > 4 ? `<div class="ai-convert-confirm-target-row"><span>… 共 ${plan.targets.length} 个源文件</span></div>` : ""}</div>`
      : "";

    aiConvertConfirmPopoverEl.innerHTML = `
      <div class="ai-convert-confirm-popover-header">
        <span class="ai-convert-confirm-popover-dot" aria-hidden="true"></span>
        <span>确认执行 AI 转化？</span>
      </div>
      <div class="ai-convert-confirm-popover-desc">${
        hasTargets
          ? `即将把当前项目的 <strong>${plan.targets.length}</strong> 个随写笔记 (<code>sources/*.md</code>) 转化为结构化核心文档 (<code>cases/*.md</code>)。`
          : `当前项目暂无可转化的随写笔记 (<code>sources/*.md</code>)，可打开批量转化面板追加导入文件或目录。`
      }</div>
      ${previewHtml}
      ${
        hasConflicts
          ? `<div class="ai-convert-confirm-popover-warning">检测到 ${plan.conflictCasePaths.length} 个同名核心文档已存在，确认继续将覆盖原文件（支持随时 Undo 回滚）。</div>`
          : ""
      }
      <div class="ai-convert-confirm-popover-actions">
        <button type="button" class="ai-convert-confirm-btn" data-ai-popover-action="cancel">取消</button>
        <button type="button" class="ai-convert-confirm-btn" data-ai-popover-action="open-modal">详情 / 导入</button>
        ${
          canSkipExisting
            ? `<button type="button" class="ai-convert-confirm-btn" data-ai-popover-action="skip-existing">仅新增 (${plan.newCasePaths.length})</button>`
            : ""
        }
        ${
          hasTargets
            ? `<button type="button" class="ai-convert-confirm-btn is-primary" data-ai-popover-action="confirm">${hasConflicts ? "确认覆盖转化" : "确认转化"}</button>`
            : ""
        }
      </div>
    `;

    aiConvertConfirmPopoverEl.hidden = false;
    aiConvertConfirmPopoverEl.setAttribute("data-confirm-open", "true");
    aiConvertConfirmPopoverEl.classList.add("open");
    aiConvertBtn.classList.add("active");
    aiConvertBtn.setAttribute("aria-expanded", "true");

    aiConvertConfirmPopoverEl
      .querySelector('[data-ai-popover-action="cancel"]')
      ?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeAiConvertConfirmPopover("cancel");
      });
    aiConvertConfirmPopoverEl
      .querySelector('[data-ai-popover-action="open-modal"]')
      ?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeAiConvertConfirmPopover("close");
        renderAiConversionModalTargets(plan);
        aiConvertModal?.classList.add("open");
      });
    aiConvertConfirmPopoverEl
      .querySelector('[data-ai-popover-action="skip-existing"]')
      ?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void executeAiConversionTargets(plan, "skip_existing");
      });
    aiConvertConfirmPopoverEl
      .querySelector('[data-ai-popover-action="confirm"]')
      ?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void executeAiConversionTargets(plan, "overwrite");
      });
  };

  aiConvertBtn?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const byokReady = isAiConversionReady(SNAP);
    if (!byokReady || aiConvertBtn.disabled) {
      closeAiConvertConfirmPopover("close");
      return;
    }
    const projId = SNAP?.active_project_id || "default";
    if (SNAP?.active_file_path && SNAP?.active_file_content) {
      cacheProjectFileContent(projId, SNAP.active_file_path, SNAP.active_file_content);
    }
    const plan = evaluateAiConversionPlan(SNAP);
    activeAiConversionPlan = plan;
    aiConvertPopoverState = stepAiConvertConfirmPopoverState(aiConvertPopoverState, {
      type: "toggle",
      byokReady,
      plan,
    });
    if (aiConvertPopoverState.isOpen) {
      renderAndOpenAiConvertConfirmPopover(plan);
    } else {
      closeAiConvertConfirmPopover("close");
    }
  });

  aiConvertImportFilesBtn?.addEventListener("click", () => {
    const tmpInput = document.createElement("input");
    tmpInput.type = "file";
    tmpInput.multiple = true;
    tmpInput.accept = ".md,.markdown,.txt,.png,.jpg,.jpeg,.webp,.svg,.pdf,.csv,.json,*/*";
    tmpInput.onchange = async () => {
      const projId = SNAP?.active_project_id || "default";
      const activeProj = SNAP?.projects?.find((p) => p.project_id === projId);
      const mode = activeProj?.mode || "universal_core";
      const existingPaths = (SNAP?.vault_files ?? []).map((f) => f.rel_path);
      const loaded = await readFileListToBatchInput(tmpInput.files);
      if (loaded.length === 0) return;
      const batchPlan = planBatchProjectImport(loaded, mode, existingPaths);
      for (const src of batchPlan.sourceFiles) {
        cacheProjectFileContent(projId, src.relPath, src.content);
        await callIpc("save_markdown_file", { rel_path: src.relPath, content: src.content });
      }
      if (batchPlan.assetFiles.length > 0) {
        registerProjectAssets(projId, batchPlan.assetFiles);
      }
      activeAiConversionPlan = evaluateAiConversionPlan(SNAP);
      renderAiConversionModalTargets(activeAiConversionPlan);
    };
    tmpInput.click();
  });

  aiConvertImportDirBtn?.addEventListener("click", () => {
    const tmpInput = document.createElement("input") as HTMLInputElement & { webkitdirectory?: boolean };
    tmpInput.type = "file";
    tmpInput.multiple = true;
    tmpInput.webkitdirectory = true;
    tmpInput.onchange = async () => {
      const projId = SNAP?.active_project_id || "default";
      const activeProj = SNAP?.projects?.find((p) => p.project_id === projId);
      const mode = activeProj?.mode || "universal_core";
      const existingPaths = (SNAP?.vault_files ?? []).map((f) => f.rel_path);
      const loaded = await readFileListToBatchInput(tmpInput.files);
      if (loaded.length === 0) return;
      const batchPlan = planBatchProjectImport(loaded, mode, existingPaths);
      for (const src of batchPlan.sourceFiles) {
        cacheProjectFileContent(projId, src.relPath, src.content);
        await callIpc("save_markdown_file", { rel_path: src.relPath, content: src.content });
      }
      if (batchPlan.assetFiles.length > 0) {
        registerProjectAssets(projId, batchPlan.assetFiles);
      }
      activeAiConversionPlan = evaluateAiConversionPlan(SNAP);
      renderAiConversionModalTargets(activeAiConversionPlan);
    };
    tmpInput.click();
  });

  closeAiConvertModalBtn?.addEventListener("click", () => aiConvertModal?.classList.remove("open"));
  cancelAiConvertModalBtn?.addEventListener("click", () => aiConvertModal?.classList.remove("open"));
  skipOverwriteAiConvertBtn?.addEventListener("click", () => {
    if (activeAiConversionPlan) {
      void executeAiConversionTargets(activeAiConversionPlan, "skip_existing");
    }
  });
  confirmOverwriteAiConvertBtn?.addEventListener("click", () => {
    if (activeAiConversionPlan) {
      void executeAiConversionTargets(activeAiConversionPlan, "overwrite");
    }
  });

  // Desktop Top-Right Export Button & Multi-File Export Project Modal
  const topExportBtn = document.getElementById("top-export-project-btn");
  const exportProjModal = document.getElementById("export-project-modal");
  const closeExportModalBtn = document.getElementById("close-export-modal-btn");
  const cancelExportModalBtn = document.getElementById("cancel-export-modal-btn");
  const copyExportMdBtn = document.getElementById("copy-export-markdown-btn");
  const confirmExportBtn = document.getElementById("confirm-export-project-btn");
  const exportSummaryEl = document.getElementById("export-project-summary");
  const exportIncludeSourcesCb = document.getElementById("export-include-sources-cb") as HTMLInputElement | null;
  const exportIncludeDerivedCb = document.getElementById("export-include-derived-cb") as HTMLInputElement | null;
  const exportIncludeAssetsCb = document.getElementById("export-include-assets-cb") as HTMLInputElement | null;
  const exportFileListPreviewEl = document.getElementById("export-file-list-preview");
  let activeExportScope: ProjectExportScope = "sources_only";

  const getActiveExportOptions = (): ProjectExportOptions => ({
    includeSources: exportIncludeSourcesCb ? exportIncludeSourcesCb.checked : true,
    includeDerived: exportIncludeDerivedCb ? exportIncludeDerivedCb.checked : activeExportScope === "project_bundle",
    includeAssets: exportIncludeAssetsCb ? exportIncludeAssetsCb.checked : true,
  });

  const renderExportFilePreview = () => {
    if (!exportFileListPreviewEl) return;
    const pkg = buildProjectExportPackage(SNAP, activeExportScope, getActiveExportOptions());
    if (exportSummaryEl) {
      exportSummaryEl.textContent = `${pkg.projectId} · 共导出 ${pkg.files.length} 个文件`;
    }
    exportFileListPreviewEl.innerHTML = pkg.files
      .map((f) => {
        const badgeLabel =
          f.category === "source_md"
            ? "源文件 .md"
            : f.category === "derived_case_md"
              ? "结构化卷宗 .md"
              : f.category === "derived_principle_md"
                ? "经验准则 .md"
                : f.category === "non_md_asset"
                  ? "非MD资源"
                  : "项目清单";
        const badgeCls =
          f.category === "source_md"
            ? "is-source"
            : f.category === "non_md_asset"
              ? "is-asset"
              : "is-case";
        return `<div class="ks-export-file-row"><span>${f.relPath}</span><span class="ks-file-badge ${badgeCls}">${badgeLabel}</span></div>`;
      })
      .join("");
  };

  const syncExportScopeCards = (scope: ProjectExportScope) => {
    activeExportScope = scope;
    document
      .querySelectorAll<HTMLElement>("#export-scope-cards [data-export-scope]")
      .forEach((cardEl) => {
        const isMatch = cardEl.dataset.exportScope === scope;
        cardEl.classList.toggle("active", isMatch);
        cardEl.setAttribute("aria-checked", isMatch ? "true" : "false");
      });
    if (exportIncludeSourcesCb && exportIncludeDerivedCb) {
      if (scope === "sources_only") {
        exportIncludeSourcesCb.checked = true;
        exportIncludeDerivedCb.checked = false;
      } else if (scope === "project_bundle") {
        exportIncludeSourcesCb.checked = true;
        exportIncludeDerivedCb.checked = true;
      }
    }
    renderExportFilePreview();
  };

  document
    .querySelectorAll<HTMLElement>("#export-scope-cards [data-export-scope]")
    .forEach((cardEl) => {
      cardEl.addEventListener("click", () => {
        const raw = cardEl.dataset.exportScope;
        const scope: ProjectExportScope =
          raw === "project_bundle" ? "project_bundle" : raw === "active_doc" ? "active_doc" : "sources_only";
        syncExportScopeCards(scope);
      });
    });

  [exportIncludeSourcesCb, exportIncludeDerivedCb, exportIncludeAssetsCb].forEach((cb) => {
    cb?.addEventListener("change", () => {
      renderExportFilePreview();
    });
  });

  if (topExportBtn && exportProjModal) {
    topExportBtn.onclick = () => {
      const projId = SNAP?.active_project_id || "default";
      if (SNAP?.active_file_path && SNAP?.active_file_content) {
        cacheProjectFileContent(projId, SNAP.active_file_path, SNAP.active_file_content);
      }
      syncExportScopeCards(activeExportScope);
      exportProjModal.classList.add("open");
    };
  }
  closeExportModalBtn?.addEventListener("click", () => exportProjModal?.classList.remove("open"));
  cancelExportModalBtn?.addEventListener("click", () => exportProjModal?.classList.remove("open"));

  copyExportMdBtn?.addEventListener("click", async () => {
    const exported = buildProjectExportMarkdown(SNAP, activeExportScope, getActiveExportOptions());
    try {
      await navigator.clipboard?.writeText(exported.markdown);
    } catch {
      // ignore clipboard permission fallback in headless tests
    }
    exportProjModal?.classList.remove("open");
    showToast(t("modal.exportCopiedToast"), "EXPORT");
  });

  confirmExportBtn?.addEventListener("click", () => {
    const pkg = buildProjectExportPackage(SNAP, activeExportScope, getActiveExportOptions());
    if (typeof document !== "undefined" && typeof Blob !== "undefined" && typeof URL !== "undefined") {
      for (const fileEntry of pkg.files) {
        const blob = new Blob([fileEntry.content], {
          type: `${fileEntry.mimeType};charset=utf-8`,
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = fileEntry.relPath.replace(/\//g, "__");
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
      }
    }
    exportProjModal?.classList.remove("open");
    showToast(t("modal.exportDownloadedToast"), "EXPORT");
  });

  // Canvas Scope Toggle + Hover Droplist Select (`全部文档` ⇄ `当前文档`: dims & disables other documents in place)
  const applyCanvasDocScope = (nextScope: CanvasDocScopeMode) => {
    canvasScope = nextScope;
    if (canvasScope === "file") {
      hoveredNodeId = null;
      hoveredTerritoryId = null;
    }
    cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.38);
    syncWorkspaceUi();
    resetCameraViewAndFit(false);
    showToast(
      canvasScope === "file" ? t("canvas.currentDoc") : t("canvas.allDocs"),
      "SCOPE",
    );
  };
  const scopeToggleBtn = document.getElementById("scope-toggle-btn");
  if (scopeToggleBtn) {
    scopeToggleBtn.onclick = (ev) => {
      ev.stopPropagation();
      applyCanvasDocScope(toggleCanvasDocScope(canvasScope));
    };
  }
  document
    .querySelectorAll<HTMLButtonElement>("#scope-droplist-menu [data-scope-opt]")
    .forEach((btn) => {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        const opt = btn.getAttribute("data-scope-opt");
        if (opt === "project" || opt === "file") {
          applyCanvasDocScope(opt);
        }
      };
    });

  const overviewBtn = document.getElementById("toggle-project-overview-btn");
  const overviewDrawerEl = document.getElementById("project-overview-drawer");
  const clearOverviewHoverCloseTimer = () => {
    if (overviewHoverCloseTimer) {
      clearTimeout(overviewHoverCloseTimer);
      overviewHoverCloseTimer = null;
    }
  };
  const scheduleOverviewHoverClose = () => {
    clearOverviewHoverCloseTimer();
    overviewHoverCloseTimer = setTimeout(() => {
      overviewHoverCloseTimer = null;
      applyProjectOverviewState("hover_leave_timeout");
    }, 130);
  };
  if (overviewBtn) {
    overviewBtn.addEventListener("mouseenter", () => {
      clearOverviewHoverCloseTimer();
      applyProjectOverviewState("hover_enter");
    });
    overviewBtn.addEventListener("mouseleave", () => {
      scheduleOverviewHoverClose();
    });
    overviewBtn.onclick = (ev) => {
      ev.stopPropagation();
      clearOverviewHoverCloseTimer();
      applyProjectOverviewState("click_toggle");
    };
  }
  if (overviewDrawerEl) {
    overviewDrawerEl.addEventListener("mouseenter", () => {
      clearOverviewHoverCloseTimer();
      applyProjectOverviewState("hover_enter");
    });
    overviewDrawerEl.addEventListener("mouseleave", () => {
      scheduleOverviewHoverClose();
    });
    overviewDrawerEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
    });
  }
  document.addEventListener("mousedown", (ev) => {
    if (!showProjectOverviewDrawer) return;
    const target = ev.target as Node | null;
    if (
      target &&
      (overviewBtn?.contains(target) || overviewDrawerEl?.contains(target))
    ) {
      return;
    }
    clearOverviewHoverCloseTimer();
    applyProjectOverviewState("dismiss");
  });

  const toggleYamlBtn = document.getElementById("toggle-raw-yaml-btn");
  if (toggleYamlBtn) {
    toggleYamlBtn.onclick = () => {
      showRawYamlDrawer = !showRawYamlDrawer;
      toggleYamlBtn.classList.toggle("active", showRawYamlDrawer);
      const yamlPre = document.getElementById("obs-raw-yaml-pre");
      if (yamlPre) {
        yamlPre.style.display = showRawYamlDrawer ? "block" : "none";
      }
    };
  }

  // The zoom percentage doubles as the "reset view" control (no separate icon button).
  const zoomReadoutBtn = document.getElementById("canvas-zoom-label");
  if (zoomReadoutBtn) {
    zoomReadoutBtn.onclick = (ev) => {
      ev.stopPropagation();
      resetCameraViewAndFit(true);
    };
  }

  // Bottom-Right Canvas Help / Legend / Shortcuts Dialog (`#canvas-help-btn` & `#canvas-help-popover`)
  const canvasHelpBtn = document.getElementById("canvas-help-btn");
  const canvasHelpPopover = document.getElementById("canvas-help-popover");
  if (canvasHelpBtn && canvasHelpPopover) {
    canvasHelpBtn.onclick = (ev) => {
      ev.stopPropagation();
      const nextOpen = !canvasHelpPopover.classList.contains("open");
      canvasHelpPopover.classList.toggle("open", nextOpen);
      canvasHelpBtn.classList.toggle("active", nextOpen);
    };
    canvasHelpPopover.addEventListener("click", (ev) => {
      ev.stopPropagation();
    });
    window.addEventListener("click", () => {
      if (canvasHelpPopover.classList.contains("open")) {
        canvasHelpPopover.classList.remove("open");
        canvasHelpBtn.classList.remove("active");
      }
    });
  }

  const themeSelect = document.getElementById("theme-select") as HTMLSelectElement | null;
  const settingsThemeSelect = document.getElementById(
    "settings-theme-select",
  ) as HTMLSelectElement | null;
  if (themeSelect) {
    themeSelect.onchange = () => {
      if (settingsThemeSelect) settingsThemeSelect.value = themeSelect.value;
      void callIpc("set_visual_theme", { theme_id: themeSelect.value });
    };
  }
  if (settingsThemeSelect) {
    settingsThemeSelect.onchange = () => {
      if (themeSelect) themeSelect.value = settingsThemeSelect.value;
      void callIpc("set_visual_theme", { theme_id: settingsThemeSelect.value });
    };
  }

  // Mutation History Diff Panel Actions (`#diff-revert-mutation-btn` & `#diff-close-btn`)
  const diffRevertBtn = document.getElementById(
    "diff-revert-mutation-btn",
  ) as HTMLButtonElement | null;
  const diffCloseBtn = document.getElementById("diff-close-btn") as HTMLButtonElement | null;
  if (diffRevertBtn) {
    diffRevertBtn.onclick = async (ev) => {
      ev.stopPropagation();
      const mutId = activeDiffMutationId;
      closeMutationDiffInDrawer();
      await callIpc("undo_last_mutation", mutId ? { mutation_id: mutId } : {});
      renderWhatIfBottomDock(true);
      showToast(t("diff.revertedToast"), "UNDO");
    };
  }
  if (diffCloseBtn) {
    diffCloseBtn.onclick = (ev) => {
      ev.stopPropagation();
      closeMutationDiffInDrawer();
    };
  }

  // Bottom Dock What-If Parallel Sandbox Controls & Create What-If Modal
  const whatifMainBtn = document.getElementById(
    "whatif-main-branch-btn",
  ) as HTMLButtonElement | null;
  const whatifShowAllBtn = document.getElementById(
    "whatif-show-all-toggle-btn",
  ) as HTMLButtonElement | null;
  const whatifActivePill = document.getElementById(
    "whatif-active-branch-pill",
  ) as HTMLButtonElement | null;
  const whatifNewBranchBtn = document.getElementById(
    "whatif-new-branch-btn",
  ) as HTMLButtonElement | null;

  if (whatifMainBtn) {
    whatifMainBtn.onclick = async (ev) => {
      ev.stopPropagation();
      const prevBranch = SNAP?.active_branch_id || "main";
      const wasShowAll = showAllWhatIfBranches;
      const prevDetail = getResolvedWhatIfDetails().find((d) => d.branch_id === prevBranch);
      const next = stepWhatIfViewState(
        { activeBranchId: prevBranch, showAllBranches: showAllWhatIfBranches },
        { type: "switch_main" },
      );
      showAllWhatIfBranches = next.showAllBranches;
      await callIpc("set_active_branch", {
        branch_id: next.activeBranchId,
        compare_with_main: true,
      });
      renderWhatIfBottomDock(true);
      focusWhatIfScenarioOnCanvas({
        kind: "main",
        pivotNodeId: prevDetail?.pivot_node_id,
        fromCompareAll: wasShowAll,
      });
      showToast(t("whatif.switchedMainToast"), "MAIN");
    };
  }
  if (whatifShowAllBtn) {
    whatifShowAllBtn.onclick = async (ev) => {
      ev.stopPropagation();
      const prevBranch = SNAP?.active_branch_id || "main";
      const next = stepWhatIfViewState(
        { activeBranchId: prevBranch, showAllBranches: showAllWhatIfBranches },
        { type: "toggle_show_all" },
      );
      showAllWhatIfBranches = next.showAllBranches;
      cameraMotionEnergy = Math.max(cameraMotionEnergy, 0.55);
      if (SNAP?.scene?.nodes) {
        for (const n of SNAP.scene.nodes) {
          if (n.branch_id !== "main") {
            const cleanId = n.node_id.replace(/^#/, "");
            const key = `${cleanId}::${n.branch_id}`;
            const cur = nodeTemporalStateMap.get(key);
            if (cur) {
              cur.pulse = 0.9;
            }
          }
        }
      }
      if (prevBranch !== next.activeBranchId) {
        await callIpc("set_active_branch", {
          branch_id: next.activeBranchId,
          compare_with_main: true,
        });
      }
      renderWhatIfBottomDock(true);
      if (showAllWhatIfBranches) {
        focusWhatIfScenarioOnCanvas({ kind: "compare-all" });
      } else if (next.activeBranchId !== "main") {
        focusWhatIfScenarioOnCanvas({ kind: "branch", branchId: next.activeBranchId });
      } else {
        focusWhatIfScenarioOnCanvas({ kind: "main", fromCompareAll: true });
      }
      showToast(
        showAllWhatIfBranches ? t("whatif.showAllOnToast") : t("whatif.showAllOffToast"),
        "WHAT-IF",
      );
    };
  }
  if (whatifActivePill) {
    whatifActivePill.onclick = async (ev) => {
      ev.stopPropagation();
      const prevBranch = SNAP?.active_branch_id || "main";
      const wasShowAll = showAllWhatIfBranches;
      const prevDetail = getResolvedWhatIfDetails().find((d) => d.branch_id === prevBranch);
      const next = stepWhatIfViewState(
        { activeBranchId: prevBranch, showAllBranches: showAllWhatIfBranches },
        { type: "click_status_pill" },
      );
      if (!next.changed) return;
      showAllWhatIfBranches = next.showAllBranches;
      if (prevBranch !== next.activeBranchId) {
        await callIpc("set_active_branch", {
          branch_id: next.activeBranchId,
          compare_with_main: true,
        });
      }
      renderWhatIfBottomDock(true);
      focusWhatIfScenarioOnCanvas({
        kind: "main",
        pivotNodeId: prevDetail?.pivot_node_id,
        fromCompareAll: wasShowAll,
      });
      showToast(t("whatif.switchedMainToast"), "MAIN");
    };
  }
  if (whatifNewBranchBtn) {
    whatifNewBranchBtn.onclick = (ev) => {
      ev.stopPropagation();
      openCreateWhatIfModal();
    };
  }

  const createWhatIfModal = document.getElementById("create-whatif-modal");
  const createWhatIfForm = document.getElementById(
    "create-whatif-form",
  ) as HTMLFormElement | null;
  const whatifSlugInput = document.getElementById(
    "whatif-slug-input",
  ) as HTMLInputElement | null;
  const whatifPivotSelect = document.getElementById(
    "whatif-pivot-select",
  ) as HTMLSelectElement | null;
  const whatifHypothesisInput = document.getElementById(
    "whatif-hypothesis-input",
  ) as HTMLTextAreaElement | null;
  const whatifDecisionInput = document.getElementById(
    "whatif-decision-input",
  ) as HTMLInputElement | null;
  const whatifBranchPreview = document.getElementById("whatif-branch-preview");

  whatifSlugInput?.addEventListener("input", () => {
    const cleaned = whatifSlugInput.value
      .trim()
      .toLowerCase()
      .replace(/^what-if\//i, "")
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (whatifBranchPreview) {
      whatifBranchPreview.textContent = `what-if/${cleaned || "counterfactual-1"}`;
    }
  });

  document.getElementById("close-whatif-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createWhatIfModal?.classList.remove("open");
  });
  document.getElementById("cancel-whatif-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createWhatIfModal?.classList.remove("open");
  });

  if (createWhatIfForm && createWhatIfModal) {
    createWhatIfForm.onsubmit = async (ev) => {
      ev.preventDefault();
      closeActiveCustomSelect();
      const rawSlug = whatifSlugInput?.value.trim() || "counterfactual-1";
      const slug =
        rawSlug
          .toLowerCase()
          .replace(/^what-if\//i, "")
          .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
          .replace(/^-+|-+$/g, "") || "counterfactual-1";
      const pivotNodeId =
        whatifPivotSelect?.value ||
        focusedNodeId ||
        SNAP?.scene.nodes[0]?.node_id ||
        "f-101";
      const hypothesis =
        whatifHypothesisInput?.value.trim() ||
        (currentLang === "zh"
          ? `围绕 [${pivotNodeId}] 的平行推演假设`
          : `What-If hypothesis anchored on [${pivotNodeId}]`);
      const decisionContent =
        whatifDecisionInput?.value.trim() ||
        (currentLang === "zh"
          ? "分阶段签署里程碑协议并保留退路条款"
          : "Sign staged milestone contract with fallback clause");

      createWhatIfModal.classList.remove("open");
      showAllWhatIfBranches = false;
      const createdBranchId = `what-if/${slug}`;
      await callIpc("create_what_if_branch", {
        branch_slug: slug,
        pivot_node_id: pivotNodeId,
        title: slug,
        hypothesis,
        decision_content: decisionContent,
      });
      setActiveBottomDockTab("what-if");
      applyBottomDockOpenState("click_inside");
      renderWhatIfBottomDock(true);
      focusWhatIfScenarioOnCanvas({
        kind: "branch",
        branchId: createdBranchId,
        pivotNodeId,
      });
      showToast(`${t("whatif.createdToast")}: ${createdBranchId}`, "WHAT-IF");
    };
  }

  // Counterfactual Sandbox Step Append / Edit Modal (`#whatif-step-modal`)
  const whatifStepModal = document.getElementById("whatif-step-modal");
  const whatifStepForm = document.getElementById("whatif-step-form") as HTMLFormElement | null;
  document.getElementById("close-whatif-step-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    whatifStepModal?.classList.remove("open");
  });
  document.getElementById("cancel-whatif-step-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    whatifStepModal?.classList.remove("open");
  });

  if (whatifStepForm && whatifStepModal) {
    whatifStepForm.onsubmit = async (ev) => {
      ev.preventDefault();
      closeActiveCustomSelect();
      const branchInput = document.getElementById(
        "whatif-step-branch-input",
      ) as HTMLInputElement | null;
      const nodeIdInput = document.getElementById(
        "whatif-step-node-id-input",
      ) as HTMLInputElement | null;
      const targetSelect = document.getElementById(
        "whatif-step-target-select",
      ) as HTMLSelectElement | null;
      const relationSelect = document.getElementById(
        "whatif-step-relation-select",
      ) as HTMLSelectElement | null;
      const typeSelect = document.getElementById(
        "whatif-step-type-select",
      ) as HTMLSelectElement | null;
      const contentInput = document.getElementById(
        "whatif-step-content-input",
      ) as HTMLTextAreaElement | null;

      const branchId = (
        branchInput?.value.trim() ||
        (SNAP?.active_branch_id !== "main" ? SNAP?.active_branch_id : "") ||
        ""
      ).trim();
      if (!branchId || branchId === "main") {
        whatifStepModal.classList.remove("open");
        return;
      }

      const editNodeId = nodeIdInput?.value.trim().replace(/^#/, "") || "";
      const detail = getResolvedWhatIfDetails().find((d) => d.branch_id === branchId);
      const targetNodeId =
        targetSelect?.value.trim() ||
        detail?.pivot_node_id ||
        focusedNodeId ||
        SNAP?.scene.nodes[0]?.node_id ||
        "f-101";
      const relation = (relationSelect?.value.trim() || "causes") as WhatIfStepRelationKind;
      const nodeType = typeSelect?.value.trim() || "outcome";
      const content =
        contentInput?.value.trim() ||
        (currentLang === "zh"
          ? `基于 ${targetNodeId} 的后续推演节点`
          : `Counterfactual step derived from ${targetNodeId}`);

      whatifStepModal.classList.remove("open");
      await callIpc("upsert_what_if_node", {
        branch_id: branchId,
        case_id: detail?.case_id || undefined,
        node_id: editNodeId || undefined,
        node_type: nodeType,
        content,
        target_node_id: targetNodeId,
        relation,
      });
      renderWhatIfBottomDock(true);
      focusWhatIfScenarioOnCanvas({
        kind: "branch",
        branchId,
        pivotNodeId: targetNodeId,
      });
      showToast(
        editNodeId ? t("whatif.stepUpdatedToast") : t("whatif.stepAddedToast"),
        "WHAT-IF",
      );
    };
  }

  // Unified Modal Backdrop Click & Cancel Button Wiring for all `.ks-modal-backdrop` dialogs
  const closeAllKsModals = (): boolean => {
    closeActiveCustomSelect();
    let closedAny = false;
    document
      .querySelectorAll<HTMLElement & { _cleanupModal?: () => void }>(".ks-modal-backdrop.open")
      .forEach((m) => {
        if (m.dataset.pluginModal === "true") {
          m._cleanupModal?.();
          m.remove();
        } else {
          m.classList.remove("open");
        }
        closedAny = true;
      });
    return closedAny;
  };

  document.querySelectorAll<HTMLElement>(".ks-modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (ev) => {
      if (ev.target === backdrop) {
        closeActiveCustomSelect();
        backdrop.classList.remove("open");
      }
    });
  });

  document.getElementById("cancel-project-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createProjModal?.classList.remove("open");
  });

  // Unified Create Case / Source Document Dialog (`#create-doc-modal`)
  const createDocModal = document.getElementById("create-doc-modal");
  const createDocForm = document.getElementById("create-doc-form") as HTMLFormElement | null;
  const docTitleInput = document.getElementById("new-doc-title") as HTMLInputElement | null;
  const docSlugInput = document.getElementById("new-doc-slug") as HTMLInputElement | null;
  const docPathPreview = document.getElementById("new-doc-path-preview");
  const docPathPrefix = document.getElementById("new-doc-path-prefix");
  const docSourceFields = document.getElementById("new-doc-source-fields");
  const docLinkedCaseSelect = document.getElementById(
    "new-doc-linked-case",
  ) as HTMLSelectElement | null;
  const docBodyTextarea = document.getElementById("new-doc-body") as HTMLTextAreaElement | null;
  const docKindHint = document.getElementById("create-doc-kind-hint");
  const docSubmitLabel = document.getElementById("submit-doc-modal-label");

  let activeDocModalKind: "case" | "source" = "case";
  let docSlugManuallyEdited = false;

  const sanitizeDocSlug = (raw: string, fallback: string): string => {
    const cleaned = raw
      .trim()
      .toLowerCase()
      .replace(/\.md$/i, "")
      .replace(/^[a-z0-9_-]+\/(?:cases|sources)\//i, "")
      .replace(/^(?:cases|sources)\//i, "")
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return cleaned || fallback;
  };

  const syncDocPathPreview = () => {
    const dateStr = new Date().toISOString().slice(0, 10);
    const fallback = activeDocModalKind === "source" ? `${dateStr}-field-note` : "2026-q4-strategy";
    const slug = sanitizeDocSlug(docSlugInput?.value ?? "", fallback);
    const projId = SNAP?.active_project_id || "proj-2025-venture";
    const prefix = activeDocModalKind === "source" ? "sources" : "cases";
    if (docPathPrefix) {
      docPathPrefix.textContent = `${projId}/${prefix}/`;
    }
    if (docPathPreview) {
      docPathPreview.textContent = `${projId}/${prefix}/${slug}.md`;
    }
  };

  const syncCreateDocModalKindUi = (kind: "case" | "source", resetDefaults = true) => {
    const isTabSwitch = activeDocModalKind !== kind;
    activeDocModalKind = kind;
    closeActiveCustomSelect();
    createDocModal?.setAttribute("data-doc-modal-kind", kind);
    createDocModal
      ?.querySelectorAll<HTMLElement>("[data-doc-kind-tab]")
      .forEach((tabBtn) => {
        tabBtn.classList.toggle("active", tabBtn.dataset.docKindTab === kind);
      });

    if (docKindHint) {
      if (isTabSwitch) {
        docKindHint.style.opacity = "0";
        docKindHint.style.transform = "translateY(-2px)";
        requestAnimationFrame(() => {
          if (!docKindHint) return;
          docKindHint.textContent = t(kind === "source" ? "modal.sourceHint" : "modal.caseHint");
          docKindHint.style.opacity = "1";
          docKindHint.style.transform = "translateY(0)";
        });
      } else {
        docKindHint.textContent = t(kind === "source" ? "modal.sourceHint" : "modal.caseHint");
      }
    }
    if (docSubmitLabel) {
      docSubmitLabel.textContent = t(
        kind === "source" ? "modal.createSourceBtn" : "modal.createCaseBtn",
      );
    }
    if (docSourceFields) {
      docSourceFields.classList.toggle("open", kind === "source");
    }

    if (docLinkedCaseSelect && SNAP) {
      const caseFiles = SNAP.vault_files.filter((f) => f.kind === "case");
      const activeCase =
        caseFiles.find((f) => f.rel_path === SNAP?.active_file_path) ?? caseFiles[0];
      docLinkedCaseSelect.innerHTML = caseFiles
        .map(
          (cf) =>
            `<option value="${escapeHtml(cf.id)}" ${cf.id === activeCase?.id ? "selected" : ""}>${escapeHtml(cf.title)} (${escapeHtml(cf.id)})</option>`,
        )
        .join("");
    }
    refreshAllCustomSelects();

    if (resetDefaults) {
      docSlugManuallyEdited = false;
      const dateStr = new Date().toISOString().slice(0, 10);
      const existingCount =
        (SNAP?.vault_files.filter((f) => f.kind === kind).length ?? 0) + 1;
      if (kind === "source") {
        if (docTitleInput) {
          docTitleInput.value =
            currentLang === "zh"
              ? `${dateStr} 随写与会议原始记录 #${existingCount}`
              : `${dateStr} Field & Meeting Note #${existingCount}`;
        }
        if (docSlugInput) {
          docSlugInput.value = `${dateStr}-note-${existingCount}`;
        }
        if (docBodyTextarea) {
          docBodyTextarea.value = "";
        }
      } else {
        if (docTitleInput) {
          docTitleInput.value =
            currentLang === "zh"
              ? `2026 关键决策与因果复盘 #${existingCount}`
              : `2026 Strategic Case Review #${existingCount}`;
        }
        if (docSlugInput) {
          docSlugInput.value = `${dateStr}-case-${existingCount}`;
        }
      }
    }
    syncDocPathPreview();
  };

  const openCreateDocumentDialog = (kind: "case" | "source") => {
    hideSidebarHoverTooltip();
    closeAllKsModals();
    syncCreateDocModalKindUi(kind, true);
    createDocModal?.classList.add("open");
    requestAnimationFrame(() => {
      docTitleInput?.focus();
      docTitleInput?.select();
    });
  };

  createDocModal
    ?.querySelectorAll<HTMLElement>("[data-doc-kind-tab]")
    .forEach((tabBtn) => {
      tabBtn.onclick = () => {
        const nextKind = tabBtn.dataset.docKindTab === "source" ? "source" : "case";
        syncCreateDocModalKindUi(nextKind, true);
        docTitleInput?.focus();
      };
    });

  docTitleInput?.addEventListener("input", () => {
    if (!docSlugManuallyEdited && docSlugInput) {
      const dateStr = new Date().toISOString().slice(0, 10);
      const rawTitle = docTitleInput.value.trim();
      const asciiWords = rawTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      if (asciiWords.length >= 3) {
        docSlugInput.value = asciiWords.slice(0, 40);
      } else {
        const count = (SNAP?.vault_files.filter((f) => f.kind === activeDocModalKind).length ?? 0) + 1;
        docSlugInput.value = `${dateStr}-${activeDocModalKind}-${count}`;
      }
    }
    syncDocPathPreview();
  });

  docSlugInput?.addEventListener("input", () => {
    docSlugManuallyEdited = true;
    syncDocPathPreview();
  });

  document.getElementById("close-doc-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createDocModal?.classList.remove("open");
  });
  document.getElementById("cancel-doc-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createDocModal?.classList.remove("open");
  });

  if (createDocForm && createDocModal) {
    createDocForm.onsubmit = async (ev) => {
      ev.preventDefault();
      closeActiveCustomSelect();
      const dateStr = new Date().toISOString().slice(0, 10);
      const fallbackSlug =
        activeDocModalKind === "source" ? `${dateStr}-field-note` : "2026-q4-strategy";
      const slug = sanitizeDocSlug(docSlugInput?.value ?? "", fallbackSlug);
      const title = docTitleInput?.value.trim() || slug;
      const projId = SNAP?.active_project_id || "proj-2025-venture";
      createDocModal.classList.remove("open");

      if (activeDocModalKind === "source") {
        const linkedCaseId =
          docLinkedCaseSelect?.value ||
          SNAP?.vault_files.find((f) => f.kind === "case")?.id ||
          "2025-w-partnership";
        const rawBody = docBodyTextarea?.value.trim();
        await callIpc("create_source_file", {
          source_id: slug,
          title,
          body_markdown: rawBody && rawBody.length > 0 ? `## ${dateStr} 原始记录\n\n${rawBody}\n` : undefined,
          linked_case_id: linkedCaseId,
        });
        expandRightDrawer({ view: "doc" });
        showToast(`${projId}/sources/${slug}.md`, "SOURCE");
      } else {
        await callIpc("create_markdown_file", { case_id: slug, title });
        expandRightDrawer({ view: "doc" });
        centerCameraOnTerritory(slug);
        showToast(`${projId}/cases/${slug}.md`, "NEW DOC");
      }
    };
  }

  const newCaseBtn = document.getElementById("new-case-btn");
  if (newCaseBtn) {
    newCaseBtn.onclick = () => {
      openCreateDocumentDialog("case");
    };
  }

  const newSourceBtn = document.getElementById("new-source-btn");
  if (newSourceBtn) {
    newSourceBtn.onclick = () => {
      openCreateDocumentDialog("source");
    };
  }

  const openCmdKBtn = document.getElementById("open-cmdk-btn");
  if (openCmdKBtn) {
    openCmdKBtn.onclick = () => {
      if (activeStageMode === "preview" && rightPanelView === "agent") {
        setStageMode("canvas");
      } else {
        setRightPanelView("agent");
        setStageMode("preview");
        setAgentSubView("chat");
      }
    };
  }
  initAgentPanelInteractions();

  // Authoritative Two-Layer Chronograph Bottom Dock & Timeline Controls
  const aeonDockEl = document.getElementById("aeon-scrubber-dock");
  const bottomDockTabsEl = document.getElementById("bottom-dock-tabs");
  const clearBottomDockHoverCloseTimer = () => {
    if (bottomDockHoverCloseTimer) {
      clearTimeout(bottomDockHoverCloseTimer);
      bottomDockHoverCloseTimer = null;
    }
  };
  const scheduleBottomDockHoverClose = () => {
    clearBottomDockHoverCloseTimer();
    bottomDockHoverCloseTimer = setTimeout(() => {
      bottomDockHoverCloseTimer = null;
      applyBottomDockOpenState("hover_leave_timeout");
    }, 130);
  };
  if (aeonDockEl) {
    aeonDockEl.addEventListener("mouseenter", () => {
      clearBottomDockHoverCloseTimer();
      applyBottomDockOpenState("hover_enter");
    });
    aeonDockEl.addEventListener("mouseleave", () => {
      scheduleBottomDockHoverClose();
    });
    aeonDockEl.addEventListener("mousedown", () => {
      clearBottomDockHoverCloseTimer();
      applyBottomDockOpenState("click_inside");
    });
    aeonDockEl.addEventListener("click", () => {
      clearBottomDockHoverCloseTimer();
      applyBottomDockOpenState("click_inside");
    });
  }
  if (bottomDockTabsEl) {
    bottomDockTabsEl.addEventListener(
      "wheel",
      (ev) => {
        if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX)) {
          bottomDockTabsEl.scrollLeft += ev.deltaY;
        }
      },
      { passive: true },
    );
    bottomDockTabsEl
      .querySelectorAll<HTMLButtonElement>("[data-bottom-dock-tab]")
      .forEach((tabBtn) => {
        tabBtn.addEventListener("click", () => {
          const tabId = tabBtn.getAttribute("data-bottom-dock-tab") || "timeline";
          setActiveBottomDockTab(tabId);
          clearBottomDockHoverCloseTimer();
          applyBottomDockOpenState("click_inside");
        });
      });
    if (typeof ResizeObserver !== "undefined") {
      const dockTabsRo = new ResizeObserver(() => {
        syncBottomDockTabSlider(false);
      });
      dockTabsRo.observe(bottomDockTabsEl);
      bottomDockTabsEl.querySelectorAll<HTMLElement>(".aeon-dock-tab-btn").forEach((btn) => {
        dockTabsRo.observe(btn);
      });
    }
    if (typeof MutationObserver !== "undefined") {
      const dockTabsMo = new MutationObserver(() => {
        syncBottomDockTabSlider(false);
      });
      dockTabsMo.observe(bottomDockTabsEl, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
  }
  // Horizontal overflow wheel support for sidebar section headers (vertical wheel -> horizontal scroll; native trackpad deltaX untouched)
  document.querySelectorAll<HTMLElement>(".sidebar-section-header").forEach((scrollBarEl) => {
    scrollBarEl.addEventListener(
      "wheel",
      (ev: WheelEvent) => {
        markSidebarScrolling();
        const res = computeHorizontalWheelTranslation(
          ev.deltaX,
          ev.deltaY,
          scrollBarEl.scrollLeft,
          scrollBarEl.scrollWidth,
          scrollBarEl.clientWidth,
        );
        if (res.shouldTranslate) {
          ev.preventDefault();
          scrollBarEl.scrollLeft = res.nextScrollLeft;
        }
      },
      { passive: false },
    );
    scrollBarEl.addEventListener(
      "scroll",
      () => {
        markSidebarScrolling();
        if (aiConvertPopoverState.isOpen && aiConvertConfirmPopoverEl && aiConvertBtn) {
          const rect = aiConvertBtn.getBoundingClientRect();
          const popW = 284;
          const left = Math.max(12, Math.min(window.innerWidth - popW - 12, rect.left));
          const top = Math.max(44, rect.bottom + 6);
          aiConvertConfirmPopoverEl.style.left = `${Math.round(left)}px`;
          aiConvertConfirmPopoverEl.style.top = `${Math.round(top)}px`;
        }
      },
      { passive: true },
    );
  });

  // Suppress sidebar hover tooltip layout thrashing while scrolling sidebar lists
  document
    .querySelectorAll<HTMLElement>("#vault-file-list, #sidebar-entity-list, #sidebar-mutation-list")
    .forEach((listEl) => {
      listEl.addEventListener(
        "scroll",
        () => {
          markSidebarScrolling();
        },
        { passive: true },
      );
    });

  document.addEventListener("mousedown", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (aiConvertPopoverState.isOpen) {
      const clickedAiTrigger = target?.closest("#ai-convert-sources-btn");
      if (target && !aiConvertConfirmPopoverEl?.contains(target) && !clickedAiTrigger) {
        closeAiConvertConfirmPopover("close");
      }
    }
    if (whatIfConfirmPopoverState.isOpen) {
      const popEl = document.getElementById("whatif-confirm-popover");
      const clickedTrigger = target?.closest("[data-whatif-promote], [data-whatif-discard]");
      if (target && !popEl?.contains(target) && !clickedTrigger) {
        closeWhatIfConfirmPopover("dismiss");
      }
    }
    if (!bottomDockOpenState.isOpen && !bottomDockOpenState.pinnedByClick) return;
    if (target && aeonDockEl?.contains(target)) {
      return;
    }
    clearBottomDockHoverCloseTimer();
    applyBottomDockOpenState("click_outside");
  });
  setActiveBottomDockTab(activeBottomDockTab);

  const scrubber = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
  const scrubberLabel = document.getElementById("time-scrubber-label");
  const trackWrap = document.getElementById("kinetic-track-wrap");
  const trackGhost = document.getElementById("kinetic-track-ghost");
  const prevBtn = document.getElementById("timeline-prev-btn");
  const nextBtn = document.getElementById("timeline-next-btn");
  const playBtn = document.getElementById("timeline-play-btn");
  const speedBtn = document.getElementById("timeline-speed-btn");

  if (scrubber) {
    scrubber.oninput = () => {
      stopTimelinePlayback();
      const idx = Number(scrubber.value);
      applyScrubberIndex(idx, false);
    };
  }
  if (scrubberLabel) {
    scrubberLabel.onclick = () => {
      stopTimelinePlayback();
      applyScrubberIndex(timelinePoints.length - 1, true);
    };
  }
  let isScrubbingTimelineTrack = false;
  const scrubTrackAtClientX = (clientX: number, announceToast: boolean) => {
    if (!trackWrap || timelinePoints.length === 0) return;
    const r = trackWrap.getBoundingClientRect();
    if (r.width <= 0) return;
    const idx = resolveTimelineTickIndexFromRatio(
      (clientX - r.left) / r.width,
      timelinePoints.length,
    );
    stopTimelinePlayback();
    applyScrubberIndex(idx, announceToast);
  };
  if (trackWrap) {
    trackWrap.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      isScrubbingTimelineTrack = true;
      scrubTrackAtClientX(ev.clientX, false);
    });
    trackWrap.addEventListener("mousemove", (ev) => {
      const r = trackWrap.getBoundingClientRect();
      if (trackGhost && r.width > 0) {
        const pct = Math.max(0, Math.min(100, ((ev.clientX - r.left) / r.width) * 100));
        trackGhost.style.left = `${pct}%`;
      }
      if (isScrubbingTimelineTrack) {
        scrubTrackAtClientX(ev.clientX, false);
      }
    });
    window.addEventListener("mouseup", () => {
      isScrubbingTimelineTrack = false;
    });
  }
  if (prevBtn) {
    prevBtn.onclick = () => {
      stopTimelinePlayback();
      const cur = scrubber ? Number(scrubber.value) : timelinePoints.length - 1;
      applyScrubberIndex(Math.max(0, cur - 1), true);
    };
  }
  if (nextBtn) {
    nextBtn.onclick = () => {
      stopTimelinePlayback();
      const cur = scrubber ? Number(scrubber.value) : 0;
      applyScrubberIndex(Math.min(timelinePoints.length - 1, cur + 1), true);
    };
  }
  if (playBtn) {
    playBtn.onclick = () => toggleTimelinePlayback();
  }
  if (speedBtn) {
    speedBtn.onclick = () => {
      const speeds = [1.0, 1.5, 2.0];
      const nextIdx = (speeds.indexOf(timelinePlaybackSpeed) + 1) % speeds.length;
      timelinePlaybackSpeed = speeds[nextIdx];
      speedBtn.textContent = `${timelinePlaybackSpeed.toFixed(1)}×`;
      if (timelinePlaying) {
        stopTimelinePlayback();
        toggleTimelinePlayback();
      }
    };
  }

  window.addEventListener("keydown", (ev) => {
    if (pluginHost && (ev.metaKey || ev.ctrlKey || ev.altKey) && pluginHost.matchAndExecuteShortcut(ev)) {
      ev.preventDefault();
      return;
    }
    const mod = ev.metaKey || ev.ctrlKey;
    if (mod && ev.key.toLowerCase() === "k") {
      ev.preventDefault();
      // `Cmd+K` toggles (mirrors `#cmd-k-trigger-btn`): a second press must dismiss the panel,
      // never leave it stuck open with no keyboard way out.
      toggleAgentPanel();
    } else if (mod && ev.key.toLowerCase() === "j") {
      ev.preventDefault();
      toggleAgentPanel();
    } else if (mod && ev.key === "\\") {
      ev.preventDefault();
      if (activeStageMode === "canvas") {
        setRightPanelView("doc");
        setStageMode("preview");
      } else {
        setStageMode("canvas");
      }
    } else if (
      mod &&
      ev.key === "0" &&
      activeStageMode === "canvas" &&
      !(ev.target as HTMLElement | null)?.closest("input, textarea, .cm-editor")
    ) {
      ev.preventDefault();
      resetCameraViewAndFit(true);
    } else if (ev.key === "Escape") {
      hideSidebarHoverTooltip();
      if (systemTrayUiState.trayMenuOpen) {
        systemTrayUiState = stepSystemTrayRuntimeState(systemTrayUiState, {
          type: "close_tray_menu",
        });
        syncSystemTrayAndLightweightUi();
        return;
      }
      if (aiConvertPopoverState.isOpen) {
        closeAiConvertConfirmPopover("close");
        return;
      }
      if (whatIfConfirmPopoverState.isOpen) {
        closeWhatIfConfirmPopover("dismiss");
        return;
      }
      if (showProjectOverviewDrawer) {
        applyProjectOverviewState("dismiss");
        return;
      }
      if (bottomDockOpenState.isOpen) {
        clearBottomDockHoverCloseTimer();
        applyBottomDockOpenState("dismiss");
        return;
      }
      if (canvasHelpPopover?.classList.contains("open")) {
        canvasHelpPopover.classList.remove("open");
        canvasHelpBtn?.classList.remove("active");
        return;
      }
      if (closeAllKsModals()) {
        return;
      }
      if (activeStageMode === "preview" && rightPanelView === "agent") {
        expandRightDrawer({ exitPreviewToCanvas: true });
        return;
      }
      if (
        activeStageMode === "canvas" &&
        canvasDrawerState === "expanded" &&
        (rightDrawerState.hoverOpen || rightDrawerState.expandMode === "temporary")
      ) {
        closeRightDrawer();
        return;
      }
      if (selectedNodeIds.size > 0 || focusedNodeId !== null) {
        syncCanvasSelectionState(
          applyCanvasNodeSelection(getCurrentCanvasSelectionState(), null, false),
        );
        renderSourceAndProvenanceBar();
        renderAgentContextBar();
      }
    }
  });

  applyLanguage("zh");
  startDioramaAndBoardLoop();
  void callIpc("snapshot_state", {});
  setInterval(() => {
    if (!saveDebounceTimer && !timelinePlaying) {
      void callIpc("snapshot_state", {});
    }
  }, 2000);
  });
}

