// Toolbar dropdown labels, settings summary pill and legend hint.
import { resolveLocalizedText } from "../../pluginSystem.ts";
import { statusAccentColor } from "../canvas/drawPrimitives.ts";
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import type { LayoutAlgorithmId, ViewPresetId } from "../core/types.ts";
import { snapMenuHoverPillToItem } from "./customSelect.ts";

export function syncSettingsSummaryPill() {
  if (typeof document === "undefined") return;
  const pill = document.getElementById("sidebar-settings-summary-pill");
  if (!pill) return;
  const langLabel = wb.currentLang === "zh" ? "中文" : "EN";
  const algoLabel = isBuiltinLayoutAlgo(wb.activeLayoutAlgo)
    ? t(`layout.short.${wb.activeLayoutAlgo}`)
    : getLayoutDisplayLabel(wb.activeLayoutAlgo);
  pill.textContent = `${langLabel} · ${algoLabel}`;
}

export function updateLegendHintText() {
  if (typeof document === "undefined") return;
  const hintEl = document.querySelector<HTMLElement>('[data-i18n^="legend.hint"]');
  if (hintEl) {
    const key = wb.activeViewMode === "3d" ? "legend.hint3d" : "legend.hint2d";
    hintEl.setAttribute("data-i18n", key);
    hintEl.textContent = t(key);
  }
}

export function updateFloatingNodeInspector() {
  // Bottom-left card preview removed per user optimization #2 (redundant with right-side Document Drawer)
}

export function isBuiltinLayoutAlgo(algo: string): boolean {
  return (
    algo === "dag_layered" ||
    algo === "chronological" ||
    algo === "radial_hub" ||
    algo === "compact_matrix"
  );
}

function getLayoutI18nKey(algo: LayoutAlgorithmId): string {
  if (algo === "dag_layered") return "layout.dag";
  if (algo === "chronological") return "layout.chrono";
  if (algo === "radial_hub") return "layout.radial";
  return "layout.matrix";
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

export function getLayoutShortBadge(algo: LayoutAlgorithmId): string {
  if (isBuiltinLayoutAlgo(algo)) {
    return t(`layout.short.${algo}`).toUpperCase();
  }
  const pluginExt = wb.pluginHost?.slots.map("canvas.layout").get(algo)?.ext;
  if (pluginExt) {
    return resolveLocalizedText(pluginExt.label, wb.currentLang).toUpperCase();
  }
  return algo.toUpperCase();
}

export function getThemeI18nKey(themeId: string): string {
  if (themeId === "glass") return "theme.glass";
  if (themeId === "tabletop") return "theme.tabletop";
  if (themeId === "terrain") return "theme.terrain";
  return "theme.maquette";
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

  // 1. Sync Layout Button & Droplist (clicking an already-active layout resets custom positions)
  const layoutBtnEl = document.getElementById("layout-cycle-btn");
  if (layoutBtnEl) {
    layoutBtnEl.style.removeProperty("min-width");
  }
  const layoutLabelEl = document.getElementById("layout-trigger-label");
  if (layoutLabelEl) {
    if (isBuiltinLayoutAlgo(wb.activeLayoutAlgo)) {
      const key = getLayoutI18nKey(wb.activeLayoutAlgo);
      layoutLabelEl.setAttribute("data-i18n", key);
      layoutLabelEl.textContent = t(key);
    } else {
      layoutLabelEl.removeAttribute("data-i18n");
      layoutLabelEl.textContent = getLayoutDisplayLabel(wb.activeLayoutAlgo);
    }
  }
  const layoutMenuEl = document.getElementById("layout-droplist-menu");
  if (layoutMenuEl) {
    layoutMenuEl.querySelectorAll<HTMLElement>("[data-layout-opt]").forEach((btn) => {
      const isActive = btn.dataset.layoutOpt === wb.activeLayoutAlgo;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("data-reclick-action", isActive ? "reset-positions" : "switch-layout");
      btn.title = isActive ? t("layout.resetCustom") : "";
    });
    syncMenuHoverPillIfIdle(layoutMenuEl);
  }

  // 2. Sync External Canvas Theme Button & Droplist (`#theme-dropdown-wrap`)
  const activeThemeId = wb.SNAP?.active_theme_id || "maquette";
  const themeBtnEl = document.getElementById("theme-cycle-btn");
  if (themeBtnEl) {
    themeBtnEl.style.removeProperty("min-width");
  }
  const themeLabelEl = document.getElementById("theme-trigger-label");
  if (themeLabelEl) {
    const themeKey = getThemeI18nKey(activeThemeId);
    themeLabelEl.setAttribute("data-i18n", themeKey);
    themeLabelEl.textContent = t(themeKey);
  }
  const themeMenuEl = document.getElementById("theme-droplist-menu");
  if (themeMenuEl) {
    themeMenuEl.querySelectorAll<HTMLElement>("[data-theme-opt]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.themeOpt === activeThemeId);
    });
    syncMenuHoverPillIfIdle(themeMenuEl);
  }
  if (typeof document !== "undefined") {
    const activeThemeHex = statusAccentColor("active", "main", activeThemeId);
    document
      .querySelectorAll<HTMLElement>("#graph-legend-bar .dot.emerald, #canvas-help-popover .dot.emerald")
      .forEach((dotEl) => {
        dotEl.style.backgroundColor = activeThemeHex;
      });
  }

  // 3. Sync 2D/3D/View Button & Droplist
  const viewBtnEl = document.getElementById("view-mode-cycle-btn");
  if (viewBtnEl) {
    viewBtnEl.style.removeProperty("min-width");
  }
  const viewLabelEl = document.getElementById("view-mode-trigger-label");
  const viewBadgeEl = document.getElementById("view-mode-angle-badge");
  if (viewLabelEl) {
    const modeKey = wb.activeViewMode === "2d" ? "canvas.mode2d" : "canvas.mode3d";
    viewLabelEl.setAttribute("data-i18n", modeKey);
    viewLabelEl.textContent = t(modeKey);
  }
  if (viewBadgeEl) {
    const badgeMap: Record<ViewPresetId, string> = {
      "2d_workflow": "2D Flow",
      "3d_iso": "2.5D Iso",
      "3d_low": "Low 33°",
      "3d_west": "West -18°",
      "3d_top": "Top 50°",
    };
    viewBadgeEl.textContent = badgeMap[wb.activeViewPreset] ?? "2.5D Iso";
  }
  const viewMenuEl = document.getElementById("view-mode-droplist-menu");
  if (viewMenuEl) {
    viewMenuEl.querySelectorAll<HTMLElement>("[data-view-preset]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.viewPreset === wb.activeViewPreset);
    });
    syncMenuHoverPillIfIdle(viewMenuEl);
  }
}
