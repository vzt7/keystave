// Left sidebar: tab panels, width, pinned/hover state and ribbon interactions.
import { hideSidebarHoverTooltip } from "../core/dom.ts";
import { SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, SIDEBAR_STORAGE_KEY } from "../core/hudModels.ts";
import { wb } from "../core/state.ts";
import type { SidebarTabId } from "../core/types.ts";
import { syncCanvasDrawerWidth } from "../drawer/drawerMetrics.ts";
import { syncStageToggleButtons } from "../drawer/rightDrawer.ts";
import {
  isSidebarFolderFilter,
  isSidebarFolderTier,
  normalizeSourceSubdir,
} from "./fileTreeModel.ts";

let isResizingSidebar = false;

export function saveSidebarStateToStorage() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(
      SIDEBAR_STORAGE_KEY,
      JSON.stringify({
        widthPx: wb.sidebarWidth,
        pinnedOpen: wb.sidebarPinnedOpen,
        activeTab: wb.activeSidebarTab,
        folderFilter: wb.activeSidebarFolderFilter,
        collapsedFolders: Array.from(wb.collapsedSidebarFolders),
        collapsedSourceSubdirs: Array.from(wb.collapsedSourceSubdirs),
      }),
    );
  } catch {
    // Ignore storage write errors
  }
}

export function loadSidebarStateFromStorage() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const raw = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as {
      widthPx?: number;
      pinnedOpen?: boolean;
      activeTab?: SidebarTabId;
      folderFilter?: unknown;
      collapsedFolders?: unknown[];
      collapsedSourceSubdirs?: unknown[];
    };
    if (typeof parsed.widthPx === "number" && Number.isFinite(parsed.widthPx)) {
      setSidebarWidth(parsed.widthPx, false);
    }
    if (parsed.activeTab) {
      setActiveSidebarTab(parsed.activeTab, false);
    }
    if (typeof parsed.pinnedOpen === "boolean") {
      setSidebarPinnedState(parsed.pinnedOpen, false);
    }
    if (isSidebarFolderFilter(parsed.folderFilter)) {
      wb.activeSidebarFolderFilter = parsed.folderFilter;
    }
    if (Array.isArray(parsed.collapsedFolders)) {
      wb.collapsedSidebarFolders = new Set(
        parsed.collapsedFolders.filter(isSidebarFolderTier),
      );
    }
    if (Array.isArray(parsed.collapsedSourceSubdirs)) {
      wb.collapsedSourceSubdirs = new Set(
        parsed.collapsedSourceSubdirs
          .filter((v): v is string => typeof v === "string")
          .map((v) => normalizeSourceSubdir(v))
          .filter(Boolean),
      );
    }
  } catch {
    // Ignore storage read errors
  }
}

export function setActiveSidebarTab(tab: SidebarTabId, persist = true) {
  const prevTab = wb.activeSidebarTab;
  wb.activeSidebarTab = tab;
  const sidebarEl = document.getElementById("ks-sidebar");
  if (sidebarEl) {
    sidebarEl.setAttribute("data-sidebar-tab", tab);
    sidebarEl.querySelectorAll<HTMLElement>(".sidebar-tab-panel[data-tab-panel]").forEach((panel) => {
      const isMatch = panel.dataset.tabPanel === tab;
      panel.hidden = !isMatch;
    });
  }
  if (prevTab !== tab) {
    wb.pluginHost?.notifyTabLifecycle("sidebar.tab", prevTab, "close");
  }
  wb.pluginHost?.notifyTabLifecycle("sidebar.tab", tab, "open");
  wb.pluginHost?.notifyTabLifecycle("sidebar.tab", tab, "activate");
  wb.pluginHost?.refreshActiveDynamicPanels();
  syncStageToggleButtons();
  if (persist) {
    saveSidebarStateToStorage();
  }
}

export function setSidebarWidth(widthPx: number, persist = true) {
  const clamped = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(widthPx)));
  wb.sidebarWidth = clamped;
  const workspaceEl = document.getElementById("ks-workspace");
  if (workspaceEl) {
    workspaceEl.style.setProperty("--sidebar-width", `${clamped}px`);
  }
  // The drawer cap keeps canvas room beside the pinned sidebar, so a wider sidebar can narrow it.
  syncCanvasDrawerWidth();
  if (persist) {
    saveSidebarStateToStorage();
  }
}

export function setSidebarPinnedState(pinned: boolean, persist = true) {
  wb.sidebarPinnedOpen = pinned;
  const workspaceEl = document.getElementById("ks-workspace");
  if (workspaceEl) {
    workspaceEl.setAttribute("data-sidebar-state", pinned ? "pinned" : "collapsed");
    if (pinned) {
      wb.sidebarHoverOpen = false;
      workspaceEl.setAttribute("data-sidebar-hover", "false");
    }
  }
  hideSidebarHoverTooltip();
  syncStageToggleButtons();
  syncCanvasDrawerWidth();
  if (persist) {
    saveSidebarStateToStorage();
  }
  requestAnimationFrame(() => {
    wb.editorView?.requestMeasure();
  });
}

export function setSidebarHoverState(hovered: boolean) {
  if (wb.sidebarPinnedOpen) {
    wb.sidebarHoverOpen = false;
    return;
  }
  wb.sidebarHoverOpen = hovered;
  const workspaceEl = document.getElementById("ks-workspace");
  if (workspaceEl) {
    workspaceEl.setAttribute("data-sidebar-hover", hovered ? "true" : "false");
  }
  if (!hovered) {
    hideSidebarHoverTooltip();
  }
}

// ── Item 2: Left Sidebar Width Drag-Resize + Far-Left Ribbon 3-Tab Switcher, Active Toggle & Out-of-Flow Hover ──
export function initLeftSidebarAndRibbonInteractions() {
  const workspaceEl = document.getElementById("ks-workspace");
  const ribbonEl = document.getElementById("ks-ribbon");
  const sidebarEl = document.getElementById("ks-sidebar");
  const resizeHandleEl = document.getElementById("sidebar-resize-handle");

  let hoverHideTimer: ReturnType<typeof setTimeout> | null = null;
  let suppressHoverUntilLeave = false;

  const clearHoverHideTimer = () => {
    if (hoverHideTimer) {
      clearTimeout(hoverHideTimer);
      hoverHideTimer = null;
    }
  };

  const scheduleHoverHide = () => {
    clearHoverHideTimer();
    hoverHideTimer = setTimeout(() => {
      hoverHideTimer = null;
      if (!wb.sidebarPinnedOpen && !isResizingSidebar) {
        setSidebarHoverState(false);
      }
    }, 110);
  };

  // 1. Dedicated Multi-Tab Sidebar Switcher (`docs` | `entities` | `mutations` | dynamic plugin tabs):
  //    - Uses event delegation on `#ks-ribbon` so dynamically mounted plugin ribbon buttons
  //      automatically inherit repeat-click collapse and collapsed hover-preview (`data-sidebar-hover="true"`).
  if (ribbonEl && ribbonEl.dataset.delegationBound !== "true") {
    ribbonEl.dataset.delegationBound = "true";

    ribbonEl.addEventListener("click", (ev) => {
      const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>(
        ".ribbon-icon[data-sidebar-tab]",
      );
      if (!target) return;
      const tabId = target.dataset.sidebarTab as SidebarTabId | undefined;
      if (!tabId) return;
      ev.stopPropagation();
      if (wb.sidebarPinnedOpen && wb.activeSidebarTab === tabId) {
        setSidebarPinnedState(false);
        suppressHoverUntilLeave = true;
        setSidebarHoverState(false);
      } else {
        setActiveSidebarTab(tabId, true);
        setSidebarPinnedState(true);
      }
    });

    ribbonEl.addEventListener("mouseover", (ev) => {
      const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>(
        ".ribbon-icon[data-sidebar-tab]",
      );
      if (!target) return;
      const related = (ev as MouseEvent).relatedTarget as Node | null;
      if (related && target.contains(related)) return;
      const tabId = target.dataset.sidebarTab as SidebarTabId | undefined;
      if (!tabId) return;
      clearHoverHideTimer();
      if (!wb.sidebarPinnedOpen && !suppressHoverUntilLeave) {
        setActiveSidebarTab(tabId, false);
        setSidebarHoverState(true);
      }
    });

    ribbonEl.addEventListener("mouseout", (ev) => {
      const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>(
        ".ribbon-icon[data-sidebar-tab]",
      );
      if (!target) return;
      const related = (ev as MouseEvent).relatedTarget as Node | null;
      if (related && target.contains(related)) return;
      suppressHoverUntilLeave = false;
      if (!wb.sidebarPinnedOpen) {
        scheduleHoverHide();
      }
    });
  }

  if (sidebarEl) {
    sidebarEl.addEventListener("mouseenter", () => {
      clearHoverHideTimer();
      if (!wb.sidebarPinnedOpen) {
        setSidebarHoverState(true);
      }
    });
    sidebarEl.addEventListener("mouseleave", () => {
      if (!wb.sidebarPinnedOpen && !isResizingSidebar) {
        scheduleHoverHide();
      }
    });
  }

  // 2. Drag-resize left sidebar width within [180px, 420px]
  if (resizeHandleEl && workspaceEl && sidebarEl) {
    let startClientX = 0;
    let startWidth = wb.sidebarWidth;

    resizeHandleEl.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      isResizingSidebar = true;
      startClientX = ev.clientX;
      startWidth = sidebarEl.getBoundingClientRect().width || wb.sidebarWidth;
      workspaceEl.setAttribute("data-sidebar-resizing", "true");
      document.body.classList.add("ks-drawer-resizing");
    });

    resizeHandleEl.addEventListener("dblclick", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      setSidebarWidth(SIDEBAR_DEFAULT_WIDTH, true);
      requestAnimationFrame(() => wb.editorView?.requestMeasure());
    });

    window.addEventListener("mousemove", (ev) => {
      if (!isResizingSidebar) return;
      const deltaX = ev.clientX - startClientX;
      setSidebarWidth(startWidth + deltaX, false);
    });

    window.addEventListener("mouseup", (ev) => {
      if (!isResizingSidebar) return;
      isResizingSidebar = false;
      workspaceEl.removeAttribute("data-sidebar-resizing");
      document.body.classList.remove("ks-drawer-resizing");
      saveSidebarStateToStorage();
      requestAnimationFrame(() => wb.editorView?.requestMeasure());
      if (!wb.sidebarPinnedOpen) {
        const sbRect = sidebarEl.getBoundingClientRect();
        const rbRect = ribbonEl?.getBoundingClientRect();
        const insideSidebar =
          ev.clientX >= sbRect.left &&
          ev.clientX <= sbRect.right &&
          ev.clientY >= sbRect.top &&
          ev.clientY <= sbRect.bottom;
        const insideRibbon =
          rbRect &&
          ev.clientX >= rbRect.left &&
          ev.clientX <= rbRect.right &&
          ev.clientY >= rbRect.top &&
          ev.clientY <= rbRect.bottom;
        if (!insideSidebar && !insideRibbon) {
          scheduleHoverHide();
        }
      }
    });

    window.addEventListener("blur", () => {
      if (!isResizingSidebar) return;
      isResizingSidebar = false;
      workspaceEl.removeAttribute("data-sidebar-resizing");
      document.body.classList.remove("ks-drawer-resizing");
      saveSidebarStateToStorage();
      requestAnimationFrame(() => wb.editorView?.requestMeasure());
    });
  }
}
