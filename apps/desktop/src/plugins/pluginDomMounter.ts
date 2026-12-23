import { Icons } from "../icons.ts";
import type { WorkbenchSnapshot } from "../types.ts";
import {
  CORE_STATIC_TABS,
  type BottomDockSummaryData,
  type PluginHostEnvironment,
  type SidebarListGroupSpec,
  type SidebarTabExtension,
  computeSnapshotCacheSignature,
  escapePluginHtml,
  resolveLocalizedText,
  resolvePluginIconSvg,
  sanitizePluginHtmlFragment,
} from "./pluginContracts.ts";
import type { PluginSlotRegistry } from "./pluginSlotRegistry.ts";

// ============================================================================
// Dedicated DOM Slot Mounter, Lazy Panel Reconciler & Custom Modal Manager
// ============================================================================

export class PluginDomMounter {
  private env: PluginHostEnvironment;
  private slots: PluginSlotRegistry;
  private getRegistryVersion: () => number;
  private onPluginError?: (pluginId: string, slotName: string, err: unknown) => void;

  private sidebarFilterQueries = new Map<string, string>();
  private panelTeardowns = new Map<string, () => void>();
  private lastRenderedPanelSignatures = new Map<string, string>();
  private activeModalClosers = new Map<string, Set<() => void>>();

  constructor(
    env: PluginHostEnvironment,
    slots: PluginSlotRegistry,
    getRegistryVersion: () => number,
    onPluginError?: (pluginId: string, slotName: string, err: unknown) => void,
  ) {
    this.env = env;
    this.slots = slots;
    this.getRegistryVersion = getRegistryVersion;
    this.onPluginError = onPluginError;
  }

  private getActiveFileLiveContent(snap: WorkbenchSnapshot): string {
    if (this.env.getLiveActiveFileContent) {
      return this.env.getLiveActiveFileContent();
    }
    return snap.active_file_content ?? "";
  }

  private computeDynamicPanelRenderSignature(snap: WorkbenchSnapshot, lang: "zh" | "en"): string {
    const selectedSig = this.env.getSelectedNodeIds().join(",");
    return `${this.getRegistryVersion()}|${computeSnapshotCacheSignature(snap, lang)}|sel:${selectedSig}`;
  }

  runAndClearPanelTeardown(panelKey: string): void {
    const teardown = this.panelTeardowns.get(panelKey);
    if (teardown) {
      this.panelTeardowns.delete(panelKey);
      try {
        teardown();
      } catch (err) {
        console.warn(`[KeystavePluginHost] Panel teardown error for '${panelKey}':`, err);
      }
    }
    this.lastRenderedPanelSignatures.delete(panelKey);
  }

  private invokeSafeCallback(
    pluginId: string | undefined,
    slotName: string,
    fn: () => unknown,
  ): void {
    try {
      const res = fn();
      if (res && typeof (res as Promise<unknown>).catch === "function") {
        (res as Promise<unknown>).catch((err) => {
          if (pluginId) this.onPluginError?.(pluginId, slotName, err);
          console.warn(`[KeystavePluginHost] Async error in ${slotName} (${pluginId}):`, err);
        });
      }
    } catch (err) {
      if (pluginId) this.onPluginError?.(pluginId, slotName, err);
      console.warn(`[KeystavePluginHost] Error in ${slotName} (${pluginId}):`, err);
    }
  }

  private invokePanelRenderWithTeardown(
    panelKey: string,
    signature: string,
    renderFn: () => void | (() => void),
  ): void {
    this.runAndClearPanelTeardown(panelKey);
    const cleanup = renderFn();
    if (typeof cleanup === "function") {
      this.panelTeardowns.set(panelKey, cleanup);
    }
    this.lastRenderedPanelSignatures.set(panelKey, signature);
  }

  syncDynamicDomSlots(): void {
    if (typeof document === "undefined") return;
    const lang = this.env.getLang();
    const snap = this.env.getSnapshot();

    this.syncSidebarDomSlots(lang, snap);
    this.syncSidebarHeaderActionsDomSlots(lang);
    this.syncBottomDockDomSlots(lang, snap);
    this.syncRightDrawerDomSlots(lang, snap);
    this.syncDocHeaderActionsDomSlots(lang);
    this.syncCanvasToolbarDomSlots(lang);
    this.syncCanvasLayoutDomSlots(lang);
  }

  refreshActiveDynamicPanels(force = false): void {
    if (typeof document === "undefined") return;
    const lang = this.env.getLang();
    const snap = this.env.getSnapshot();
    const baseSig = this.computeDynamicPanelRenderSignature(snap, lang);

    const activeSidebarAttr =
      document.getElementById("ks-sidebar")?.getAttribute("data-sidebar-tab") ?? "docs";
    const activeDockAttr =
      document.getElementById("aeon-scrubber-dock")?.getAttribute("data-active-dock-tab") ??
      document.getElementById("aeon-scrubber-dock")?.getAttribute("data-active-bottom-tab") ??
      "timeline";
    const drawer = document.getElementById("ks-editor-pane");
    const drawerVisible = drawer?.getAttribute("data-drawer-state") !== "closed" ||
      document.getElementById("unified-main-stage")?.getAttribute("data-stage-mode") === "preview";
    const activeDrawerAttr = drawerVisible ? drawer?.getAttribute("data-right-view") : null;

    // 1. Refresh dynamic sidebar panels (lazy render: only when visible or never rendered yet)
    for (const { pluginId, ext } of this.slots.map("sidebar.tab").values()) {
      const actionsWrap = document.getElementById(`sidebar-plugin-actions-${ext.id}`);
      if (actionsWrap) {
        for (const act of ext.headerActions ?? []) {
          const actBtn = actionsWrap.querySelector<HTMLButtonElement>(
            `button[data-plugin-action-id="${act.id}"]`,
          );
          if (actBtn) {
            const isActActive = Boolean(act.active?.());
            actBtn.classList.toggle("active", isActActive);
            actBtn.dataset.active = isActActive ? "true" : "false";
          }
        }
      }
      const bodyEl = document.getElementById(`sidebar-plugin-body-${ext.id}`);
      if (bodyEl && ext.render) {
        const panelKey = `sidebar:${ext.id}`;
        const filterQ = this.sidebarFilterQueries.get(ext.id) ?? "";
        const sig = `${baseSig}|q:${filterQ}`;
        const isVisible = activeSidebarAttr === ext.id || !bodyEl.closest?.("[hidden]");
        const neverRendered = !this.lastRenderedPanelSignatures.has(panelKey);
        if (
          (force || this.lastRenderedPanelSignatures.get(panelKey) !== sig) &&
          (isVisible || neverRendered)
        ) {
          this.renderDynamicSidebarPanelBody(ext, bodyEl, snap, lang, sig, pluginId);
        }
      }
    }

    // 2. Refresh dynamic bottom dock summaries & panels
    for (const { pluginId, ext } of this.slots.map("bottomDock.tab").values()) {
      const badgeEl = document.getElementById(`bottom-dock-badge-${ext.id}`);
      if (badgeEl && ext.badgeCount) {
        try {
          const count = ext.badgeCount(snap);
          const nextText = count !== null && count !== undefined ? String(count) : "";
          if (badgeEl.textContent !== nextText) badgeEl.textContent = nextText;
          badgeEl.hidden = count === null || count === undefined || count === 0 || count === "0";
        } catch (err) {
          this.onPluginError?.(pluginId, "bottomDock.tab", err);
        }
      }

      const panelKey = `dock:${ext.id}`;
      const isVisible = activeDockAttr === ext.id;
      const neverRendered = !this.lastRenderedPanelSignatures.has(panelKey);
      if (
        (force || this.lastRenderedPanelSignatures.get(panelKey) !== baseSig) &&
        (isVisible || neverRendered)
      ) {
        try {
          const summaryEl = document.querySelector<HTMLElement>(
            `[data-bottom-dock-summary-for="${ext.id}"]`,
          );
          if (summaryEl && ext.resolveSummary) {
            const sumData = ext.resolveSummary(snap, lang);
            this.populateBottomDockSummaryEl(summaryEl, ext.id, sumData);
            if (isVisible) {
              const summaryWrapEl = document.getElementById("bottom-dock-summary");
              if (summaryWrapEl) {
                const hasSummaryContent = Boolean(
                  sumData &&
                    ((sumData.pillText ?? "").trim().length > 0 ||
                      (sumData.summaryText ?? "").trim().length > 0 ||
                      (sumData.metrics ?? []).some((m) => String(m ?? "").trim().length > 0)),
                );
                summaryWrapEl.setAttribute(
                  "data-has-summary",
                  hasSummaryContent ? "true" : "false",
                );
              }
            }
          }
          const panelEl = document.querySelector<HTMLElement>(
            `[data-bottom-dock-panel="${ext.id}"]`,
          );
          if (panelEl && ext.renderPanel) {
            this.invokePanelRenderWithTeardown(panelKey, baseSig, () =>
              ext.renderPanel!(panelEl, snap, lang),
            );
          } else {
            this.lastRenderedPanelSignatures.set(panelKey, baseSig);
          }
        } catch (err) {
          this.onPluginError?.(pluginId, "bottomDock.tab", err);
        }
      }
    }

    // 3. Refresh dynamic right drawer views & headers
    for (const { pluginId, ext } of this.slots.map("rightDrawer.tab").values()) {
      const panelKey = `drawer:${ext.id}`;
      // Drawer panes only fade out. Hidden audit rows would still participate in layout.
      if (activeDrawerAttr !== ext.id) {
        if (this.lastRenderedPanelSignatures.has(panelKey)) {
          this.runAndClearPanelTeardown(panelKey);
          document.getElementById(`drawer-view-${ext.id}`)?.replaceChildren();
        }
        continue;
      }
      if (force || this.lastRenderedPanelSignatures.get(panelKey) !== baseSig) {
        try {
          const headEl = document.querySelector<HTMLElement>(
            `.drawer-head-actions[data-for="${ext.id}"]`,
          );
          if (headEl && ext.renderHeaderActions) {
            ext.renderHeaderActions(headEl, snap, lang);
          }
          const viewEl = document.querySelector<HTMLElement>(
            `.drawer-view[data-drawer-view="${ext.id}"]`,
          );
          if (viewEl && ext.renderView) {
            this.invokePanelRenderWithTeardown(panelKey, baseSig, () =>
              ext.renderView!(viewEl, snap, lang),
            );
          } else {
            this.lastRenderedPanelSignatures.set(panelKey, baseSig);
          }
        } catch (err) {
          this.onPluginError?.(pluginId, "rightDrawer.tab", err);
        }
      }
    }

    // 4. Refresh canvas toolbar button active states
    this.syncCanvasToolbarDomSlots(lang);
  }

  private insertTabButtonByOrder(
    containerEl: HTMLElement,
    btn: HTMLElement,
    order: number,
    fallbackAnchorEl?: HTMLElement | null,
  ): void {
    btn.dataset.tabOrder = String(order);
    const children = Array.from(containerEl.children) as HTMLElement[];
    for (const child of children) {
      if (child === btn) continue;
      if (fallbackAnchorEl && child === fallbackAnchorEl) {
        containerEl.insertBefore(btn, fallbackAnchorEl);
        return;
      }
      const childOrderStr = child.dataset.tabOrder;
      if (childOrderStr !== undefined) {
        const childOrder = Number(childOrderStr);
        if (Number.isFinite(childOrder) && childOrder > order) {
          containerEl.insertBefore(btn, child);
          return;
        }
      }
    }
    if (fallbackAnchorEl && fallbackAnchorEl.parentElement === containerEl) {
      containerEl.insertBefore(btn, fallbackAnchorEl);
    } else {
      containerEl.appendChild(btn);
    }
  }

  private syncSidebarDomSlots(lang: "zh" | "en", snap: WorkbenchSnapshot): void {
    const ribbonEl = document.getElementById("ks-ribbon");
    const sidebarEl = document.getElementById("ks-sidebar");
    if (!ribbonEl || !sidebarEl) return;

    const spacerEl = ribbonEl.querySelector<HTMLElement>('div[style*="margin-top:auto"]');
    const sortedTabs = Array.from(this.slots.map("sidebar.tab").values()).sort(
      (a, b) => (a.ext.order ?? 50) - (b.ext.order ?? 50),
    );

    for (const core of CORE_STATIC_TABS["sidebar.tab"]) {
      const staticBtn = ribbonEl.querySelector<HTMLElement>(
        `[data-ribbon-tab="${core.id}"], [data-sidebar-tab="${core.id}"]`,
      );
      if (staticBtn) staticBtn.dataset.tabOrder = String(core.order);
    }
    for (const { pluginId, ext } of sortedTabs) {
      const orderVal = ext.order ?? 50;
      const titleText = resolveLocalizedText(ext.title, lang);

      let btn = ribbonEl.querySelector<HTMLElement>(
        `[data-ribbon-tab="${ext.id}"], [data-sidebar-tab="${ext.id}"]`,
      );
      if (!btn) {
        btn = document.createElement("div");
        btn.className = "ribbon-icon ks-plugin-ribbon-btn";
        btn.id = `ribbon-${ext.id}-btn`;
        btn.setAttribute("role", "button");
        btn.setAttribute("tabindex", "0");
        btn.dataset.ribbonTab = ext.id;
        btn.dataset.sidebarTab = ext.id;
        btn.dataset.pluginId = pluginId;
        btn.addEventListener("click", (e) => {
          if (ribbonEl.dataset.delegationBound === "true") return;
          e.stopPropagation();
          this.env.activateSidebarTab(ext.id);
        });
      }
      btn.classList.toggle("active", sidebarEl.getAttribute("data-sidebar-tab") === ext.id);
      this.insertTabButtonByOrder(ribbonEl, btn, orderVal, spacerEl);
      if (btn.title !== titleText) btn.title = titleText;
      const iconHtml = resolvePluginIconSvg(ext.icon);
      if (btn.innerHTML !== iconHtml) btn.innerHTML = iconHtml;

      let panel = sidebarEl.querySelector<HTMLElement>(
        `.sidebar-tab-panel[data-tab-panel="${ext.id}"]`,
      );
      let isNewPanel = false;
      const resolvedPlaceholder =
        resolveLocalizedText(ext.searchPlaceholder, lang) ||
        (lang === "zh" ? "筛选列表项..." : "Filter items...");
      if (!panel) {
        isNewPanel = true;
        panel = document.createElement("section");
        panel.className = "sidebar-tab-panel ks-plugin-sidebar-panel";
        panel.id = `sidebar-panel-${ext.id}`;
        panel.dataset.tabPanel = ext.id;
        panel.dataset.pluginId = pluginId;
        panel.hidden = sidebarEl.getAttribute("data-sidebar-tab") !== ext.id;

        const searchHtml = ext.searchable
          ? `<div class="ks-plugin-sidebar-search-wrap">
              <input type="text" class="ks-input ks-plugin-sidebar-search" id="sidebar-plugin-search-${ext.id}" placeholder="${escapePluginHtml(resolvedPlaceholder)}" />
            </div>`
          : "";

        panel.innerHTML = `
          <div class="sidebar-head sidebar-section-header">
            <span class="sidebar-header-label">
              <span class="ks-icon sidebar-header-icon" id="sidebar-plugin-icon-${ext.id}">${iconHtml}</span>
              <span id="sidebar-plugin-title-${ext.id}">${escapePluginHtml(titleText)}</span>
              <span class="sidebar-count-pill" id="sidebar-plugin-count-${ext.id}">0</span>
            </span>
            <div class="sidebar-head-actions ks-sidebar-action-group" id="sidebar-plugin-actions-${ext.id}"></div>
          </div>
          ${searchHtml}
          <div class="sidebar-tree entity-chips-wrap ks-plugin-sidebar-body" id="sidebar-plugin-body-${ext.id}"></div>
        `;
        sidebarEl.appendChild(panel);

        const searchInput = panel.querySelector<HTMLInputElement>(
          `#sidebar-plugin-search-${ext.id}`,
        );
        if (searchInput) {
          searchInput.addEventListener("input", () => {
            this.sidebarFilterQueries.set(ext.id, searchInput.value.trim());
            const bodyEl = document.getElementById(`sidebar-plugin-body-${ext.id}`);
            if (bodyEl) {
              this.renderDynamicSidebarPanelBody(
                ext,
                bodyEl,
                this.env.getSnapshot(),
                this.env.getLang(),
              );
            }
          });
        }
      } else {
        const iconSpan = panel.querySelector<HTMLElement>(`#sidebar-plugin-icon-${ext.id}`);
        if (iconSpan && iconSpan.innerHTML !== iconHtml) iconSpan.innerHTML = iconHtml;
        const titleSpan = panel.querySelector<HTMLElement>(`#sidebar-plugin-title-${ext.id}`);
        if (titleSpan && titleSpan.textContent !== titleText) titleSpan.textContent = titleText;
        const searchInput = panel.querySelector<HTMLInputElement>(
          `#sidebar-plugin-search-${ext.id}`,
        );
        if (searchInput && searchInput.placeholder !== resolvedPlaceholder) {
          searchInput.placeholder = resolvedPlaceholder;
        }
      }

      const actionsWrap = panel.querySelector<HTMLElement>(`#sidebar-plugin-actions-${ext.id}`);
      if (actionsWrap) {
        const expectedActionsCount = (ext.headerActions ?? []).length;
        if (isNewPanel || actionsWrap.childElementCount !== expectedActionsCount) {
          actionsWrap.innerHTML = "";
          for (const act of ext.headerActions ?? []) {
            const actBtn = document.createElement("button");
            actBtn.type = "button";
            const isActActive = Boolean(act.active?.());
            actBtn.className = `ks-btn ks-sidebar-action-btn${isActActive ? " active" : ""}`;
            actBtn.dataset.pluginActionId = act.id;
            actBtn.dataset.active = isActActive ? "true" : "false";
            const actLabel = resolveLocalizedText(act.label, lang);
            actBtn.title = actLabel;
            actBtn.innerHTML = `${act.icon ? `<span class="ks-icon">${resolvePluginIconSvg(act.icon)}</span>` : ""}<span>${escapePluginHtml(actLabel)}</span>`;
            actBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              this.invokeSafeCallback(pluginId, "sidebar.tab", () => act.onClick());
              const nextActive = Boolean(act.active?.());
              actBtn.classList.toggle("active", nextActive);
              actBtn.dataset.active = nextActive ? "true" : "false";
              this.refreshActiveDynamicPanels(true);
            });
            actionsWrap.appendChild(actBtn);
          }
        } else {
          for (const act of ext.headerActions ?? []) {
            const actBtn = actionsWrap.querySelector<HTMLButtonElement>(
              `button[data-plugin-action-id="${act.id}"]`,
            );
            if (actBtn) {
              const actLabel = resolveLocalizedText(act.label, lang);
              const isActActive = Boolean(act.active?.());
              actBtn.classList.toggle("active", isActActive);
              actBtn.dataset.active = isActActive ? "true" : "false";
              actBtn.title = actLabel;
              actBtn.innerHTML = `${act.icon ? `<span class="ks-icon">${resolvePluginIconSvg(act.icon)}</span>` : ""}<span>${escapePluginHtml(actLabel)}</span>`;
            }
          }
        }
      }

      if (isNewPanel) {
        const bodyEl = panel.querySelector<HTMLElement>(`#sidebar-plugin-body-${ext.id}`);
        if (bodyEl) {
          this.renderDynamicSidebarPanelBody(ext, bodyEl, snap, lang);
        }
      }
    }
  }

  private renderDynamicSidebarPanelBody(
    ext: SidebarTabExtension,
    bodyEl: HTMLElement,
    snap: WorkbenchSnapshot,
    lang: "zh" | "en",
    signature?: string,
    pluginId?: string,
  ): void {
    if (!ext.render) return;
    const filterQuery = (this.sidebarFilterQueries.get(ext.id) ?? "").toLowerCase();
    const panelKey = `sidebar:${ext.id}`;
    const resolvedSig =
      signature ?? `${this.computeDynamicPanelRenderSignature(snap, lang)}|q:${filterQuery}`;
    const selectedIdsSet = new Set(
      (this.env.getSelectedNodeIds() ?? []).map((id) => id.replace(/^#/, "")),
    );

    const renderGroupedList = (groups: SidebarListGroupSpec[], emptyMessage?: string) => {
      bodyEl.innerHTML = "";
      let totalRendered = 0;

      for (const group of groups) {
        const filteredItems = filterQuery
          ? group.items.filter(
              (item) =>
                item.title.toLowerCase().includes(filterQuery) ||
                (item.subtitle && item.subtitle.toLowerCase().includes(filterQuery)) ||
                (item.badgeText && item.badgeText.toLowerCase().includes(filterQuery)),
            )
          : group.items;

        if (filteredItems.length === 0) continue;
        totalRendered += filteredItems.length;

        const groupSec = document.createElement("div");
        groupSec.className = "tree-group ks-plugin-tree-group";
        groupSec.innerHTML = `
          <div class="tree-group-header tree-group-head">
            <span class="tree-group-label">${escapePluginHtml(group.title)}</span>
            <span class="tree-group-count">${escapePluginHtml(group.count ?? filteredItems.length)}</span>
          </div>
        `;

        const listWrap = document.createElement("div");
        listWrap.className = "ks-plugin-list-items";

        for (const item of filteredItems) {
          const card = document.createElement("div");
          const cleanNodeId = item.canvasLink?.nodeId?.replace(/^#/, "");
          const isSelectedCard = Boolean(cleanNodeId && selectedIdsSet.has(cleanNodeId));
          const dotTone = item.statusDot ?? "active";
          card.className = `entity-chip entity-card ks-plugin-list-card${isSelectedCard ? " active" : ""}`;
          card.dataset.itemId = item.id;
          card.dataset.tone = dotTone;
          if (cleanNodeId) {
            card.dataset.nodeId = cleanNodeId;
          }

          const dotColor =
            dotTone === "falsified"
              ? "#F43F5E"
              : dotTone === "stale"
                ? "#F59E0B"
                : dotTone === "info"
                  ? "#38BDF8"
                  : dotTone === "neutral"
                    ? "#78756E"
                    : "#10B981";

          const rightBadge = item.badgeText || item.metaRight || "";
          card.innerHTML = `
            <div class="entity-chip-top entity-card-top">
              <span class="entity-chip-name ks-plugin-item-title-wrap">
                <span class="ks-plugin-status-dot" data-slot="badge-dot" data-tone="${escapePluginHtml(dotTone)}" style="background:${dotColor};"></span>
                <span class="entity-name">${escapePluginHtml(item.title)}</span>
              </span>
              ${
                rightBadge
                  ? `<span class="entity-chip-count entity-count-pill" data-tone="${escapePluginHtml(dotTone)}">${escapePluginHtml(rightBadge)}</span>`
                  : ""
              }
            </div>
            ${item.subtitle ? `<div class="entity-chip-sub entity-cases">${escapePluginHtml(item.subtitle)}</div>` : ""}
          `;

          if (item.canvasLink) {
            card.addEventListener("mouseenter", () => {
              if (item.canvasLink?.highlightNodesOnHover?.length) {
                this.env.pulseNodes(item.canvasLink.highlightNodesOnHover, dotColor);
              } else if (item.canvasLink?.nodeId) {
                this.env.pulseNodes([item.canvasLink.nodeId], dotColor);
              }
            });
          }

          card.addEventListener("click", () => {
            if (item.onClick) {
              const ownerId = pluginId ?? this.slots.map("sidebar.tab").get(ext.id)?.pluginId;
              this.invokeSafeCallback(ownerId, "sidebar.tab", () => item.onClick!());
              return;
            }
            if (item.canvasLink?.nodeId) {
              this.env.focusNode(item.canvasLink.nodeId, {
                select: true,
                pinDetailCard: false,
              });
            } else if (item.canvasLink?.territoryCaseId) {
              this.env.focusTerritory(item.canvasLink.territoryCaseId);
            } else if (item.canvasLink?.relPath) {
              void this.env.openFile(item.canvasLink.relPath, { expandDrawer: true });
            }
          });

          listWrap.appendChild(card);
        }

        groupSec.appendChild(listWrap);
        bodyEl.appendChild(groupSec);
      }

      const countPill = document.getElementById(`sidebar-plugin-count-${ext.id}`);
      if (countPill) {
        countPill.textContent = String(totalRendered);
      }

      if (totalRendered === 0) {
        bodyEl.innerHTML = `<div class="ks-plugin-empty-state">${escapePluginHtml(
          emptyMessage || (lang === "zh" ? "暂无匹配项" : "No matching items"),
        )}</div>`;
      }
    };

    try {
      this.invokePanelRenderWithTeardown(panelKey, resolvedSig, () =>
        ext.render!({
          snapshot: snap,
          lang,
          filterQuery,
          container: bodyEl,
          renderGroupedList,
        }),
      );
    } catch (err) {
      const ownerId = pluginId ?? this.slots.map("sidebar.tab").get(ext.id)?.pluginId;
      if (ownerId) {
        this.onPluginError?.(ownerId, "sidebar.tab", err);
      }
      console.warn(`[KeystavePluginHost] Error rendering sidebar tab '${ext.id}':`, err);
    }
  }

  unmountDynamicSidebarTabDom(tabId: string): void {
    this.runAndClearPanelTeardown(`sidebar:${tabId}`);
    this.sidebarFilterQueries.delete(tabId);
    if (typeof document === "undefined") return;
    const sidebarEl = document.getElementById("ks-sidebar");
    const btn = document.querySelector<HTMLElement>(
      `#ks-ribbon [data-ribbon-tab="${tabId}"], #ks-ribbon [data-sidebar-tab="${tabId}"]`,
    );
    const wasActive =
      btn?.classList.contains("active") || sidebarEl?.getAttribute("data-sidebar-tab") === tabId;
    btn?.remove();
    const panel = document.querySelector<HTMLElement>(
      `#ks-sidebar .sidebar-tab-panel[data-tab-panel="${tabId}"]`,
    );
    panel?.remove();
    if (wasActive) {
      this.env.activateSidebarTab("docs");
    }
  }

  private syncSidebarHeaderActionsDomSlots(lang: "zh" | "en"): void {
    const sidebarEl = document.getElementById("ks-sidebar");
    if (!sidebarEl) return;

    const existingBtns = sidebarEl.querySelectorAll<HTMLButtonElement>(
      ".ks-plugin-sidebar-hdr-btn",
    );
    const activeIds = new Set(this.slots.map("sidebar.headerAction").keys());
    existingBtns.forEach((b) => {
      const id = b.dataset.sidebarHdrActionId;
      const spec = id ? this.slots.map("sidebar.headerAction").get(id)?.ext : undefined;
      const parentPanel = b.closest<HTMLElement>(".sidebar-tab-panel[data-tab-panel]");
      if (
        !id ||
        !activeIds.has(id) ||
        (spec && parentPanel && parentPanel.dataset.tabPanel !== (spec.targetTabId || "docs"))
      ) {
        b.remove();
      }
    });

    for (const { pluginId, ext } of this.slots.map("sidebar.headerAction").values()) {
      const targetTabId = ext.targetTabId || "docs";
      const targetPanel = sidebarEl.querySelector<HTMLElement>(
        `.sidebar-tab-panel[data-tab-panel="${targetTabId}"]`,
      );
      if (!targetPanel) continue;

      let actionsHost = targetPanel.querySelector<HTMLElement>(
        ".sidebar-head-actions, .ks-sidebar-action-group, .sidebar-doc-actions",
      );
      if (!actionsHost) {
        const headerEl =
          targetPanel.querySelector<HTMLElement>(".sidebar-section-header, .sidebar-head") ??
          targetPanel;
        actionsHost = document.createElement("div");
        actionsHost.className = "sidebar-head-actions ks-sidebar-action-group";
        if (headerEl === targetPanel) {
          targetPanel.insertBefore(actionsHost, targetPanel.firstChild);
        } else {
          headerEl.appendChild(actionsHost);
        }
      }

      let btn = actionsHost.querySelector<HTMLButtonElement>(
        `.ks-plugin-sidebar-hdr-btn[data-sidebar-hdr-action-id="${ext.id}"]`,
      );
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ks-btn ks-sidebar-action-btn ks-plugin-sidebar-hdr-btn";
        btn.dataset.sidebarHdrActionId = ext.id;
        btn.dataset.pluginId = pluginId;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.invokeSafeCallback(pluginId, "sidebar.headerAction", () => ext.onClick());
        });
        actionsHost.appendChild(btn);
      }
      const labelText = resolveLocalizedText(ext.label, lang);
      const titleText = resolveLocalizedText(ext.title ?? ext.label, lang);
      if (btn.title !== titleText) btn.title = titleText;
      const nextBtnHtml = `${ext.icon ? `<span class="ks-icon">${resolvePluginIconSvg(ext.icon)}</span>` : ""}<span>${escapePluginHtml(labelText)}</span>`;
      if (btn.dataset.renderedHtml !== nextBtnHtml) {
        btn.dataset.renderedHtml = nextBtnHtml;
        btn.innerHTML = nextBtnHtml;
      }
    }
  }

  private syncBottomDockDomSlots(lang: "zh" | "en", snap: WorkbenchSnapshot): void {
    const tabsEl = document.getElementById("bottom-dock-tabs");
    const summaryWrapEl = document.getElementById("bottom-dock-summary");
    const drawerEl = document.getElementById("bottom-dock-content-drawer");
    if (!tabsEl || !summaryWrapEl || !drawerEl) return;
    const innerDrawerEl =
      drawerEl.querySelector<HTMLElement>(".aeon-dock-layer-content-inner") ?? drawerEl;

    const sortedTabs = Array.from(this.slots.map("bottomDock.tab").values()).sort(
      (a, b) => (a.ext.order ?? 50) - (b.ext.order ?? 50),
    );

    for (const core of CORE_STATIC_TABS["bottomDock.tab"]) {
      const staticBtn = tabsEl.querySelector<HTMLElement>(`[data-bottom-dock-tab="${core.id}"]`);
      if (staticBtn) staticBtn.dataset.tabOrder = String(core.order);
    }
    for (const { pluginId, ext } of sortedTabs) {
      const orderVal = ext.order ?? 50;
      const titleText = resolveLocalizedText(ext.title, lang);

      let tabBtn = tabsEl.querySelector<HTMLButtonElement>(
        `[data-bottom-dock-tab="${ext.id}"]`,
      );
      if (!tabBtn) {
        tabBtn = document.createElement("button");
        tabBtn.type = "button";
        tabBtn.className = "aeon-dock-tab-btn aeon-dock-tab ks-plugin-dock-tab";
        tabBtn.id = `bottom-dock-tab-${ext.id}`;
        tabBtn.dataset.bottomDockTab = ext.id;
        tabBtn.dataset.pluginId = pluginId;
        tabBtn.setAttribute("role", "tab");
        tabBtn.setAttribute("aria-selected", "false");
        tabBtn.addEventListener("click", (e) => {
          if (tabsEl.dataset?.delegationBound === "true") return;
          e.stopPropagation();
          const dockEl = document.getElementById("aeon-scrubber-dock");
          const isAlreadyActive =
            dockEl?.getAttribute("data-active-dock-tab") === ext.id ||
            Boolean(tabBtn?.classList.contains("active"));
          const isOpen = dockEl?.getAttribute("data-dock-open") === "true";
          const isPinnedOrHeld =
            dockEl?.getAttribute("data-dock-pinned") === "true" ||
            dockEl?.getAttribute("data-dock-held") === "true";
          if (isAlreadyActive && isOpen && isPinnedOrHeld && this.env.setBottomDockOpen) {
            this.env.setBottomDockOpen(false);
            return;
          }
          this.env.activateBottomDockTab(ext.id, true);
        });
      }
      if (tabBtn.title !== titleText) tabBtn.title = titleText;
      this.insertTabButtonByOrder(tabsEl, tabBtn, orderVal);
      let badgeVal: string | number | null | undefined = null;
      if (ext.badgeCount) {
        try {
          badgeVal = ext.badgeCount(snap);
        } catch (err) {
          this.onPluginError?.(pluginId, "bottomDock.tab", err);
        }
      }
      const showBadge =
        badgeVal !== null && badgeVal !== undefined && badgeVal !== 0 && badgeVal !== "0";
      const nextTabHtml = `
        <span class="ks-icon">${resolvePluginIconSvg(ext.icon)}</span>
        <span>${escapePluginHtml(titleText)}</span>
        <span class="aeon-dock-tab-badge" id="bottom-dock-badge-${ext.id}" ${showBadge ? "" : "hidden"}>${showBadge ? escapePluginHtml(badgeVal) : ""}</span>
      `;
      if (tabBtn.dataset.renderedHtml !== nextTabHtml) {
        tabBtn.dataset.renderedHtml = nextTabHtml;
        tabBtn.innerHTML = nextTabHtml;
      }

      let sumItem = summaryWrapEl.querySelector<HTMLElement>(
        `[data-bottom-dock-summary-for="${ext.id}"]`,
      );
      let isNewSum = false;
      if (!sumItem) {
        isNewSum = true;
        sumItem = document.createElement("div");
        sumItem.className = "aeon-dock-summary-slot aeon-dock-summary-item ks-plugin-dock-summary";
        sumItem.dataset.bottomDockSummaryFor = ext.id;
        sumItem.dataset.pluginId = pluginId;
        sumItem.hidden = true;
        summaryWrapEl.appendChild(sumItem);
      }
      if (isNewSum && ext.resolveSummary) {
        try {
          this.populateBottomDockSummaryEl(sumItem, ext.id, ext.resolveSummary(snap, lang));
        } catch (err) {
          this.onPluginError?.(pluginId, "bottomDock.tab", err);
        }
      }

      let panelEl = innerDrawerEl.querySelector<HTMLElement>(
        `[data-bottom-dock-panel="${ext.id}"]`,
      );
      if (!panelEl) {
        panelEl = document.createElement("div");
        panelEl.className = "aeon-dock-panel ks-plugin-dock-panel";
        panelEl.id = `bottom-dock-panel-${ext.id}`;
        panelEl.dataset.bottomDockPanel = ext.id;
        panelEl.dataset.pluginId = pluginId;
        panelEl.setAttribute("role", "tabpanel");
        panelEl.hidden = true;
        innerDrawerEl.appendChild(panelEl);
        if (ext.renderPanel) {
          const baseSig = this.computeDynamicPanelRenderSignature(snap, lang);
          try {
            this.invokePanelRenderWithTeardown(`dock:${ext.id}`, baseSig, () =>
              ext.renderPanel!(panelEl!, snap, lang),
            );
          } catch (err) {
            this.onPluginError?.(pluginId, "bottomDock.tab", err);
          }
        }
      }
    }
  }

  private populateBottomDockSummaryEl(
    el: HTMLElement,
    tabId: string,
    data: BottomDockSummaryData | null,
  ): void {
    if (!data) {
      el.innerHTML = "";
      return;
    }
    const metricsHtml = (data.metrics ?? [])
      .map((m) => {
        const formatted = escapePluginHtml(m).replace(/(\d+)/g, "<strong>$1</strong>");
        return `<span class="tl-metric-pill">${formatted}</span>`;
      })
      .join("");
    const tone = data.pillTone ?? "neutral";
    const pillText = escapePluginHtml(data.pillText);
    const summaryTrimmed = (data.summaryText ?? "").trim();
    const summaryHtml = summaryTrimmed
      ? `<span class="tl-active-summary-badge aeon-event-summary" id="plugin-dock-summary-text-${tabId}">${escapePluginHtml(summaryTrimmed)}</span>`
      : "";
    el.innerHTML = `
      <span class="aeon-date-pill ks-plugin-dock-pill ks-status-chip" id="plugin-dock-pill-${tabId}" data-tone="${escapePluginHtml(tone)}">
        <span class="ks-plugin-dock-pill-text" data-ks-tooltip="${pillText}" data-ks-tooltip-mode="overflow">${pillText}</span>
      </span>
      ${summaryHtml}
      ${metricsHtml ? `<div class="timeline-metrics-strip">${metricsHtml}</div>` : ""}
    `;
  }

  unmountDynamicBottomDockTabDom(tabId: string): void {
    this.runAndClearPanelTeardown(`dock:${tabId}`);
    if (typeof document === "undefined") return;
    const dockEl = document.getElementById("aeon-scrubber-dock");
    const wasActive =
      dockEl?.getAttribute("data-active-dock-tab") === tabId ||
      dockEl?.getAttribute("data-active-bottom-tab") === tabId;
    document
      .querySelector<HTMLElement>(`#bottom-dock-tabs [data-bottom-dock-tab="${tabId}"]`)
      ?.remove();
    document
      .querySelector<HTMLElement>(`#bottom-dock-summary [data-bottom-dock-summary-for="${tabId}"]`)
      ?.remove();
    document
      .querySelector<HTMLElement>(`#bottom-dock-content-drawer [data-bottom-dock-panel="${tabId}"]`)
      ?.remove();
    if (wasActive) {
      this.env.activateBottomDockTab("timeline", false);
    }
  }

  private syncRightDrawerDomSlots(lang: "zh" | "en", snap: WorkbenchSnapshot): void {
    const segEl = document.getElementById("drawer-view-seg");
    const headEl = document.querySelector<HTMLElement>("#ks-editor-pane > .drawer-head");
    const bodyEl = document.querySelector<HTMLElement>(
      "#ks-editor-pane > .drawer-full-body",
    );
    if (!segEl || !headEl || !bodyEl) return;

    const sortedTabs = Array.from(this.slots.map("rightDrawer.tab").values()).sort(
      (a, b) => (a.ext.order ?? 50) - (b.ext.order ?? 50),
    );

    for (const core of CORE_STATIC_TABS["rightDrawer.tab"]) {
      const staticBtn = segEl.querySelector<HTMLElement>(
        `.drawer-seg-btn[data-right-view-btn="${core.id}"]`,
      );
      if (staticBtn) staticBtn.dataset.tabOrder = String(core.order);
    }
    for (const { pluginId, ext } of sortedTabs) {
      const orderVal = ext.order ?? 50;
      const titleText = resolveLocalizedText(ext.title, lang);

      let segBtn = segEl.querySelector<HTMLButtonElement>(
        `.drawer-seg-btn[data-right-view-btn="${ext.id}"]`,
      );
      if (!segBtn) {
        segBtn = document.createElement("button");
        segBtn.type = "button";
        segBtn.className = "drawer-seg-btn ks-plugin-drawer-seg-btn";
        segBtn.dataset.rightViewBtn = ext.id;
        segBtn.dataset.pluginId = pluginId;
        segBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.env.activateRightDrawerTab(ext.id);
        });
      }
      this.insertTabButtonByOrder(segEl, segBtn, orderVal);
      const nextSegTitle = ext.shortcut ? `${titleText} (${ext.shortcut})` : titleText;
      if (segBtn.title !== nextSegTitle) segBtn.title = nextSegTitle;
      const nextSegHtml = `<span class="ks-icon">${resolvePluginIconSvg(ext.icon)}</span><span>${escapePluginHtml(titleText)}</span>`;
      if (segBtn.dataset.renderedHtml !== nextSegHtml) {
        segBtn.dataset.renderedHtml = nextSegHtml;
        segBtn.innerHTML = nextSegHtml;
      }

      let actionsEl = headEl.querySelector<HTMLElement>(
        `.drawer-head-actions[data-for="${ext.id}"]`,
      );
      if (!actionsEl) {
        actionsEl = document.createElement("div");
        actionsEl.className = "drawer-head-actions ks-plugin-drawer-head-actions";
        actionsEl.dataset.for = ext.id;
        actionsEl.dataset.pluginId = pluginId;
        headEl.appendChild(actionsEl);
        if (ext.renderHeaderActions) {
          try {
            ext.renderHeaderActions(actionsEl, snap, lang);
          } catch (err) {
            this.onPluginError?.(pluginId, "rightDrawer.tab", err);
          }
        }
      }

      let viewEl = bodyEl.querySelector<HTMLElement>(
        `.drawer-view[data-drawer-view="${ext.id}"]`,
      );
      if (!viewEl) {
        viewEl = document.createElement("div");
        viewEl.className = `drawer-view drawer-view-plugin ks-plugin-drawer-view`;
        viewEl.id = `drawer-view-${ext.id}`;
        viewEl.dataset.drawerView = ext.id;
        viewEl.dataset.pluginId = pluginId;
        // refreshActiveDynamicPanels mounts the body when its tab becomes visible.
        bodyEl.appendChild(viewEl);
      }
    }
  }

  unmountDynamicRightDrawerTabDom(tabId: string): void {
    this.runAndClearPanelTeardown(`drawer:${tabId}`);
    if (typeof document === "undefined") return;
    const paneEl = document.getElementById("ks-editor-pane");
    const wasActive = paneEl?.getAttribute("data-right-view") === tabId;
    document
      .querySelector<HTMLElement>(`#drawer-view-seg .drawer-seg-btn[data-right-view-btn="${tabId}"]`)
      ?.remove();
    document
      .querySelector<HTMLElement>(`#ks-editor-pane .drawer-head-actions[data-for="${tabId}"]`)
      ?.remove();
    document
      .querySelector<HTMLElement>(`#ks-editor-pane .drawer-view[data-drawer-view="${tabId}"]`)
      ?.remove();
    if (wasActive) {
      this.env.activateRightDrawerTab("doc");
    }
  }

  private syncDocHeaderActionsDomSlots(lang: "zh" | "en"): void {
    let docActionsBar = document.querySelector<HTMLElement>(
      '#ks-editor-pane .drawer-head-actions[data-for="doc"]',
    );
    if (!docActionsBar) {
      const headEl = document.querySelector<HTMLElement>("#ks-editor-pane > .drawer-head");
      if (!headEl) return;
      docActionsBar = document.createElement("div");
      docActionsBar.className = "drawer-head-actions";
      docActionsBar.dataset.for = "doc";
      const paneEl = document.getElementById("ks-editor-pane");
      if ((paneEl?.getAttribute("data-right-view") ?? "doc") === "doc") {
        docActionsBar.classList.add("active");
      }
      headEl.appendChild(docActionsBar);
    }

    const existingBtns = docActionsBar.querySelectorAll<HTMLButtonElement>(
      ".ks-plugin-doc-hdr-btn",
    );
    const activeIds = new Set(this.slots.map("editor.headerAction").keys());
    existingBtns.forEach((b) => {
      if (!b.dataset.docHdrActionId || !activeIds.has(b.dataset.docHdrActionId)) {
        b.remove();
      }
    });

    for (const { pluginId, ext } of this.slots.map("editor.headerAction").values()) {
      let btn = docActionsBar.querySelector<HTMLButtonElement>(
        `.ks-plugin-doc-hdr-btn[data-doc-hdr-action-id="${ext.id}"]`,
      );
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ks-btn ks-plugin-doc-hdr-btn";
        btn.dataset.docHdrActionId = ext.id;
        btn.dataset.pluginId = pluginId;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const snap = this.env.getSnapshot();
          this.invokeSafeCallback(pluginId, "editor.headerAction", () =>
            ext.onClick(snap.active_file_path ?? "", this.getActiveFileLiveContent(snap)),
          );
        });
        docActionsBar.insertBefore(btn, docActionsBar.firstChild);
      }
      const labelText = resolveLocalizedText(ext.label, lang);
      if (btn.title !== labelText) btn.title = labelText;
      const nextDocBtnHtml = `${ext.icon ? `<span class="ks-icon">${resolvePluginIconSvg(ext.icon)}</span>` : ""}<span>${escapePluginHtml(labelText)}</span>`;
      if (btn.dataset.renderedHtml !== nextDocBtnHtml) {
        btn.dataset.renderedHtml = nextDocBtnHtml;
        btn.innerHTML = nextDocBtnHtml;
      }
    }
  }

  private syncCanvasLayoutDomSlots(lang: "zh" | "en"): void {
    const activeIds = new Set(this.slots.map("canvas.layout").keys());
    const layoutMenu = document.getElementById("layout-droplist-menu");
    if (layoutMenu) {
      const existingBtns = layoutMenu.querySelectorAll<HTMLButtonElement>(
        ".ks-plugin-layout-opt-btn",
      );
      existingBtns.forEach((b) => {
        if (!b.dataset.layoutOpt || !activeIds.has(b.dataset.layoutOpt)) {
          b.remove();
        }
      });

      for (const { pluginId, ext } of this.slots.map("canvas.layout").values()) {
        let btn = layoutMenu.querySelector<HTMLButtonElement>(
          `.ks-plugin-layout-opt-btn[data-layout-opt="${ext.id}"]`,
        );
        if (!btn) {
          btn = document.createElement("button");
          btn.type = "button";
          btn.className = "ks-droplist-item ks-plugin-layout-opt-btn";
          btn.dataset.layoutOpt = ext.id;
          btn.dataset.pluginId = pluginId;
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            this.env.setLayoutAlgorithm(ext.id);
          });
          const spacingSection = layoutMenu.querySelector("#layout-spacing-section");
          if (spacingSection) {
            layoutMenu.insertBefore(btn, spacingSection);
          } else {
            layoutMenu.appendChild(btn);
          }
        }
        const labelText = resolveLocalizedText(ext.label, lang);
        btn.innerHTML = `<span class="ks-icon">${Icons.layers}</span><span>${escapePluginHtml(labelText)}</span>`;
      }
    }

    const settingsLayoutSelect = document.getElementById(
      "settings-layout-select",
    ) as HTMLSelectElement | null;
    if (settingsLayoutSelect && settingsLayoutSelect.tagName !== "BUTTON") {
      const existingOpts = settingsLayoutSelect.querySelectorAll<HTMLOptionElement>(
        'option[data-plugin-slot="true"]',
      );
      existingOpts.forEach((opt) => {
        if (!opt.value || !activeIds.has(opt.value)) {
          opt.remove();
        }
      });

      for (const { pluginId, ext } of this.slots.map("canvas.layout").values()) {
        let opt = settingsLayoutSelect.querySelector<HTMLOptionElement>(
          `option[data-plugin-slot="true"][value="${ext.id}"]`,
        );
        if (!opt) {
          opt = document.createElement("option");
          opt.value = ext.id;
          opt.dataset.pluginSlot = "true";
          opt.dataset.pluginId = pluginId;
          settingsLayoutSelect.appendChild(opt);
        }
        opt.textContent = resolveLocalizedText(ext.label, lang);
      }

      const activeLayout = this.env.getViewportState().layoutAlgo;
      if (activeLayout) {
        settingsLayoutSelect.value = activeLayout;
      }
    }
  }

  private syncCanvasToolbarDomSlots(lang: "zh" | "en"): void {
    const toolbarRight = document.querySelector<HTMLElement>(
      "#ks-graph-pane > .pane-tab-bar > div:last-child",
    );
    if (!toolbarRight) return;

    const existingBtns = toolbarRight.querySelectorAll<HTMLButtonElement>(
      ".ks-plugin-toolbar-btn",
    );
    const activeIds = new Set(this.slots.map("canvas.toolbar").keys());
    existingBtns.forEach((b) => {
      if (!b.dataset.toolbarItemId || !activeIds.has(b.dataset.toolbarItemId)) {
        b.remove();
      }
    });

    for (const { pluginId, ext } of this.slots.map("canvas.toolbar").values()) {
      let btn = toolbarRight.querySelector<HTMLButtonElement>(
        `.ks-plugin-toolbar-btn[data-toolbar-item-id="${ext.id}"]`,
      );
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ks-btn ks-plugin-toolbar-btn";
        btn.dataset.toolbarItemId = ext.id;
        btn.dataset.pluginId = pluginId;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.invokeSafeCallback(pluginId, "canvas.toolbar", () => ext.onClick());
          this.syncCanvasToolbarDomSlots(this.env.getLang());
        });
        toolbarRight.insertBefore(btn, toolbarRight.firstChild);
      }
      const labelText = resolveLocalizedText(ext.label, lang);
      let isActive = false;
      if (ext.active) {
        try {
          isActive = Boolean(ext.active());
        } catch (err) {
          this.onPluginError?.(pluginId, "canvas.toolbar", err);
        }
      }
      btn.classList.toggle("active", isActive);
      btn.dataset.active = isActive ? "true" : "false";
      btn.title = labelText;
      // Only a button with an icon may drop its label when the toolbar tightens (`canvasToolbarFit.ts`).
      btn.innerHTML = ext.icon
        ? `<span class="ks-icon">${resolvePluginIconSvg(ext.icon)}</span><span class="ks-trigger-label">${escapePluginHtml(labelText)}</span>`
        : `<span>${escapePluginHtml(labelText)}</span>`;
    }
  }

  openPluginCustomModal(
    pluginId: string,
    options: {
      id?: string;
      title: string;
      subtitle?: string;
      bodyHtml: string;
      confirmText?: string;
      cancelText?: string;
      onConfirm?: (modalEl: HTMLElement) => void | boolean | Promise<void | boolean>;
    },
  ): void {
    if (this.env.openModal) {
      const handled = this.env.openModal({
        pluginId,
        ...options,
        onError: (err) => this.onPluginError?.(pluginId, "ui.modal", err),
      });
      if (handled) return;
    }
    if (typeof document === "undefined") return;
    const modalId = options.id ?? `ks-plugin-modal-${pluginId}`;
    const existingModal = document.getElementById(modalId) as
      | (HTMLElement & { _cleanupModal?: () => void })
      | null;
    if (existingModal) {
      existingModal._cleanupModal?.();
      existingModal.remove();
    }

    const backdrop = document.createElement("div") as HTMLElement & {
      _cleanupModal?: () => void;
    };
    backdrop.className = "ks-modal-backdrop open";
    backdrop.classList?.add("ks-modal-backdrop", "open");
    backdrop.id = modalId;
    backdrop.dataset.pluginModal = "true";
    backdrop.dataset.pluginId = pluginId;

    const safeTitle = escapePluginHtml(options.title);
    const safeSubtitle = options.subtitle ? escapePluginHtml(options.subtitle) : "";
    const safeCancel = escapePluginHtml(
      options.cancelText ?? (this.env.getLang() === "zh" ? "取消" : "Cancel"),
    );
    const safeConfirm = escapePluginHtml(
      options.confirmText ?? (this.env.getLang() === "zh" ? "确认" : "Confirm"),
    );
    const safeBodyHtml = sanitizePluginHtmlFragment(options.bodyHtml);

    backdrop.innerHTML = `
      <div class="ks-modal-card" data-slot="dialog-content" role="dialog" aria-modal="true">
        <div class="ks-modal-head" data-slot="dialog-header">
          <div>
            <div class="ks-modal-title" data-slot="dialog-title">${safeTitle}</div>
            ${safeSubtitle ? `<div class="ks-modal-subtitle" data-slot="dialog-description">${safeSubtitle}</div>` : ""}
          </div>
          <button type="button" class="ks-btn" data-plugin-modal-close="true">${Icons.close}</button>
        </div>
        <div class="ks-modal-body">${safeBodyHtml}</div>
        <div class="ks-modal-foot" data-slot="dialog-footer">
          <button type="button" class="ks-btn" data-plugin-modal-close="true">${safeCancel}</button>
          ${
            options.onConfirm
              ? `<button type="button" class="ks-btn ks-btn-primary" data-plugin-modal-confirm="true">${safeConfirm}</button>`
              : ""
          }
        </div>
      </div>
    `;

    const onEscKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        closeModal();
      }
    };

        const closeModal = () => {
          document.removeEventListener("keydown", onEscKeyDown);
          this.activeModalClosers.get(pluginId)?.delete(closeModal);
          backdrop.remove();
        };
        backdrop._cleanupModal = () => {
          document.removeEventListener("keydown", onEscKeyDown);
          this.activeModalClosers.get(pluginId)?.delete(closeModal);
        };

        let closers = this.activeModalClosers.get(pluginId);
        if (!closers) {
          closers = new Set();
          this.activeModalClosers.set(pluginId, closers);
        }
        closers.add(closeModal);

    document.addEventListener("keydown", onEscKeyDown);
    backdrop.querySelectorAll("[data-plugin-modal-close]").forEach((el) => {
      el.addEventListener("click", closeModal);
    });
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal();
    });

    const confirmBtn = backdrop.querySelector<HTMLButtonElement>("[data-plugin-modal-confirm]");
    if (confirmBtn && options.onConfirm) {
      confirmBtn.addEventListener("click", async () => {
        try {
          const shouldClose = await options.onConfirm!(backdrop);
          if (shouldClose !== false) {
            closeModal();
          }
        } catch (err) {
          this.onPluginError?.(pluginId, "ui.modal", err);
        }
      });
    }

    document.body.appendChild(backdrop);
  }

  closePluginModals(pluginId: string): void {
    this.env.closePluginModals?.(pluginId);
    const closers = this.activeModalClosers.get(pluginId);
    if (!closers) return;
    for (const close of Array.from(closers)) {
      try {
        close();
      } catch {
        // Ignore modal cleanup errors
      }
    }
    this.activeModalClosers.delete(pluginId);
  }
}
