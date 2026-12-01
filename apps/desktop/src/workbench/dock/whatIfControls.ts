// Fallback wiring for standalone What-If dock controls when mounted outside `<WhatIfDockIsland />`.
import { isReactOwned } from "../core/islands.ts";
import {
  clickWhatIfStatusPill,
  switchToMainlineWhatIfView,
  toggleShowAllWhatIfView,
} from "./whatIfDock.ts";
import { openCreateWhatIfModal } from "./whatIfModals.ts";

export function wireWhatIfDockControls(): void {
  const whatifMainBtn = document.getElementById(
    "whatif-main-branch-btn",
  ) as HTMLButtonElement | null;
  const whatifShowAllBtn = document.getElementById(
    "whatif-show-all-toggle-btn",
  ) as HTMLButtonElement | null;
  const whatifActivePill = document.getElementById(
    "whatif-active-branch-pill",
  ) as HTMLButtonElement | null;
  const whatifNewBranchBtn = document.getElementById(
    "whatif-new-branch-btn",
  ) as HTMLButtonElement | null;

  if (whatifMainBtn && !isReactOwned(whatifMainBtn)) {
    whatifMainBtn.onclick = (ev) => {
      ev.stopPropagation();
      void switchToMainlineWhatIfView();
    };
  }
  if (whatifShowAllBtn && !isReactOwned(whatifShowAllBtn)) {
    whatifShowAllBtn.onclick = (ev) => {
      ev.stopPropagation();
      void toggleShowAllWhatIfView();
    };
  }
  if (whatifActivePill && !isReactOwned(whatifActivePill)) {
    whatifActivePill.onclick = (ev) => {
      ev.stopPropagation();
      void clickWhatIfStatusPill();
    };
  }
  if (whatifNewBranchBtn && !isReactOwned(whatifNewBranchBtn)) {
    whatifNewBranchBtn.onclick = (ev) => {
      ev.stopPropagation();
      openCreateWhatIfModal();
    };
  }
}
