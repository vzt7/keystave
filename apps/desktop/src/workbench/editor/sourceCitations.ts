// Opening source citations, extracting a source via the AI assistant, and the provenance bar.
import { EditorView } from "@codemirror/view";
import { Icons } from "../../icons.ts";
import { centerCameraOnNode, centerCameraOnTerritory } from "../canvas/cameraFocus.ts";
import { cleanNodeIdOf, escapeHtml, fileBaseName, findSnapNode, showToast } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { evaluateSourceExtractionStatus } from "../sidebar/fileTreeModel.ts";
import { parseSourceCitationSpec } from "./citationModel.ts";
import { jumpToEditorLine, setNewlyWovenLinesEffect } from "./editorCore.ts";

export async function openSourceCitation(rawSourceRef: string, originNodeId?: string) {
  const spec = parseSourceCitationSpec(rawSourceRef);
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

export async function extractActiveSourceToCase() {
  if (!wb.SNAP) return;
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

  await hooks.extractSourceViaAgent({
    sourcePath,
    rawExcerpt,
    lineRange,
  });
}

export function renderSourceAndProvenanceBar(_parsedProps?: Record<string, string | string[]>) {
  const barEl = document.getElementById("source-manuscript-bar");
  if (!barEl || !wb.SNAP) return;

  const isSourceDoc = wb.SNAP.active_file_path.startsWith("sources/");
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

    const returnBtnHtml = wb.sourceReturnBreadcrumb
      ? `<button type="button" class="source-return-btn" id="source-return-case-btn" title="${escapeHtml(wb.sourceReturnBreadcrumb.caseRelPath)}">
          ${Icons.arrowLeft}
          <span>${escapeHtml(t("doc.returnToCase"))} ${wb.sourceReturnBreadcrumb.nodeId ? `#${escapeHtml(wb.sourceReturnBreadcrumb.nodeId)}` : escapeHtml(fileBaseName(wb.sourceReturnBreadcrumb.caseRelPath))}</span>
        </button>`
      : "";

    const bannerCopy =
      wb.currentLang === "zh"
        ? extractionStatus.bannerText.zh
        : extractionStatus.bannerText.en;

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
        <button type="button" class="ks-btn smb-extract-btn" id="extract-source-to-case-btn">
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
          centerCameraOnNode(crumb.nodeId);
          jumpToEditorLine(crumb.lineNumber, crumb.nodeId, false);
        } else if (crumb.caseId) {
          centerCameraOnTerritory(crumb.caseId);
        }
      };
    }

    const extractBtn = document.getElementById("extract-source-to-case-btn");
    if (extractBtn) {
      extractBtn.onclick = (ev) => {
        ev.stopPropagation();
        void extractActiveSourceToCase();
      };
    }
    return;
  }

  // Viewing a structured `cases/*.md` or `principles/*.md` document:
  // Show clickable `@source` provenance chips for the selected/focused node(s) (or all nodes in this case)
  const activeCaseStem = wb.SNAP.active_file_path
    .replace(/^cases\//, "")
    .replace(/^principles\//, "")
    .replace(/\.md$/, "");
  const activeSelIds =
    wb.selectedNodeIds.size > 0
      ? Array.from(wb.selectedNodeIds)
      : wb.focusedNodeId
        ? [cleanNodeIdOf(wb.focusedNodeId)]
        : [];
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
  if (citationEntries.length === 0) {
    barEl.style.display = "none";
    barEl.innerHTML = "";
    return;
  }

  const chipsHtml = citationEntries
    .slice(0, 4)
    .map((entry) => {
      const spec = parseSourceCitationSpec(entry.raw);
      return `<button type="button" class="smb-source-chip" data-source-raw="${escapeHtml(entry.raw)}" data-source-node="${escapeHtml(entry.nodeId)}" title="${escapeHtml(spec.relPath)}">
        ${Icons.paperclip}
        <span class="smb-chip-node">#${escapeHtml(entry.nodeId)}</span>
        <span class="smb-chip-label">${escapeHtml(spec.label)}</span>
      </button>`;
    })
    .join("");

  barEl.className = "source-manuscript-bar mode-provenance";
  barEl.style.display = "flex";
  barEl.innerHTML = `
    <span class="smb-prov-title">${Icons.sourceNote}<span>${escapeHtml(t("doc.sourceCitations"))}</span></span>
    <div class="smb-chip-list">${chipsHtml}</div>
  `;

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
