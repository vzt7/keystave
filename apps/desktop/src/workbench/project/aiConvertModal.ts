import { escapeHtml, showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { readFileListToBatchInput } from "./createProjectModal.ts";
import { cacheProjectFileContent, registerProjectAssets } from "./projectAssets.ts";
import {
  type AiConversionPlan,
  type AiConvertConfirmPopoverState,
  evaluateAiConversionPlan,
  isAiConversionReady,
  planBatchProjectImport,
  stepAiConvertConfirmPopoverState,
} from "./projectImport.ts";

/** What the rest of the HUD needs from the AI-convert confirmation popover. */
export interface AiConvertPopoverHandle {
  isOpen(): boolean;
  close(reason?: "close" | "confirm" | "cancel"): void;
  /** True when `target` is inside the popover. */
  contains(target: Node): boolean;
  /** Re-anchors the open popover under its trigger button (the sidebar header scrolls under it). */
  reposition(): void;
}

// AI convert flow: trigger button, confirm popover, overwrite modal and source import buttons.
export function wireAiConvertModal(): AiConvertPopoverHandle {
  // Repeatable In-App AI Auto-Conversion Button (#ai-convert-sources-btn), Secondary Confirm Popover (#ai-convert-confirm-popover), & Overwrite Prompt Modal (#ai-convert-overwrite-modal)
  const aiConvertBtn = document.getElementById("ai-convert-sources-btn") as HTMLButtonElement | null;
  const aiConvertConfirmPopoverEl = document.getElementById("ai-convert-confirm-popover");
  const aiConvertModal = document.getElementById("ai-convert-overwrite-modal");
  const closeAiConvertModalBtn = document.getElementById("close-ai-convert-modal-btn");
  const cancelAiConvertModalBtn = document.getElementById("cancel-ai-convert-modal-btn");
  const skipOverwriteAiConvertBtn = document.getElementById("skip-overwrite-ai-convert-btn") as HTMLButtonElement | null;
  const confirmOverwriteAiConvertBtn = document.getElementById("confirm-overwrite-ai-convert-btn") as HTMLButtonElement | null;
  const aiConvertWarningEl = document.getElementById("ai-convert-overwrite-warning");
  const aiConvertTargetListEl = document.getElementById("ai-convert-target-list");
  const aiConvertImportFilesBtn = document.getElementById("ai-convert-import-files-btn");
  const aiConvertImportDirBtn = document.getElementById("ai-convert-import-dir-btn");

  let activeAiConversionPlan: AiConversionPlan | null = null;
  let aiConvertPopoverState: AiConvertConfirmPopoverState = {
    isOpen: false,
    byokReady: false,
    targetCount: 0,
    conflictCount: 0,
    newCount: 0,
  };

  const closeAiConvertConfirmPopover = (reason: "close" | "confirm" | "cancel" = "close") => {
    aiConvertPopoverState = stepAiConvertConfirmPopoverState(aiConvertPopoverState, {
      type: reason,
    });
    if (aiConvertConfirmPopoverEl) {
      aiConvertConfirmPopoverEl.classList.remove("open");
      aiConvertConfirmPopoverEl.setAttribute("data-confirm-open", "false");
      aiConvertConfirmPopoverEl.hidden = true;
    }
    if (aiConvertBtn) {
      aiConvertBtn.classList.remove("active");
      aiConvertBtn.setAttribute("aria-expanded", "false");
    }
  };

  const renderAiConversionModalTargets = (plan: AiConversionPlan) => {
    if (aiConvertWarningEl) {
      aiConvertWarningEl.hidden = !plan.requiresOverwriteConfirmation;
    }
    if (skipOverwriteAiConvertBtn) {
      skipOverwriteAiConvertBtn.hidden = plan.newCasePaths.length === 0 || !plan.requiresOverwriteConfirmation;
    }
    if (aiConvertTargetListEl) {
      if (plan.targets.length === 0) {
        aiConvertTargetListEl.innerHTML = `<div class="ks-ai-convert-row"><span>当前项目暂无 sources/*.md 源文件，可点击上方按钮追加导入文件或目录</span></div>`;
      } else {
        aiConvertTargetListEl.innerHTML = plan.targets
          .map(
            (tItem) =>
              `<div class="ks-ai-convert-row"><span>${tItem.sourceRelPath} → ${tItem.caseRelPath}</span><span class="ks-file-badge ${tItem.alreadyExists ? "is-conflict" : "is-case"}">${tItem.alreadyExists ? "已存在 · 覆盖提醒" : "新增 AI 转化"}</span></div>`,
          )
          .join("");
      }
    }
  };

  const executeAiConversionTargets = async (
    plan: AiConversionPlan,
    strategy: "overwrite" | "skip_existing",
  ) => {
    closeAiConvertConfirmPopover("confirm");
    const projId = wb.SNAP?.active_project_id || "default";
    const itemsToWrite =
      strategy === "skip_existing"
        ? plan.targets.filter((tItem) => !tItem.alreadyExists)
        : plan.targets;
    if (itemsToWrite.length === 0) {
      aiConvertModal?.classList.remove("open");
      showToast(t("modal.aiConvertNoSourcesToast"), "AI CONVERT");
      return;
    }
    let lastCasePath: string | null = null;
    for (const item of itemsToWrite) {
      cacheProjectFileContent(projId, item.sourceRelPath, item.sourceContent);
      cacheProjectFileContent(projId, item.caseRelPath, item.generatedCaseContent);
      await callIpc("save_markdown_file", {
        rel_path: item.caseRelPath,
        content: item.generatedCaseContent,
      });
      lastCasePath = item.caseRelPath;
    }
    if (lastCasePath) {
      await callIpc("open_markdown_file", { rel_path: lastCasePath });
    }
    aiConvertModal?.classList.remove("open");
    showToast(t("modal.aiConvertSuccessToast"), "AI CONVERT");
  };

  const renderAndOpenAiConvertConfirmPopover = (plan: AiConversionPlan) => {
    if (!aiConvertConfirmPopoverEl || !aiConvertBtn) return;
    const rect = aiConvertBtn.getBoundingClientRect();
    const popW = 284;
    const left = Math.max(12, Math.min(window.innerWidth - popW - 12, rect.left));
    const top = Math.max(44, rect.bottom + 6);
    aiConvertConfirmPopoverEl.style.left = `${Math.round(left)}px`;
    aiConvertConfirmPopoverEl.style.top = `${Math.round(top)}px`;

    const hasTargets = plan.targets.length > 0;
    const hasConflicts = plan.conflictCasePaths.length > 0;
    const canSkipExisting = hasConflicts && plan.newCasePaths.length > 0;
    const previewHtml = hasTargets
      ? `<div class="ai-convert-confirm-popover-meta">${plan.targets
          .slice(0, 4)
          .map(
            (tItem) =>
              `<div class="ai-convert-confirm-target-row"><span>${escapeHtml(tItem.sourceRelPath)} → ${escapeHtml(tItem.caseRelPath)}</span><span class="ks-file-badge ${tItem.alreadyExists ? "is-conflict" : "is-case"}">${tItem.alreadyExists ? "覆盖" : "新增"}</span></div>`,
          )
          .join("")}${plan.targets.length > 4 ? `<div class="ai-convert-confirm-target-row"><span>… 共 ${plan.targets.length} 个源文件</span></div>` : ""}</div>`
      : "";

    aiConvertConfirmPopoverEl.innerHTML = `
      <div class="ai-convert-confirm-popover-header">
        <span class="ai-convert-confirm-popover-dot" aria-hidden="true"></span>
        <span>确认执行 AI 转化？</span>
      </div>
      <div class="ai-convert-confirm-popover-desc">${
        hasTargets
          ? `即将把当前项目的 <strong>${plan.targets.length}</strong> 个随写笔记 (<code>sources/*.md</code>) 转化为结构化核心文档 (<code>cases/*.md</code>)。`
          : `当前项目暂无可转化的随写笔记 (<code>sources/*.md</code>)，可打开批量转化面板追加导入文件或目录。`
      }</div>
      ${previewHtml}
      ${
        hasConflicts
          ? `<div class="ai-convert-confirm-popover-warning">检测到 ${plan.conflictCasePaths.length} 个同名核心文档已存在，确认继续将覆盖原文件（支持随时 Undo 回滚）。</div>`
          : ""
      }
      <div class="ai-convert-confirm-popover-actions">
        <button type="button" class="ai-convert-confirm-btn" data-ai-popover-action="cancel">取消</button>
        <button type="button" class="ai-convert-confirm-btn" data-ai-popover-action="open-modal">详情 / 导入</button>
        ${
          canSkipExisting
            ? `<button type="button" class="ai-convert-confirm-btn" data-ai-popover-action="skip-existing">仅新增 (${plan.newCasePaths.length})</button>`
            : ""
        }
        ${
          hasTargets
            ? `<button type="button" class="ai-convert-confirm-btn is-primary" data-ai-popover-action="confirm">${hasConflicts ? "确认覆盖转化" : "确认转化"}</button>`
            : ""
        }
      </div>
    `;

    aiConvertConfirmPopoverEl.hidden = false;
    aiConvertConfirmPopoverEl.setAttribute("data-confirm-open", "true");
    aiConvertConfirmPopoverEl.classList.add("open");
    aiConvertBtn.classList.add("active");
    aiConvertBtn.setAttribute("aria-expanded", "true");

    aiConvertConfirmPopoverEl
      .querySelector('[data-ai-popover-action="cancel"]')
      ?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeAiConvertConfirmPopover("cancel");
      });
    aiConvertConfirmPopoverEl
      .querySelector('[data-ai-popover-action="open-modal"]')
      ?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeAiConvertConfirmPopover("close");
        renderAiConversionModalTargets(plan);
        aiConvertModal?.classList.add("open");
      });
    aiConvertConfirmPopoverEl
      .querySelector('[data-ai-popover-action="skip-existing"]')
      ?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void executeAiConversionTargets(plan, "skip_existing");
      });
    aiConvertConfirmPopoverEl
      .querySelector('[data-ai-popover-action="confirm"]')
      ?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void executeAiConversionTargets(plan, "overwrite");
      });
  };

  aiConvertBtn?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const byokReady = isAiConversionReady(wb.SNAP);
    if (!byokReady || aiConvertBtn.disabled) {
      closeAiConvertConfirmPopover("close");
      return;
    }
    const projId = wb.SNAP?.active_project_id || "default";
    if (wb.SNAP?.active_file_path && wb.SNAP?.active_file_content) {
      cacheProjectFileContent(projId, wb.SNAP.active_file_path, wb.SNAP.active_file_content);
    }
    const plan = evaluateAiConversionPlan(wb.SNAP);
    activeAiConversionPlan = plan;
    aiConvertPopoverState = stepAiConvertConfirmPopoverState(aiConvertPopoverState, {
      type: "toggle",
      byokReady,
      plan,
    });
    if (aiConvertPopoverState.isOpen) {
      renderAndOpenAiConvertConfirmPopover(plan);
    } else {
      closeAiConvertConfirmPopover("close");
    }
  });

  aiConvertImportFilesBtn?.addEventListener("click", () => {
    const tmpInput = document.createElement("input");
    tmpInput.type = "file";
    tmpInput.multiple = true;
    tmpInput.accept = ".md,.markdown,.txt,.png,.jpg,.jpeg,.webp,.svg,.pdf,.csv,.json,*/*";
    tmpInput.onchange = async () => {
      const projId = wb.SNAP?.active_project_id || "default";
      const activeProj = wb.SNAP?.projects?.find((p) => p.project_id === projId);
      const mode = activeProj?.mode || "universal_core";
      const existingPaths = (wb.SNAP?.vault_files ?? []).map((f) => f.rel_path);
      const loaded = await readFileListToBatchInput(tmpInput.files);
      if (loaded.length === 0) return;
      const batchPlan = planBatchProjectImport(loaded, mode, existingPaths);
      for (const src of batchPlan.sourceFiles) {
        cacheProjectFileContent(projId, src.relPath, src.content);
        await callIpc("save_markdown_file", { rel_path: src.relPath, content: src.content });
      }
      if (batchPlan.assetFiles.length > 0) {
        registerProjectAssets(projId, batchPlan.assetFiles);
      }
      activeAiConversionPlan = evaluateAiConversionPlan(wb.SNAP);
      renderAiConversionModalTargets(activeAiConversionPlan);
    };
    tmpInput.click();
  });

  aiConvertImportDirBtn?.addEventListener("click", () => {
    const tmpInput = document.createElement("input") as HTMLInputElement & { webkitdirectory?: boolean };
    tmpInput.type = "file";
    tmpInput.multiple = true;
    tmpInput.webkitdirectory = true;
    tmpInput.onchange = async () => {
      const projId = wb.SNAP?.active_project_id || "default";
      const activeProj = wb.SNAP?.projects?.find((p) => p.project_id === projId);
      const mode = activeProj?.mode || "universal_core";
      const existingPaths = (wb.SNAP?.vault_files ?? []).map((f) => f.rel_path);
      const loaded = await readFileListToBatchInput(tmpInput.files);
      if (loaded.length === 0) return;
      const batchPlan = planBatchProjectImport(loaded, mode, existingPaths);
      for (const src of batchPlan.sourceFiles) {
        cacheProjectFileContent(projId, src.relPath, src.content);
        await callIpc("save_markdown_file", { rel_path: src.relPath, content: src.content });
      }
      if (batchPlan.assetFiles.length > 0) {
        registerProjectAssets(projId, batchPlan.assetFiles);
      }
      activeAiConversionPlan = evaluateAiConversionPlan(wb.SNAP);
      renderAiConversionModalTargets(activeAiConversionPlan);
    };
    tmpInput.click();
  });

  closeAiConvertModalBtn?.addEventListener("click", () => aiConvertModal?.classList.remove("open"));
  cancelAiConvertModalBtn?.addEventListener("click", () => aiConvertModal?.classList.remove("open"));
  skipOverwriteAiConvertBtn?.addEventListener("click", () => {
    if (activeAiConversionPlan) {
      void executeAiConversionTargets(activeAiConversionPlan, "skip_existing");
    }
  });
  confirmOverwriteAiConvertBtn?.addEventListener("click", () => {
    if (activeAiConversionPlan) {
      void executeAiConversionTargets(activeAiConversionPlan, "overwrite");
    }
  });

  return {
    isOpen: () => aiConvertPopoverState.isOpen,
    close: closeAiConvertConfirmPopover,
    contains: (target) => aiConvertConfirmPopoverEl?.contains(target) ?? false,
    reposition: () => {
      if (aiConvertPopoverState.isOpen && aiConvertConfirmPopoverEl && aiConvertBtn) {
        const rect = aiConvertBtn.getBoundingClientRect();
        const popW = 284;
        const left = Math.max(12, Math.min(window.innerWidth - popW - 12, rect.left));
        const top = Math.max(44, rect.bottom + 6);
        aiConvertConfirmPopoverEl.style.left = `${Math.round(left)}px`;
        aiConvertConfirmPopoverEl.style.top = `${Math.round(top)}px`;
      }
    },
  };
}
