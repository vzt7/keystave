// Left sidebar DOM wiring: compact mutation log toggle and header/list scrolling.
import { markSidebarScrolling } from "../core/dom.ts";
import type { AiConvertPopoverHandle } from "../project/aiConvertModal.ts";
import { computeHorizontalWheelTranslation } from "../workspaceSync.ts";

let sidebarMutationExpanded = false;

export function wireSidebarMutationToggle(): void {
  // Item 6: Compact Collapsible Mutation Log Toggle at Bottom of Left Sidebar
  const mutToggleBtn = document.getElementById("sidebar-mutation-toggle-btn");
  const mutWrap = document.getElementById("sidebar-mutation-compact-wrap");
  if (mutToggleBtn && mutWrap) {
    mutToggleBtn.onclick = () => {
      sidebarMutationExpanded = !sidebarMutationExpanded;
      mutWrap.classList.toggle("expanded", sidebarMutationExpanded);
    };
  }
}

export function wireSidebarScrolling(aiConvert: AiConvertPopoverHandle): void {
  // Horizontal overflow wheel support for sidebar section headers (vertical wheel -> horizontal scroll; native trackpad deltaX untouched)
  document.querySelectorAll<HTMLElement>(".sidebar-section-header").forEach((scrollBarEl) => {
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
        aiConvert.reposition();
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
      listEl.addEventListener(
        "scroll",
        () => {
          markSidebarScrolling();
        },
        { passive: true },
      );
    });
  document.getElementById("ks-sidebar")?.addEventListener(
    "scroll",
    () => {
      markSidebarScrolling();
    },
    { capture: true, passive: true },
  );
}
