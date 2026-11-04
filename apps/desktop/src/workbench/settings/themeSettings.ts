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
  resolveThemeCustomizeMode,
  suggestCustomThemeId,
  THEME_ID,
  type ThemeDraftForm,
  type ThemeFormParams,
  themeDraftFormFromTheme,
  themeParamValues,
} from "./themeDraftModel.ts";

let renderedKey = "";
/** Set once the user edits the panel; until then it follows the active theme. */
let formTouched = false;
/** True once the user manually edits the file ID input in create mode. */
let idTouched = false;
/** True when the user explicitly clicked "New Theme" while a vault theme is selected as base. */
let forceCreateMode = false;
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
  tag.textContent = t("themeCustom.cardTag");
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

/** Syncs the customize panel's title, mode badge, description, field labels, action button and manage strip. */
function syncCustomizeModeUi(base = getCanvasTheme(byId<HTMLSelectElement>("theme-custom-base")?.value)) {
  const idInput = byId<HTMLInputElement>("theme-custom-id");
  const currentId = idInput?.value ?? "";
  const mode = forceCreateMode ? "create" : resolveThemeCustomizeMode({ id: currentId }, base);
  const baseLabel = getCanvasThemeLabel(base.id);

  const title = byId("theme-custom-title");
  if (title) {
    title.textContent =
      mode === "update"
        ? t("themeCustom.titleEdit")
        : mode === "fork"
          ? t("themeCustom.titleFork")
          : t("themeCustom.title");
  }
  const badge = byId("theme-custom-mode-badge");
  if (badge) {
    badge.dataset.mode = mode;
    badge.textContent =
      mode === "update"
        ? t("themeCustom.modeEdit")
        : mode === "fork"
          ? t("themeCustom.modeFork")
          : t("themeCustom.modeNew");
  }
  const desc = byId("theme-custom-desc");
  if (desc) {
    desc.textContent =
      mode === "update"
        ? tf("themeCustom.descEdit", { name: baseLabel, id: base.id })
        : mode === "fork"
          ? tf("themeCustom.descFork", { name: baseLabel, id: currentId.trim() || "new-theme" })
          : t("themeCustom.desc");
  }
  const nameLabel = byId("theme-custom-name-label");
  if (nameLabel) {
    nameLabel.textContent = mode === "update" ? t("themeCustom.nameEdit") : t("themeCustom.name");
  }
  const saveLabel = byId("theme-custom-save-label");
  if (saveLabel) {
    saveLabel.textContent =
      mode === "update"
        ? t("themeCustom.saveUpdate")
        : mode === "fork"
          ? t("themeCustom.saveFork")
          : t("themeCustom.save");
  }
  const newBtn = byId("theme-custom-new-btn");
  if (newBtn) newBtn.hidden = base.source !== "vault" || forceCreateMode;

  const manage = byId("theme-custom-manage");
  if (manage) manage.hidden = mode !== "update";
  if (mode !== "update") {
    for (const rowId of ["theme-custom-rename-row", "theme-custom-delete-row"]) {
      const row = byId(rowId);
      if (row) row.hidden = true;
    }
  }
}

/** Shows the manage strip for a vault base theme, with both confirmations closed. */
function syncManageStrip(base: CanvasThemeManifest) {
  for (const id of ["theme-custom-rename-row", "theme-custom-delete-row"]) {
    const row = byId(id);
    if (row) row.hidden = true;
  }
  syncCustomizeModeUi(base);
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
  if (theme.source === "vault" && !forceCreateMode) {
    if (name) name.value = form.name;
    if (id) id.value = form.id;
    prefilledId = form.id;
    idTouched = false;
  } else if (id && prefilledId && id.value === prefilledId) {
    id.value = "";
    if (name) name.value = "";
    prefilledId = "";
    idTouched = false;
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

/** Switches the panel into explicit "New Custom Theme" mode and focuses the name input. */
function startNewCustomTheme() {
  forceCreateMode = true;
  formTouched = true;
  idTouched = false;
  prefilledId = "";
  const nameInput = byId<HTMLInputElement>("theme-custom-name");
  const idInput = byId<HTMLInputElement>("theme-custom-id");
  if (nameInput) nameInput.value = "";
  if (idInput) idInput.value = "";
  setStatus("", "info");
  syncCustomizeModeUi();
  byId("canvas-theme-customize")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  nameInput?.focus();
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
  idTouched = false;
  forceCreateMode = false;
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
  syncCustomizeModeUi();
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
    const target = ev.target as HTMLElement | null;
    if (target?.closest("#theme-gallery-new-btn")) {
      startNewCustomTheme();
      return;
    }
    const card = target?.closest<HTMLElement>("[data-theme-card]");
    const themeId = card?.dataset.themeCard;
    if (!themeId) return;
    forceCreateMode = false;
    formTouched = false;
    idTouched = false;
    applyVisualTheme(themeId, true);
    syncCanvasThemeSettings();
  });
  byId("theme-custom-new-btn")?.addEventListener("click", () => {
    startNewCustomTheme();
  });
  const panel = byId("canvas-theme-customize");
  panel?.addEventListener("input", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (target?.closest("#theme-custom-manage")) return;
    formTouched = true;
    const base = getCanvasTheme(byId<HTMLSelectElement>("theme-custom-base")?.value);
    if (target?.id === "theme-custom-name" && target instanceof HTMLInputElement) {
      if ((base.source !== "vault" || forceCreateMode) && !idTouched) {
        const idInput = byId<HTMLInputElement>("theme-custom-id");
        if (idInput) {
          const existingIds = listCanvasThemes().flatMap((th) => [th.id, ...th.aliases]);
          idInput.value = suggestCustomThemeId(target.value, base.id, existingIds);
        }
      }
      syncCustomizeModeUi(base);
    } else if (target?.id === "theme-custom-id" && target instanceof HTMLInputElement) {
      idTouched = target.value.trim().length > 0;
      if (forceCreateMode && target.value.trim() === base.id && base.source === "vault") {
        forceCreateMode = false;
      }
      syncCustomizeModeUi(base);
    }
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
      const nextBase = getCanvasTheme(byId<HTMLSelectElement>("theme-custom-base")?.value);
      if (nextBase.source === "vault") forceCreateMode = false;
      applyBaseTheme(nextBase);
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
