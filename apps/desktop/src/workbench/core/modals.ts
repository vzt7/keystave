// Shared `.ks-modal-backdrop` dialog behavior: close-all (Esc) and backdrop / cancel clicks.
import { closeActiveCustomSelect } from "../toolbar/customSelect.ts";
import { isReactOwned } from "./islands.ts";

/** Closes every open modal (plugin modals are torn down); returns whether any was open. */
export function closeAllKsModals(): boolean {
  closeActiveCustomSelect();
  let closedAny = false;
  document
    .querySelectorAll<HTMLElement & { _cleanupModal?: () => void }>(".ks-modal-backdrop.open")
    .forEach((m) => {
      if (isReactOwned(m)) return;
      if (m.dataset.pluginModal === "true") {
        m._cleanupModal?.();
        m.remove();
      } else {
        m.classList.remove("open");
      }
      closedAny = true;
    });
  return closedAny;
}

// Unified Modal Backdrop Click & Cancel Button Wiring for all `.ks-modal-backdrop` dialogs
export function wireModalBackdrops(): void {
  document.querySelectorAll<HTMLElement>(".ks-modal-backdrop").forEach((backdrop) => {
    if (isReactOwned(backdrop)) return;
    backdrop.addEventListener("click", (ev) => {
      if (ev.target === backdrop) {
        closeActiveCustomSelect();
        backdrop.classList.remove("open");
      }
    });
  });

  const createProjModal = document.getElementById("create-project-modal");
  document.getElementById("cancel-project-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createProjModal?.classList.remove("open");
  });
}
