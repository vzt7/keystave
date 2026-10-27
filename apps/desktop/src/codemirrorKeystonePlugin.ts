import { RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";

export interface KeystoneTokenMatch {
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

export interface CustomKeystoneTokenRule {
  id: string;
  regex: RegExp;
  kind: KeystoneTokenMatch["kind"] | (string & {});
  formatLabel: (m: RegExpExecArray) => string;
  getSubkind?: (m: RegExpExecArray) => string;
  colorHex?: string;
}

let dynamicEditorTokenRules: CustomKeystoneTokenRule[] = [];
let activeEditorDomainMode = "decision_os";

export function setDynamicEditorTokenRules(rules: CustomKeystoneTokenRule[]): void {
  dynamicEditorTokenRules = [...rules];
}

export function getDynamicEditorTokenRules(): readonly CustomKeystoneTokenRule[] {
  return dynamicEditorTokenRules;
}

export function setActiveEditorDomainMode(modeId: string): void {
  activeEditorDomainMode = modeId || "decision_os";
}

export function getActiveEditorDomainMode(): string {
  return activeEditorDomainMode;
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
  if (modeId === "kinship_chronicle") {
    if (lower === "fact" || lower === "event" || lower === "trigger") return "往事";
    if (lower === "note" || lower === "bond" || lower === "reflection") return "心结";
    if (lower === "idea" || lower === "memory" || lower === "draft") return "轶事";
    if (lower === "decision" || lower === "turning_point" || lower === "action") return "转折";
    if (lower === "outcome") return "约定";
    if (lower === "principle" || lower === "heritage") return "家风";
  } else if (modeId === "knowledge_inquiry") {
    if (lower === "fact" || lower === "excerpt" || lower === "evidence") return "摘录";
    if (lower === "note" || lower === "insight" || lower === "claim") return "思辨";
    if (lower === "idea" || lower === "question" || lower === "draft") return "存疑";
    if (lower === "decision" || lower === "synthesis" || lower === "conclusion") return "新解";
    if (lower === "outcome") return "定论";
    if (lower === "principle" || lower === "wisdom" || lower === "framework") return "通识";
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
    case "note":
    case "reflection":
      return "觉察";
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

/**
 * Pure tokenizer for Keystone Bi-Temporal Markdown lines (Obsidian Minimal / Linear style — zero emojis).
 * Used both by the CodeMirror 6 Live-Preview `ViewPlugin` and by headless unit tests.
 */
export function scanKeystoneLineTokens(
  lineText: string,
  lineStartOffset = 0,
  extraRules: readonly CustomKeystoneTokenRule[] = dynamicEditorTokenRules,
): KeystoneTokenMatch[] {
  const matches: KeystoneTokenMatch[] = [];

  const rules: Array<{
    regex: RegExp;
    kind: KeystoneTokenMatch["kind"];
    formatLabel: (m: RegExpExecArray) => string;
    getSubkind?: (m: RegExpExecArray) => string;
    colorHex?: string;
  }> = [
    ...extraRules.map((r) => ({
      regex: new RegExp(
        r.regex.source,
        r.regex.flags.includes("g") ? r.regex.flags : `${r.regex.flags}g`,
      ),
      kind: (r.kind as KeystoneTokenMatch["kind"]) || "status_stale",
      formatLabel: r.formatLabel,
      getSubkind: r.getSubkind,
      colorHex: r.colorHex,
    })),
    {
      regex:
        /\[(经历|事实|觉察|思考|闪念|纠结|抉择|蜕变|决定|结果|心法|原则|往事|交集|心结|体悟|轶事|未言|转折|约定|家风|相处之道|摘录|见闻|思辨|洞见|存疑|灵感|新解|定论|通识|母题|设定|正史|伏笔|暗线|脑洞|废案|名场面|回收|法则|人物小传|fact|note|idea|decision|outcome|principle|action|claim|evidence|question|canon|foreshadow|thread|draft|scene|payoff|world_lore|event|bond|memory|turning_point|heritage|excerpt|insight|synthesis|wisdom|trigger|reflection|impulse|practice|mindset)\]/gi,
      kind: "node_type",
      formatLabel: (m) => resolveChineseNodeTypeLabel(m[1]),
      getSubkind: (m) => {
        const raw = m[1].toLowerCase();
        if (
          raw === "经历" ||
          raw === "事实" ||
          raw === "往事" ||
          raw === "交集" ||
          raw === "摘录" ||
          raw === "见闻" ||
          raw === "设定" ||
          raw === "正史" ||
          raw === "canon" ||
          raw === "event" ||
          raw === "excerpt" ||
          raw === "evidence" ||
          raw === "trigger"
        ) {
          return "fact";
        }
        if (
          raw === "觉察" ||
          raw === "思考" ||
          raw === "心结" ||
          raw === "体悟" ||
          raw === "思辨" ||
          raw === "洞见" ||
          raw === "伏笔" ||
          raw === "暗线" ||
          raw === "reflection" ||
          raw === "bond" ||
          raw === "insight" ||
          raw === "claim" ||
          raw === "foreshadow" ||
          raw === "thread"
        ) {
          return "note";
        }
        if (
          raw === "闪念" ||
          raw === "纠结" ||
          raw === "轶事" ||
          raw === "未言" ||
          raw === "存疑" ||
          raw === "灵感" ||
          raw === "脑洞" ||
          raw === "废案" ||
          raw === "impulse" ||
          raw === "memory" ||
          raw === "question" ||
          raw === "draft"
        ) {
          return "idea";
        }
        if (
          raw === "抉择" ||
          raw === "决定" ||
          raw === "转折" ||
          raw === "约定" ||
          raw === "新解" ||
          raw === "定论" ||
          raw === "名场面" ||
          raw === "turning_point" ||
          raw === "synthesis" ||
          raw === "scene" ||
          raw === "practice"
        ) {
          return "decision";
        }
        if (raw === "蜕变" || raw === "结果" || raw === "回收" || raw === "payoff") {
          return "outcome";
        }
        if (
          raw === "心法" ||
          raw === "原则" ||
          raw === "家风" ||
          raw === "相处之道" ||
          raw === "通识" ||
          raw === "母题" ||
          raw === "法则" ||
          raw === "人物小传" ||
          raw === "mindset" ||
          raw === "heritage" ||
          raw === "wisdom" ||
          raw === "world_lore"
        ) {
          return "principle";
        }
        return raw;
      },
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
      regex: /(?:-\s*)?@(?:source|引用|来源):\s*(sources\/[^\s"]+?\.md(?:#L\d+(?:-L?\d+)?)?)(?:\s+"([^"]+)")?/g,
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

class KeystonePillWidget extends WidgetType {
  readonly token: KeystoneTokenMatch;

  constructor(token: KeystoneTokenMatch) {
    super();
    this.token = token;
  }

  override eq(other: KeystonePillWidget): boolean {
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

export const setLivePreviewEffect = StateEffect.define<boolean>();
export const refreshDynamicTokensEffect = StateEffect.define<number>();
export const highlightNewlyWovenLinesEffect = StateEffect.define<number[]>();

export const newlyWovenLinesField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(highlightNewlyWovenLinesEffect)) {
        const builder = new RangeSetBuilder<Decoration>();
        const sortedLines = [...new Set(e.value)].sort((a, b) => a - b);
        for (const lineNo of sortedLines) {
          if (lineNo >= 1 && lineNo <= tr.state.doc.lines) {
            const line = tr.state.doc.line(lineNo);
            builder.add(
              line.from,
              line.from,
              Decoration.line({ class: "cm-ks-ai-woven-line" }),
            );
          }
        }
        deco = builder.finish();
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/**
 * Obsidian Minimal + Linear style Live Preview plugin for CodeMirror 6:
 * - Renders Keystone tokens (`[fact]`, `#f-101`, `@2026-06-17`, `@W女士`, `(falsified)`, `<- causes:`)
 *   as sleek inline pills on inactive lines, and reveals raw Markdown syntax on the active cursor line.
 * - Styles indented causal edge lines (`  <- causes: #f-101`) with a vertical indentation guide.
 */
export function createKeystoneLivePreviewExtension(options?: {
  onCursorNodeChange?: (nodeId: string | null, lineNumber: number) => void;
}) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      livePreviewEnabled = true;

      constructor(view: EditorView) {
        this.decorations = this.buildDecorations(view);
      }

      update(update: ViewUpdate) {
        for (const tr of update.transactions) {
          for (const e of tr.effects) {
            if (e.is(setLivePreviewEffect)) {
              this.livePreviewEnabled = e.value;
            }
          }
        }
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.selectionSet ||
          update.transactions.some((t) =>
            t.effects.some(
              (e) => e.is(setLivePreviewEffect) || e.is(refreshDynamicTokensEffect),
            ),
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
        if (!this.livePreviewEnabled) {
          return Decoration.none;
        }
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
              const tokens = scanKeystoneLineTokens(line.text, line.from);
              for (const tok of tokens) {
                builder.add(
                  tok.from,
                  tok.to,
                  Decoration.replace({
                    widget: new KeystonePillWidget(tok),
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
