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
    | "edge_negative";
  label: string;
  raw: string;
}

/**
 * Pure tokenizer for Keystone Bi-Temporal Markdown lines.
 * Used both by the CodeMirror 6 Live-Preview `ViewPlugin` and by headless unit tests.
 */
export function scanKeystoneLineTokens(lineText: string, lineStartOffset = 0): KeystoneTokenMatch[] {
  const matches: KeystoneTokenMatch[] = [];

  const rules: Array<{
    regex: RegExp;
    kind: KeystoneTokenMatch["kind"];
    formatLabel: (m: RegExpExecArray) => string;
  }> = [
    {
      regex: /\[(fact|note|idea|decision|outcome|principle|action|claim|evidence|question)\]/gi,
      kind: "node_type",
      formatLabel: (m) => m[1].toUpperCase(),
    },
    {
      regex: /\(falsified(?:\s+@([0-9]{4}-[0-9]{2}-[0-9]{2}))?\)/g,
      kind: "status_falsified",
      formatLabel: (m) => (m[1] ? `✕ FALSIFIED @${m[1]}` : "✕ FALSIFIED"),
    },
    {
      regex: /\(stale\)/g,
      kind: "status_stale",
      formatLabel: () => "⚠ STALE",
    },
    {
      regex: /(?:<-\s*(?:causes|supports|depends_on)|->\s*links):/g,
      kind: "edge_positive",
      formatLabel: (m) => `⟵ ${m[0].replace(/^(<-|->)\s*/, "").replace(/:$/, "")}`,
    },
    {
      regex: /!\s*(?:falsifies|supersedes):/g,
      kind: "edge_negative",
      formatLabel: (m) => `⚡ ${m[0].replace(/^!\s*/, "").replace(/:$/, "")}`,
    },
    {
      regex: /#[a-zA-Z0-9_-]+/g,
      kind: "node_id",
      formatLabel: (m) => m[0],
    },
    {
      regex: /@([0-9]{4}-[0-9]{2}-[0-9]{2})/g,
      kind: "date_tag",
      formatLabel: (m) => `📅 ${m[1]}`,
    },
    {
      regex: /@([^\s@#()[.,;:!?0-9][^\s@#()[.,;:!?]*)/g,
      kind: "entity_tag",
      formatLabel: (m) => `👤 @${m[1]}`,
    },
  ];

  for (const rule of rules) {
    let m: RegExpExecArray | null;
    while ((m = rule.regex.exec(lineText)) !== null) {
      const from = lineStartOffset + m.index;
      const to = from + m[0].length;
      // Avoid overlapping token ranges
      const overlaps = matches.some((ex) => !(to <= ex.from || from >= ex.to));
      if (!overlaps) {
        matches.push({
          from,
          to,
          kind: rule.kind,
          label: rule.formatLabel(m),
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

  for (let i = startIdx; i >= Math.max(0, startIdx - 5); i--) {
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
      this.token.raw === other.token.raw
    );
  }

  override toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = `cm-ks-pill cm-ks-${this.token.kind}`;
    span.textContent = this.token.label;
    span.title = `Raw Markdown: ${this.token.raw} (click to edit or filter)`;
    span.dataset.raw = this.token.raw;
    span.dataset.kind = this.token.kind;
    return span;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

export const setLivePreviewEffect = StateEffect.define<boolean>();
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
 * Obsidian-style Live Preview plugin for CodeMirror 6:
 * Renders Keystone tokens (`[fact]`, `#f-101`, `@2026-06-17`, `@W女士`, `(falsified)`, `<- causes:`)
 * as inline capsule badges on inactive lines, and reveals raw Markdown syntax on the active cursor line.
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
          update.transactions.some((t) => t.effects.some((e) => e.is(setLivePreviewEffect)))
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
            // If cursor is NOT on this line, decorate Keystone tokens as Obsidian Live-Preview pills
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
