// Canvas theme settings: the gallery of every catalog theme and the customize panel that saves a vault
// theme through `save_canvas_theme` (`docs/modules/canvas-themes.md` §6.5). The markup is static in
// `index.html`; vault theme cards and select options are built here with `textContent`.
import { getCanvasStyleRevision, listCanvasStyleModuleIds } from "../canvas/theme/styleRegistry.ts";
import { getCanvasTheme, listCanvasThemes } from "../canvas/theme/themeRegistry.ts";
import type { CanvasThemeManifest } from "../canvas/theme/themeTypes.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { refreshAllCustomSelects } from "../toolbar/customSelect.ts";
import { getCanvasThemeLabel } from "../toolbar/toolbarUi.ts";
import { applyVisualTheme } from "../toolbar/viewControls.ts";
import {
  buildCanvasThemeDraft,
  CUSTOMIZABLE_THEME_MODULES,
  CUSTOMIZABLE_THEME_TOKENS,
  type ThemeDraftForm,
  themeDraftFormFromTheme,
} from "./themeDraftModel.ts";

let renderedKey = "";
/** Set once the user edits the panel; until then it follows the active theme. */
let formTouched = false;
/** The theme the panel's colors and modules were last filled from. */
let filledFromId = "";

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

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

function readForm(): ThemeDraftForm {
  const value = (id: string) => byId<HTMLInputElement | HTMLSelectElement>(id)?.value ?? "";
  const tokens = Object.fromEntries(
    CUSTOMIZABLE_THEME_TOKENS.map((token) => [
      token,
      document.querySelector<HTMLInputElement>(`#canvas-theme-customize [data-theme-token="${token}"]`)?.value ?? "",
    ]),
  ) as unknown as ThemeDraftForm["tokens"];
  const modules = Object.fromEntries(
    CUSTOMIZABLE_THEME_MODULES.map((slot) => [
      slot,
      document.querySelector<HTMLSelectElement>(`#canvas-theme-customize [data-theme-module="${slot}"]`)?.value ?? "",
    ]),
  ) as unknown as ThemeDraftForm["modules"];
  return { baseId: value("theme-custom-base"), name: value("theme-custom-name"), id: value("theme-custom-id"), tokens, modules };
}

/** Fills the colors and modules from `theme`; the typed name and id stay. */
function applyBaseTheme(theme: CanvasThemeManifest) {
  const form = themeDraftFormFromTheme(theme);
  filledFromId = theme.id;
  const base = byId<HTMLSelectElement>("theme-custom-base");
  if (base) base.value = theme.id;
  for (const token of CUSTOMIZABLE_THEME_TOKENS) {
    const input = document.querySelector<HTMLInputElement>(`#canvas-theme-customize [data-theme-token="${token}"]`);
    if (input) input.value = form.tokens[token].toLowerCase();
  }
  for (const slot of CUSTOMIZABLE_THEME_MODULES) {
    const select = document.querySelector<HTMLSelectElement>(`#canvas-theme-customize [data-theme-module="${slot}"]`);
    if (select) select.value = form.modules[slot];
  }
  refreshAllCustomSelects();
}

function setStatus(message: string, tone: "info" | "error" | "ok") {
  const status = byId("theme-custom-status");
  if (!status) return;
  status.textContent = message;
  status.dataset.tone = tone;
}

/**
 * Gallery swatches and active card, vault theme cards, and the panel's select options. The cards and
 * options are rebuilt only when the catalog, the style modules or the language change.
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
        document.querySelector<HTMLSelectElement>(`#canvas-theme-customize [data-theme-module="${slot}"]`),
        listCanvasStyleModuleIds(slot).map((id) => ({ value: id, label: id })),
      );
    }
    refreshAllCustomSelects();
  }
  if (!formTouched && active.id !== filledFromId) applyBaseTheme(active);
  for (const card of gallery.querySelectorAll<HTMLElement>("[data-theme-card]")) {
    card.classList.toggle("active", card.dataset.themeCard === active.id);
  }
}

async function saveCustomTheme(button: HTMLButtonElement) {
  const form = readForm();
  const result = buildCanvasThemeDraft(form, getCanvasTheme(form.baseId), listCanvasThemes());
  if (!result.draft) {
    setStatus(tf(result.errorKey, result.errorVars ?? {}), "error");
    return;
  }
  setStatus(t("themeCustom.saving"), "info");
  button.disabled = true;
  try {
    const { error } = await callIpcResult("save_canvas_theme", { theme: result.draft });
    if (error) {
      setStatus(tf("themeCustom.failed", { message: error }), "error");
    } else {
      setStatus(tf("themeCustom.saved", { id: result.draft.id }), "ok");
      syncCanvasThemeSettings();
    }
  } catch (err) {
    setStatus(tf("themeCustom.failed", { message: err instanceof Error ? err.message : String(err) }), "error");
  } finally {
    button.disabled = false;
  }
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
  panel?.addEventListener("input", () => {
    formTouched = true;
  });
  panel?.addEventListener("change", (ev) => {
    formTouched = true;
    if ((ev.target as HTMLElement | null)?.id === "theme-custom-base") {
      applyBaseTheme(getCanvasTheme(byId<HTMLSelectElement>("theme-custom-base")?.value));
    }
  });
  const save = byId<HTMLButtonElement>("theme-custom-save");
  save?.addEventListener("click", () => {
    void saveCustomTheme(save);
  });
  syncCanvasThemeSettings();
}
