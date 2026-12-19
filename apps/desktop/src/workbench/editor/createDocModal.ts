// Trigger bridge for `<CreateDocDialog />` (`#create-doc-modal`).
import { dialogStore } from "../core/dialogStore.ts";
import { hideSidebarHoverTooltip } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { isReactOwned } from "../core/islands.ts";
import { closeAllKsModals } from "../core/modals.ts";
import { projectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";

function normalizeParentSubdir(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/^sources\/?/, "");
}

export function openCreateDocumentDialog(parentDir = ""): void {
  if (wb.SNAP?.has_active_project === false) return;
  const normalized = normalizeParentSubdir(parentDir);
  wb.pendingCreateDocParentDir = normalized;
  hideSidebarHoverTooltip();
  closeAllKsModals();
  if (typeof document !== "undefined") {
    hooks.closeHostPopups();
  }
  dialogStore.getState().openCreateDoc(projectScope(wb.SNAP), normalized);
}

export function wireCreateDocModal(): void {
  const newSourceBtn = document.getElementById("new-source-btn");
  if (newSourceBtn && !isReactOwned(newSourceBtn)) {
    newSourceBtn.onclick = () => {
      openCreateDocumentDialog("");
    };
  }
}
