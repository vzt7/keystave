// CodeMirror 6 editor construction: extensions, keymaps and change handling.
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, dropCursor, EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { attachSlidingMenuHoverPill, type MenuHoverPillHandle } from "#lib/menuHoverPill";
import {
  createKeystaveLivePreviewExtension,
  type KeystaveCompletionItem,
  refreshDynamicTokensEffect,
  resolveKeystaveEditorCompletions,
} from "../../codemirrorKeystavePlugin.ts";
import { extractEntityNameFromToken, renderEntityAvatarImgHtml } from "../../entityAvatar.ts";
import { reassembleMarkdownFrontmatterAndBody } from "../../frontmatterParser.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { pushJumpReturnPoint } from "../canvas/canvasNavigation.ts";
import { setSingleCanvasNodeSelection } from "../canvas/selection.ts";
import { escapeHtml, showToast } from "../core/dom.ts";
import { installWorkbenchHooks } from "../core/hooks.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { entityAvatarStore, getEntityAvatarSelection } from "../sidebar/entityAvatarStore.ts";
import { setOptimisticHighlightedEntity, sidebarStore } from "../sidebar/sidebarStore.ts";
import { documentPresentation, newlyWovenLinesField, saveMarkdownNow } from "./editorCore.ts";
import { prepareEditorNavigation, scheduleEditorSave } from "./documentSession.ts";
import { openSourceCitation, renderSourceAndProvenanceBar } from "./sourceCitations.ts";

const readOnlyCompartment = new Compartment();
const readOnlyMode = EditorState.readOnly.of(true);
const editableMode = EditorState.readOnly.of(false);
let createDocumentState: (body: string) => EditorState;
let unsubscribeEditorEntityAvatars: (() => void) | null = null;

/** Never move the undo stack, selection or composition state to a different document. */
export function resetEditorBuffer(body: string) {
  wb.editorView?.setState(createDocumentState(body));
}

export function isCurrentEditorDocReadOnly(): boolean {
  if (!wb.SNAP) return false;
  if (wb.SNAP.read_only_newer_format) return true;
  const activePath = (wb.SNAP.active_file_path || "").trim();
  if (!activePath) return false;
  return !activePath.startsWith("sources/");
}

export function syncEditorReadOnlyState(): void {
  const readOnly = isCurrentEditorDocReadOnly();
  const mode = readOnly ? readOnlyMode : editableMode;
  // Check the compartment itself. A temporary input gate also sets the
  // readOnly facet and must survive document switches and undo.
  if (wb.editorView && readOnlyCompartment.get(wb.editorView.state) !== mode) {
    wb.editorView.dispatch({
      effects: readOnlyCompartment.reconfigure(mode),
    });
  }
  if (typeof document !== "undefined") {
    const docViewEl = document.querySelector<HTMLElement>(".drawer-view-doc");
    docViewEl?.setAttribute("data-doc-readonly", readOnly ? "true" : "false");
    if (readOnly) {
      const acMenu = document.querySelector<HTMLElement>(".cm-ks-autocomplete-menu");
      if (acMenu) {
        acMenu.hidden = true;
        acMenu.classList.remove("open");
      }
    }
  }
}

export function initCodeMirrorEditor(mountEl: HTMLElement, initialBodyDoc: string) {
  let acMenuEl: HTMLElement | null = null;
  let acListEl: HTMLElement | null = null;
  let acPillHandle: MenuHoverPillHandle | null = null;
  let acRenderedSig = "";
  let acItems: KeystaveCompletionItem[] = [];
  let acActiveIndex = 0;
  let acLineFrom = 0;
  let acHead = 0;

  function closeAutocompleteMenu() {
    acItems = [];
    acActiveIndex = 0;
    acRenderedSig = "";
    acPillHandle?.hide();
    if (acMenuEl) {
      acMenuEl.hidden = true;
      acMenuEl.classList.remove("open");
    }
  }

  function applyAutocompleteItem(view: EditorView, index: number): boolean {
    const item = acItems[index];
    if (!item) return false;
    const from = acLineFrom + item.replaceFromOffset;
    const to = acHead;
    closeAutocompleteMenu();
    view.dispatch({
      changes: { from, to, insert: item.insertText },
      selection: { anchor: from + item.insertText.length },
    });
    view.focus();
    return true;
  }

  function renderAutocompleteMenu(view: EditorView) {
    if (acItems.length === 0) {
      closeAutocompleteMenu();
      return;
    }
    const wasClosed = !acMenuEl || acMenuEl.hidden || !acMenuEl.classList.contains("open");
    if (!acMenuEl) {
      acMenuEl = document.createElement("div");
      acMenuEl.className = "cm-ks-autocomplete-menu";
      acMenuEl.setAttribute("role", "listbox");
      acMenuEl.setAttribute("data-has-hover-pill", "true");
      acListEl = document.createElement("div");
      acListEl.className = "cm-ks-ac-list";
      acMenuEl.appendChild(acListEl);
      acListEl.addEventListener("mousedown", (ev) => {
        const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-ac-index]");
        if (!btn) return;
        ev.preventDefault();
        ev.stopPropagation();
        const idx = Number(btn.dataset.acIndex ?? "0");
        if (wb.editorView) {
          applyAutocompleteItem(wb.editorView, idx);
        }
      });
      document.body.appendChild(acMenuEl);
      acPillHandle = attachSlidingMenuHoverPill(acMenuEl, {
        itemSelector: ".cm-ks-ac-item",
        highlightSelector: ".cm-ks-ac-item.active",
        syncHorizontal: true,
        observeAttributes: ["class"],
        trackFocus: false,
      });
    }
    const anchorPos = acLineFrom + acItems[0].replaceFromOffset;
    const coords = view.coordsAtPos(anchorPos) ?? view.coordsAtPos(acHead);
    if (coords) {
      const menuW = 284;
      const left = Math.max(12, Math.min(window.innerWidth - menuW - 12, coords.left));
      const top = Math.min(window.innerHeight - 240, coords.bottom + 5);
      acMenuEl.style.left = `${Math.round(left)}px`;
      acMenuEl.style.top = `${Math.round(top)}px`;
    }
    const nextSig = acItems.map((it) => `${it.kind}:${it.label}:${it.detail}:${it.entityName ?? ""}`).join("\n");
    if (acListEl && nextSig !== acRenderedSig) {
      acRenderedSig = nextSig;
      acListEl.innerHTML = acItems
        .map((item, idx) => {
          const leadingVisual = item.entityName
            ? renderEntityAvatarImgHtml(
                item.entityName,
                16,
                getEntityAvatarSelection(wb.SNAP?.active_project_id, item.entityName),
                "ks-entity-avatar-sm",
              )
            : `<span class="cm-ks-ac-dot" data-ac-kind="${escapeHtml(item.kind)}" aria-hidden="true"></span>`;
          return `
          <button
            type="button"
            class="cm-ks-ac-item${idx === acActiveIndex ? " active" : ""}"
            data-ac-index="${idx}"
            data-ac-kind="${escapeHtml(item.kind)}"
            role="option"
            aria-selected="${idx === acActiveIndex ? "true" : "false"}"
          >
            <span class="cm-ks-ac-left">
              ${leadingVisual}
              <span class="cm-ks-ac-label">${escapeHtml(item.label)}</span>
            </span>
            <span class="cm-ks-ac-detail">${escapeHtml(item.detail)}</span>
          </button>`;
        })
        .join("");
    } else if (acListEl) {
      acListEl.querySelectorAll<HTMLElement>("[data-ac-index]").forEach((btn) => {
        const isActive = Number(btn.dataset.acIndex ?? "-1") === acActiveIndex;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-selected", isActive ? "true" : "false");
      });
    }
    acMenuEl.hidden = false;
    acMenuEl.classList.add("open");

    const activeBtn = acListEl?.querySelector<HTMLElement>(`[data-ac-index="${acActiveIndex}"]`) ?? null;
    activeBtn?.scrollIntoView?.({ block: "nearest" });
    acPillHandle?.sync(activeBtn, { visible: Boolean(activeBtn), instant: wasClosed });
  }

  installWorkbenchHooks({ prepareEditorNavigation });
  const makeState = (doc: string) => EditorState.create({
    doc,
    extensions: [
      readOnlyCompartment.of(isCurrentEditorDocReadOnly() ? readOnlyMode : editableMode),
      lineNumbers({
        formatNumber: (lineNo) => String(lineNo + wb.currentFrontmatterLineCount),
      }),
      drawSelection({ cursorBlinkRate: 530 }),
      dropCursor(),
      highlightActiveLine(),
      history(),
      newlyWovenLinesField,
      documentPresentation([
        markdown(),
        createKeystaveLivePreviewExtension({
          onCursorNodeChange: (nodeId) => {
            const cleanId = nodeId ? nodeId.replace(/^#/, "") : null;
            if (cleanId && wb.focusedNodeId !== cleanId) {
              wb.focusedNodeId = cleanId;
              renderSourceAndProvenanceBar();
            }
          },
        }),
      ]),
      keymap.of([
        {
          key: "ArrowDown",
          run: (view) => {
            if (acItems.length === 0) return false;
            acActiveIndex = (acActiveIndex + 1) % acItems.length;
            renderAutocompleteMenu(view);
            return true;
          },
        },
        {
          key: "ArrowUp",
          run: (view) => {
            if (acItems.length === 0) return false;
            acActiveIndex = (acActiveIndex - 1 + acItems.length) % acItems.length;
            renderAutocompleteMenu(view);
            return true;
          },
        },
        {
          key: "Enter",
          run: (view) => {
            if (acItems.length === 0) return false;
            return applyAutocompleteItem(view, acActiveIndex);
          },
        },
        {
          key: "Tab",
          run: (view) => {
            if (acItems.length === 0) return false;
            return applyAutocompleteItem(view, acActiveIndex);
          },
        },
        {
          key: "Escape",
          run: () => {
            if (acItems.length === 0) return false;
            closeAutocompleteMenu();
            return true;
          },
        },
        ...defaultKeymap,
        ...historyKeymap,
        // No `Mod-k` / `Mod-j` here: the window-level shortcuts toggle the assistant from every focus,
        // and a binding here would make them skip the press (`defaultPrevented`).
        {
          key: "Mod-s",
          run: (view) => {
            if (view.state.readOnly) {
              return true;
            }
            if (wb.SNAP) {
              const filePath = wb.SNAP.active_file_path;
              const fullMd = reassembleMarkdownFrontmatterAndBody(
                wb.currentRawFrontmatterBlock,
                view.state.doc.toString(),
              );
              void saveMarkdownNow(filePath, fullMd).then((ok) => {
                if (ok) {
                  showToast(`Saved ${filePath}`, "SYNC");
                }
              });
            }
            return true;
          },
        },
      ]),
      EditorView.updateListener.of((update) => {
        if (
          (update.docChanged || update.selectionSet) &&
          !wb.isApplyingRemoteDoc &&
          wb.SNAP &&
          !update.state.readOnly
        ) {
          const sel = update.state.selection.main;
          if (!update.view.hasFocus || sel.from !== sel.to) {
            closeAutocompleteMenu();
          } else if (update.docChanged || acItems.length > 0) {
            const line = update.state.doc.lineAt(sel.head);
            const linePrefix = line.text.slice(0, sel.head - line.from);
            const activeMode = wb.SNAP.projects.find(
              (p) => p.project_id === wb.SNAP?.active_project_id,
            )?.mode;
            const nextItems = resolveKeystaveEditorCompletions({
              linePrefix,
              modeId: activeMode,
              modeSchema: wb.SNAP.active_mode_schema ?? null,
              lang: wb.currentLang,
              nodes: wb.SNAP.scene.nodes.map((n) => ({
                id: n.node_id,
                kind: n.kind,
                content: n.content,
              })),
              entities: wb.SNAP.entity_names,
            });
            acLineFrom = line.from;
            acHead = sel.head;
            acItems = nextItems;
            acActiveIndex = Math.min(acActiveIndex, Math.max(0, nextItems.length - 1));
            renderAutocompleteMenu(update.view);
          }
        } else if (wb.isApplyingRemoteDoc || update.state.readOnly) {
          closeAutocompleteMenu();
        }

        if (update.docChanged && !wb.isApplyingRemoteDoc && wb.SNAP && !update.state.readOnly) {
          const fileToSave = wb.SNAP.active_file_path;
          const fullMd = reassembleMarkdownFrontmatterAndBody(
            wb.currentRawFrontmatterBlock,
            update.state.doc.toString(),
          );
          scheduleEditorSave(fileToSave, fullMd);
        }
      }),
    ],
  });

  createDocumentState = (body) => {
    closeAutocompleteMenu();
    return makeState(body);
  };
  wb.editorView = new EditorView({
    state: createDocumentState(initialBodyDoc),
    parent: mountEl,
  });

  unsubscribeEditorEntityAvatars?.();
  let lastEditorAvatarVer = entityAvatarStore.getState().version;
  unsubscribeEditorEntityAvatars = entityAvatarStore.subscribe((state) => {
    if (state.version === lastEditorAvatarVer) return;
    lastEditorAvatarVer = state.version;
    if (!wb.editorView) return;
    wb.editorView.dispatch({
      effects: refreshDynamicTokensEffect.of(Date.now()),
    });
    if (acItems.length > 0) {
      renderAutocompleteMenu(wb.editorView);
    }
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
    const rawTarget = ev.target as HTMLElement | null;
    const target = rawTarget?.closest<HTMLElement>(".cm-ks-pill") ?? null;
    if (!target) return;
    const kind = target.dataset.kind;
    const raw = target.dataset.raw ?? "";
    if (kind === "entity_tag") {
      const entityName = extractEntityNameFromToken(raw);
      if (!entityName) return;
      const optimistic = sidebarStore.getState().optimisticHighlightedEntity;
      const currentHighlighted =
        optimistic !== undefined ? optimistic : (wb.SNAP?.highlighted_entity ?? null);
      const next = currentHighlighted === entityName ? null : entityName;
      setOptimisticHighlightedEntity(next);
      void callIpc("highlight_entity_thread", { entity_name: next }).then(() => {
        if (next) {
          revealOnCanvas({ kind: "entity", entity: next });
        }
      });
      showToast(next ? `@${entityName}` : "All Entities", "ENTITY");
    } else if (kind === "node_id") {
      const cleanNodeId = raw.replace(/^#/, "");
      pushJumpReturnPoint();
      setSingleCanvasNodeSelection(cleanNodeId, false);
      revealOnCanvas({ kind: "node", nodeId: cleanNodeId });
      renderSourceAndProvenanceBar();
    } else if (kind === "source_ref") {
      pushJumpReturnPoint();
      void openSourceCitation(raw, wb.focusedNodeId ?? undefined);
    }
  });
}
