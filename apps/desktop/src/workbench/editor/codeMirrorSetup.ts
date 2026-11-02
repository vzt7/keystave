// CodeMirror 6 editor construction: extensions, keymaps and change handling.
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { drawSelection, dropCursor, EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { createKeystaveLivePreviewExtension } from "../../codemirrorKeystavePlugin.ts";
import { reassembleMarkdownFrontmatterAndBody } from "../../frontmatterParser.ts";
import { openAgentPanel, toggleAgentPanel } from "../agent/agentPanel.ts";
import { centerCameraOnNode, focusEntityThreadOnCanvas } from "../canvas/cameraFocus.ts";
import { setSingleCanvasNodeSelection } from "../canvas/selection.ts";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { updateFloatingNodeInspector } from "../toolbar/toolbarUi.ts";
import { newlyWovenLinesField, saveMarkdownNow, setSaveStatus } from "./editorCore.ts";
import { openSourceCitation, renderSourceAndProvenanceBar } from "./sourceCitations.ts";

export function initCodeMirrorEditor(mountEl: HTMLElement, initialBodyDoc: string) {
  const startState = EditorState.create({
    doc: initialBodyDoc,
    extensions: [
      lineNumbers({
        formatNumber: (lineNo) => String(lineNo + wb.currentFrontmatterLineCount),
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
          if (cleanId && wb.focusedNodeId !== cleanId) {
            wb.focusedNodeId = cleanId;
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
            if (wb.SNAP) {
              const fullMd = reassembleMarkdownFrontmatterAndBody(
                wb.currentRawFrontmatterBlock,
                view.state.doc.toString(),
              );
              void saveMarkdownNow(wb.SNAP.active_file_path, fullMd);
              showToast(`Saved ${wb.SNAP.active_file_path}`, "SYNC");
            }
            return true;
          },
        },
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !wb.isApplyingRemoteDoc && wb.SNAP) {
          const fileToSave = wb.SNAP.active_file_path;
          const fullMd = reassembleMarkdownFrontmatterAndBody(
            wb.currentRawFrontmatterBlock,
            update.state.doc.toString(),
          );
          setSaveStatus(t("top.editing"), "editing");
          if (wb.saveDebounceTimer) {
            clearTimeout(wb.saveDebounceTimer);
          }
          wb.saveDebounceTimer = setTimeout(() => {
            wb.saveDebounceTimer = null;
            void saveMarkdownNow(fileToSave, fullMd);
          }, 380);
        }
      }),
    ],
  });

  wb.editorView = new EditorView({
    state: startState,
    parent: mountEl,
  });

  mountEl.addEventListener("mousedown", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target || !wb.editorView) return;
    // Clicking in empty padding/host space below `.cm-content` focuses the editor at document end
    if (target === mountEl || target.classList.contains("cm-scroller") || target.classList.contains("cm-editor")) {
      requestAnimationFrame(() => {
        if (!wb.editorView) return;
        const endPos = wb.editorView.state.doc.length;
        wb.editorView.dispatch({ selection: { anchor: endPos, head: endPos } });
        wb.editorView.focus();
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
      const next = wb.SNAP?.highlighted_entity === entityName ? null : entityName;
      void callIpc("highlight_entity_thread", { entity_name: next }).then(() => {
        if (next) {
          focusEntityThreadOnCanvas(next);
        }
      });
      showToast(next ? `@${entityName}` : "All Entities", "ENTITY");
    } else if (kind === "node_id") {
      const cleanNodeId = raw.replace(/^#/, "");
      setSingleCanvasNodeSelection(cleanNodeId, false);
      centerCameraOnNode(cleanNodeId);
      updateFloatingNodeInspector();
      renderSourceAndProvenanceBar();
    } else if (kind === "source_ref") {
      void openSourceCitation(raw, wb.focusedNodeId ?? undefined);
    }
  });
}
