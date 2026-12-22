// Toolbar dropdown labels.
import { resolveLocalizedText } from "../../pluginSystem.ts";
import {
  DEFAULT_CANVAS_THEME_ID,
  getCanvasTheme,
  listCanvasThemes,
} from "../canvas/theme/themeRegistry.ts";
import type { CanvasThemeManifest } from "../canvas/theme/themeTypes.ts";
import { resolveCurrentActiveCanvasDoc } from "../core/canvasScope.ts";
import { buildCanvasDocCounts, filterScopeSwitcherDocs } from "../core/hudModels.ts";
import { t, tf } from "../core/i18n.ts";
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
let scopeDocSearchQuery = "";

export function getScopeDocSearchQuery(): string {
  return scopeDocSearchQuery;
}

export function setScopeDocSearchQuery(nextQuery: string): void {
  const clean = nextQuery ?? "";
  if (scopeDocSearchQuery === clean) return;
  scopeDocSearchQuery = clean;
  syncUnifiedToolbarDropdownUi();
}

export function resetScopeDocSearchQuery(): void {
  if (!scopeDocSearchQuery) return;
  scopeDocSearchQuery = "";
  if (typeof document !== "undefined") {
    const inputEl = document.getElementById("scope-doc-search-input") as HTMLInputElement | null;
    if (inputEl && inputEl.value !== "") {
      inputEl.value = "";
    }
  }
  syncUnifiedToolbarDropdownUi();
}

interface ScopeDocsSectionParts {
  headerTitleEl: HTMLElement;
  headerCountEl: HTMLElement;
  searchWrapEl: HTMLElement;
  searchInputEl: HTMLInputElement;
  searchClearBtn: HTMLButtonElement;
  scrollEl: HTMLElement;
  activeOutsideEl: HTMLElement;
  renderedRowsKey: string;
  renderedContextKey: string;
  renderedOutsideKey: string;
}

const scopeDocsSectionPartsMap = new WeakMap<HTMLElement, ScopeDocsSectionParts>();

function ensureScopeDocsSectionParts(container: HTMLElement): ScopeDocsSectionParts {
  const existing = scopeDocsSectionPartsMap.get(container);
  if (existing) return existing;

  container.replaceChildren();

  const divider = document.createElement("div");
  divider.className = "ks-droplist-divider";

  const headerRow = document.createElement("div");
  headerRow.className = "ks-scope-docs-header";
  const headerTitleEl = document.createElement("span");
  headerTitleEl.className = "ks-scope-docs-header-title";
  const headerCountEl = document.createElement("span");
  headerCountEl.className = "ks-scope-docs-header-count";
  headerRow.append(headerTitleEl, headerCountEl);

  const searchWrapEl = document.createElement("div");
  searchWrapEl.className = "ks-scope-search-wrap";
  searchWrapEl.hidden = true;

  const searchIcon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  searchIcon.setAttribute("class", "ks-svg-icon ks-scope-search-icon");
  searchIcon.setAttribute("width", "11.5");
  searchIcon.setAttribute("height", "11.5");
  searchIcon.setAttribute("viewBox", "0 0 24 24");
  searchIcon.setAttribute("fill", "none");
  searchIcon.setAttribute("stroke", "currentColor");
  searchIcon.setAttribute("stroke-width", "1.8");
  searchIcon.setAttribute("stroke-linecap", "round");
  searchIcon.setAttribute("stroke-linejoin", "round");
  searchIcon.setAttribute("aria-hidden", "true");
  const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  circle.setAttribute("cx", "11");
  circle.setAttribute("cy", "11");
  circle.setAttribute("r", "7");
  const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
  line.setAttribute("d", "m20 20-3.5-3.5");
  searchIcon.append(circle, line);

  const searchInputEl = document.createElement("input");
  searchInputEl.id = "scope-doc-search-input";
  searchInputEl.type = "text";
  searchInputEl.className = "ks-scope-search-input";
  searchInputEl.autocomplete = "off";
  searchInputEl.spellcheck = false;

  const searchClearBtn = document.createElement("button");
  searchClearBtn.type = "button";
  searchClearBtn.id = "scope-doc-search-clear";
  searchClearBtn.className = "ks-scope-search-clear";
  searchClearBtn.hidden = true;
  const closeSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  closeSvg.setAttribute("class", "ks-svg-icon");
  closeSvg.setAttribute("width", "10");
  closeSvg.setAttribute("height", "10");
  closeSvg.setAttribute("viewBox", "0 0 24 24");
  closeSvg.setAttribute("fill", "none");
  closeSvg.setAttribute("stroke", "currentColor");
  closeSvg.setAttribute("stroke-width", "2");
  closeSvg.setAttribute("stroke-linecap", "round");
  const p1 = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p1.setAttribute("d", "M18 6 6 18");
  const p2 = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p2.setAttribute("d", "m6 6 12 12");
  closeSvg.append(p1, p2);
  searchClearBtn.appendChild(closeSvg);

  searchWrapEl.append(searchIcon, searchInputEl, searchClearBtn);

  const scrollEl = document.createElement("div");
  scrollEl.id = "scope-droplist-docs-scroll";
  scrollEl.className = "ks-scope-docs-scroll";

  const activeOutsideEl = document.createElement("div");
  activeOutsideEl.id = "scope-droplist-active-outside";
  activeOutsideEl.className = "ks-scope-doc-outside";
  activeOutsideEl.hidden = true;

  container.append(divider, headerRow, searchWrapEl, scrollEl, activeOutsideEl);
  const parts: ScopeDocsSectionParts = {
    headerTitleEl,
    headerCountEl,
    searchWrapEl,
    searchInputEl,
    searchClearBtn,
    scrollEl,
    activeOutsideEl,
    renderedRowsKey: "",
    renderedContextKey: "",
    renderedOutsideKey: "",
  };
  scopeDocsSectionPartsMap.set(container, parts);
  return parts;
}

function buildScopeDocRowElement(
  doc: ReturnType<typeof resolveCurrentActiveCanvasDoc>["canvasDocs"][number],
  count: number,
  isCurrentDoc: boolean,
  isActiveItem: boolean,
): HTMLButtonElement {
  const isPrinciple = doc.kind === "principle" || doc.rel_path.startsWith("principles/");
  const row = document.createElement("button");
  row.type = "button";
  row.className = `ks-scope-doc-item${isActiveItem ? " active" : ""}`;
  row.dataset.scopeDocPath = doc.rel_path;
  row.dataset.scopeDocId = doc.id;
  row.dataset.docKind = isPrinciple ? "principle" : "case";
  if (isCurrentDoc) {
    row.dataset.currentDoc = "true";
  }
  row.title = `${doc.title || doc.id} (${doc.rel_path})`;

  const left = document.createElement("span");
  left.className = "ks-scope-doc-left";
  const dot = document.createElement("i");
  dot.className = `ks-scope-doc-dot${isPrinciple ? " is-principle" : ""}`;
  const titleSpan = document.createElement("span");
  titleSpan.className = "ks-scope-doc-title";
  titleSpan.textContent = doc.title?.trim() || doc.id;
  left.append(dot, titleSpan);

  const right = document.createElement("span");
  right.className = "ks-scope-doc-right";
  if (isPrinciple) {
    const tierBadge = document.createElement("span");
    tierBadge.className = "ks-scope-doc-tier";
    tierBadge.textContent = t("canvas.scopePrincipleBadge");
    right.appendChild(tierBadge);
  }
  const countTag = document.createElement("span");
  countTag.className = "ks-scope-doc-count";
  countTag.textContent = tf(count === 1 ? "canvas.oneNode" : "canvas.nodeCount", { n: count });
  right.appendChild(countTag);

  row.append(left, right);
  return row;
}

function patchScopeDocRowActiveState(
  container: HTMLElement,
  activeRelPath: string,
): void {
  const rows = container.querySelectorAll<HTMLButtonElement>(".ks-scope-doc-item");
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const isCurrentDoc = row.dataset.scopeDocPath === activeRelPath;
    const isActiveItem = wb.canvasScope === "file" && isCurrentDoc;
    row.classList.toggle("active", isActiveItem);
    if (isCurrentDoc) {
      row.dataset.currentDoc = "true";
    } else {
      delete row.dataset.currentDoc;
    }
  }
}

function syncScopeDocSwitcherRows(
  menuEl: HTMLElement,
  canvasDocs: ReturnType<typeof resolveCurrentActiveCanvasDoc>["canvasDocs"],
  activeRelPath: string,
): void {
  const sectionEl = menuEl.querySelector<HTMLElement>("#scope-droplist-docs-section");
  if (!sectionEl) return;

  if (canvasDocs.length === 0) {
    sectionEl.hidden = true;
    const existing = scopeDocsSectionPartsMap.get(sectionEl);
    if (existing) {
      existing.renderedRowsKey = "";
      existing.renderedContextKey = "";
      existing.renderedOutsideKey = "";
      existing.activeOutsideEl.hidden = true;
      existing.activeOutsideEl.replaceChildren();
    }
    return;
  }
  sectionEl.hidden = false;

  const parts = ensureScopeDocsSectionParts(sectionEl);
  const lang = wb.currentLang === "en" ? "en" : "zh";
  const slice = filterScopeSwitcherDocs(canvasDocs, scopeDocSearchQuery, activeRelPath);

  parts.headerTitleEl.textContent = t("canvas.scopeDocsHeader");
  parts.headerCountEl.textContent =
    slice.matchedCount !== slice.totalDocs
      ? `${slice.matchedCount}/${slice.totalDocs}`
      : tf("canvas.scopeDocCountUnit", { n: slice.totalDocs });

  parts.searchWrapEl.hidden = !slice.showSearch;
  parts.searchInputEl.placeholder = t("canvas.scopeSearchPlaceholder");
  parts.searchInputEl.setAttribute("aria-label", t("canvas.scopeSearchPlaceholder"));
  if (parts.searchInputEl.value !== scopeDocSearchQuery) {
    parts.searchInputEl.value = scopeDocSearchQuery;
  }
  parts.searchClearBtn.hidden = scopeDocSearchQuery.length === 0;

  const projectId = wb.SNAP?.active_project_id ?? "";
  const normalizedQuery = scopeDocSearchQuery.trim().toLowerCase();
  const sceneNodes = wb.SNAP?.scene?.nodes ?? [];
  const sceneRev = wb.SNAP?.revisions?.scene ?? sceneNodes.length;

  // Structural signature deliberately excludes `wb.canvasScope` and `activeRelPath` so clicking
  // any visible doc patches `.active` / `data-current-doc` in place without reordering rows or
  // resetting scroll position.
  const contextSig = `${projectId}||${normalizedQuery}`;
  const rowsSig = [
    projectId,
    lang,
    normalizedQuery,
    String(sceneRev),
    slice.visibleDocs.map((d) => `${d.rel_path}:${d.id}:${d.title}:${d.kind}`).join("|"),
    String(slice.hiddenCount),
  ].join("||");

  const outsideDoc = slice.activeDocOutsideWindow;
  const outsideSig = outsideDoc
    ? [projectId, lang, String(sceneRev), outsideDoc.rel_path, outsideDoc.id, outsideDoc.title, outsideDoc.kind].join("||")
    : "";

  const needListRebuild = rowsSig !== parts.renderedRowsKey;
  const needOutsideRebuild = outsideSig !== parts.renderedOutsideKey;

  let docCounts: ReturnType<typeof buildCanvasDocCounts> | undefined;
  const getDocNodeCount = (
    doc: ReturnType<typeof resolveCurrentActiveCanvasDoc>["canvasDocs"][number],
  ): number => {
    docCounts ??= buildCanvasDocCounts(sceneNodes);
    return docCounts(doc).total;
  };

  if (needListRebuild) {
    const preserveScroll = parts.renderedContextKey === contextSig;
    const prevScrollTop = preserveScroll ? parts.scrollEl.scrollTop : 0;
    parts.renderedRowsKey = rowsSig;
    parts.renderedContextKey = contextSig;

    const frag = document.createDocumentFragment();
    if (slice.visibleDocs.length === 0) {
      const emptyEl = document.createElement("div");
      emptyEl.className = "ks-scope-docs-empty";
      emptyEl.textContent = t("canvas.scopeSearchEmpty");
      frag.appendChild(emptyEl);
    } else {
      for (const doc of slice.visibleDocs) {
        const isCurrentDoc = doc.rel_path === activeRelPath;
        const isActiveItem = wb.canvasScope === "file" && isCurrentDoc;
        frag.appendChild(buildScopeDocRowElement(doc, getDocNodeCount(doc), isCurrentDoc, isActiveItem));
      }

      if (slice.hiddenCount > 0) {
        const moreEl = document.createElement("div");
        moreEl.className = "ks-scope-docs-more";
        moreEl.textContent = tf("canvas.scopeMoreHint", { n: slice.hiddenCount });
        frag.appendChild(moreEl);
      }
    }

    parts.scrollEl.replaceChildren(frag);
    parts.scrollEl.scrollTop = prevScrollTop;
  } else {
    patchScopeDocRowActiveState(parts.scrollEl, activeRelPath);
  }

  if (needOutsideRebuild) {
    parts.renderedOutsideKey = outsideSig;
    if (!outsideDoc) {
      parts.activeOutsideEl.hidden = true;
      parts.activeOutsideEl.replaceChildren();
    } else {
      const isCurrentDoc = outsideDoc.rel_path === activeRelPath;
      const isActiveItem = wb.canvasScope === "file" && isCurrentDoc;
      const row = buildScopeDocRowElement(outsideDoc, getDocNodeCount(outsideDoc), isCurrentDoc, isActiveItem);
      row.dataset.scopeOutsideWindow = "true";
      parts.activeOutsideEl.replaceChildren(row);
      parts.activeOutsideEl.hidden = false;
    }
  } else if (outsideDoc) {
    patchScopeDocRowActiveState(parts.activeOutsideEl, activeRelPath);
  }
}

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

export function syncUnifiedToolbarDropdownUi(scopeOnly = false) {
  if (typeof document === "undefined") return;
  const syncMenuHoverPillIfIdle = (menuEl: HTMLElement | null) => {
    if (!menuEl) return;
    const isHovered = typeof menuEl.matches === "function" && menuEl.matches(":hover");
    if (!isHovered) {
      const activeItem = menuEl.querySelector<HTMLElement>(".ks-droplist-item.active");
      snapMenuHoverPillToItem(menuEl, activeItem);
    }
  };

  // 0. Sync Document Scope Toggle Button & Scalable Document Switcher (`#scope-dropdown-wrap`)
  const resolvedActiveDoc = resolveCurrentActiveCanvasDoc(wb.SNAP);
  const canvasDocCount = resolvedActiveDoc.canvasDocs.length;
  const activeDocTitle =
    resolvedActiveDoc.activeEntry?.title?.trim() ||
    resolvedActiveDoc.activeCaseId ||
    t("canvas.currentDoc");
  const allDocsTagText =
    wb.currentLang === "en" && canvasDocCount === 1
      ? "1 Doc"
      : tf("canvas.scopeAllDocsTag", { n: canvasDocCount });
  const fileScopeCountText = canvasDocCount > 0 ? `1/${canvasDocCount}` : "0";

  const scopeToggleBtn = document.getElementById("scope-toggle-btn");
  if (scopeToggleBtn) {
    scopeToggleBtn.classList.toggle("active", wb.canvasScope === "file");
    scopeToggleBtn.setAttribute("data-canvas-scope", wb.canvasScope);
    const labelSpan = document.getElementById("scope-toggle-label");
    if (labelSpan) {
      if (wb.canvasScope === "file" && canvasDocCount > 0) {
        labelSpan.removeAttribute("data-i18n");
        labelSpan.textContent = activeDocTitle;
      } else {
        const i18nKey = wb.canvasScope === "file" ? "canvas.currentDoc" : "canvas.allDocs";
        labelSpan.setAttribute("data-i18n", i18nKey);
        labelSpan.textContent = t(i18nKey);
      }
    }
    const countSpan = scopeToggleBtn.querySelector(".scope-doc-count");
    if (countSpan) {
      countSpan.textContent = wb.canvasScope === "file" ? fileScopeCountText : `${canvasDocCount}`;
    }
    if (wb.canvasScope === "file" && canvasDocCount > 0) {
      const sep = wb.currentLang === "en" ? ": " : "：";
      scopeToggleBtn.title = `${t("canvas.currentDoc")}${sep}${activeDocTitle} (${resolvedActiveDoc.activeRelPath}) · ${t("canvas.scopeToggleTip")}`;
    } else {
      scopeToggleBtn.title = t("canvas.scopeToggleTip");
    }
    const projOptTag = document.getElementById("scope-opt-project-tag");
    if (projOptTag) {
      projOptTag.textContent = allDocsTagText;
    }
    const fileOptTag = document.getElementById("scope-opt-file-tag");
    if (fileOptTag) {
      fileOptTag.textContent = fileScopeCountText;
    }
  }
  const scopeMenuEl = document.getElementById("scope-droplist-menu");
  if (scopeMenuEl) {
    // In project scope a file delta moves only the current-document marker.
    // Measuring the unchanged hidden pill here forces a layout of the workbench.
    const keepAnchor = scopeOnly && wb.canvasScope === "project" &&
      scopeMenuEl.querySelector('[data-scope-opt="project"].active') &&
      !scopeMenuEl.parentElement?.matches(":hover, .open, .search-focused");
    scopeMenuEl.querySelectorAll<HTMLElement>("[data-scope-opt]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.scopeOpt === wb.canvasScope);
    });
    syncScopeDocSwitcherRows(
      scopeMenuEl,
      resolvedActiveDoc.canvasDocs,
      resolvedActiveDoc.activeRelPath,
    );
    if (!keepAnchor) syncMenuHoverPillIfIdle(scopeMenuEl);
  }
  if (scopeOnly) return;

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
