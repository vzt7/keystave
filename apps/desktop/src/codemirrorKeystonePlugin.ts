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

export function setDynamicEditorTokenRules(rules: CustomKeystoneTokenRule[]): void {
  dynamicEditorTokenRules = [...rules];
}

export function getDynamicEditorTokenRules(): readonly CustomKeystoneTokenRule[] {
  return dynamicEditorTokenRules;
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
      regex: /\[(fact|note|idea|decision|outcome|principle|action|claim|evidence|question)\]/gi,
      kind: "node_type",
      formatLabel: (m) => m[1].toUpperCase(),
      getSubkind: (m) => m[1].toLowerCase(),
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
    const m = line.match(/^\s*-\s*\[[a-zA-Z_]+\]\s*(#[a-zA-Z0-9_-]+)/);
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
