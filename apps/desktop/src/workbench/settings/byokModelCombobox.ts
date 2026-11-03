// Settings: the BYOK model combobox, one input that filters the provider's models (endpoint
// list, else models.dev, else the bundled catalog) and also takes any custom model id.
import { getCatalogModelsForProvider } from "../../piAiBrowserShim.ts";
import { escapeHtml } from "../core/dom.ts";
import { wb } from "../core/state.ts";
import type { ByokCatalogModel } from "../core/types.ts";
import { attachMenuHoverPill, glideMenuHoverPillToItem } from "../toolbar/customSelect.ts";
import {
  buildByokModelOptions,
  byokCatalogKey,
  byokDraftKey,
  filterByokModelOptions,
  formatContextWindow,
  type ByokModelOption,
} from "./byokModel.ts";
import { normalizePiProvider } from "./byokSettings.ts";

/** Rendering every OpenRouter model at once is slow and useless; the query narrows the rest. */
const MAX_RENDERED_OPTIONS = 150;
const PORTAL_ID = "byok-model-combobox-portal";

interface ComboboxState {
  open: boolean;
  /** Only text typed since opening filters, so the active model id shown at rest does not. */
  query: string;
  highlighted: number;
  visible: ByokModelOption[];
}

const state: ComboboxState = { open: false, query: "", highlighted: -1, visible: [] };
let onPickModel: (id: string) => void = () => {};

function inputEl(): HTMLInputElement | null {
  return document.getElementById("settings-byok-model-input") as HTMLInputElement | null;
}

function portalEl(): HTMLElement {
  let portal = document.getElementById(PORTAL_ID);
  if (!portal) {
    portal = document.createElement("div");
    portal.id = PORTAL_ID;
    portal.className = "ks-custom-select-portal ks-byok-model-portal";
    portal.setAttribute("role", "listbox");
    document.body.appendChild(portal);
    attachMenuHoverPill(portal, ".ks-cs-option");
    // Keep focus in the input while the pointer picks an option.
    portal.addEventListener("mousedown", (ev) => ev.preventDefault());
    portal.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const opt = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-model-id]");
      if (opt?.dataset.modelId) pick(opt.dataset.modelId);
    });
  }
  return portal;
}

/** The options for the endpoint the form shows right now. */
function currentOptions(): ByokModelOption[] {
  const provider = normalizePiProvider(
    (document.getElementById("settings-byok-provider-select") as HTMLSelectElement | null)?.value,
  );
  const baseUrl =
    (document.getElementById("settings-byok-baseurl-input") as HTMLInputElement | null)?.value ?? "";
  const scope =
    wb.activeByokScopeTab === "project" && wb.activeProjectByokPolicy === "custom" ? "project" : "global";
  const live =
    wb.byokRemoteModels?.key === byokDraftKey(scope, provider, baseUrl) ? wb.byokRemoteModels.models : null;
  const catalog =
    wb.byokCatalog?.key === byokCatalogKey(provider, baseUrl) ? wb.byokCatalog.models : null;
  const bundled: ByokCatalogModel[] = getCatalogModelsForProvider(provider).map((m) => ({
    id: m.id,
    name: m.name,
    reasoning: m.reasoning,
    context: m.contextWindow,
  }));
  return buildByokModelOptions({ live, catalog, bundled, added: wb.editingByokModels });
}

function sourceLabel(options: readonly ByokModelOption[]): string {
  const zh = wb.currentLang === "zh";
  const source = options[0]?.source;
  if (source === "provider") return zh ? `服务商接口 · ${options.length} 个模型` : `Provider · ${options.length} models`;
  if (source === "models.dev") {
    const name = wb.byokCatalog?.providerName ?? "";
    return `models.dev · ${name}${name ? " · " : ""}${options.length}`;
  }
  return zh ? "内置常用模型" : "Bundled catalog";
}

function optionHtml(option: ByokModelOption, index: number): string {
  const zh = wb.currentLang === "zh";
  const meta = [
    option.name !== option.id ? option.name : "",
    formatContextWindow(option.context),
    option.reasoning ? (zh ? "推理" : "Reasoning") : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return `<button type="button" role="option" id="byok-model-option-${index}" aria-selected="${index === state.highlighted}" class="ks-cs-option ks-byok-model-option${option.added ? " selected" : ""}" data-model-id="${escapeHtml(option.id)}" title="${escapeHtml(option.id)}">
      <span class="ks-cs-option-label">${escapeHtml(option.id)}</span>
      ${meta ? `<span class="ks-byok-model-option-meta">${escapeHtml(meta)}</span>` : ""}
      <svg class="ks-cs-option-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
    </button>`;
}

function render() {
  const input = inputEl();
  if (!state.open || !input) return;
  const zh = wb.currentLang === "zh";
  const all = currentOptions();
  const query = state.query.trim();
  state.visible = filterByokModelOptions(all, query).slice(0, MAX_RENDERED_OPTIONS);
  const exact = all.some((o) => o.id === query);
  // A typed id the list does not have can still be added as a custom model.
  if (query && !exact) {
    state.visible = [
      { id: query, name: query, reasoning: false, context: 0, source: "provider", added: false },
      ...state.visible,
    ];
  }
  if (state.highlighted >= state.visible.length) state.highlighted = state.visible.length - 1;

  const portal = portalEl();
  const header = `<div class="ks-byok-model-portal-head">${escapeHtml(sourceLabel(all))}</div>`;
  const body = state.visible.length
    ? state.visible
        .map((option, i) =>
          query && !exact && i === 0
            ? `<button type="button" role="option" id="byok-model-option-0" aria-selected="${state.highlighted === 0}" class="ks-cs-option ks-byok-model-option is-custom" data-model-id="${escapeHtml(query)}">
                <span class="ks-cs-option-label">${escapeHtml(zh ? `添加自定义模型「${query}」` : `Add custom model "${query}"`)}</span>
              </button>`
            : optionHtml(option, i),
        )
        .join("")
    : `<div class="ks-byok-model-portal-empty">${escapeHtml(zh ? "没有匹配的模型，可直接输入模型 ID" : "No match; type any model id")}</div>`;
  portal.innerHTML = `<div class="ks-menu-hover-pill" aria-hidden="true"></div>${header}${body}`;
  position(portal, input);
  portal.classList.add("open");
  input.setAttribute("aria-expanded", "true");
  syncHighlight();
}

function position(portal: HTMLElement, input: HTMLElement) {
  const anchor = input.closest<HTMLElement>(".ks-byok-model-combobox") ?? input;
  const rect = anchor.getBoundingClientRect();
  const width = Math.max(Math.round(rect.width), 260);
  portal.style.minWidth = `${width}px`;
  portal.style.maxWidth = `${width}px`;
  const spaceBelow = window.innerHeight - rect.bottom;
  const height = Math.min(320, portal.scrollHeight);
  const top =
    spaceBelow < height + 12 && rect.top > height + 12
      ? Math.round(rect.top - height - 5)
      : Math.round(rect.bottom + 5);
  portal.style.top = `${top}px`;
  portal.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 12, Math.round(rect.left)))}px`;
}

function syncHighlight() {
  const portal = document.getElementById(PORTAL_ID);
  const input = inputEl();
  if (!portal || !input) return;
  const item = state.highlighted >= 0 ? portal.querySelector<HTMLElement>(`#byok-model-option-${state.highlighted}`) : null;
  portal.querySelectorAll<HTMLElement>(".ks-cs-option").forEach((el) => {
    el.setAttribute("aria-selected", el === item ? "true" : "false");
  });
  glideMenuHoverPillToItem(portal, item);
  item?.scrollIntoView({ block: "nearest" });
  if (item) input.setAttribute("aria-activedescendant", item.id);
  else input.removeAttribute("aria-activedescendant");
}

function open() {
  if (state.open) return;
  state.open = true;
  state.query = "";
  state.highlighted = -1;
  render();
}

export function closeByokModelCombobox() {
  if (!state.open) return;
  state.open = false;
  document.getElementById(PORTAL_ID)?.classList.remove("open");
  inputEl()?.setAttribute("aria-expanded", "false");
  inputEl()?.removeAttribute("aria-activedescendant");
}

function pick(id: string) {
  const cleaned = id.trim();
  if (!cleaned) return;
  closeByokModelCombobox();
  onPickModel(cleaned);
}

/** Re-renders the open list, e.g. after a model fetch or a change to the added models. */
export function refreshByokModelCombobox() {
  if (state.open) render();
}

/** Wires the combobox; `onPick` adds the chosen (or typed) model id and makes it the default. */
export function initByokModelCombobox(onPick: (id: string) => void) {
  const input = inputEl();
  if (!input) return;
  onPickModel = onPick;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", PORTAL_ID);
  input.setAttribute("aria-expanded", "false");

  input.addEventListener("focus", open);
  input.addEventListener("click", (ev) => {
    ev.stopPropagation();
    open();
  });
  input.addEventListener("input", () => {
    state.query = input.value;
    state.highlighted = input.value.trim() ? 0 : -1;
    if (state.open) render();
    else open();
  });
  input.addEventListener("blur", () => closeByokModelCombobox());
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (!state.open) open();
      const last = state.visible.length - 1;
      if (last < 0) return;
      const step = ev.key === "ArrowDown" ? 1 : -1;
      state.highlighted =
        state.highlighted < 0 ? (step > 0 ? 0 : last) : Math.min(last, Math.max(0, state.highlighted + step));
      syncHighlight();
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      const highlighted = state.open ? state.visible[state.highlighted] : undefined;
      pick(highlighted?.id ?? input.value);
    } else if (ev.key === "Escape" && state.open) {
      // Close the list only; the settings modal keeps its own Esc.
      ev.stopPropagation();
      closeByokModelCombobox();
    }
  });

  document.getElementById("byok-model-combobox-toggle")?.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    if (state.open) {
      closeByokModelCombobox();
    } else {
      input.focus();
      open();
    }
  });

  window.addEventListener("resize", closeByokModelCombobox);
  // The settings pane scrolls under a fixed portal; follow it by closing (not the list's own scroll).
  document.addEventListener(
    "scroll",
    (ev) => {
      if (state.open && !document.getElementById(PORTAL_ID)?.contains(ev.target as Node)) {
        closeByokModelCombobox();
      }
    },
    true,
  );
}
