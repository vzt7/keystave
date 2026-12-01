// Left sidebar DOM wiring: header and list scrolling.
import { markSidebarScrolling } from "../core/dom.ts";
import { isReactOwned } from "../core/islands.ts";
import { computeHorizontalWheelTranslation } from "../workspaceSync.ts";
import { closeTreeContextMenu } from "./sidebarExplorer.ts";

export function wireSidebarScrolling(): void {
  // Horizontal overflow wheel support for sidebar section headers (vertical wheel -> horizontal scroll; native trackpad deltaX untouched)
  document.querySelectorAll<HTMLElement>(".sidebar-section-header").forEach((scrollBarEl) => {
    if (isReactOwned(scrollBarEl)) return;
    scrollBarEl.addEventListener(
      "wheel",
      (ev: WheelEvent) => {
        markSidebarScrolling();
        const res = computeHorizontalWheelTranslation(
          ev.deltaX,
          ev.deltaY,
          scrollBarEl.scrollLeft,
          scrollBarEl.scrollWidth,
          scrollBarEl.clientWidth,
        );
        if (res.shouldTranslate) {
          ev.preventDefault();
          scrollBarEl.scrollLeft = res.nextScrollLeft;
        }
      },
      { passive: false },
    );
    scrollBarEl.addEventListener(
      "scroll",
      () => {
        markSidebarScrolling();
      },
      { passive: true },
    );
  });

  // Suppress sidebar hover tooltip layout thrashing while scrolling sidebar lists
  document
    .querySelectorAll<HTMLElement>(
      "#vault-file-list, #sidebar-entity-list, #sidebar-mutation-list, .ks-plugin-sidebar-body",
    )
    .forEach((listEl) => {
      if (isReactOwned(listEl)) return;
      listEl.addEventListener(
        "scroll",
        () => {
          markSidebarScrolling();
          closeTreeContextMenu();
        },
        { passive: true },
      );
    });
  document.getElementById("ks-sidebar")?.addEventListener(
    "scroll",
    () => {
      markSidebarScrolling();
      closeTreeContextMenu();
    },
    { capture: true, passive: true },
  );
}
