// Custom `<select>` portal menus and menu hover pills.
import { escapeHtml } from "../core/dom.ts";
import { isReactOwned } from "../core/islands.ts";

// ── Item 3: Smooth Sliding Hover Highlight Pill & Progressive-Enhanced Custom Select Controls ──

interface CustomSelectInstance {
  selectEl: HTMLSelectElement;
  wrapEl: HTMLElement;
  btnEl: HTMLButtonElement;
  labelEl: HTMLElement;
}

export interface CustomSelectFooterAction {
  id: string;
  buttonId?: string;
  getLabel: () => string;
  getTitle?: () => string;
  iconSvg?: string;
  onSelect: () => void;
}

const customSelectRegistry = new Map<HTMLSelectElement, CustomSelectInstance>();
const customSelectFooterActions = new Map<string, CustomSelectFooterAction[]>();
let activeCustomSelect: CustomSelectInstance | null = null;
let sharedSelectPortalEl: HTMLElement | null = null;
let globalSelectListenersBound = false;

export function registerCustomSelectFooterActions(
  selectId: string,
  actions: readonly CustomSelectFooterAction[],
): void {
  if (!selectId) return;
  if (actions.length === 0) {
    customSelectFooterActions.delete(selectId);
  } else {
    customSelectFooterActions.set(selectId, [...actions]);
  }
  if (
    activeCustomSelect &&
    activeCustomSelect.selectEl.id === selectId &&
    sharedSelectPortalEl?.classList.contains("open")
  ) {
    renderCustomSelectPortalContent(activeCustomSelect);
  }
}

export function isCustomSelectOpen(): boolean {
  return Boolean(activeCustomSelect && sharedSelectPortalEl?.classList.contains("open"));
}

function ensureMenuHoverPill(menuEl: HTMLElement): HTMLElement {
  let pill = menuEl.querySelector<HTMLElement>(":scope > .ks-menu-hover-pill");
  if (!pill) {
    pill = document.createElement("div");
    pill.className = "ks-menu-hover-pill";
    pill.setAttribute("aria-hidden", "true");
    menuEl.prepend(pill);
  }
  return pill;
}

export function snapMenuHoverPillToItem(menuEl: HTMLElement, itemEl: HTMLElement | null) {
  const pill = ensureMenuHoverPill(menuEl);
  pill.style.transition = "none";
  pill.style.opacity = "0";
  if (itemEl) {
    pill.style.height = `${itemEl.offsetHeight}px`;
    pill.style.transform = `translate3d(0, ${itemEl.offsetTop}px, 0)`;
  }
  void pill.offsetHeight;
  pill.style.transition = "";
}

/** Glides the menu's hover pill onto `item` (keyboard highlight), or hides it for `null`. */
export function glideMenuHoverPillToItem(menuEl: HTMLElement, item: HTMLElement | null) {
  const pill = ensureMenuHoverPill(menuEl);
  if (!item) {
    pill.style.opacity = "0";
    return;
  }
  pill.style.height = `${item.offsetHeight}px`;
  pill.style.transform = `translate3d(0, ${item.offsetTop}px, 0)`;
  pill.style.opacity = "1";
}

export function attachMenuHoverPill(menuEl: HTMLElement, itemSelector: string) {
  ensureMenuHoverPill(menuEl);
  menuEl.setAttribute("data-has-hover-pill", "true");

  const handleHover = (ev: Event) => {
    const rawTarget = ev.target as HTMLElement | null;
    const target = rawTarget?.closest<HTMLElement>(itemSelector);
    if (target && menuEl.contains(target)) {
      glideMenuHoverPillToItem(menuEl, target);
    } else if (rawTarget?.closest(".ks-droplist-angle-section")) {
      glideMenuHoverPillToItem(menuEl, null);
    }
  };

  menuEl.addEventListener("pointerover", handleHover);
  menuEl.addEventListener("mouseover", handleHover);

  menuEl.addEventListener("mouseleave", () => {
    glideMenuHoverPillToItem(menuEl, null);
  });
}

export function closeActiveCustomSelect() {
  if (activeCustomSelect) {
    activeCustomSelect.wrapEl.classList.remove("open");
    activeCustomSelect.btnEl.setAttribute("aria-expanded", "false");
    activeCustomSelect = null;
  }
  if (sharedSelectPortalEl) {
    sharedSelectPortalEl.classList.remove("open");
    const pill = sharedSelectPortalEl.querySelector<HTMLElement>(":scope > .ks-menu-hover-pill");
    if (pill) pill.style.opacity = "0";
  }
}

export function refreshAllCustomSelects() {
  for (const [sel, inst] of customSelectRegistry.entries()) {
    if (!sel.isConnected) {
      customSelectRegistry.delete(sel);
      continue;
    }
    const selectedOpt =
      inst.selectEl.options[inst.selectEl.selectedIndex] ?? inst.selectEl.options[0];
    inst.labelEl.textContent = selectedOpt?.textContent?.trim() || "";
    if (inst.selectEl.title) {
      inst.btnEl.title = inst.selectEl.title;
    }
  }
  if (activeCustomSelect && sharedSelectPortalEl?.classList.contains("open")) {
    if (!activeCustomSelect.selectEl.isConnected) {
      closeActiveCustomSelect();
    } else if (renderCustomSelectPortalContent(activeCustomSelect)) {
      const snapTarget =
        sharedSelectPortalEl.querySelector<HTMLElement>(".ks-cs-option.selected") ??
        sharedSelectPortalEl.querySelector<HTMLElement>(".ks-cs-option");
      snapMenuHoverPillToItem(sharedSelectPortalEl, snapTarget);
    }
  }
}

function renderCustomSelectPortalContent(inst: CustomSelectInstance): boolean {
  if (!sharedSelectPortalEl) return false;
  const selectableOptions = Array.from(inst.selectEl.options).filter((opt) => !opt.disabled);
  const currentVal = inst.selectEl.value;
  const checkSvg = `<svg class="ks-cs-option-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;

  const optionsHtml = selectableOptions
    .map((opt) => {
      const isSelected = opt.value === currentVal;
      const text = opt.textContent?.trim() ?? "";
      return `<button type="button" role="option" aria-selected="${isSelected}" class="ks-cs-option ${isSelected ? "selected" : ""}" data-opt-value="${escapeHtml(opt.value)}">
        <span class="ks-cs-option-label">${escapeHtml(text)}</span>
        ${checkSvg}
      </button>`;
    })
    .join("");

  const footerActions = inst.selectEl.id
    ? (customSelectFooterActions.get(inst.selectEl.id) ?? [])
    : [];
  const dividerHtml =
    selectableOptions.length > 0 && footerActions.length > 0
      ? `<div class="ks-cs-divider" role="separator"></div>`
      : "";
  const actionsHtml = footerActions
    .map((action) => {
      const label = action.getLabel().trim();
      const title = action.getTitle?.().trim();
      const idAttr = action.buttonId ? ` id="${escapeHtml(action.buttonId)}"` : "";
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      const iconHtml = action.iconSvg
        ? `<span class="ks-cs-action-icon" aria-hidden="true">${action.iconSvg}</span>`
        : "";
      return `<button type="button"${idAttr} class="ks-cs-option ks-cs-action" data-cs-action="${escapeHtml(action.id)}"${titleAttr}>
        <span class="ks-cs-action-left">
          ${iconHtml}
          <span class="ks-cs-option-label">${escapeHtml(label)}</span>
        </span>
      </button>`;
    })
    .join("");

  const nextInnerHtml = `<div class="ks-menu-hover-pill" aria-hidden="true"></div>${optionsHtml}${dividerHtml}${actionsHtml}`;
  if (sharedSelectPortalEl.dataset.renderedHtml === nextInnerHtml) {
    return false;
  }
  sharedSelectPortalEl.dataset.renderedHtml = nextInnerHtml;
  sharedSelectPortalEl.innerHTML = nextInnerHtml;
  return true;
}

function renderAndOpenCustomSelectPortal(inst: CustomSelectInstance) {
  if (typeof document === "undefined") return;
  if (!sharedSelectPortalEl) {
    sharedSelectPortalEl = document.createElement("div");
    sharedSelectPortalEl.className = "ks-custom-select-portal";
    sharedSelectPortalEl.id = "ks-custom-select-portal";
    sharedSelectPortalEl.setAttribute("role", "listbox");
    document.body.appendChild(sharedSelectPortalEl);
    attachMenuHoverPill(sharedSelectPortalEl, ".ks-cs-option");
    sharedSelectPortalEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const actionBtn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>(".ks-cs-action");
      if (actionBtn && activeCustomSelect) {
        const actionId = actionBtn.dataset.csAction ?? "";
        const actions = customSelectFooterActions.get(activeCustomSelect.selectEl.id) ?? [];
        const matched = actions.find((a) => a.id === actionId);
        closeActiveCustomSelect();
        matched?.onSelect();
        return;
      }
      const optBtn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>(".ks-cs-option");
      if (!optBtn || !activeCustomSelect) return;
      const nextVal = optBtn.dataset.optValue ?? "";
      const sel = activeCustomSelect.selectEl;
      if (sel.value !== nextVal) {
        sel.value = nextVal;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }
      refreshAllCustomSelects();
      closeActiveCustomSelect();
    });
  } else if (!sharedSelectPortalEl.isConnected) {
    document.body.appendChild(sharedSelectPortalEl);
  }

  if (activeCustomSelect && activeCustomSelect !== inst) {
    activeCustomSelect.wrapEl.classList.remove("open");
    activeCustomSelect.btnEl.setAttribute("aria-expanded", "false");
  }

  activeCustomSelect = inst;
  inst.wrapEl.classList.add("open");
  inst.btnEl.setAttribute("aria-expanded", "true");
  sharedSelectPortalEl.dataset.selectFor = inst.selectEl.id || "";

  renderCustomSelectPortalContent(inst);

  const rect = inst.btnEl.getBoundingClientRect();
  const minW = Math.max(Math.round(rect.width), 192);
  sharedSelectPortalEl.style.minWidth = `${minW}px`;
  sharedSelectPortalEl.style.maxWidth = `${Math.max(minW, 380)}px`;

  const selectableCount = Array.from(inst.selectEl.options).filter((opt) => !opt.disabled).length;
  const footerCount = inst.selectEl.id
    ? (customSelectFooterActions.get(inst.selectEl.id)?.length ?? 0)
    : 0;
  const dividerExtra = selectableCount > 0 && footerCount > 0 ? 9 : 0;
  const spaceBelow = window.innerHeight - rect.bottom;
  const estHeight = Math.min(280, (selectableCount + footerCount) * 34 + 14 + dividerExtra);
  const topPx =
    spaceBelow < estHeight && rect.top > estHeight
      ? Math.max(8, Math.round(rect.top - estHeight - 5))
      : Math.round(rect.bottom + 5);
  const leftPx = Math.max(8, Math.min(window.innerWidth - minW - 12, Math.round(rect.left)));

  sharedSelectPortalEl.style.top = `${topPx}px`;
  sharedSelectPortalEl.style.left = `${leftPx}px`;
  sharedSelectPortalEl.classList.add("open");

  const snapTarget =
    sharedSelectPortalEl.querySelector<HTMLElement>(".ks-cs-option.selected") ??
    sharedSelectPortalEl.querySelector<HTMLElement>(".ks-cs-option");
  snapMenuHoverPillToItem(sharedSelectPortalEl, snapTarget);
}

export function upgradeSelectToCustomSelect(selectEl: HTMLSelectElement | null) {
  if (!selectEl || customSelectRegistry.has(selectEl) || isReactOwned(selectEl)) return;
  if (selectEl.style.display === "none" || selectEl.classList.contains("ks-sr-only")) return;

  const wrapEl = document.createElement("div");
  wrapEl.className = `ks-custom-select${selectEl.classList.contains("ks-select") ? " ks-cs-inline" : ""}`;
  if (selectEl.id) {
    wrapEl.dataset.selectFor = selectEl.id;
  }

  const btnEl = document.createElement("button");
  btnEl.type = "button";
  btnEl.className = "ks-custom-select-btn";
  btnEl.setAttribute("aria-haspopup", "listbox");
  btnEl.setAttribute("aria-expanded", "false");
  if (selectEl.title) btnEl.title = selectEl.title;

  const labelEl = document.createElement("span");
  labelEl.className = "ks-cs-label";

  btnEl.innerHTML = `<svg class="ks-cs-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>`;
  btnEl.prepend(labelEl);

  const parent = selectEl.parentNode;
  if (!parent) return;
  parent.insertBefore(wrapEl, selectEl);
  wrapEl.appendChild(selectEl);
  wrapEl.appendChild(btnEl);

  const inst: CustomSelectInstance = { selectEl, wrapEl, btnEl, labelEl };
  customSelectRegistry.set(selectEl, inst);

  const selectedOpt = selectEl.options[selectEl.selectedIndex] ?? selectEl.options[0];
  labelEl.textContent = selectedOpt?.textContent?.trim() || "";

  btnEl.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (activeCustomSelect === inst) {
      closeActiveCustomSelect();
    } else {
      renderAndOpenCustomSelectPortal(inst);
    }
  });

  selectEl.addEventListener("change", () => {
    refreshAllCustomSelects();
  });
}

export function initCustomSelectsAndMenuHoverTransitions() {
  // 1. Attach smooth sliding hover indicator pill to toolbar droplists
  document.querySelectorAll<HTMLElement>(".ks-toolbar-droplist").forEach((menuEl) => {
    if (isReactOwned(menuEl)) return;
    attachMenuHoverPill(menuEl, ".ks-droplist-item");
    const activeItem = menuEl.querySelector<HTMLElement>(".ks-droplist-item.active");
    snapMenuHoverPillToItem(menuEl, activeItem);
  });

  // 2. Progressively enhance remaining legacy visible <select> elements with Editorial Obsidian custom select + portal
  const selectIds = [
    "project-select",
    "tray-project-select",
    "whatif-pivot-select",
  ];

  for (const id of selectIds) {
    const selectEl = document.getElementById(id) as HTMLSelectElement | null;
    upgradeSelectToCustomSelect(selectEl);
  }

  refreshAllCustomSelects();

  if (!globalSelectListenersBound) {
    globalSelectListenersBound = true;
    window.addEventListener("click", () => {
      if (activeCustomSelect) {
        closeActiveCustomSelect();
      }
    });
    window.addEventListener("resize", () => {
      if (activeCustomSelect) {
        closeActiveCustomSelect();
      }
    });
  }
}
