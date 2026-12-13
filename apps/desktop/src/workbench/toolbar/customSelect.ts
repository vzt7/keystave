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

export interface CustomSelectSearchConfig {
  /** Automatically display the search filter once selectable options reach this count. */
  minOptions: number;
  getPlaceholder: () => string;
  getEmptyText: () => string;
  getClearLabel?: () => string;
  searchIconSvg?: string;
  clearIconSvg?: string;
}

export interface CustomSelectConfig {
  footerActions?: readonly CustomSelectFooterAction[];
  search?: CustomSelectSearchConfig;
}

interface PortalParts {
  root: HTMLElement;
  searchHeader: HTMLElement;
  searchIcon: HTMLElement;
  searchInput: HTMLInputElement;
  searchClearBtn: HTMLButtonElement;
  optionsScroll: HTMLElement;
  footerDivider: HTMLElement;
  footer: HTMLElement;
}

const MAX_OPTIONS_SCROLL_HEIGHT_PX = 248;

const customSelectRegistry = new Map<HTMLSelectElement, CustomSelectInstance>();
const customSelectConfigs = new Map<string, CustomSelectConfig>();
let activeCustomSelect: CustomSelectInstance | null = null;
let sharedPortal: PortalParts | null = null;
let activePortalQuery = "";
let activePortalHighlightIdx = -1;
let globalSelectListenersBound = false;

export function configureCustomSelect(
  selectId: string,
  config: CustomSelectConfig | null,
): void {
  if (!selectId) return;
  if (!config || (!config.footerActions?.length && !config.search)) {
    customSelectConfigs.delete(selectId);
  } else {
    customSelectConfigs.set(selectId, {
      footerActions: config.footerActions ? [...config.footerActions] : undefined,
      search: config.search ? { ...config.search } : undefined,
    });
  }
  if (
    activeCustomSelect &&
    activeCustomSelect.selectEl.id === selectId &&
    sharedPortal?.root.classList.contains("open")
  ) {
    renderCustomSelectPortalContent(activeCustomSelect, { preserveScroll: true });
  }
}

export function isCustomSelectOpen(): boolean {
  return Boolean(activeCustomSelect && sharedPortal?.root.classList.contains("open"));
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

function hidePortalHoverPills(portal: PortalParts) {
  glideMenuHoverPillToItem(portal.optionsScroll, null);
  glideMenuHoverPillToItem(portal.footer, null);
}

function clearKeyboardHighlight(portal: PortalParts) {
  activePortalHighlightIdx = -1;
  portal.optionsScroll
    .querySelectorAll<HTMLElement>(".ks-cs-option.is-hovered")
    .forEach((el) => el.classList.remove("is-hovered"));
}

function applyKeyboardHighlight(portal: PortalParts, nextIdx: number, scrollIntoView = true) {
  const items = Array.from(
    portal.optionsScroll.querySelectorAll<HTMLButtonElement>('.ks-cs-option[role="option"]'),
  );
  portal.optionsScroll
    .querySelectorAll<HTMLElement>(".ks-cs-option.is-hovered")
    .forEach((el) => el.classList.remove("is-hovered"));
  if (items.length === 0 || nextIdx < 0) {
    activePortalHighlightIdx = -1;
    glideMenuHoverPillToItem(portal.optionsScroll, null);
    return;
  }
  const wrapped = ((nextIdx % items.length) + items.length) % items.length;
  activePortalHighlightIdx = wrapped;
  const target = items[wrapped]!;
  target.classList.add("is-hovered");
  glideMenuHoverPillToItem(portal.footer, null);
  glideMenuHoverPillToItem(portal.optionsScroll, target);
  if (scrollIntoView && typeof target.scrollIntoView === "function") {
    target.scrollIntoView({ block: "nearest" });
  }
}

function commitOptionValue(nextVal: string) {
  if (!activeCustomSelect) return;
  const sel = activeCustomSelect.selectEl;
  if (sel.value !== nextVal) {
    sel.value = nextVal;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }
  refreshAllCustomSelects();
  closeActiveCustomSelect();
}

export function closeActiveCustomSelect() {
  if (activeCustomSelect) {
    activeCustomSelect.wrapEl.classList.remove("open");
    activeCustomSelect.btnEl.setAttribute("aria-expanded", "false");
    activeCustomSelect = null;
  }
  activePortalQuery = "";
  activePortalHighlightIdx = -1;
  if (sharedPortal) {
    sharedPortal.root.classList.remove("open");
    sharedPortal.searchInput.value = "";
    sharedPortal.searchClearBtn.hidden = true;
    clearKeyboardHighlight(sharedPortal);
    hidePortalHoverPills(sharedPortal);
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
  if (activeCustomSelect && sharedPortal?.root.classList.contains("open")) {
    if (!activeCustomSelect.selectEl.isConnected) {
      closeActiveCustomSelect();
    } else {
      const changed = renderCustomSelectPortalContent(activeCustomSelect, {
        preserveScroll: true,
      });
      if (changed.optionsChanged) {
        const snapTarget =
          sharedPortal.optionsScroll.querySelector<HTMLElement>(".ks-cs-option.selected") ??
          sharedPortal.optionsScroll.querySelector<HTMLElement>(".ks-cs-option");
        snapMenuHoverPillToItem(sharedPortal.optionsScroll, snapTarget);
      }
      if (changed.footerChanged) {
        const firstFooter = sharedPortal.footer.querySelector<HTMLElement>(".ks-cs-option");
        snapMenuHoverPillToItem(sharedPortal.footer, firstFooter);
      }
    }
  }
}

function ensurePortal(): PortalParts {
  if (sharedPortal) {
    if (!sharedPortal.root.isConnected) {
      document.body.appendChild(sharedPortal.root);
    }
    return sharedPortal;
  }

  const root = document.createElement("div");
  root.className = "ks-custom-select-portal ks-cs-structured";
  root.id = "ks-custom-select-portal";
  root.setAttribute("data-has-hover-pill", "true");

  const searchHeader = document.createElement("div");
  searchHeader.className = "ks-cs-search-header";
  searchHeader.hidden = true;

  const searchWrap = document.createElement("div");
  searchWrap.className = "ks-cs-search-wrap";

  const searchIcon = document.createElement("span");
  searchIcon.className = "ks-cs-search-icon";
  searchIcon.setAttribute("aria-hidden", "true");

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.className = "ks-cs-search-input";
  searchInput.dataset.csSearch = "true";
  searchInput.autocomplete = "off";
  searchInput.spellcheck = false;

  const searchClearBtn = document.createElement("button");
  searchClearBtn.type = "button";
  searchClearBtn.className = "ks-cs-search-clear";
  searchClearBtn.dataset.csSearchClear = "true";
  searchClearBtn.hidden = true;

  searchWrap.append(searchIcon, searchInput, searchClearBtn);
  searchHeader.appendChild(searchWrap);

  const optionsScroll = document.createElement("div");
  optionsScroll.className = "ks-cs-options-scroll";
  optionsScroll.setAttribute("role", "listbox");
  optionsScroll.setAttribute("data-has-hover-pill", "true");

  const footerDivider = document.createElement("div");
  footerDivider.className = "ks-cs-footer-divider";
  footerDivider.setAttribute("role", "separator");
  footerDivider.hidden = true;

  const footer = document.createElement("div");
  footer.className = "ks-cs-footer";
  footer.setAttribute("data-has-hover-pill", "true");
  footer.hidden = true;

  root.append(searchHeader, optionsScroll, footerDivider, footer);
  document.body.appendChild(root);

  const portal: PortalParts = {
    root,
    searchHeader,
    searchIcon,
    searchInput,
    searchClearBtn,
    optionsScroll,
    footerDivider,
    footer,
  };
  sharedPortal = portal;

  const handleHover = (ev: Event) => {
    const rawTarget = ev.target as HTMLElement | null;
    if (!rawTarget) return;
    const optTarget = rawTarget.closest<HTMLElement>(".ks-cs-option");
    if (optTarget && optionsScroll.contains(optTarget)) {
      clearKeyboardHighlight(portal);
      glideMenuHoverPillToItem(footer, null);
      glideMenuHoverPillToItem(optionsScroll, optTarget);
      return;
    }
    if (optTarget && footer.contains(optTarget)) {
      glideMenuHoverPillToItem(optionsScroll, null);
      glideMenuHoverPillToItem(footer, optTarget);
      return;
    }
    if (rawTarget.closest(".ks-cs-search-header, .ks-cs-footer-divider, .ks-cs-empty")) {
      hidePortalHoverPills(portal);
    }
  };

  root.addEventListener("pointerover", handleHover);
  root.addEventListener("mouseover", handleHover);
  root.addEventListener("mouseleave", () => {
    hidePortalHoverPills(portal);
  });

  root.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    if (target.closest("[data-cs-search-clear]")) {
      ev.preventDefault();
      activePortalQuery = "";
      clearKeyboardHighlight(portal);
      searchInput.value = "";
      searchClearBtn.hidden = true;
      if (activeCustomSelect) {
        renderCustomSelectPortalContent(activeCustomSelect, { preserveScroll: false });
        const selectedBtn = optionsScroll.querySelector<HTMLElement>(".ks-cs-option.selected");
        if (selectedBtn && typeof selectedBtn.scrollIntoView === "function") {
          selectedBtn.scrollIntoView({ block: "nearest" });
        }
        snapMenuHoverPillToItem(
          optionsScroll,
          selectedBtn ?? optionsScroll.querySelector<HTMLElement>(".ks-cs-option"),
        );
      }
      searchInput.focus({ preventScroll: true });
      return;
    }

    if (target.closest(".ks-cs-search-header")) {
      return;
    }

    const actionBtn = target.closest<HTMLButtonElement>(".ks-cs-action");
    if (actionBtn && activeCustomSelect) {
      const actionId = actionBtn.dataset.csAction ?? "";
      const actions = customSelectConfigs.get(activeCustomSelect.selectEl.id)?.footerActions ?? [];
      const matched = actions.find((a) => a.id === actionId);
      closeActiveCustomSelect();
      matched?.onSelect();
      return;
    }

    const optBtn = target.closest<HTMLButtonElement>('.ks-cs-option[role="option"]');
    if (!optBtn || !activeCustomSelect) return;
    commitOptionValue(optBtn.dataset.optValue ?? "");
  });

  searchInput.addEventListener("input", () => {
    if (!activeCustomSelect) return;
    activePortalQuery = searchInput.value;
    searchClearBtn.hidden = activePortalQuery.length === 0;
    renderCustomSelectPortalContent(activeCustomSelect, { preserveScroll: false });
    optionsScroll.scrollTop = 0;
    const trimmed = activePortalQuery.trim();
    const visibleOptions = optionsScroll.querySelectorAll<HTMLButtonElement>(
      '.ks-cs-option[role="option"]',
    );
    if (trimmed.length > 0 && visibleOptions.length > 0) {
      applyKeyboardHighlight(portal, 0, false);
    } else {
      clearKeyboardHighlight(portal);
      const selectedBtn =
        optionsScroll.querySelector<HTMLElement>(".ks-cs-option.selected") ??
        optionsScroll.querySelector<HTMLElement>(".ks-cs-option");
      snapMenuHoverPillToItem(optionsScroll, selectedBtn);
    }
  });

  searchInput.addEventListener("keydown", (ev) => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      const next = activePortalHighlightIdx < 0 ? 0 : activePortalHighlightIdx + 1;
      applyKeyboardHighlight(portal, next);
      return;
    }
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      const items = optionsScroll.querySelectorAll<HTMLButtonElement>(
        '.ks-cs-option[role="option"]',
      );
      const next = activePortalHighlightIdx < 0 ? items.length - 1 : activePortalHighlightIdx - 1;
      applyKeyboardHighlight(portal, next);
      return;
    }
    if (ev.key === "Enter") {
      ev.preventDefault();
      const items = Array.from(
        optionsScroll.querySelectorAll<HTMLButtonElement>('.ks-cs-option[role="option"]'),
      );
      const chosen =
        (activePortalHighlightIdx >= 0 ? items[activePortalHighlightIdx] : undefined) ??
        (activePortalQuery.trim().length > 0 ? items[0] : undefined);
      if (chosen) {
        commitOptionValue(chosen.dataset.optValue ?? "");
      }
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      const triggerBtn = activeCustomSelect?.btnEl;
      closeActiveCustomSelect();
      triggerBtn?.focus({ preventScroll: true });
    }
  });

  return portal;
}

function renderCustomSelectPortalContent(
  inst: CustomSelectInstance,
  opts: { preserveScroll: boolean },
): { optionsChanged: boolean; footerChanged: boolean; hasSearch: boolean; hasOptionsSection: boolean; hasFooter: boolean } {
  const portal = ensurePortal();
  const cfg = inst.selectEl.id ? customSelectConfigs.get(inst.selectEl.id) : undefined;
  const selectableOptions = Array.from(inst.selectEl.options).filter((opt) => !opt.disabled);
  const currentVal = inst.selectEl.value;
  const footerActions = cfg?.footerActions ?? [];
  const searchCfg = cfg?.search;
  const hasSearch = Boolean(searchCfg && selectableOptions.length >= searchCfg.minOptions);

  if (!hasSearch && activePortalQuery.length > 0) {
    activePortalQuery = "";
    portal.searchInput.value = "";
    portal.searchClearBtn.hidden = true;
  }

  portal.searchHeader.hidden = !hasSearch;
  if (hasSearch && searchCfg) {
    const placeholder = searchCfg.getPlaceholder().trim();
    if (portal.searchInput.placeholder !== placeholder) {
      portal.searchInput.placeholder = placeholder;
      portal.searchInput.setAttribute("aria-label", placeholder);
    }
    const clearLabel = searchCfg.getClearLabel?.().trim() || "Clear";
    if (portal.searchClearBtn.title !== clearLabel) {
      portal.searchClearBtn.title = clearLabel;
      portal.searchClearBtn.setAttribute("aria-label", clearLabel);
    }
    const nextSearchIcon = searchCfg.searchIconSvg ?? "";
    if (portal.searchIcon.dataset.renderedSvg !== nextSearchIcon) {
      portal.searchIcon.dataset.renderedSvg = nextSearchIcon;
      portal.searchIcon.innerHTML = nextSearchIcon;
      portal.searchIcon.hidden = !nextSearchIcon;
    }
    const nextClearIcon = searchCfg.clearIconSvg ?? "×";
    if (portal.searchClearBtn.dataset.renderedSvg !== nextClearIcon) {
      portal.searchClearBtn.dataset.renderedSvg = nextClearIcon;
      portal.searchClearBtn.innerHTML = nextClearIcon;
    }
    portal.searchClearBtn.hidden = activePortalQuery.length === 0;
  }

  const needle = hasSearch ? activePortalQuery.trim().toLowerCase() : "";
  const filteredOptions = needle
    ? selectableOptions.filter((opt) => {
        const text = (opt.textContent ?? "").trim().toLowerCase();
        return text.includes(needle) || opt.value.toLowerCase().includes(needle);
      })
    : selectableOptions;

  const hasOptionsSection = selectableOptions.length > 0 || hasSearch;
  const hasFooter = footerActions.length > 0;
  portal.optionsScroll.hidden = !hasOptionsSection;
  portal.footerDivider.hidden = !(hasOptionsSection && hasFooter);
  portal.footer.hidden = !hasFooter;
  portal.root.dataset.hasSearch = hasSearch ? "true" : "false";
  portal.root.dataset.hasFooter = hasFooter ? "true" : "false";

  const checkSvg = `<svg class="ks-cs-option-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;

  const optionsBodyHtml =
    filteredOptions.length > 0
      ? filteredOptions
          .map((opt) => {
            const isSelected = opt.value === currentVal;
            const text = opt.textContent?.trim() ?? "";
            return `<button type="button" role="option" aria-selected="${isSelected}" class="ks-cs-option ${isSelected ? "selected" : ""}" data-opt-value="${escapeHtml(opt.value)}">
              <span class="ks-cs-option-label">${escapeHtml(text)}</span>
              ${checkSvg}
            </button>`;
          })
          .join("")
      : needle
        ? `<div class="ks-cs-empty" role="status">${escapeHtml(searchCfg?.getEmptyText().trim() || "No matches")}</div>`
        : "";

  const nextOptionsHtml = `<div class="ks-menu-hover-pill" aria-hidden="true"></div>${optionsBodyHtml}`;
  let optionsChanged = false;
  if (portal.optionsScroll.dataset.renderedHtml !== nextOptionsHtml) {
    const prevScrollTop = opts.preserveScroll ? portal.optionsScroll.scrollTop : 0;
    portal.optionsScroll.dataset.renderedHtml = nextOptionsHtml;
    portal.optionsScroll.innerHTML = nextOptionsHtml;
    if (opts.preserveScroll) {
      portal.optionsScroll.scrollTop = prevScrollTop;
    }
    optionsChanged = true;
  }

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

  const nextFooterHtml = `<div class="ks-menu-hover-pill" aria-hidden="true"></div>${actionsHtml}`;
  let footerChanged = false;
  if (portal.footer.dataset.renderedHtml !== nextFooterHtml) {
    portal.footer.dataset.renderedHtml = nextFooterHtml;
    portal.footer.innerHTML = nextFooterHtml;
    footerChanged = true;
  }

  return { optionsChanged, footerChanged, hasSearch, hasOptionsSection, hasFooter };
}

function renderAndOpenCustomSelectPortal(inst: CustomSelectInstance) {
  if (typeof document === "undefined") return;
  const portal = ensurePortal();

  if (activeCustomSelect && activeCustomSelect !== inst) {
    activeCustomSelect.wrapEl.classList.remove("open");
    activeCustomSelect.btnEl.setAttribute("aria-expanded", "false");
  }

  activeCustomSelect = inst;
  activePortalQuery = "";
  activePortalHighlightIdx = -1;
  portal.searchInput.value = "";
  portal.searchClearBtn.hidden = true;

  inst.wrapEl.classList.add("open");
  inst.btnEl.setAttribute("aria-expanded", "true");
  portal.root.dataset.selectFor = inst.selectEl.id || "";

  const layout = renderCustomSelectPortalContent(inst, { preserveScroll: false });

  const rect = inst.btnEl.getBoundingClientRect();
  const minW = Math.max(Math.round(rect.width), layout.hasSearch ? 228 : 192);
  portal.root.style.minWidth = `${minW}px`;
  portal.root.style.maxWidth = `${Math.max(minW, 380)}px`;

  const selectableCount = Array.from(inst.selectEl.options).filter((opt) => !opt.disabled).length;
  const footerCount = inst.selectEl.id
    ? (customSelectConfigs.get(inst.selectEl.id)?.footerActions?.length ?? 0)
    : 0;
  const searchH = layout.hasSearch ? 42 : 0;
  const dividerH = layout.hasOptionsSection && layout.hasFooter ? 1 : 0;
  const footerH = layout.hasFooter ? footerCount * 34 + 10 : 0;
  const rawOptionsH = layout.hasOptionsSection
    ? Math.min(MAX_OPTIONS_SCROLL_HEIGHT_PX, Math.max(1, selectableCount) * 34 + 10)
    : 0;
  const estHeight = searchH + rawOptionsH + dividerH + footerH;

  const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - 12);
  const spaceAbove = Math.max(0, rect.top - 12);
  const openAbove = spaceBelow < estHeight && spaceAbove > spaceBelow;
  const availSpace = openAbove ? spaceAbove : spaceBelow;
  const clampedScrollH = Math.max(
    110,
    Math.min(MAX_OPTIONS_SCROLL_HEIGHT_PX, Math.floor(availSpace - searchH - dividerH - footerH)),
  );
  portal.optionsScroll.style.maxHeight = `${clampedScrollH}px`;

  const effectiveHeight = Math.min(estHeight, searchH + clampedScrollH + dividerH + footerH);
  const topPx = openAbove
    ? Math.max(8, Math.round(rect.top - effectiveHeight - 5))
    : Math.round(rect.bottom + 5);
  const leftPx = Math.max(8, Math.min(window.innerWidth - minW - 12, Math.round(rect.left)));

  portal.root.style.top = `${topPx}px`;
  portal.root.style.left = `${leftPx}px`;
  portal.root.classList.add("open");

  const selectedBtn = portal.optionsScroll.querySelector<HTMLElement>(".ks-cs-option.selected");
  if (selectedBtn && typeof selectedBtn.scrollIntoView === "function") {
    selectedBtn.scrollIntoView({ block: "nearest" });
  } else {
    portal.optionsScroll.scrollTop = 0;
  }

  snapMenuHoverPillToItem(
    portal.optionsScroll,
    selectedBtn ?? portal.optionsScroll.querySelector<HTMLElement>(".ks-cs-option"),
  );
  snapMenuHoverPillToItem(
    portal.footer,
    portal.footer.querySelector<HTMLElement>(".ks-cs-option"),
  );

  if (layout.hasSearch) {
    portal.searchInput.focus({ preventScroll: true });
  }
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
