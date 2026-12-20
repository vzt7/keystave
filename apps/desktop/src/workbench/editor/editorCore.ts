// CodeMirror woven-line highlight, save and jump-to-line.
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { wb } from "../core/state.ts";

export const setNewlyWovenLinesEffect = StateEffect.define<number[]>();
export const newlyWovenLinesField = StateField.define<DecorationSet>({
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

export { saveMarkdownNow } from "./documentSession.ts";

export function jumpToEditorLine(fileLineNumber: number, nodeId?: string, focusEditor = false) {
  if (!wb.editorView) return;
  const doc = wb.editorView.state.doc;
  const bodyLine = Math.max(1, fileLineNumber - wb.currentFrontmatterLineCount);
  const clampedLine = Math.max(1, Math.min(doc.lines, bodyLine));
  const lineObj = doc.line(clampedLine);

  wb.editorView.dispatch({
    selection: { anchor: lineObj.from, head: lineObj.to },
    effects: [
      EditorView.scrollIntoView(lineObj.from, { y: "center" }),
      setNewlyWovenLinesEffect.of([clampedLine]),
    ],
  });
  if (focusEditor || wb.activeStageMode === "preview") {
    wb.editorView.focus();
  }

  if (nodeId) {
    wb.focusedNodeId = nodeId.replace(/^#/, "");
  }
}
