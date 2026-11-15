import { RangeSetBuilder, StateEffect } from "@codemirror/state";
import { localDateString } from "./lib/localDate.ts";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";

export interface KeystaveTokenMatch {
  from: number;
  to: number;
  kind:
    | "node_type"
    | "node_id"
    | "status_falsified"
    | "status_stale"
    | "date_tag"
    | "entity_tag"
    | "edge_positive"
    | "edge_negative"
    | "source_ref";
  label: string;
  subkind?: string;
  colorHex?: string;
  raw: string;
}

export interface CustomKeystaveTokenRule {
  id: string;
  regex: RegExp;
  kind: KeystaveTokenMatch["kind"] | (string & {});
  formatLabel: (m: RegExpExecArray) => string;
  getSubkind?: (m: RegExpExecArray) => string;
  colorHex?: string;
}

export type EditorLangCode = "zh" | "en";

let dynamicEditorTokenRules: CustomKeystaveTokenRule[] = [];
let activeEditorDomainMode = "decision_os";
let activeEditorLang: EditorLangCode = "zh";

export function setDynamicEditorTokenRules(rules: CustomKeystaveTokenRule[]): void {
  dynamicEditorTokenRules = [...rules];
}

export function getDynamicEditorTokenRules(): readonly CustomKeystaveTokenRule[] {
  return dynamicEditorTokenRules;
}

export function setActiveEditorDomainMode(modeId: string): void {
  activeEditorDomainMode = modeId || "decision_os";
}

export function getActiveEditorDomainMode(): string {
  return activeEditorDomainMode;
}

export function setActiveEditorLang(lang: EditorLangCode): void {
  activeEditorLang = lang === "en" ? "en" : "zh";
}

export function getActiveEditorLang(): EditorLangCode {
  return activeEditorLang;
}

export function resolveChineseNodeTypeLabel(
  rawTag: string,
  modeId: string = activeEditorDomainMode,
): string {
  const clean = rawTag.trim();
  const lower = clean.toLowerCase();
  if (/[\u4e00-\u9fa5]/.test(clean)) {
    return clean;
  }
  if (modeId === "universal_core") {
    if (lower === "fact" || lower === "event" || lower === "trigger") return "记录";
    if (lower === "note" || lower === "reflection" || lower === "analysis") return "剖析";
    if (lower === "idea" || lower === "impulse" || lower === "draft") return "灵感";
    if (lower === "decision" || lower === "outcome" || lower === "action") return "定夺";
    if (lower === "principle" || lower === "mindset") return "准则";
  } else if (modeId === "decision_os" || modeId === "self_mastery") {
    if (lower === "fact" || lower === "trigger") return "痛点";
    if (lower === "note" || lower === "reflection") return "盲区";
    if (lower === "idea" || lower === "impulse" || lower === "practice") return "实验";
    if (lower === "decision" || lower === "outcome") return "验证";
    if (lower === "principle" || lower === "mindset") return "内化";
  } else if (modeId === "relationship_bond") {
    if (lower === "fact" || lower === "event") return "言行";
    if (lower === "note" || lower === "bond") return "底色";
    if (lower === "idea" || lower === "memory") return "磨合";
    if (lower === "decision" || lower === "outcome" || lower === "turning_point") return "分寸";
    if (lower === "principle" || lower === "heritage") return "识人经";
  } else if (modeId === "kinship_chronicle") {
    if (lower === "fact" || lower === "event" || lower === "trigger") return "口述";
    if (lower === "note" || lower === "bond" || lower === "reflection") return "渊源";
    if (lower === "idea" || lower === "memory" || lower === "draft") return "疑云";
    if (lower === "decision" || lower === "turning_point" || lower === "action") return "考证";
    if (lower === "outcome") return "传承";
    if (lower === "principle" || lower === "heritage") return "家训";
  } else if (modeId === "venture_decision") {
    if (lower === "fact" || lower === "metric" || lower === "event") return "局势";
    if (lower === "note" || lower === "hypothesis") return "推演";
    if (lower === "idea" || lower === "workaround") return "变数";
    if (lower === "decision" || lower === "outcome" || lower === "action") return "拍板";
    if (lower === "principle" || lower === "guideline") return "纪律";
  } else if (modeId === "research_inquiry") {
    if (lower === "fact" || lower === "evidence" || lower === "excerpt") return "线索";
    if (lower === "note" || lower === "claim" || lower === "hypothesis") return "推论";
    if (lower === "idea" || lower === "question") return "疑点";
    if (lower === "decision" || lower === "conclusion" || lower === "outcome") return "定论";
    if (lower === "principle" || lower === "framework") return "模型";
  } else if (modeId === "knowledge_inquiry") {
    if (lower === "fact" || lower === "excerpt" || lower === "evidence") return "摘录";
    if (lower === "note" || lower === "insight" || lower === "claim") return "思辨";
    if (lower === "idea" || lower === "question" || lower === "draft") return "存疑";
    if (lower === "decision" || lower === "synthesis" || lower === "conclusion") return "新解";
    if (lower === "outcome") return "定论";
    if (lower === "principle" || lower === "wisdom" || lower === "framework") return "通识";
  } else if (modeId === "adr_architect") {
    if (lower === "fact" || lower === "metric" || lower === "incident") return "现象";
    if (lower === "note" || lower === "hypothesis") return "根因";
    if (lower === "idea" || lower === "workaround") return "排查";
    if (lower === "decision" || lower === "milestone" || lower === "outcome") return "决议";
    if (lower === "principle" || lower === "guideline") return "规范";
  } else if (modeId === "narrative_engine") {
    if (lower === "fact" || lower === "canon") return "设定";
    if (lower === "note" || lower === "foreshadow" || lower === "thread" || lower === "clue") return "伏笔";
    if (lower === "idea" || lower === "draft") return "脑洞";
    if (lower === "decision" || lower === "scene") return "名场面";
    if (lower === "outcome" || lower === "payoff") return "回收";
    if (lower === "principle" || lower === "world_lore" || lower === "theme") return "法则";
  }
  switch (lower) {
    case "fact":
    case "trigger":
      return "经历";
    case "event":
      return "往事";
    case "excerpt":
    case "evidence":
      return "摘录";
    case "canon":
      return "设定";
    case "metric":
    case "incident":
      return "现象";
    case "note":
    case "reflection":
      return "觉察";
    case "hypothesis":
      return "根因";
    case "bond":
      return "心结";
    case "insight":
    case "claim":
      return "思辨";
    case "foreshadow":
    case "thread":
      return "伏笔";
    case "idea":
    case "impulse":
      return "闪念";
    case "workaround":
      return "排查";
    case "memory":
      return "轶事";
    case "question":
      return "存疑";
    case "draft":
      return "脑洞";
    case "decision":
    case "practice":
    case "action":
      return "抉择";
    case "milestone":
      return "决议";
    case "turning_point":
      return "转折";
    case "synthesis":
    case "conclusion":
      return "新解";
    case "scene":
      return "名场面";
    case "outcome":
      return "蜕变";
    case "payoff":
      return "回收";
    case "principle":
    case "mindset":
      return "心法";
    case "guideline":
      return "规范";
    case "heritage":
      return "家风";
    case "wisdom":
    case "framework":
      return "通识";
    case "world_lore":
      return "法则";
    default:
      return clean.toUpperCase();
  }
}

const BUILTIN_ZH_TO_EN_NODE_LABELS: Readonly<Record<string, string>> = {
  // Layer 1
  记录: "Fact",
  事件: "Event",
  经历: "Fact",
  事实: "Fact",
  见闻: "Fact",
  现象: "Incident",
  指标: "Metric",
  故障: "Incident",
  局势: "Signal",
  情报: "Signal",
  线索: "Clue",
  实证: "Evidence",
  证据: "Evidence",
  痛点: "Pain",
  症结: "Pain",
  摘录: "Excerpt",
  设定: "Canon",
  正史: "Canon",
  人物小传: "Canon",
  言行: "Event",
  往事: "Event",
  交集: "Event",
  口述: "Event",
  史料: "Record",
  // Layer 2
  剖析: "Note",
  洞察: "Insight",
  觉察: "Note",
  思考: "Note",
  体悟: "Note",
  根因: "Cause",
  假说: "Hypothesis",
  机制: "Cause",
  推演: "Thesis",
  博弈: "Thesis",
  逻辑: "Thesis",
  推论: "Claim",
  归因: "Claim",
  盲区: "Blindspot",
  思辨: "Insight",
  洞见: "Insight",
  伏笔: "Clue",
  暗线: "Thread",
  底色: "Motive",
  诉求: "Motive",
  心结: "Motive",
  渊源: "Lineage",
  世系: "Lineage",
  // Layer 3
  灵感: "Idea",
  待办: "Idea",
  闪念: "Idea",
  纠结: "Idea",
  设想: "Idea",
  排查: "Probe",
  权宜: "Workaround",
  变数: "Risk",
  风险: "Risk",
  预案: "Plan",
  疑点: "Doubt",
  盲点: "Doubt",
  猜想: "Doubt",
  反例: "Doubt",
  存疑: "Doubt",
  实验: "Trial",
  尝试: "Trial",
  脑洞: "Draft",
  废案: "Draft",
  磨合: "Signal",
  试探: "Signal",
  信号: "Signal",
  疑云: "Lore",
  轶事: "Memory",
  未言: "Memory",
  // Layer 4
  定夺: "Decision",
  决定: "Decision",
  抉择: "Decision",
  决策: "Decision",
  操作: "Action",
  结果: "Outcome",
  复盘: "Outcome",
  蜕变: "Outcome",
  验证: "Outcome",
  决议: "Decision",
  里程碑: "Milestone",
  修复: "Milestone",
  拍板: "Call",
  盈亏: "Outcome",
  定论: "Verdict",
  真相: "Verdict",
  结论: "Verdict",
  证伪: "Verdict",
  新解: "Thesis",
  名场面: "Scene",
  回收: "Payoff",
  分寸: "Boundary",
  边界: "Boundary",
  默契: "Boundary",
  约定: "Boundary",
  考证: "Milestone",
  转折: "Milestone",
  传承: "Outcome",
  // Layer 5
  准则: "Principle",
  铁律: "Principle",
  原则: "Principle",
  心法: "Principle",
  规范: "Rule",
  红线: "Rule",
  纪律: "Discipline",
  护城河: "Discipline",
  模型: "Model",
  定律: "Model",
  内化: "Habit",
  通识: "Wisdom",
  法则: "Theme",
  母题: "Theme",
  识人经: "Wisdom",
  相处之道: "Wisdom",
  家训: "Heritage",
  家风: "Heritage",
};

export function resolveEnglishNodeTypeLabel(rawTag: string): string {
  const clean = rawTag.trim();
  if (!clean) return "";
  const mappedZh = BUILTIN_ZH_TO_EN_NODE_LABELS[clean];
  if (mappedZh) return mappedZh;
  if (/[\u4e00-\u9fa5]/.test(clean)) {
    return clean;
  }
  if (/^[A-Z0-9]{2,5}$/.test(clean)) {
    return clean;
  }
  return clean
    .replace(/[_-]+/g, " ")
    .toLowerCase()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

export function resolveNodeTypeLabel(
  rawTag: string,
  modeId: string = activeEditorDomainMode,
  lang: EditorLangCode = activeEditorLang,
): string {
  return lang === "en"
    ? resolveEnglishNodeTypeLabel(rawTag)
    : resolveChineseNodeTypeLabel(rawTag, modeId);
}

export function classifyNodeTagSubkind(rawTag: string): string {
  const raw = rawTag.trim().toLowerCase();
  if (
    [
      "记录",
      "痛点",
      "症结",
      "言行",
      "口述",
      "史料",
      "局势",
      "情报",
      "信号",
      "线索",
      "实证",
      "证据",
      "经历",
      "事实",
      "往事",
      "交集",
      "摘录",
      "见闻",
      "设定",
      "正史",
      "现象",
      "指标",
      "故障",
      "fact",
      "canon",
      "event",
      "excerpt",
      "evidence",
      "trigger",
      "metric",
      "incident",
    ].includes(raw)
  ) {
    return "fact";
  }
  if (
    [
      "剖析",
      "盲区",
      "归因",
      "根因",
      "底色",
      "诉求",
      "渊源",
      "世系",
      "推演",
      "博弈",
      "逻辑",
      "推论",
      "机制",
      "假说",
      "觉察",
      "思考",
      "心结",
      "体悟",
      "思辨",
      "洞见",
      "伏笔",
      "暗线",
      "note",
      "reflection",
      "bond",
      "insight",
      "claim",
      "foreshadow",
      "thread",
      "hypothesis",
    ].includes(raw)
  ) {
    return "note";
  }
  if (
    [
      "灵感",
      "实验",
      "尝试",
      "排查",
      "权宜",
      "磨合",
      "试探",
      "疑云",
      "变数",
      "风险",
      "设想",
      "疑点",
      "盲点",
      "猜想",
      "闪念",
      "纠结",
      "轶事",
      "未言",
      "存疑",
      "脑洞",
      "废案",
      "idea",
      "impulse",
      "memory",
      "question",
      "draft",
      "workaround",
    ].includes(raw)
  ) {
    return "idea";
  }
  if (
    [
      "定夺",
      "验证",
      "复盘",
      "决议",
      "里程碑",
      "修复",
      "分寸",
      "边界",
      "默契",
      "考证",
      "拍板",
      "操作",
      "决策",
      "定论",
      "真相",
      "结论",
      "抉择",
      "决定",
      "转折",
      "约定",
      "新解",
      "名场面",
      "decision",
      "action",
      "turning_point",
      "synthesis",
      "conclusion",
      "scene",
      "practice",
      "milestone",
    ].includes(raw)
  ) {
    return "decision";
  }
  if (["蜕变", "结果", "回收", "outcome", "payoff"].includes(raw)) {
    return "outcome";
  }
  if (
    [
      "准则",
      "内化",
      "规范",
      "红线",
      "识人经",
      "家训",
      "纪律",
      "铁律",
      "模型",
      "定律",
      "心法",
      "原则",
      "家风",
      "相处之道",
      "通识",
      "母题",
      "法则",
      "人物小传",
      "principle",
      "mindset",
      "heritage",
      "wisdom",
      "framework",
      "world_lore",
      "guideline",
    ].includes(raw)
  ) {
    return "principle";
  }
  if (/(准则|心法|原则|规范|红线|家训|家风|纪律|铁律|法则|之道|经|模型|通识|定律)/.test(raw)) {
    return "principle";
  }
  if (/(定夺|抉择|决定|决议|里程碑|修复|拍板|定论|验证|考证|分寸|边界|转折|突破|蜕变|结果|方案|操作|行动)/.test(raw)) {
    return "decision";
  }
  if (/(灵感|闪念|实验|尝试|试探|磨合|疑云|疑点|变数|风险|存疑|脑洞|猜想|梦境)/.test(raw)) {
    return "idea";
  }
  if (/(剖析|归因|盲区|底色|渊源|推演|博弈|推论|机制|思辨|觉察|思考|心结|伏笔|暗线)/.test(raw)) {
    return "note";
  }
  return "fact";
}

/**
 * Pure tokenizer for Keystave Bi-Temporal Markdown lines (Obsidian Minimal / Linear style — zero emojis).
 * Used both by the CodeMirror 6 Live-Preview `ViewPlugin` and by headless unit tests.
 */
export function scanKeystaveLineTokens(
  lineText: string,
  lineStartOffset = 0,
  extraRules: readonly CustomKeystaveTokenRule[] = dynamicEditorTokenRules,
  lang: EditorLangCode = activeEditorLang,
): KeystaveTokenMatch[] {
  const matches: KeystaveTokenMatch[] = [];

  const rules: Array<{
    regex: RegExp;
    kind: KeystaveTokenMatch["kind"];
    formatLabel: (m: RegExpExecArray) => string;
    getSubkind?: (m: RegExpExecArray) => string;
    colorHex?: string;
  }> = [
    ...extraRules.map((r) => ({
      regex: new RegExp(
        r.regex.source,
        r.regex.flags.includes("g") ? r.regex.flags : `${r.regex.flags}g`,
      ),
      kind: (r.kind as KeystaveTokenMatch["kind"]) || "status_stale",
      formatLabel: r.formatLabel,
      getSubkind: r.getSubkind,
      colorHex: r.colorHex,
    })),
    {
      regex:
        /\[(记录|剖析|灵感|定夺|准则|痛点|症结|盲区|归因|实验|尝试|验证|复盘|内化|言行|底色|诉求|磨合|试探|信号|分寸|边界|默契|识人经|口述|史料|渊源|世系|疑云|考证|家训|局势|情报|推演|博弈|逻辑|变数|风险|设想|拍板|操作|决策|纪律|铁律|线索|实证|证据|推论|机制|假说|疑点|盲点|猜想|定论|真相|结论|模型|定律|经历|事实|觉察|思考|闪念|纠结|抉择|蜕变|决定|结果|心法|原则|往事|交集|心结|体悟|轶事|未言|转折|约定|家风|相处之道|摘录|见闻|思辨|洞见|存疑|新解|通识|母题|设定|正史|伏笔|暗线|脑洞|废案|名场面|回收|法则|人物小传|fact|note|idea|decision|outcome|principle|action|claim|evidence|question|canon|foreshadow|thread|draft|scene|payoff|world_lore|event|bond|memory|turning_point|heritage|excerpt|insight|synthesis|wisdom|trigger|reflection|impulse|practice|mindset)\]/gi,
      kind: "node_type",
      formatLabel: (m) => resolveNodeTypeLabel(m[1], activeEditorDomainMode, lang),
      getSubkind: (m) => classifyNodeTagSubkind(m[1]),
    },
    {
      // Support any custom user-defined node tag `[自定义词]` when followed by `#node-id`
      regex: /\[([\u4e00-\u9fa5a-zA-Z0-9_-]{1,12})\](?=\s+#[a-zA-Z0-9_-]+)/g,
      kind: "node_type",
      formatLabel: (m) => resolveNodeTypeLabel(m[1], activeEditorDomainMode, lang),
      getSubkind: (m) => classifyNodeTagSubkind(m[1]),
    },
    {
      regex: /\(falsified(?:\s+@([0-9]{4}-[0-9]{2}-[0-9]{2}))?\)/g,
      kind: "status_falsified",
      formatLabel: (m) => (m[1] ? `FALSIFIED · ${m[1].slice(5)}` : "FALSIFIED"),
    },
    {
      regex: /\(stale\)/g,
      kind: "status_stale",
      formatLabel: () => "STALE",
    },
    {
      regex: /(?:-\s*)?@(?:source|引用|来源):\s*(sources\/[^\s"]+?\.(?:md|markdown|txt)(?:#L\d+(?:-L?\d+)?)?)(?:\s+"([^"]+)")?/g,
      kind: "source_ref",
      formatLabel: (m) => {
        const shortTarget = m[1].replace(/^sources\//, "");
        return m[2] ? `SOURCE · ${m[2]} (${shortTarget})` : `SOURCE · ${shortTarget}`;
      },
      getSubkind: (m) => (m[2] ? `${m[1]} "${m[2]}"` : m[1]),
    },
    {
      regex: /(?:<-\s*(?:causes|supports|depends_on)|->\s*links):/g,
      kind: "edge_positive",
      formatLabel: (m) => {
        const isOut = m[0].trim().startsWith("->");
        const rel = m[0].replace(/^(<-|->)\s*/, "").replace(/:$/, "");
        return `${isOut ? "→" : "←"} ${rel}`;
      },
    },
    {
      regex: /!\s*(?:falsifies|supersedes):/g,
      kind: "edge_negative",
      formatLabel: (m) => `! ${m[0].replace(/^!\s*/, "").replace(/:$/, "")}`,
    },
    {
      regex: /#[a-zA-Z0-9_-]+/g,
      kind: "node_id",
      formatLabel: (m) => m[0],
    },
    {
      regex: /@([0-9]{4}-[0-9]{2}-[0-9]{2})/g,
      kind: "date_tag",
      formatLabel: (m) => m[1],
    },
    {
      regex: /@([^\s@#()[.,;:!?0-9][^\s@#()[.,;:!?]*)/g,
      kind: "entity_tag",
      formatLabel: (m) => `@${m[1]}`,
    },
  ];

  for (const rule of rules) {
    let m: RegExpExecArray | null;
    while ((m = rule.regex.exec(lineText)) !== null) {
      const from = lineStartOffset + m.index;
      const to = from + m[0].length;
      const overlaps = matches.some((ex) => !(to <= ex.from || from >= ex.to));
      if (!overlaps) {
        matches.push({
          from,
          to,
          kind: rule.kind,
          label: rule.formatLabel(m),
          subkind: rule.getSubkind ? rule.getSubkind(m) : undefined,
          colorHex: rule.colorHex,
          raw: m[0],
        });
      }
    }
  }

  matches.sort((a, b) => a.from - b.from);
  return matches;
}

/**
 * Extracts the nearest `#node-id` at or above `cursorLineNumber` (1-indexed) in a Markdown document,
 * enabling bidirectional Cursor -> Graph node highlighting.
 */
export function extractNodeIdAtCursorLine(docText: string, cursorLineNumber: number): string | null {
  const lines = docText.split("\n");
  const startIdx = Math.min(Math.max(0, cursorLineNumber - 1), lines.length - 1);

  for (let i = startIdx; i >= Math.max(0, startIdx - 8); i--) {
    const line = lines[i] ?? "";
    const m = line.match(/^\s*-\s*\[[^\]]+\]\s*(#[a-zA-Z0-9_-]+)/);
    if (m) {
      return m[1];
    }
    if (i < startIdx && /^\s*-\s*\[/.test(line)) {
      break;
    }
  }
  return null;
}

class KeystavePillWidget extends WidgetType {
  readonly token: KeystaveTokenMatch;

  constructor(token: KeystaveTokenMatch) {
    super();
    this.token = token;
  }

  override eq(other: KeystavePillWidget): boolean {
    return (
      this.token.kind === other.token.kind &&
      this.token.label === other.token.label &&
      this.token.colorHex === other.token.colorHex &&
      this.token.raw === other.token.raw
    );
  }

  override toDOM(): HTMLElement {
    const span = document.createElement("span");
    const subClass =
      this.token.subkind && this.token.kind === "node_type"
        ? ` cm-ks-type-${this.token.subkind}`
        : "";
    span.className = `cm-ks-pill cm-ks-${this.token.kind}${subClass}`;
    span.textContent = this.token.label;
    span.title = `${this.token.raw}`;
    span.dataset.raw = this.token.raw;
    span.dataset.kind = this.token.kind;
    if (this.token.subkind) {
      span.dataset.subkind = this.token.subkind;
    }
    if (this.token.colorHex) {
      span.dataset.colorHex = this.token.colorHex;
      span.style.color = this.token.colorHex;
      span.style.borderColor = `${this.token.colorHex}55`;
    }
    return span;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

export const refreshDynamicTokensEffect = StateEffect.define<number>();

/**
 * Obsidian Minimal + Linear style Live Preview plugin for CodeMirror 6:
 * - Renders Keystave tokens (`[fact]`, `#f-101`, `@2026-06-17`, `@W女士`, `(falsified)`, `<- causes:`)
 *   as sleek inline pills on inactive lines, and reveals raw Markdown syntax on the active cursor line.
 * - Styles indented causal edge lines (`  <- causes: #f-101`) with a vertical indentation guide.
 */
export function createKeystaveLivePreviewExtension(options?: {
  onCursorNodeChange?: (nodeId: string | null, lineNumber: number) => void;
}) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = this.buildDecorations(view);
      }

      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.selectionSet ||
          update.transactions.some((t) =>
            t.effects.some((e) => e.is(refreshDynamicTokensEffect)),
          )
        ) {
          this.decorations = this.buildDecorations(update.view);
        }
        if (update.selectionSet && options?.onCursorNodeChange) {
          const head = update.state.selection.main.head;
          const line = update.state.doc.lineAt(head);
          const nodeId = extractNodeIdAtCursorLine(update.state.doc.toString(), line.number);
          options.onCursorNodeChange(nodeId, line.number);
        }
      }

      buildDecorations(view: EditorView): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();
        const activeLines = new Set<number>();
        for (const r of view.state.selection.ranges) {
          const startLine = view.state.doc.lineAt(r.from).number;
          const endLine = view.state.doc.lineAt(r.to).number;
          for (let l = startLine; l <= endLine; l++) {
            activeLines.add(l);
          }
        }

        for (const { from, to } of view.visibleRanges) {
          let pos = from;
          while (pos <= to) {
            const line = view.state.doc.lineAt(pos);
            const trimmed = line.text.trimStart();
            const isIndentedEdge =
              line.text.startsWith("  ") &&
              (trimmed.startsWith("<-") ||
                trimmed.startsWith("->") ||
                trimmed.startsWith("!") ||
                trimmed.startsWith("- <-") ||
                trimmed.startsWith("- ->") ||
                trimmed.startsWith("- !") ||
                trimmed.startsWith("- @source:") ||
                trimmed.startsWith("@source:") ||
                trimmed.startsWith("- @引用:") ||
                trimmed.startsWith("- @来源:"));

            if (isIndentedEdge) {
              builder.add(line.from, line.from, Decoration.line({ class: "cm-ks-indented-edge-line" }));
            } else if (trimmed.startsWith("## ")) {
              builder.add(line.from, line.from, Decoration.line({ class: "cm-ks-section-h2-line" }));
            } else if (trimmed.startsWith("# ")) {
              builder.add(line.from, line.from, Decoration.line({ class: "cm-ks-doc-h1-line" }));
            }

            if (!activeLines.has(line.number)) {
              const tokens = scanKeystaveLineTokens(line.text, line.from);
              for (const tok of tokens) {
                builder.add(
                  tok.from,
                  tok.to,
                  Decoration.replace({
                    widget: new KeystavePillWidget(tok),
                  }),
                );
              }
            }
            pos = line.to + 1;
          }
        }
        return builder.finish();
      }
    },
    {
      decorations: (v) => v.decorations,
    },
  );
}

export interface KeystaveCompletionItem {
  kind: "node_type" | "edge_rel" | "node_id" | "entity_or_date";
  label: string;
  detail: string;
  insertText: string;
  /** Character offset from the start of `linePrefix` where replacement begins. */
  replaceFromOffset: number;
}

export interface KeystaveCompletionContext {
  linePrefix: string;
  modeId?: string;
  lang?: EditorLangCode;
  nodes?: ReadonlyArray<{
    id: string;
    node_type?: string;
    content?: string;
  }>;
  entities?: ReadonlyArray<string>;
  today?: string;
}

const EDGE_RELATION_COMPLETIONS: ReadonlyArray<{
  rel: string;
  label: string;
  detailZh: string;
  detailEn: string;
}> = [
  { rel: "<- causes: #", label: "<- causes:", detailZh: "正向因果 · 导致", detailEn: "Positive · Causes" },
  { rel: "<- supports: #", label: "<- supports:", detailZh: "正向支撑 · 印证", detailEn: "Positive · Supports" },
  { rel: "<- depends_on: #", label: "<- depends_on:", detailZh: "正向依赖 · 前提", detailEn: "Positive · Depends on" },
  { rel: "-> links: #", label: "-> links:", detailZh: "正向关联 · 延伸", detailEn: "Positive · Links" },
  { rel: "! falsifies: #", label: "! falsifies:", detailZh: "反向证伪 · 推翻", detailEn: "Negative · Falsifies" },
  { rel: "! supersedes: #", label: "! supersedes:", detailZh: "反向迭代 · 取代", detailEn: "Negative · Supersedes" },
];

/**
 * Pure AST completion resolver for Keystave Markdown (`cases/*.md` and `principles/*.md`).
 * Suggests:
 * 1. Mode-aware node type tags (`[fact]`, `[note]`, `[idea]`, `[decision]`, `[outcome]`) after `- [`
 * 2. Polarized edge relations (`<- causes: #`, `! falsifies: #`, ...) on indented lines
 * 3. Existing project `#node-id`s with content snippets after `#`
 * 4. `@YYYY-MM-DD` (today), `@source:`, and existing `@entity` names after `@`
 */
export function resolveKeystaveEditorCompletions(
  ctx: KeystaveCompletionContext,
): KeystaveCompletionItem[] {
  const { linePrefix } = ctx;
  const modeId = ctx.modeId || activeEditorDomainMode;
  const lang = ctx.lang ?? activeEditorLang;

  // 1. Node type tag at start of bullet: `- [fa`
  const nodeTypeMatch = linePrefix.match(/^(\s*-\s*)\[([^\][\s]*)$/);
  if (nodeTypeMatch) {
    const replaceFromOffset = nodeTypeMatch[1].length;
    const rawQuery = nodeTypeMatch[2];
    const query = rawQuery.toLowerCase();
    const baseTags = ["fact", "note", "idea", "decision", "outcome"];
    return baseTags
      .map((tag) => {
        const zhLabel = resolveChineseNodeTypeLabel(tag, modeId);
        const enLabel =
          tag === "outcome" && zhLabel !== "回收"
            ? "Outcome"
            : resolveEnglishNodeTypeLabel(zhLabel);
        return {
          kind: "node_type" as const,
          label: `[${tag}]`,
          detail: lang === "en" ? enLabel : zhLabel,
          insertText: `[${tag}] `,
          replaceFromOffset,
          tag,
          zhLabel,
          enLabel,
        };
      })
      .filter(
        (item) =>
          !query ||
          item.tag.startsWith(query) ||
          (lang === "en"
            ? item.enLabel.toLowerCase().startsWith(query)
            : item.zhLabel.includes(rawQuery)),
      )
      .map(({ tag: _tag, zhLabel: _zh, enLabel: _en, ...rest }) => rest);
  }

  // 2. Indented causal edge relation: `  - <-` or `  !`
  const edgeRelMatch = linePrefix.match(
    /^(\s{2,}(?:-\s*)?)((?:<-|->|!)\s*[a-zA-Z_]*)$/,
  );
  if (edgeRelMatch) {
    const replaceFromOffset = edgeRelMatch[1].length;
    const rawQuery = edgeRelMatch[2].replace(/\s+/g, " ").trim().toLowerCase();
    return EDGE_RELATION_COMPLETIONS.filter(
      (c) =>
        c.rel.toLowerCase().startsWith(rawQuery) ||
        c.label.toLowerCase().includes(rawQuery),
    ).map((c) => ({
      kind: "edge_rel" as const,
      label: c.label,
      detail: lang === "en" ? c.detailEn : c.detailZh,
      insertText: c.rel,
      replaceFromOffset,
    }));
  }

  // 3. Target `#node-id` after whitespace, `:`, or `(`
  const nodeIdMatch = linePrefix.match(/([\s:(])#([a-zA-Z0-9_-]*)$/);
  if (nodeIdMatch) {
    const replaceFromOffset = linePrefix.lastIndexOf("#");
    const rawQuery = nodeIdMatch[2];
    const query = rawQuery.toLowerCase();
    const nodes = ctx.nodes ?? [];
    const matched = nodes
      .map((n) => {
        const cleanId = n.id.replace(/^#/, "");
        const rawContent = (n.content ?? "").trim().replace(/\s+/g, " ");
        const detail =
          rawContent.length > 34
            ? `${rawContent.slice(0, 34)}…`
            : rawContent || (n.node_type ?? "node");
        return {
          kind: "node_id" as const,
          label: `#${cleanId}`,
          detail,
          insertText: `#${cleanId}`,
          replaceFromOffset,
          cleanId,
          rawContent,
        };
      })
      .filter(
        (item) =>
          !query ||
          item.cleanId.toLowerCase().includes(query) ||
          item.rawContent.toLowerCase().includes(query),
      )
      .slice(0, 8);
    if (matched.length === 1 && matched[0].cleanId === rawQuery) {
      return [];
    }
    return matched.map(({ cleanId: _c, rawContent: _r, ...rest }) => rest);
  }

  // 4. `@entity`, `@today`, or `@source:` after whitespace, `(`, or bullet prefix
  const atMatch = linePrefix.match(/(?:[\s(]|^\s*-\s*)@([^\s@#()[\]]*)$/);
  if (atMatch) {
    const replaceFromOffset = linePrefix.lastIndexOf("@");
    const rawQuery = atMatch[1];
    const query = rawQuery.toLowerCase();
    const today = ctx.today || localDateString();
    const candidates: KeystaveCompletionItem[] = [
      {
        kind: "entity_or_date",
        label: `@${today}`,
        detail: lang === "en" ? "Today · @time" : "今日日期 · @time",
        insertText: `@${today} `,
        replaceFromOffset,
      },
    ];
    if (/^\s{2,}(?:-\s*)?@[^\s]*$/.test(linePrefix)) {
      candidates.push({
        kind: "entity_or_date",
        label: "@source:",
        detail: lang === "en" ? "Source citation" : "来源溯源引用",
        insertText: "@source: sources/",
        replaceFromOffset,
      });
    }
    for (const ent of ctx.entities ?? []) {
      const cleanEnt = ent.replace(/^@/, "").trim();
      if (!cleanEnt) continue;
      candidates.push({
        kind: "entity_or_date",
        label: `@${cleanEnt}`,
        detail: lang === "en" ? "Entity · @entity" : "实体锚点 · @entity",
        insertText: `@${cleanEnt} `,
        replaceFromOffset,
      });
    }
    const filtered = candidates
      .filter((item) => !query || item.label.slice(1).toLowerCase().includes(query))
      .slice(0, 8);
    if (filtered.length === 1 && filtered[0].label === `@${rawQuery}`) {
      return [];
    }
    return filtered;
  }

  return [];
}
