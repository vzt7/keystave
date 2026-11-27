// Opening source citations, extracting a source via the AI assistant, and the provenance bar.
import { EditorView } from "@codemirror/view";
import { Icons } from "../../icons.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import {
  cleanNodeIdOf,
  escapeHtml,
  fileBaseName,
  findSnapNode,
  formatDocHumanTitle,
  formatNodeHumanBadge,
  formatNodeHumanSummary,
  showToast,
} from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { evaluateSourceExtractionStatus } from "../sidebar/fileTreeModel.ts";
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
    const bodyStart = Math.max(1, Math.min(doc.lines, spec.startLine - wb.currentFrontmatterLineCount));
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
  const popEl = document.getElementById("source-extract-confirm-popover");
  if (popEl) {
    popEl.classList.remove("open", "visible");
    popEl.setAttribute("data-confirm-open", "false");
    popEl.hidden = true;
  }
  const extractBtn = document.getElementById("extract-source-to-case-btn");
  if (extractBtn) {
    extractBtn.classList.remove("active");
    extractBtn.setAttribute("aria-expanded", "false");
    extractBtn.setAttribute("data-confirm-active", "false");
  }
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

function renderAndOpenSourceExtractConfirmPopover(
  selection: ActiveSourceExtractionSelection,
): void {
  const popEl = document.getElementById("source-extract-confirm-popover");
  const extractBtn = document.getElementById("extract-source-to-case-btn");
  if (!popEl || !extractBtn || !selection.sourcePath) return;

  const rect = extractBtn.getBoundingClientRect();
  const popW = 316;
  const left = Math.max(12, Math.min(window.innerWidth - popW - 12, rect.right - popW));
  const top = Math.max(44, rect.bottom + 6);
  popEl.style.left = `${Math.round(left)}px`;
  popEl.style.top = `${Math.round(top)}px`;

  const hasSelection = Boolean(selection.rawExcerpt && selection.rawExcerpt.trim().length > 0);
  const scopeLabel = hasSelection
    ? t("doc.extractScopeSelection").replace("{range}", selection.lineRange ?? "")
    : t("doc.extractScopeFull");
  const excerptPreview =
    hasSelection && selection.rawExcerpt
      ? selection.rawExcerpt.length > 96
        ? `${selection.rawExcerpt.slice(0, 96)}…`
        : selection.rawExcerpt
      : "";

  popEl.innerHTML = `
    <div class="source-extract-confirm-top">
      <div class="source-extract-confirm-head">
        <span class="source-extract-confirm-dot" aria-hidden="true"></span>
        <span class="source-extract-confirm-title">${escapeHtml(t("doc.extractConfirmTitle"))}</span>
      </div>
      <span class="source-extract-confirm-badge" data-extract-scope="${hasSelection ? "selection" : "full"}">${escapeHtml(scopeLabel)}</span>
    </div>
    <div class="source-extract-confirm-meta">
      <code>${escapeHtml(selection.sourcePath)}</code>
    </div>
    ${
      excerptPreview
        ? `<div class="source-extract-confirm-excerpt">“${escapeHtml(excerptPreview)}”</div>`
        : ""
    }
    <div class="source-extract-confirm-desc">${escapeHtml(t("doc.extractConfirmDesc"))}</div>
    <div class="source-extract-confirm-actions">
      <button type="button" class="source-extract-confirm-btn" data-extract-popover-action="cancel">${escapeHtml(t("modal.cancelBtn"))}</button>
      <button type="button" class="source-extract-confirm-btn" data-extract-popover-action="copy-mcp-prompt">${escapeHtml(t("doc.extractCopyMcpPrompt"))}</button>
      <button type="button" class="source-extract-confirm-btn is-primary" data-extract-popover-action="confirm">${escapeHtml(t("doc.extractConfirmSubmit"))}</button>
    </div>
  `;

  popEl.hidden = false;
  popEl.setAttribute("data-confirm-open", "true");
  popEl.classList.add("open", "visible");
  extractBtn.classList.add("active");
  extractBtn.setAttribute("aria-expanded", "true");
  extractBtn.setAttribute("data-confirm-active", "true");

  popEl
    .querySelector('[data-extract-popover-action="cancel"]')
    ?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closeSourceExtractConfirmPopover("cancel");
    });

  popEl
    .querySelector('[data-extract-popover-action="copy-mcp-prompt"]')
    ?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const captured: ActiveSourceExtractionSelection = {
        sourcePath: sourceExtractPopoverState.sourcePath ?? selection.sourcePath,
        rawExcerpt: sourceExtractPopoverState.rawExcerpt ?? undefined,
        lineRange: sourceExtractPopoverState.lineRange ?? undefined,
      };
      closeSourceExtractConfirmPopover("confirm");
      void copySourceExtractMcpPrompt(captured);
    });

  popEl
    .querySelector('[data-extract-popover-action="confirm"]')
    ?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const captured: ActiveSourceExtractionSelection = {
        sourcePath: sourceExtractPopoverState.sourcePath ?? selection.sourcePath,
        rawExcerpt: sourceExtractPopoverState.rawExcerpt ?? undefined,
        lineRange: sourceExtractPopoverState.lineRange ?? undefined,
      };
      closeSourceExtractConfirmPopover("confirm");
      void extractActiveSourceToCase(captured);
    });
}

export function toggleSourceExtractConfirmPopover(): void {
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
  if (sourceExtractPopoverState.isOpen) {
    renderAndOpenSourceExtractConfirmPopover(selection);
  } else {
    closeSourceExtractConfirmPopover("close");
  }
}

export function renderSourceAndProvenanceBar(_parsedProps?: Record<string, string | string[]>) {
  const barEl = document.getElementById("source-manuscript-bar");
  if (!barEl || !wb.SNAP) return;

  const isSourceDoc = wb.SNAP.active_file_path.startsWith("sources/");
  if (
    sourceExtractPopoverState.isOpen &&
    (!isSourceDoc || sourceExtractPopoverState.sourcePath !== wb.SNAP.active_file_path)
  ) {
    closeSourceExtractConfirmPopover("close");
  }
  if (isSourceDoc) {
    const activeSourceEntry = wb.SNAP.vault_files.find(
      (f) => f.rel_path === wb.SNAP?.active_file_path,
    );
    const activeSourceId =
      activeSourceEntry?.id ??
      wb.SNAP.active_file_path.replace(/^sources\//, "").replace(/\.md$/, "");
    const extractionStatus = evaluateSourceExtractionStatus(
      wb.SNAP.active_file_path,
      activeSourceId,
      wb.SNAP.scene.nodes,
      wb.SNAP.overview.recent_mutations,
    );

    const returnTargetLabel = wb.sourceReturnBreadcrumb
      ? wb.sourceReturnBreadcrumb.nodeId
        ? formatNodeHumanBadge(wb.sourceReturnBreadcrumb.nodeId, 14)
        : formatDocHumanTitle(wb.sourceReturnBreadcrumb.caseRelPath) ||
          fileBaseName(wb.sourceReturnBreadcrumb.caseRelPath)
      : "";
    const returnBtnHtml = wb.sourceReturnBreadcrumb
      ? `<button type="button" class="source-return-btn" id="source-return-case-btn" title="${escapeHtml(wb.sourceReturnBreadcrumb.caseRelPath)}">
          ${Icons.arrowLeft}
          <span>${escapeHtml(t("doc.returnToCase"))} ${escapeHtml(returnTargetLabel)}</span>
        </button>`
      : "";

    const bannerCopy =
      wb.currentLang === "zh"
        ? extractionStatus.bannerText.zh
        : extractionStatus.bannerText.en;

    const isConfirmOpen =
      sourceExtractPopoverState.isOpen &&
      sourceExtractPopoverState.sourcePath === wb.SNAP.active_file_path;

    barEl.className = "source-manuscript-bar mode-source";
    barEl.setAttribute("data-extraction-state", extractionStatus.state);
    barEl.style.display = "flex";
    barEl.innerHTML = `
      <div class="smb-left">
        ${returnBtnHtml}
        <span class="smb-badge" data-extraction-state="${escapeHtml(extractionStatus.state)}">
          <span class="smb-ext-dot" aria-hidden="true"></span>
          ${Icons.sourceNote}
          <span>${escapeHtml(bannerCopy)}</span>
        </span>
      </div>
      <div class="smb-right">
        <button type="button" class="ks-btn smb-extract-btn${isConfirmOpen ? " active" : ""}" id="extract-source-to-case-btn" aria-haspopup="dialog" aria-expanded="${isConfirmOpen ? "true" : "false"}" data-confirm-active="${isConfirmOpen ? "true" : "false"}">
          ${Icons.sparkles}
          <span>${escapeHtml(t("doc.extractToCase"))}</span>
        </button>
      </div>
    `;

    const retBtn = document.getElementById("source-return-case-btn");
    if (retBtn && wb.sourceReturnBreadcrumb) {
      const crumb = wb.sourceReturnBreadcrumb;
      retBtn.onclick = async (ev) => {
        ev.stopPropagation();
        await callIpc("open_markdown_file", { rel_path: crumb.caseRelPath });
        if (crumb.nodeId) {
          wb.focusedNodeId = crumb.nodeId;
          revealOnCanvas({ kind: "node", nodeId: crumb.nodeId });
          jumpToEditorLine(crumb.lineNumber, crumb.nodeId, false);
        } else if (crumb.caseId) {
          revealOnCanvas({ kind: "territory", caseId: crumb.caseId });
        }
      };
    }

    const extractBtn = document.getElementById("extract-source-to-case-btn");
    if (extractBtn) {
      extractBtn.onmousedown = (ev) => {
        ev.preventDefault();
      };
      extractBtn.onclick = (ev) => {
        ev.stopPropagation();
        toggleSourceExtractConfirmPopover();
      };
    }
    return;
  }

  // Viewing a structured `cases/*.md`, `principles/*.md`, or `what-if/*.md` document:
  // Always display the structured read-only bar (+ node inspector actions & `@source` provenance chips).
  const activePath = wb.SNAP.active_file_path || "";
  const isCaseDoc = activePath.startsWith("cases/");
  const isWhatIfDoc = activePath.startsWith("what-if/");
  const activeCaseStem = activePath
    .replace(/^cases\//, "")
    .replace(/^principles\//, "")
    .replace(/^what-if\//, "")
    .replace(/\.md$/, "");
  const activeBranchId = wb.SNAP.active_branch_id || "main";
  const activeSelIds =
    wb.selectedNodeIds.size > 0
      ? Array.from(wb.selectedNodeIds)
      : wb.focusedNodeId
        ? [cleanNodeIdOf(wb.focusedNodeId)]
        : [];
  const focusedNode = activeSelIds
    .map((id) => findSnapNode(id))
    .find((n) => n && n.tier !== "principle");
  const citationEntries: Array<{ nodeId: string; raw: string }> = [];

  for (const selId of activeSelIds) {
    const selNode = findSnapNode(selId);
    if (selNode && (selNode.sources?.length ?? 0) > 0) {
      for (const src of selNode.sources ?? []) {
        citationEntries.push({ nodeId: cleanNodeIdOf(selNode.node_id), raw: src });
      }
    }
  }
  if (citationEntries.length === 0) {
    for (const n of wb.SNAP.scene.nodes) {
      if (n.branch_id === "main" && n.case_id === activeCaseStem && (n.sources?.length ?? 0) > 0) {
        for (const src of n.sources ?? []) {
          citationEntries.push({ nodeId: cleanNodeIdOf(n.node_id), raw: src });
        }
      }
    }
  }

  barEl.removeAttribute("data-extraction-state");
  const chipsHtml = citationEntries
    .slice(0, 4)
    .map((entry) => {
      const spec = parseSourceCitationSpec(entry.raw);
      const nodeLabel = formatNodeHumanSummary(entry.nodeId, 12);
      return `<button type="button" class="smb-source-chip" data-source-raw="${escapeHtml(entry.raw)}" data-source-node="${escapeHtml(entry.nodeId)}" title="#${escapeHtml(entry.nodeId)} · ${escapeHtml(spec.relPath)}">
        ${Icons.paperclip}
        <span class="smb-chip-node">${escapeHtml(nodeLabel)}</span>
        <span class="smb-chip-label">${escapeHtml(spec.label)}</span>
      </button>`;
    })
    .join("");

  const readOnlyNewerFormat = Boolean(wb.SNAP.read_only_newer_format);
  const canInspectStructured = (isCaseDoc || isWhatIfDoc) && !readOnlyNewerFormat;
  const targetCaseForCreate = isCaseDoc
    ? activeCaseStem
    : wb.SNAP.overview.what_if_details?.find((d) => d.branch_id === `what-if/${activeCaseStem}`)?.case_id ?? "";
  const roBadgeText = readOnlyNewerFormat
    ? t("doc.newerFormatBadge")
    : t("doc.structuredReadOnlyBadge");
  const addNodeBtnHtml = canInspectStructured
    ? `<button type="button" class="smb-link-chip" id="doc-add-node-btn">${Icons.plus}<span>${escapeHtml(t("inspector.addNodeBtn"))}</span></button>`
    : "";
  const editNodeBtnHtml =
    canInspectStructured && focusedNode
      ? `<button type="button" class="smb-link-chip" id="doc-edit-node-btn">${Icons.sliders}<span>${escapeHtml(t("inspector.editNodeBtn"))} #${escapeHtml(cleanNodeIdOf(focusedNode.node_id))}</span></button>`
      : "";

  barEl.className = "source-manuscript-bar mode-provenance";
  barEl.setAttribute("data-structured-readonly", "true");
  barEl.setAttribute("data-newer-format", readOnlyNewerFormat ? "true" : "false");
  barEl.style.display = "flex";
  barEl.innerHTML = `
    <div class="smb-left">
      <span class="smb-badge${readOnlyNewerFormat ? " is-newer-format" : ""}" data-structured-readonly="true">
        <span class="smb-ext-dot" aria-hidden="true"></span>
        ${Icons.sourceNote}
        <span>${escapeHtml(roBadgeText)}</span>
      </span>
      ${chipsHtml ? `<div class="smb-chip-list">${chipsHtml}</div>` : ""}
    </div>
    <div class="smb-right">
      ${addNodeBtnHtml}
      ${editNodeBtnHtml}
    </div>
  `;

  barEl.querySelector<HTMLElement>("#doc-add-node-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    hooks.openNodeInspector({
      mode: "create",
      caseId: targetCaseForCreate || undefined,
      branchId: isWhatIfDoc ? `what-if/${activeCaseStem}` : activeBranchId,
    });
  });

  barEl.querySelector<HTMLElement>("#doc-edit-node-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (!focusedNode) return;
    hooks.openNodeInspector({
      mode: "edit",
      nodeId: cleanNodeIdOf(focusedNode.node_id),
      caseId: focusedNode.case_id,
      branchId: focusedNode.branch_id || activeBranchId,
    });
  });

  barEl.querySelectorAll<HTMLElement>(".smb-source-chip").forEach((chip) => {
    chip.onclick = (ev) => {
      ev.stopPropagation();
      const raw = chip.dataset.sourceRaw ?? "";
      const nid = chip.dataset.sourceNode;
      if (raw) {
        void openSourceCitation(raw, nid);
      }
    };
  });
}
