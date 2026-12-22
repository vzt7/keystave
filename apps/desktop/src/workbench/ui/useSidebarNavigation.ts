import { useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent } from "react";
import { isImeKey } from "../core/keyboard.ts";
import { startInlineTreeRename } from "../sidebar/sidebarExplorer.ts";

function plainKey(ev: KeyboardEvent) {
  return !ev.defaultPrevented && !ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && !isImeKey(ev.nativeEvent);
}

export function navigateSidebarFilters(ev: KeyboardEvent<HTMLDivElement>) {
  if (!plainKey(ev)) return;
  const tabs = Array.from(ev.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const index = tabs.indexOf(ev.target as HTMLButtonElement);
  if (index < 0) return;
  const next = ev.key === "Home" ? 0 : ev.key === "End" ? tabs.length - 1 :
    ev.key === "ArrowRight" ? (index + 1) % tabs.length :
    ev.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : -1;
  if (next < 0) return;
  ev.preventDefault();
  const tab = tabs[next];
  tab.focus();
  // Clicking the current filter would toggle it back to All.
  if (tab.getAttribute("aria-selected") !== "true") tab.click();
}

const rows = ":scope > li[data-nav-row]";

// Only the entry point is tabbable. Moving focus must not rebuild the entire
// explorer or open an editor until the user activates a row.
function setEntry(list: HTMLUListElement, row: HTMLElement) {
  const prev = list.querySelector<HTMLElement>(rows + '[tabindex="0"]');
  if (prev === row) return;
  if (prev) prev.tabIndex = -1;
  row.tabIndex = 0;
}

export function useSidebarNavigation() {
  const ref = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list || list.contains(document.activeElement)) return;
    const entry = list.querySelector<HTMLElement>(rows + ".active") ?? list.querySelector<HTMLElement>(rows);
    if (entry) setEntry(list, entry);
  });

  // Expose only the focused row's actions to Tab. Hidden controls on other
  // rows must not create dozens of extra stops before leaving the explorer.
  function onFocus(ev: FocusEvent<HTMLUListElement>) {
    const row = ev.target.closest<HTMLElement>("[data-nav-row]");
    if (!row) return;
    setEntry(ev.currentTarget, row);
    row.querySelectorAll<HTMLElement>("[data-tree-quick]").forEach(button => { button.tabIndex = 0; });
  }

  function onBlur(ev: FocusEvent<HTMLUListElement>) {
    const row = ev.target.closest<HTMLElement>("[data-nav-row]");
    if (!row || row.contains(ev.relatedTarget)) return;
    row.querySelectorAll<HTMLElement>("[data-tree-quick]").forEach(button => { button.tabIndex = -1; });
  }

  function onKeyDown(ev: KeyboardEvent<HTMLUListElement>) {
    const row = ev.target as HTMLElement;
    if (!row.hasAttribute("data-nav-row") || !plainKey(ev)) return;
    const { key } = ev;
    if (key === "F2") {
      const path = row.dataset.relDir ?? row.dataset.relPath;
      if (!path || !(row.dataset.relDir || row.dataset.docKind === "source")) return;
      ev.preventDefault();
      startInlineTreeRename(path, !!row.dataset.relDir);
      return;
    }
    if (key === "Enter" || key === " ") {
      ev.preventDefault();
      if (!ev.repeat) row.click();
      return;
    }
    if (!["ArrowUp", "ArrowDown", "Home", "End", "ArrowRight", "ArrowLeft"].includes(key)) return;
    ev.preventDefault();
    const items = Array.from(ev.currentTarget.querySelectorAll<HTMLElement>(rows));
    const index = items.indexOf(row);
    if (key === "ArrowRight" || key === "ArrowLeft") {
      const expanded = row.getAttribute("aria-expanded");
      if (expanded === (key === "ArrowLeft" ? "true" : "false")) {
        row.click();
      } else if (key === "ArrowRight" && expanded === "true") {
        const child = items[index + 1];
        if (child && Number(child.getAttribute("aria-level")) > Number(row.getAttribute("aria-level"))) child.focus();
      } else if (key === "ArrowLeft") {
        items.slice(0, index).reverse().find(el => Number(el.getAttribute("aria-level")) < Number(row.getAttribute("aria-level")))?.focus();
      }
      return;
    }
    const next = key === "Home" ? 0 : key === "End" ? items.length - 1 : index + (key === "ArrowDown" ? 1 : -1);
    items[next]?.focus();
  }

  return { ref, onFocus, onBlur, onKeyDown };
}
