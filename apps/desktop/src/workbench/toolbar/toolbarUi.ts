// Toolbar dropdown labels.
import { resolveLocalizedText } from "../../pluginSystem.ts";
import {
  DEFAULT_CANVAS_THEME_ID,
  getCanvasTheme,
  listCanvasThemes,
} from "../canvas/theme/themeRegistry.ts";
import type { CanvasThemeManifest } from "../canvas/theme/themeTypes.ts";
import { t } from "../core/i18n.ts";
import { isVolumetric3DSceneActive, wb } from "../core/state.ts";
import {
  isBuiltinLayoutAlgo,
  type LayoutAlgorithmId,
  normalizeSemanticLayoutAlgo,
  resolveCanvasSpaceMode,
  resolveEffectiveLayoutSolverAlgo,
  type ViewPresetId,
} from "../core/types.ts";
import { snapMenuHoverPillToItem } from "./customSelect.ts";

function getLayoutI18nKey(algo: LayoutAlgorithmId, volumetric = isVolumetric3DSceneActive()): string {
  const effective = resolveEffectiveLayoutSolverAlgo(algo, volumetric);
  if (effective === "dag_layered") return "layout.dag";
  if (effective === "chronological") return "layout.chrono";
  if (effective === "radial_hub") return "layout.radial";
  if (effective === "3d_stratified") return "layout.3dStratified";
  if (effective === "3d_force_galaxy") return "layout.3dGalaxy";
  if (effective === "3d_chronos_helix") return "layout.3dHelix";
  if (effective === "3d_lattice") return "layout.3dLattice";
  return "layout.matrix";
}

function getLayoutTagText(algo: LayoutAlgorithmId, volumetric: boolean): string {
  const effective = resolveEffectiveLayoutSolverAlgo(algo, volumetric);
  if (effective === "dag_layered") return "DAG";
  if (effective === "chronological") return "TIME";
  if (effective === "radial_hub") return "HUB";
  if (effective === "compact_matrix") return "GRID";
  if (effective === "3d_stratified") return "TOWER";
  if (effective === "3d_chronos_helix") return "HELIX";
  if (effective === "3d_force_galaxy") return "GALAXY";
  if (effective === "3d_lattice") return "LATTICE";
  return "LAYOUT";
}

export function getLayoutDisplayLabel(algo: LayoutAlgorithmId): string {
  if (isBuiltinLayoutAlgo(algo)) {
    return t(getLayoutI18nKey(algo));
  }
  const pluginExt = wb.pluginHost?.slots.map("canvas.layout").get(algo)?.ext;
  if (pluginExt) {
    return resolveLocalizedText(pluginExt.label, wb.currentLang);
  }
  return algo;
}

/** Display name of a canvas theme: its I18N string for a built-in, its own name for a vault theme. */
export function getCanvasThemeLabel(themeId: string): string {
  return resolveCanvasThemeLabel(getCanvasTheme(themeId));
}

function resolveCanvasThemeLabel(theme: CanvasThemeManifest): string {
  if (theme.i18n_key) return t(theme.i18n_key);
  return wb.currentLang === "en" ? theme.name.en : theme.name.zh;
}

let renderedCustomThemeRowsKey = "";
let renderedPluginViewRowsKey = "";

/**
 * Rows for vault themes in `#theme-droplist-custom`, after the static built-in buttons in
 * `index.html`. Rebuilt only when the theme list or the language changes.
 */
function syncCustomThemeDroplistRows(menuEl: HTMLElement) {
  const container = menuEl.querySelector<HTMLElement>("#theme-droplist-custom");
  if (!container) return;
  const staticIds = new Set(
    Array.from(menuEl.querySelectorAll<HTMLElement>(":scope > [data-theme-opt]")).map(
      (btn) => btn.dataset.themeOpt,
    ),
  );
  const customThemes = listCanvasThemes().filter((theme) => !staticIds.has(theme.id));
  const rowsKey = `${wb.currentLang}|${customThemes.map((theme) => `${theme.id}:${theme.name.zh}:${theme.name.en}`).join(",")}`;
  if (rowsKey === renderedCustomThemeRowsKey) return;
  renderedCustomThemeRowsKey = rowsKey;
  container.replaceChildren();
  if (customThemes.length === 0) return;
  const divider = document.createElement("div");
  divider.className = "ks-droplist-divider";
  container.appendChild(divider);
  for (const theme of customThemes) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "ks-droplist-item";
    row.dataset.themeOpt = theme.id;
    const left = document.createElement("span");
    left.className = "ks-droplist-item-left";
    const dot = document.createElement("i");
    dot.className = "ks-droplist-dot";
    const label = document.createElement("span");
    label.textContent = resolveCanvasThemeLabel(theme);
    left.append(dot, label);
    const tag = document.createElement("span");
    tag.className = "ks-droplist-tag";
    tag.textContent = "VAULT";
    row.append(left, tag);
    container.appendChild(row);
  }
}

/**
 * Rows for registered `canvas.view` plugins inside `#view-mode-droplist-plugins`, after the
 * built-in 2D/2.5D/3D presets.
 */
function syncPluginViewDroplistRows(menuEl: HTMLElement): void {
  const container = menuEl.querySelector<HTMLElement>("#view-mode-droplist-plugins");
  if (!container) return;
  const lang = wb.currentLang === "en" ? "en" : "zh";
  const entries = wb.pluginHost
    ? Array.from(wb.pluginHost.slots.entries("canvas.view")).sort(
        (a, b) => (a.ext.order ?? 100) - (b.ext.order ?? 100) || a.ext.id.localeCompare(b.ext.id),
      )
    : [];
  container.hidden = entries.length === 0;
  const rowsKey = `${lang}|${entries
    .map(
      ({ ext }) =>
        `${ext.id}:${resolveLocalizedText(ext.label, lang)}:${ext.badge ?? ""}:${ext.order ?? 100}`,
    )
    .join(",")}`;
  if (rowsKey === renderedPluginViewRowsKey) return;
  renderedPluginViewRowsKey = rowsKey;
  container.replaceChildren();
  if (entries.length === 0) return;

  const divider = document.createElement("div");
  divider.className = "ks-droplist-divider";
  container.appendChild(divider);

  for (const { ext } of entries) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "ks-droplist-item";
    row.dataset.canvasView = ext.id;
    const left = document.createElement("span");
    left.className = "ks-droplist-item-left";
    const dot = document.createElement("i");
    dot.className = "ks-droplist-dot";
    const label = document.createElement("span");
    label.textContent = resolveLocalizedText(ext.label, lang) || ext.id;
    left.append(dot, label);
    const tag = document.createElement("span");
    tag.className = "ks-droplist-tag";
    tag.textContent = ext.badge ?? "VIEW";
    row.append(left, tag);
    container.appendChild(row);
  }
}

export function syncUnifiedToolbarDropdownUi() {
  if (typeof document === "undefined") return;
  const syncMenuHoverPillIfIdle = (menuEl: HTMLElement | null) => {
    if (!menuEl) return;
    const isHovered = typeof menuEl.matches === "function" && menuEl.matches(":hover");
    if (!isHovered) {
      const activeItem = menuEl.querySelector<HTMLElement>(".ks-droplist-item.active");
      snapMenuHoverPillToItem(menuEl, activeItem);
    }
  };

  // 0. Sync Document Scope Toggle Button & Droplist (`#scope-dropdown-wrap`)
  const scopeToggleBtn = document.getElementById("scope-toggle-btn");
  if (scopeToggleBtn) {
    scopeToggleBtn.classList.toggle("active", wb.canvasScope === "file");
    scopeToggleBtn.setAttribute("data-canvas-scope", wb.canvasScope);
    const labelSpan = document.getElementById("scope-toggle-label");
    if (labelSpan) {
      const i18nKey = wb.canvasScope === "file" ? "canvas.currentDoc" : "canvas.allDocs";
      labelSpan.setAttribute("data-i18n", i18nKey);
      labelSpan.textContent = t(i18nKey);
    }
    const totalDocs = wb.SNAP?.vault_files.length ?? 4;
    const countSpan = scopeToggleBtn.querySelector(".scope-doc-count");
    if (countSpan) {
      countSpan.textContent = wb.canvasScope === "file" ? `1/${totalDocs}` : `${totalDocs}`;
    }
    const projOptTag = document.getElementById("scope-opt-project-tag");
    if (projOptTag) {
      projOptTag.textContent = `${totalDocs} Docs`;
    }
    const fileOptTag = document.getElementById("scope-opt-file-tag");
    if (fileOptTag) {
      fileOptTag.textContent = `1/${totalDocs}`;
    }
  }
  const scopeMenuEl = document.getElementById("scope-droplist-menu");
  if (scopeMenuEl) {
    scopeMenuEl.querySelectorAll<HTMLElement>("[data-scope-opt]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.scopeOpt === wb.canvasScope);
    });
    syncMenuHoverPillIfIdle(scopeMenuEl);
  }

  // 1. Sync Layout Button & Droplist (4 orthogonal semantic layouts; labels/tags adapt automatically in 3D space)
  const volumetricActive = isVolumetric3DSceneActive();
  const activeSemanticAlgo = normalizeSemanticLayoutAlgo(wb.activeLayoutAlgo);
  const layoutBtnEl = document.getElementById("layout-cycle-btn");
  if (layoutBtnEl) {
    layoutBtnEl.style.removeProperty("min-width");
  }
  const layoutLabelEl = document.getElementById("layout-trigger-label");
  if (layoutLabelEl) {
    if (isBuiltinLayoutAlgo(activeSemanticAlgo)) {
      const key = getLayoutI18nKey(activeSemanticAlgo, volumetricActive);
      layoutLabelEl.setAttribute("data-i18n", key);
      layoutLabelEl.textContent = t(key);
    } else {
      layoutLabelEl.removeAttribute("data-i18n");
      layoutLabelEl.textContent = getLayoutDisplayLabel(activeSemanticAlgo);
    }
  }
  const layoutMenuEl = document.getElementById("layout-droplist-menu");
  if (layoutMenuEl) {
    layoutMenuEl.querySelectorAll<HTMLElement>("[data-layout-opt]").forEach((btn) => {
      const optAlgo = (btn.dataset.layoutOpt ?? "") as LayoutAlgorithmId;
      const isActive = optAlgo === activeSemanticAlgo;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("data-reclick-action", isActive ? "reset-positions" : "switch-layout");
      btn.title = isActive ? t("layout.resetCustom") : "";
      if (isBuiltinLayoutAlgo(optAlgo)) {
        const key = getLayoutI18nKey(optAlgo, volumetricActive);
        const labelSpan = btn.querySelector<HTMLElement>(".ks-layout-item-label");
        if (labelSpan) {
          labelSpan.setAttribute("data-i18n", key);
          labelSpan.textContent = t(key);
        }
        const tagSpan = btn.querySelector<HTMLElement>(".ks-droplist-tag");
        if (tagSpan) {
          tagSpan.textContent = getLayoutTagText(optAlgo, volumetricActive);
        }
      }
    });
    layoutMenuEl.querySelectorAll<HTMLElement>("[data-layout-spacing]").forEach((btn) => {
      const isActive = btn.dataset.layoutSpacing === wb.activeTerritoryPadding;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-pressed", isActive ? "true" : "false");
    });
    syncMenuHoverPillIfIdle(layoutMenuEl);
  }

  // 2. Sync External Canvas Theme Button & Droplist (`#theme-dropdown-wrap`)
  const activeThemeId = wb.SNAP?.active_theme_id || DEFAULT_CANVAS_THEME_ID;
  const themeBtnEl = document.getElementById("theme-cycle-btn");
  if (themeBtnEl) {
    themeBtnEl.style.removeProperty("min-width");
  }
  const themeLabelEl = document.getElementById("theme-trigger-label");
  if (themeLabelEl) {
    const activeTheme = getCanvasTheme(activeThemeId);
    if (activeTheme.i18n_key) {
      themeLabelEl.setAttribute("data-i18n", activeTheme.i18n_key);
    } else {
      themeLabelEl.removeAttribute("data-i18n");
    }
    themeLabelEl.textContent = resolveCanvasThemeLabel(activeTheme);
  }
  const themeMenuEl = document.getElementById("theme-droplist-menu");
  if (themeMenuEl) {
    syncCustomThemeDroplistRows(themeMenuEl);
    themeMenuEl.querySelectorAll<HTMLElement>("[data-theme-opt]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.themeOpt === activeThemeId);
    });
    syncMenuHoverPillIfIdle(themeMenuEl);
  }
  // 3. Sync 2D / 2.5D / 3D Space Switcher & Camera Angle Presets
  const viewBtnEl = document.getElementById("view-mode-cycle-btn");
  if (viewBtnEl) {
    viewBtnEl.style.removeProperty("min-width");
  }
  const activePluginViewExt =
    wb.activeCanvasViewId !== "builtin"
      ? wb.pluginHost?.slots.map("canvas.view").get(wb.activeCanvasViewId)?.ext
      : undefined;
  const isBuiltinViewActive = !activePluginViewExt;
  const activeSpace = resolveCanvasSpaceMode(wb.activeViewPreset);
  const viewLabelEl = document.getElementById("view-mode-trigger-label");
  const viewBadgeEl = document.getElementById("view-mode-angle-badge");
  if (viewLabelEl) {
    if (isBuiltinViewActive) {
      const modeKey =
        activeSpace === "2d"
          ? "canvas.mode2d"
          : activeSpace === "3d"
            ? "canvas.mode3d"
            : "canvas.mode25d";
      viewLabelEl.setAttribute("data-i18n", modeKey);
      viewLabelEl.textContent = t(modeKey);
    } else {
      const lang = wb.currentLang === "en" ? "en" : "zh";
      viewLabelEl.removeAttribute("data-i18n");
      viewLabelEl.textContent =
        resolveLocalizedText(activePluginViewExt.shortLabel ?? activePluginViewExt.label, lang) ||
        activePluginViewExt.id;
    }
  }
  if (viewBadgeEl) {
    if (!isBuiltinViewActive) {
      viewBadgeEl.textContent = activePluginViewExt.badge ?? "VIEW";
    } else {
      const badgeMap: Record<ViewPresetId, string> = {
        "2d_workflow": "2D",
        "3d_iso": t("view.angleIso"),
        "3d_low": t("view.angleLow"),
        "3d_west": t("view.angleWest"),
        "3d_top": t("view.angleTop"),
        "3d_space_iso": t("view.angleStar"),
        "3d_space_horizon": t("view.angleHorizon"),
        "3d_space_zenith": t("view.angleZenith"),
      };
      viewBadgeEl.textContent = badgeMap[wb.activeViewPreset] ?? t("view.angleIso");
    }
  }
  const viewMenuEl = document.getElementById("view-mode-droplist-menu");
  if (viewMenuEl) {
    syncPluginViewDroplistRows(viewMenuEl);
    viewMenuEl.querySelectorAll<HTMLElement>("[data-view-space]").forEach((btn) => {
      btn.classList.toggle(
        "active",
        isBuiltinViewActive && btn.dataset.viewSpace === activeSpace,
      );
    });
    viewMenuEl.querySelectorAll<HTMLElement>("[data-view-preset]").forEach((btn) => {
      btn.classList.toggle(
        "active",
        isBuiltinViewActive && btn.dataset.viewPreset === wb.activeViewPreset,
      );
    });
    const angleSection = document.getElementById("view-mode-angle-section");
    const angleGroup25d = document.getElementById("view-mode-angle-group-25d");
    const angleGroup3d = document.getElementById("view-mode-angle-group-3d");
    if (angleSection) {
      angleSection.hidden = !isBuiltinViewActive || activeSpace === "2d";
    }
    if (angleGroup25d) {
      angleGroup25d.hidden = !isBuiltinViewActive || activeSpace !== "2.5d";
    }
    if (angleGroup3d) {
      angleGroup3d.hidden = !isBuiltinViewActive || activeSpace !== "3d";
    }
    viewMenuEl.querySelectorAll<HTMLElement>("[data-canvas-view]").forEach((btn) => {
      btn.classList.toggle(
        "active",
        !isBuiltinViewActive && btn.dataset.canvasView === wb.activeCanvasViewId,
      );
    });
    syncMenuHoverPillIfIdle(viewMenuEl);
  }
}
