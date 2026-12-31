// Opening source citations, extracting sources via the AI assistant, and provenance bar controller.
// Sidebar extraction confirmation popover lives in `workbench/ui/SidebarDocsIsland.tsx`;
// document header & provenance bar live in `workbench/ui/DocHeaderPropertiesIsland.tsx`.
import { EditorView } from "@codemirror/view";
import {
  buildExternalMcpOnboardPrompt,
  resolveProjectOnboardingState,
} from "../agent/agentOnboardingModel.ts";
import { nodeSelectionKey, selectionBranchId } from "../canvas/nodeIdentity.ts";
import { navigateToReturnTarget } from "../canvas/returnTarget.ts";
import { canvasKeyForDocumentId, findSelectedCanvasNode, setSingleCanvasNodeSelection } from "../canvas/selection.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { findNodeDocument, isLocalBranchStep } from "../core/canvasScope.ts";
import { writeClipboardText } from "../core/clipboard.ts";
import { cleanNodeIdOf, showToast } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t } from "../core/i18n.ts";
import { navigateDocument } from "../core/ipc.ts";
import { branchGeneration, matchesScope, projectScope, type ProjectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import { bumpDocHeaderRev, drawerStore, setSourceExtractPopoverView, type SourceExtractChoice } from "../drawer/drawerStore.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import type { SourceExtractionState } from "../sidebar/fileTreeModel.ts";
import { buildSourceExtractionAgentPrompt, parseSourceCitationSpec } from "./citationModel.ts";
import { jumpToEditorLine, setNewlyWovenLinesEffect } from "./editorCore.ts";

export async function openSourceCitation(rawSourceRef: string, originNodeId?: string, originBranchId?: string) {
  const spec = parseSourceCitationSpec(rawSourceRef);
  if (!spec.relPath) return;
  expandRightDrawer({ view: "doc" });
  if (!wb.SNAP) return;
  const currentNodeId = originNodeId ? cleanNodeIdOf(originNodeId) : wb.focusedNodeId;
  const branchId = originBranchId ?? (currentNodeId === wb.focusedNodeId && wb.focusedNodeKey
    ? selectionBranchId(wb.focusedNodeKey) : undefined);
  const currentNode = currentNodeId ? findSelectedCanvasNode(
    branchId ? nodeSelectionKey(currentNodeId, branchId) : canvasKeyForDocumentId(currentNodeId),
  ) : undefined;

  const activePath = wb.SNAP.active_file_path || "";
  // Selection changes before a cross-document open completes. A citation on
  // that node must return to its own document, even while the old body shows.
  if (currentNode) {
    wb.sourceReturnBreadcrumb = {
      // A branch step retains its parent as the scope anchor only.
      caseRelPath: findNodeDocument(currentNode.case_id, currentNode.tier)?.rel_path ?? "",
      branchGeneration: branchGeneration(wb.SNAP, currentNode.branch_id),
      caseId: currentNode.case_id,
      nodeId: cleanNodeIdOf(currentNode.node_id),
      lineNumber: currentNode.line_number,
      branchId: currentNode.branch_id || "main",
    };
  } else if (activePath.startsWith("cases/") || activePath.startsWith("principles/")) {
    const matchedActive = wb.SNAP.vault_files.find((f) => f.rel_path === activePath);
    wb.sourceReturnBreadcrumb = {
      caseRelPath: activePath,
      caseId:
        matchedActive?.id ??
        activePath.replace(/^(cases|principles)\//, "").replace(/\.md$/, ""),
      nodeId: "",
      lineNumber: 1,
    };
  }

  return navigateDocument(spec.relPath, "reload", () => showCitation(spec));
}

function showCitation(spec: ReturnType<typeof parseSourceCitationSpec>) {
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
  mode: "single" | "batch";
  sourcePath: string | null;
  batchPaths: string[];
  rawExcerpt: string | null;
  lineRange: string | null;
  extractionState: SourceExtractionState | null;
}

export type SourceExtractConfirmPopoverAction =
  | {
      type: "toggle" | "open";
      mode?: "single";
      sourcePath: string;
      rawExcerpt?: string;
      lineRange?: string;
      extractionState?: SourceExtractionState | null;
    }
  | {
      type: "toggle" | "open";
      mode: "batch";
      batchPaths: readonly string[];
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
  if (action.mode === "batch") {
    const cleanPaths = Array.from(
      new Set(action.batchPaths.map((p) => p.trim()).filter(Boolean)),
    );
    if (cleanPaths.length === 0) {
      return {
        isOpen: false,
        mode: "batch",
        sourcePath: null,
        batchPaths: [],
        rawExcerpt: null,
        lineRange: null,
        extractionState: null,
      };
    }
    const nextOpen =
      action.type === "toggle" ? !(prev.isOpen && prev.mode === "batch") : true;
    return {
      isOpen: nextOpen,
      mode: "batch",
      sourcePath: null,
      batchPaths: cleanPaths,
      rawExcerpt: null,
      lineRange: null,
      extractionState: null,
    };
  }

  const nextSourcePath = action.sourcePath.trim();
  if (!nextSourcePath) {
    return {
      isOpen: false,
      mode: "single",
      sourcePath: null,
      batchPaths: [],
      rawExcerpt: null,
      lineRange: null,
      extractionState: null,
    };
  }
  const nextOpen =
    action.type === "toggle"
      ? !(prev.isOpen && prev.mode === "single" && prev.sourcePath === nextSourcePath)
      : true;
  return {
    isOpen: nextOpen,
    mode: "single",
    sourcePath: nextSourcePath,
    batchPaths: [],
    rawExcerpt: action.rawExcerpt?.trim() || null,
    lineRange: action.lineRange?.trim() || null,
    extractionState: action.extractionState ?? null,
  };
}

let sourceExtractPopoverState: SourceExtractConfirmPopoverState & {
  scope?: ProjectScope;
  returnFocus?: HTMLElement | null;
  onConfirmed?: () => void;
} = {
  isOpen: false,
  mode: "single",
  sourcePath: null,
  batchPaths: [],
  rawExcerpt: null,
  lineRange: null,
  extractionState: null,
};

export function isSourceExtractConfirmPopoverOpen(): boolean {
  return sourceExtractPopoverState.isOpen;
}

export function closeSourceExtractConfirmPopover(
  reason: "close" | "confirm" | "cancel" = "close",
): void {
  const returnFocus = reason === "cancel" ? sourceExtractPopoverState.returnFocus : null;
  sourceExtractPopoverState = stepSourceExtractConfirmPopoverState(sourceExtractPopoverState, {
    type: reason,
  });
  sourceExtractPopoverState.onConfirmed = undefined;
  sourceExtractPopoverState.returnFocus = null;
  setSourceExtractPopoverView({
    isOpen: false,
    mode: sourceExtractPopoverState.mode,
    sourcePath: sourceExtractPopoverState.sourcePath,
    batchPaths: sourceExtractPopoverState.batchPaths,
    rawExcerpt: sourceExtractPopoverState.rawExcerpt,
    lineRange: sourceExtractPopoverState.lineRange,
    extractionState: sourceExtractPopoverState.extractionState,
    leftPx: 12,
    topPx: 44,
  });
  if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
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
      const selected = state.doc.sliceString(sel.from, sel.to);
      const selectedText = selected.trim();
      if (selectedText.length > 0) {
        rawExcerpt = selectedText;
        // CodeMirror's end offset is exclusive. Anchor the first and last
        // retained characters and preserve whitespace inside the passage.
        const first = sel.from + selected.indexOf(selectedText);
        const last = first + selectedText.length - 1;
        const startLine = state.doc.lineAt(first).number + wb.currentFrontmatterLineCount;
        const endLine = state.doc.lineAt(last).number + wb.currentFrontmatterLineCount;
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

function singleExtractPrompt(override?: ActiveSourceExtractionSelection): string {
  const resolved = override ?? resolveActiveSourceExtractionSelection();
  if (!resolved.sourcePath) return "";
  return buildSourceExtractionAgentPrompt({
    sourcePath: resolved.sourcePath,
    rawExcerpt: resolved.rawExcerpt,
    lineRange: resolved.lineRange,
    lang: wb.currentLang,
  });
}

function batchExtractPrompt(batchPaths: readonly string[]): string {
  if (!wb.SNAP) return "";
  const onboard = resolveProjectOnboardingState(wb.SNAP);
  const picked = batchPaths.map((p) => p.trim()).filter(Boolean);
  return buildExternalMcpOnboardPrompt({
    projectId: onboard.projectId,
    projectName: onboard.projectName,
    unextractedCount: picked.length || onboard.unextractedSources || onboard.totalSources,
    selectedSources: picked,
    scopeKind: "pending_batch",
    lang: wb.currentLang,
  });
}

// Keep non-React callers on the checked write path. The popover owns its own feedback.
async function copyExtractPrompt(prompt: string): Promise<string> {
  if (!prompt) return "";
  if (!await writeClipboardText(prompt)) {
    showToast(t("copy.retry"), "ERROR");
    return "";
  }
  showToast(t("doc.extractCopiedMcpToast"), "MCP PROMPT");
  return prompt;
}

export function copySourceExtractMcpPrompt(override?: ActiveSourceExtractionSelection) {
  return copyExtractPrompt(singleExtractPrompt(override));
}

export function copyBatchSourceExtractMcpPrompt(batchPaths: readonly string[]) {
  return copyExtractPrompt(batchExtractPrompt(batchPaths));
}

export interface ToggleSourceExtractPopoverOptions {
  returnFocus?: HTMLElement | null;
  choices?: readonly SourceExtractChoice[];
  onConfirmed?: () => void;
  mode?: "single" | "batch";
  sourcePath?: string;
  batchPaths?: readonly string[];
  rawExcerpt?: string;
  lineRange?: string;
  extractionState?: SourceExtractionState | null;
  anchorEl?: HTMLElement | null;
  clientX?: number;
  clientY?: number;
  forceOpen?: boolean;
}

function isHtmlElementArg(
  input: HTMLElement | ToggleSourceExtractPopoverOptions | null | undefined,
): input is HTMLElement {
  return Boolean(input && typeof (input as HTMLElement).getBoundingClientRect === "function");
}

function resolveExtractPopoverAnchorCoords(
  opts: Pick<ToggleSourceExtractPopoverOptions, "anchorEl" | "clientX" | "clientY">,
): { leftPx: number; topPx: number } {
  const popW = 324;
  const estH = 224;
  const winW = typeof window !== "undefined" ? window.innerWidth : 1280;
  const winH = typeof window !== "undefined" ? window.innerHeight : 800;

  if (opts.anchorEl) {
    const rect = opts.anchorEl.getBoundingClientRect();
    const sidebarRect = opts.anchorEl.closest("#ks-sidebar")?.getBoundingClientRect();
    const rightEdge = sidebarRect ? Math.max(rect.right, sidebarRect.right) : rect.right;
    const openRight = rightEdge + 10 + popW <= winW - 12;
    const rawLeft = openRight ? rightEdge + 10 : rect.left - popW - 10;
    const leftPx = Math.round(Math.max(12, Math.min(winW - popW - 12, rawLeft)));
    const topPx = Math.round(Math.max(48, Math.min(winH - estH - 12, rect.top - 6)));
    return { leftPx, topPx };
  }
  if (typeof opts.clientX === "number" && typeof opts.clientY === "number") {
    const leftPx = Math.round(Math.max(12, Math.min(winW - popW - 12, opts.clientX + 8)));
    const topPx = Math.round(Math.max(48, Math.min(winH - estH - 12, opts.clientY - 8)));
    return { leftPx, topPx };
  }
  return { leftPx: 12, topPx: 52 };
}

export function toggleSourceExtractConfirmPopover(
  anchorOrOpts?: HTMLElement | ToggleSourceExtractPopoverOptions | null,
): void {
  const opts: ToggleSourceExtractPopoverOptions = isHtmlElementArg(anchorOrOpts)
    ? { anchorEl: anchorOrOpts }
    : (anchorOrOpts ?? {});
  const actionType: "open" | "toggle" = opts.forceOpen ? "open" : "toggle";

  if (opts.mode === "batch") {
    const batchPaths = (opts.batchPaths ?? []).map((p) => p.trim()).filter(Boolean);
    if (batchPaths.length === 0) {
      closeSourceExtractConfirmPopover("close");
      return;
    }
    sourceExtractPopoverState = stepSourceExtractConfirmPopoverState(sourceExtractPopoverState, {
      type: actionType,
      mode: "batch",
      batchPaths,
    });
  } else {
    const fallback = opts.sourcePath ? null : resolveActiveSourceExtractionSelection();
    const targetPath = opts.sourcePath?.trim() || fallback?.sourcePath?.trim() || "";
    if (!targetPath) {
      closeSourceExtractConfirmPopover("close");
      return;
    }
    sourceExtractPopoverState = stepSourceExtractConfirmPopoverState(sourceExtractPopoverState, {
      type: actionType,
      mode: "single",
      sourcePath: targetPath,
      rawExcerpt: opts.rawExcerpt ?? fallback?.rawExcerpt,
      lineRange: opts.lineRange ?? fallback?.lineRange,
      extractionState: opts.extractionState ?? null,
    });
  }

  if (!sourceExtractPopoverState.isOpen) {
    closeSourceExtractConfirmPopover("close");
    return;
  }

  // An ambiguous command needs a deliberate choice, including when copying for MCP.
  if (opts.choices?.length) {
    Object.assign(sourceExtractPopoverState, {
      sourcePath: null, rawExcerpt: null, lineRange: null, extractionState: null,
    });
  }
  sourceExtractPopoverState.returnFocus = opts.returnFocus ?? opts.anchorEl;
  sourceExtractPopoverState.onConfirmed = opts.onConfirmed;
  sourceExtractPopoverState.scope = projectScope(wb.SNAP);
  const { leftPx, topPx } = resolveExtractPopoverAnchorCoords(opts);
  setSourceExtractPopoverView({
    isOpen: true,
    choices: opts.choices,
    mode: sourceExtractPopoverState.mode,
    sourcePath: sourceExtractPopoverState.sourcePath,
    batchPaths: sourceExtractPopoverState.batchPaths,
    rawExcerpt: sourceExtractPopoverState.rawExcerpt,
    lineRange: sourceExtractPopoverState.lineRange,
    extractionState: sourceExtractPopoverState.extractionState,
    leftPx,
    topPx,
  });
}

export function chooseExtractSource(choice: SourceExtractChoice): void {
  const view = drawerStore.getState().sourceExtractPopover;
  const { scope } = sourceExtractPopoverState;
  if (!view.isOpen || !view.choices?.includes(choice) || !scope || !matchesScope(scope, wb.SNAP)) return;
  const selection = {
    sourcePath: choice.sourcePath,
    rawExcerpt: choice.rawExcerpt ?? null,
    lineRange: choice.lineRange ?? null,
    extractionState: choice.extractionState,
  };
  Object.assign(sourceExtractPopoverState, selection);
  setSourceExtractPopoverView({ ...view, ...selection });
}

function selectedSource() {
  return {
    sourcePath: sourceExtractPopoverState.sourcePath ?? undefined,
    rawExcerpt: sourceExtractPopoverState.rawExcerpt ?? undefined,
    lineRange: sourceExtractPopoverState.lineRange ?? undefined,
  };
}

export function sourceExtractPopoverPrompt(): string {
  const { isOpen, scope, mode, batchPaths } = sourceExtractPopoverState;
  if (!isOpen || !scope || !matchesScope(scope, wb.SNAP)) return "";
  if (mode === "single" && !sourceExtractPopoverState.sourcePath) return "";
  return mode === "batch" ? batchExtractPrompt(batchPaths) : singleExtractPrompt(selectedSource());
}

export function confirmSourceExtractPopover(): void {
  const { isOpen, scope, mode, batchPaths } = sourceExtractPopoverState;
  const single = selectedSource();
  if (mode === "single" && !single.sourcePath) return;
  const { onConfirmed } = sourceExtractPopoverState;
  closeSourceExtractConfirmPopover("confirm");
  if (!isOpen || !scope || !matchesScope(scope, wb.SNAP)) return;
  onConfirmed?.();
  if (mode === "batch") void hooks.extractBatchSourcesViaAgent({ sourcePaths: [...batchPaths] });
  else void extractActiveSourceToCase(single);
}

export async function returnFromSourceBreadcrumb(): Promise<void> {
  const crumb = wb.sourceReturnBreadcrumb;
  if (!crumb) return;
  const dismiss = () => {
    if (wb.sourceReturnBreadcrumb !== crumb) return;
    wb.sourceReturnBreadcrumb = null;
    bumpDocHeaderRev();
  };
  return navigateToReturnTarget(crumb, crumb.caseRelPath, "reload", (node) => {
    if (node) {
      setSingleCanvasNodeSelection(node.node_id, false, node.branch_id);
      revealOnCanvas({ kind: "node", nodeId: crumb.nodeId, branchId: node.branch_id });
      if (!isLocalBranchStep(node)) jumpToEditorLine(node.line_number, crumb.nodeId, false);
    } else if (crumb.caseId) {
      revealOnCanvas({ kind: "territory", caseId: crumb.caseId, relPath: crumb.caseRelPath, widenScope: false });
    }
    if (crumb.caseRelPath) wb.lastActiveCanvasDocRelPath = crumb.caseRelPath;
    dismiss();
  }, dismiss);
}

export function renderSourceAndProvenanceBar(_parsedProps?: Record<string, string | string[]>): void {
  if (!wb.SNAP) return;
  bumpDocHeaderRev();
}
