// Opening source citations, extracting a source via the AI assistant, and provenance bar controller.
// Markup lives in `workbench/ui/DocHeaderPropertiesIsland.tsx`.
import { EditorView } from "@codemirror/view";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { cleanNodeIdOf, findSnapNode, showToast } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { bumpDocHeaderRev, setSourceExtractPopoverView } from "../drawer/drawerStore.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { buildSourceExtractionAgentPrompt, parseSourceCitationSpec } from "./citationModel.ts";
import { jumpToEditorLine, setNewlyWovenLinesEffect } from "./editorCore.ts";

export async function openSourceCitation(rawSourceRef: string, originNodeId?: string) {
  const spec = parseSourceCitationSpec(rawSourceRef);
  if (!spec.relPath) return;
  expandRightDrawer({ view: "doc" });
  if (!wb.SNAP) return;
  const currentNodeId = originNodeId ? cleanNodeIdOf(originNodeId) : wb.focusedNodeId;
  const currentNode = currentNodeId ? findSnapNode(currentNodeId) : undefined;

  if (wb.SNAP.active_file_path.startsWith("cases/")) {
    wb.sourceReturnBreadcrumb = {
      caseRelPath: wb.SNAP.active_file_path,
      caseId: wb.SNAP.active_file_path.replace(/^cases\//, "").replace(/\.md$/, ""),
      nodeId: currentNodeId ?? "",
      lineNumber: currentNode?.line_number ?? 1,
    };
  } else if (currentNode) {
    wb.sourceReturnBreadcrumb = {
      caseRelPath: `cases/${currentNode.case_id}.md`,
      caseId: currentNode.case_id,
      nodeId: cleanNodeIdOf(currentNode.node_id),
      lineNumber: currentNode.line_number,
    };
  }

  await callIpc("open_markdown_file", { rel_path: spec.relPath });
  expandRightDrawer({ view: "doc" });

  if (spec.startLine !== null && wb.editorView) {
    const doc = wb.editorView.state.doc;
    const bodyStart = Math.max(
      1,
      Math.min(doc.lines, spec.startLine - wb.currentFrontmatterLineCount),
    );
    const bodyEnd = Math.max(
      bodyStart,
      Math.min(doc.lines, (spec.endLine ?? spec.startLine) - wb.currentFrontmatterLineCount),
    );
    const highlightLines: number[] = [];
    for (let l = bodyStart; l <= bodyEnd; l++) {
      highlightLines.push(l);
    }
    const startLineObj = doc.line(bodyStart);
    const endLineObj = doc.line(bodyEnd);
    wb.editorView.dispatch({
      selection: { anchor: startLineObj.from, head: endLineObj.to },
      effects: [
        EditorView.scrollIntoView(startLineObj.from, { y: "center" }),
        setNewlyWovenLinesEffect.of(highlightLines),
      ],
    });
  }
  bumpDocHeaderRev();
  showToast(spec.label, "SOURCE");
}

export interface ActiveSourceExtractionSelection {
  sourcePath?: string;
  rawExcerpt?: string;
  lineRange?: string;
}

export interface SourceExtractConfirmPopoverState {
  isOpen: boolean;
  sourcePath: string | null;
  rawExcerpt: string | null;
  lineRange: string | null;
}

export type SourceExtractConfirmPopoverAction =
  | {
      type: "toggle" | "open";
      sourcePath: string;
      rawExcerpt?: string;
      lineRange?: string;
    }
  | {
      type: "close" | "confirm" | "cancel";
    };

export function stepSourceExtractConfirmPopoverState(
  prev: SourceExtractConfirmPopoverState,
  action: SourceExtractConfirmPopoverAction,
): SourceExtractConfirmPopoverState {
  if (action.type !== "toggle" && action.type !== "open") {
    return {
      ...prev,
      isOpen: false,
    };
  }
  const nextSourcePath = action.sourcePath.trim();
  if (!nextSourcePath) {
    return {
      isOpen: false,
      sourcePath: null,
      rawExcerpt: null,
      lineRange: null,
    };
  }
  const nextOpen =
    action.type === "toggle"
      ? !(prev.isOpen && prev.sourcePath === nextSourcePath)
      : true;
  return {
    isOpen: nextOpen,
    sourcePath: nextSourcePath,
    rawExcerpt: action.rawExcerpt?.trim() || null,
    lineRange: action.lineRange?.trim() || null,
  };
}

let sourceExtractPopoverState: SourceExtractConfirmPopoverState = {
  isOpen: false,
  sourcePath: null,
  rawExcerpt: null,
  lineRange: null,
};

export function isSourceExtractConfirmPopoverOpen(): boolean {
  return sourceExtractPopoverState.isOpen;
}

export function closeSourceExtractConfirmPopover(
  reason: "close" | "confirm" | "cancel" = "close",
): void {
  sourceExtractPopoverState = stepSourceExtractConfirmPopoverState(sourceExtractPopoverState, {
    type: reason,
  });
  setSourceExtractPopoverView({
    isOpen: false,
    sourcePath: sourceExtractPopoverState.sourcePath,
    rawExcerpt: sourceExtractPopoverState.rawExcerpt,
    lineRange: sourceExtractPopoverState.lineRange,
    leftPx: 12,
    topPx: 44,
  });
}

export function resolveActiveSourceExtractionSelection(): ActiveSourceExtractionSelection {
  if (!wb.SNAP) return {};
  const isViewingSource = wb.SNAP.active_file_path.startsWith("sources/");
  const sourcePath = isViewingSource
    ? wb.SNAP.active_file_path
    : wb.SNAP.vault_files.find((f) => f.kind === "source")?.rel_path;

  let rawExcerpt: string | undefined;
  let lineRange: string | undefined;

  if (isViewingSource && wb.editorView) {
    const state = wb.editorView.state;
    const sel = state.selection.main;
    if (sel.from !== sel.to) {
      const selectedText = state.sliceDoc(sel.from, sel.to).trim().replace(/\s+/g, " ");
      if (selectedText.length > 0) {
        rawExcerpt = selectedText;
        const startLine = state.doc.lineAt(sel.from).number + wb.currentFrontmatterLineCount;
        const endLine = state.doc.lineAt(sel.to).number + wb.currentFrontmatterLineCount;
        lineRange = startLine === endLine ? `L${startLine}` : `L${startLine}-L${endLine}`;
      }
    }
  }

  return {
    sourcePath,
    rawExcerpt,
    lineRange,
  };
}

export async function extractActiveSourceToCase(
  override?: ActiveSourceExtractionSelection,
): Promise<void> {
  if (!wb.SNAP) return;
  const resolved = override ?? resolveActiveSourceExtractionSelection();
  await hooks.extractSourceViaAgent({
    sourcePath: resolved.sourcePath,
    rawExcerpt: resolved.rawExcerpt,
    lineRange: resolved.lineRange,
  });
}

export async function copySourceExtractMcpPrompt(
  override?: ActiveSourceExtractionSelection,
): Promise<string> {
  const resolved = override ?? resolveActiveSourceExtractionSelection();
  if (!resolved.sourcePath) return "";
  const prompt = buildSourceExtractionAgentPrompt({
    sourcePath: resolved.sourcePath,
    rawExcerpt: resolved.rawExcerpt,
    lineRange: resolved.lineRange,
    lang: wb.currentLang,
  });
  await navigator.clipboard?.writeText(prompt);
  showToast(t("doc.extractCopiedMcpToast"), "MCP PROMPT");
  return prompt;
}

export function toggleSourceExtractConfirmPopover(anchorEl?: HTMLElement | null): void {
  const selection = resolveActiveSourceExtractionSelection();
  if (!selection.sourcePath) {
    closeSourceExtractConfirmPopover("close");
    return;
  }
  sourceExtractPopoverState = stepSourceExtractConfirmPopoverState(sourceExtractPopoverState, {
    type: "toggle",
    sourcePath: selection.sourcePath,
    rawExcerpt: selection.rawExcerpt,
    lineRange: selection.lineRange,
  });
  if (!sourceExtractPopoverState.isOpen) {
    closeSourceExtractConfirmPopover("close");
    return;
  }

  let leftPx = 12;
  let topPx = 44;
  if (typeof document !== "undefined") {
    const extractBtn = anchorEl ?? document.getElementById("extract-source-to-case-btn");
    if (extractBtn) {
      const rect = extractBtn.getBoundingClientRect();
      const popW = 316;
      leftPx = Math.round(
        Math.max(12, Math.min(window.innerWidth - popW - 12, rect.right - popW)),
      );
      topPx = Math.round(Math.max(44, rect.bottom + 6));
    }
  }
  setSourceExtractPopoverView({
    isOpen: true,
    sourcePath: sourceExtractPopoverState.sourcePath,
    rawExcerpt: sourceExtractPopoverState.rawExcerpt,
    lineRange: sourceExtractPopoverState.lineRange,
    leftPx,
    topPx,
  });
}

export function confirmSourceExtractPopover(): void {
  const captured: ActiveSourceExtractionSelection = {
    sourcePath: sourceExtractPopoverState.sourcePath ?? undefined,
    rawExcerpt: sourceExtractPopoverState.rawExcerpt ?? undefined,
    lineRange: sourceExtractPopoverState.lineRange ?? undefined,
  };
  closeSourceExtractConfirmPopover("confirm");
  void extractActiveSourceToCase(captured);
}

export function copyMcpFromSourceExtractPopover(): void {
  const captured: ActiveSourceExtractionSelection = {
    sourcePath: sourceExtractPopoverState.sourcePath ?? undefined,
    rawExcerpt: sourceExtractPopoverState.rawExcerpt ?? undefined,
    lineRange: sourceExtractPopoverState.lineRange ?? undefined,
  };
  closeSourceExtractConfirmPopover("confirm");
  void copySourceExtractMcpPrompt(captured);
}

export async function returnFromSourceBreadcrumb(): Promise<void> {
  const crumb = wb.sourceReturnBreadcrumb;
  if (!crumb) return;
  await callIpc("open_markdown_file", { rel_path: crumb.caseRelPath });
  if (crumb.nodeId) {
    wb.focusedNodeId = crumb.nodeId;
    revealOnCanvas({ kind: "node", nodeId: crumb.nodeId });
    jumpToEditorLine(crumb.lineNumber, crumb.nodeId, false);
  } else if (crumb.caseId) {
    revealOnCanvas({ kind: "territory", caseId: crumb.caseId });
  }
}

export function renderSourceAndProvenanceBar(_parsedProps?: Record<string, string | string[]>): void {
  if (!wb.SNAP) return;
  const isSourceDoc = wb.SNAP.active_file_path.startsWith("sources/");
  if (
    sourceExtractPopoverState.isOpen &&
    (!isSourceDoc || sourceExtractPopoverState.sourcePath !== wb.SNAP.active_file_path)
  ) {
    closeSourceExtractConfirmPopover("close");
  }
  bumpDocHeaderRev();
}
