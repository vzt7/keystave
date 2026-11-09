// CodeMirror woven-line highlight, save status badge, save and jump-to-line.
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { formatNodeHumanBadge } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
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

export async function saveMarkdownNow(relPath: string, fullMarkdownContent: string) {
  setSaveStatus(t("top.syncing"), "syncing");
  const t0 = performance.now();
  wb.lastLoadedFullContent = fullMarkdownContent;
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
    const cleanId = nodeId.replace(/^#/, "");
    wb.focusedNodeId = cleanId;
    const statusEl = document.getElementById("cursor-node-indicator");
    if (statusEl) {
      statusEl.textContent = `${formatNodeHumanBadge(cleanId, 14)} · L${fileLineNumber}`;
      statusEl.title = `#${cleanId} · L${fileLineNumber}`;
    }
  }
}
