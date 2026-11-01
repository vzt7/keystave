// Canvas theme settings: the gallery of every catalog theme and the customize panel that saves, renames
// and deletes vault themes (`save_canvas_theme`, `rename_canvas_theme`, `delete_canvas_theme`;
// `docs/modules/canvas-themes.md` §6.5). The markup is static in `index.html`; vault theme cards, select
// options and module param rows (cloned from `#theme-param-row-template`) are built here with `textContent`.
import { listModuleParamSpecs } from "../canvas/theme/moduleParams.ts";
import { getCanvasStyleRevision, listCanvasStyleModuleIds } from "../canvas/theme/styleRegistry.ts";
import { getCanvasTheme, listCanvasThemes } from "../canvas/theme/themeRegistry.ts";
import type { CanvasThemeManifest, CanvasThemeParam } from "../canvas/theme/themeTypes.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { refreshAllCustomSelects } from "../toolbar/customSelect.ts";
import { getCanvasThemeLabel } from "../toolbar/toolbarUi.ts";
import { applyVisualTheme } from "../toolbar/viewControls.ts";
import {
  buildCanvasThemeDraft,
  CUSTOMIZABLE_NUMBER_TOKENS,
  draftName,
  CUSTOMIZABLE_THEME_MODULES,
  CUSTOMIZABLE_THEME_TOKENS,
  type CustomizableThemeModule,
  THEME_ID,
  type ThemeDraftForm,
  type ThemeFormParams,
  themeDraftFormFromTheme,
  themeParamValues,
} from "./themeDraftModel.ts";

let renderedKey = "";
/** Set once the user edits the panel; until then it follows the active theme. */
let formTouched = false;
/** The theme the panel was last filled from. */
let filledFromId = "";
/** The vault theme id the panel filled into the id field (cleared again for a built-in base). */
let prefilledId = "";

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
const inPanel = <T extends Element>(selector: string) => document.querySelector<T>(`#canvas-theme-customize ${selector}`);

function paintSwatch(card: HTMLElement, theme: CanvasThemeManifest) {
  // Tokens are strictly validated `#RRGGBB` colors (§4.3), so they are safe as style values.
  card.style.setProperty("--theme-ground", theme.tokens["canvas.ground"]);
  card.style.setProperty("--theme-card", theme.tokens["surface.card"]);
  card.style.setProperty("--theme-accent", theme.tokens["accent.primary"]);
}

function buildVaultCard(theme: CanvasThemeManifest): HTMLButtonElement {
  const card = document.createElement("button");
  card.type = "button";
  card.className = "ks-theme-card";
  card.dataset.themeCard = theme.id;
  const swatch = document.createElement("span");
  swatch.className = "ks-theme-card-swatch";
  swatch.setAttribute("aria-hidden", "true");
  for (const part of ["card", "accent"]) {
    const block = document.createElement("i");
    block.dataset.swatch = part;
    swatch.appendChild(block);
  }
  const meta = document.createElement("span");
  meta.className = "ks-theme-card-meta";
  const name = document.createElement("span");
  name.className = "ks-theme-card-name";
  name.textContent = getCanvasThemeLabel(theme.id);
  const tag = document.createElement("span");
  tag.className = "ks-theme-card-tag";
  tag.textContent = "VAULT";
  meta.append(name, tag);
  card.append(swatch, meta);
  return card;
}

function fillSelect(select: HTMLSelectElement | null, options: readonly { value: string; label: string }[]) {
  if (!select) return;
  const previous = select.value;
  select.replaceChildren(
    ...options.map(({ value, label }) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      return option;
    }),
  );
  if (options.some((option) => option.value === previous)) select.value = previous;
}

const formatNumber = (value: number) => String(Number(value.toFixed(2)));

function showNumberTokenValues() {
  for (const [token] of CUSTOMIZABLE_NUMBER_TOKENS) {
    const input = inPanel<HTMLInputElement>(`[data-theme-number-token="${token}"]`);
    const label = inPanel<HTMLElement>(`[data-theme-number-value="${token}"]`);
    if (input && label) {
      const value = formatNumber(Number(input.value));
      label.textContent = token === "motion.transitionSec" ? `${value} s` : value;
    }
  }
}

/** One slot's param rows for `moduleId` with `values`; the group hides when the module takes no params. */
function renderParamRows(slot: CustomizableThemeModule, moduleId: string, values: Readonly<Record<string, CanvasThemeParam>>) {
  const group = inPanel<HTMLDetailsElement>(`[data-theme-params="${slot}"]`);
  const template = byId<HTMLTemplateElement>("theme-param-row-template");
  const rowTemplate = template?.content.firstElementChild;
  if (!group || !rowTemplate) return;
  const specs = listModuleParamSpecs(slot, moduleId);
  group.hidden = specs.length === 0;
  group.querySelector(".ks-theme-param-rows")?.replaceChildren(
    ...specs.map((spec) => {
      const row = rowTemplate.cloneNode(true) as HTMLElement;
      row.dataset.themeParamSlot = slot;
      row.dataset.themeParamKey = spec.key;
      row.dataset.themeParamKind = spec.kind;
      const label = row.querySelector(".ks-theme-param-label");
      if (label) label.textContent = wb.currentLang === "en" ? spec.label.en : spec.label.zh;
      const range = row.querySelector<HTMLInputElement>(".ks-theme-param-range");
      const color = row.querySelector<HTMLInputElement>(".ks-theme-param-color");
      const valueText = row.querySelector(".ks-theme-param-value");
      const value = values[spec.key] ?? spec.defaultValue;
      if (spec.kind === "number" && range) {
        color?.remove();
        range.min = String(spec.min ?? 0);
        range.max = String(spec.max ?? 1);
        range.step = String(spec.step ?? 0.01);
        range.value = String(value);
        if (valueText) valueText.textContent = formatNumber(Number(value));
      } else if (color) {
        range?.remove();
        color.value = String(value).toLowerCase();
        valueText?.remove();
      }
      return row;
    }),
  );
}

function renderAllParamRows(modules: ThemeDraftForm["modules"], params: ThemeFormParams) {
  for (const slot of CUSTOMIZABLE_THEME_MODULES) renderParamRows(slot, modules[slot], params[slot] ?? {});
}

function readParams(): ThemeFormParams {
  const params: Partial<Record<CustomizableThemeModule, Record<string, CanvasThemeParam>>> = {};
  for (const row of document.querySelectorAll<HTMLElement>("#canvas-theme-customize [data-theme-param-slot]")) {
    const slot = row.dataset.themeParamSlot as CustomizableThemeModule;
    const key = row.dataset.themeParamKey ?? "";
    const input = row.querySelector<HTMLInputElement>("input");
    if (!input) continue;
    (params[slot] ??= {})[key] = row.dataset.themeParamKind === "number" ? Number(input.value) : input.value;
  }
  return params;
}

function readForm(): ThemeDraftForm {
  const value = (id: string) => byId<HTMLInputElement | HTMLSelectElement>(id)?.value ?? "";
  const tokens = Object.fromEntries(
    CUSTOMIZABLE_THEME_TOKENS.map((token) => [token, inPanel<HTMLInputElement>(`[data-theme-token="${token}"]`)?.value ?? ""]),
  ) as unknown as ThemeDraftForm["tokens"];
  const numberTokens = Object.fromEntries(
    CUSTOMIZABLE_NUMBER_TOKENS.map(([token]) => [
      token,
      Number(inPanel<HTMLInputElement>(`[data-theme-number-token="${token}"]`)?.value ?? Number.NaN),
    ]),
  ) as unknown as ThemeDraftForm["numberTokens"];
  const modules = Object.fromEntries(
    CUSTOMIZABLE_THEME_MODULES.map((slot) => [slot, inPanel<HTMLSelectElement>(`[data-theme-module="${slot}"]`)?.value ?? ""]),
  ) as unknown as ThemeDraftForm["modules"];
  return {
    baseId: value("theme-custom-base"),
    name: value("theme-custom-name"),
    id: value("theme-custom-id"),
    tokens,
    numberTokens,
    modules,
    params: readParams(),
  };
}

/** Shows the manage strip for a vault base theme, with both confirmations closed. */
function syncManageStrip(base: CanvasThemeManifest) {
  const manage = byId("theme-custom-manage");
  if (manage) manage.hidden = base.source !== "vault";
  for (const id of ["theme-custom-rename-row", "theme-custom-delete-row"]) {
    const row = byId(id);
    if (row) row.hidden = true;
  }
}

/**
 * Fills the panel from `theme`. A vault theme also fills its name and id (saving then updates it in
 * place); a built-in clears a name and id that were filled that way, but keeps typed ones.
 */
function applyBaseTheme(theme: CanvasThemeManifest) {
  const form = themeDraftFormFromTheme(theme, getCanvasThemeLabel(theme.id));
  filledFromId = theme.id;
  const base = byId<HTMLSelectElement>("theme-custom-base");
  if (base) base.value = theme.id;
  const name = byId<HTMLInputElement>("theme-custom-name");
  const id = byId<HTMLInputElement>("theme-custom-id");
  if (theme.source === "vault") {
    if (name) name.value = form.name;
    if (id) id.value = form.id;
    prefilledId = form.id;
  } else if (id && prefilledId && id.value === prefilledId) {
    id.value = "";
    if (name) name.value = "";
    prefilledId = "";
  }
  for (const token of CUSTOMIZABLE_THEME_TOKENS) {
    const input = inPanel<HTMLInputElement>(`[data-theme-token="${token}"]`);
    if (input) input.value = form.tokens[token].toLowerCase();
  }
  for (const [token] of CUSTOMIZABLE_NUMBER_TOKENS) {
    const input = inPanel<HTMLInputElement>(`[data-theme-number-token="${token}"]`);
    if (input) input.value = String(form.numberTokens[token]);
  }
  showNumberTokenValues();
  for (const slot of CUSTOMIZABLE_THEME_MODULES) {
    const select = inPanel<HTMLSelectElement>(`[data-theme-module="${slot}"]`);
    if (select) select.value = form.modules[slot];
  }
  renderAllParamRows(form.modules, form.params);
  syncManageStrip(theme);
  refreshAllCustomSelects();
}

function setStatus(message: string, tone: "info" | "error" | "ok") {
  const status = byId("theme-custom-status");
  if (!status) return;
  status.textContent = message;
  status.dataset.tone = tone;
}

/** After a write: the panel follows the (possibly new) active theme again. */
function resetToActiveTheme() {
  formTouched = false;
  filledFromId = "";
  syncCanvasThemeSettings();
}

/**
 * Gallery swatches and active card, vault theme cards, and the panel's select options and param rows.
 * The cards and options are rebuilt only when the catalog, the style modules or the language change.
 */
export function syncCanvasThemeSettings(): void {
  const gallery = byId("canvas-theme-gallery");
  if (!gallery) return;
  const themes = listCanvasThemes();
  const active = getCanvasTheme(wb.SNAP?.active_theme_id);
  const key = [
    wb.currentLang,
    getCanvasStyleRevision(),
    ...themes.map((theme) =>
      [theme.id, theme.name.zh, theme.name.en, ...CUSTOMIZABLE_THEME_TOKENS.map((token) => theme.tokens[token])].join(":"),
    ),
  ].join("|");
  if (key !== renderedKey) {
    renderedKey = key;
    const staticIds = new Set(
      Array.from(gallery.querySelectorAll<HTMLElement>(":scope > [data-theme-card]"), (card) => card.dataset.themeCard),
    );
    byId("canvas-theme-gallery-custom")?.replaceChildren(
      ...themes.filter((theme) => !staticIds.has(theme.id)).map(buildVaultCard),
    );
    for (const card of gallery.querySelectorAll<HTMLElement>("[data-theme-card]")) {
      paintSwatch(card, getCanvasTheme(card.dataset.themeCard));
    }
    fillSelect(
      byId<HTMLSelectElement>("theme-custom-base"),
      themes.map((theme) => ({ value: theme.id, label: getCanvasThemeLabel(theme.id) })),
    );
    for (const slot of CUSTOMIZABLE_THEME_MODULES) {
      fillSelect(
        inPanel<HTMLSelectElement>(`[data-theme-module="${slot}"]`),
        listCanvasStyleModuleIds(slot).map((id) => ({ value: id, label: id })),
      );
    }
    // Labels follow the language; touched values stay.
    if (formTouched) {
      const form = readForm();
      renderAllParamRows(form.modules, form.params);
    }
    refreshAllCustomSelects();
  }
  if (!formTouched && active.id !== filledFromId) applyBaseTheme(active);
  for (const card of gallery.querySelectorAll<HTMLElement>("[data-theme-card]")) {
    card.classList.toggle("active", card.dataset.themeCard === active.id);
  }
}

async function runThemeCommand(
  button: HTMLButtonElement | null,
  command: string,
  payload: Record<string, unknown>,
  successMessage: string,
) {
  setStatus(t("themeCustom.saving"), "info");
  if (button) button.disabled = true;
  try {
    const { error } = await callIpcResult(command, payload);
    if (error) {
      setStatus(tf("themeCustom.failed", { message: error }), "error");
    } else {
      setStatus(successMessage, "ok");
      resetToActiveTheme();
    }
  } catch (err) {
    setStatus(tf("themeCustom.failed", { message: err instanceof Error ? err.message : String(err) }), "error");
  } finally {
    if (button) button.disabled = false;
  }
}

async function saveCustomTheme(button: HTMLButtonElement) {
  const form = readForm();
  const result = buildCanvasThemeDraft(form, getCanvasTheme(form.baseId), listCanvasThemes());
  if (!result.draft) {
    setStatus(tf(result.errorKey, result.errorVars ?? {}), "error");
    return;
  }
  const updated = result.draft.extends === result.draft.id;
  await runThemeCommand(
    button,
    "save_canvas_theme",
    { theme: result.draft },
    tf(updated ? "themeCustom.updated" : "themeCustom.saved", { id: result.draft.id }),
  );
}

function wireManageStrip() {
  const renameRow = byId("theme-custom-rename-row");
  const deleteRow = byId("theme-custom-delete-row");
  const baseTheme = () => getCanvasTheme(byId<HTMLSelectElement>("theme-custom-base")?.value);
  byId("theme-custom-rename-btn")?.addEventListener("click", () => {
    const newId = byId<HTMLInputElement>("theme-custom-new-id");
    if (newId) newId.value = baseTheme().id;
    if (deleteRow) deleteRow.hidden = true;
    if (renameRow) renameRow.hidden = false;
    newId?.focus();
  });
  byId("theme-custom-delete-btn")?.addEventListener("click", () => {
    const warning = byId("theme-custom-delete-warning");
    if (warning) warning.textContent = tf("themeCustom.deleteWarning", { name: getCanvasThemeLabel(baseTheme().id) });
    if (renameRow) renameRow.hidden = true;
    if (deleteRow) deleteRow.hidden = false;
  });
  byId("theme-custom-rename-cancel")?.addEventListener("click", () => {
    if (renameRow) renameRow.hidden = true;
  });
  byId("theme-custom-delete-cancel")?.addEventListener("click", () => {
    if (deleteRow) deleteRow.hidden = true;
  });
  const renameConfirm = byId<HTMLButtonElement>("theme-custom-rename-confirm");
  renameConfirm?.addEventListener("click", () => {
    const newId = byId<HTMLInputElement>("theme-custom-new-id")?.value.trim() ?? "";
    if (!THEME_ID.test(newId)) {
      setStatus(t("themeCustom.errorId"), "error");
      return;
    }
    const base = baseTheme();
    const name = byId<HTMLInputElement>("theme-custom-name")?.value.trim() ?? "";
    // An untouched name keeps the file's own `{ zh, en }`.
    const renamedTo = name && name !== base.name.zh && name !== base.name.en ? draftName(name, base) : null;
    void runThemeCommand(
      renameConfirm,
      "rename_canvas_theme",
      { theme_id: base.id, new_id: newId, name: renamedTo },
      tf("themeCustom.renamed", { id: newId }),
    );
  });
  const deleteConfirm = byId<HTMLButtonElement>("theme-custom-delete-confirm");
  deleteConfirm?.addEventListener("click", () => {
    const id = baseTheme().id;
    void runThemeCommand(deleteConfirm, "delete_canvas_theme", { theme_id: id }, tf("themeCustom.deleted", { id }));
  });
}

export function wireCanvasThemeSettings(): void {
  byId("canvas-theme-gallery")?.addEventListener("click", (ev) => {
    const card = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-theme-card]");
    const themeId = card?.dataset.themeCard;
    if (!themeId) return;
    applyVisualTheme(themeId, true);
    syncCanvasThemeSettings();
  });
  const panel = byId("canvas-theme-customize");
  panel?.addEventListener("input", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (target?.closest("#theme-custom-manage")) return;
    formTouched = true;
    showNumberTokenValues();
    const row = target?.closest<HTMLElement>("[data-theme-param-slot]");
    const valueText = row?.querySelector(".ks-theme-param-value");
    if (row?.dataset.themeParamKind === "number" && valueText && target instanceof HTMLInputElement) {
      valueText.textContent = formatNumber(Number(target.value));
    }
  });
  panel?.addEventListener("change", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (target?.closest("#theme-custom-manage")) return;
    formTouched = true;
    if (target?.id === "theme-custom-base") {
      applyBaseTheme(getCanvasTheme(byId<HTMLSelectElement>("theme-custom-base")?.value));
      return;
    }
    // Another module: its rows start from the base theme's values when the base uses it, else its own.
    const slot = target?.dataset.themeModule as CustomizableThemeModule | undefined;
    if (slot && target instanceof HTMLSelectElement) {
      const base = getCanvasTheme(byId<HTMLSelectElement>("theme-custom-base")?.value);
      renderParamRows(slot, target.value, themeParamValues(base, slot, target.value));
    }
  });
  const save = byId<HTMLButtonElement>("theme-custom-save");
  save?.addEventListener("click", () => {
    void saveCustomTheme(save);
  });
  wireManageStrip();
  syncCanvasThemeSettings();
}
