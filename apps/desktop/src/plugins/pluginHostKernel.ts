import {
  renderShadcnBadgeHtml,
  renderShadcnButtonHtml,
  renderShadcnCardHtml,
  renderShadcnInputHtml,
  renderShadcnSwitchHtml,
} from "../shadcnPrimitives.ts";
import type { NodeSpatialLayout, SceneEdge, WorkbenchSnapshot } from "../types.ts";
import {
  type AgentBridge,
  type CanvasBridge,
  type CanvasCardActionChipResult,
  type CanvasNodeDecoratorResult,
  type CanvasOverlayDrawParams,
  type Disposable,
  DisposableStore,
  type EditorBridge,
  type EditorTokenRuleExtension,
  type InstalledPluginRecord,
  type KeystavePluginDefinition,
  type KeystavePluginManifest,
  type PluginContext,
  type PluginHostEnvironment,
  type PluginSettingsBridge,
  type PluginTrustTier,
  type UiPrimitiveFactory,
  computeSnapshotCacheSignature,
  resolveLocalizedText,
  resolvePluginIconSvg,
} from "./pluginContracts.ts";
import { PluginDomMounter } from "./pluginDomMounter.ts";
import { PluginPersistenceStore } from "./pluginPersistenceStore.ts";
import {
  evaluatePluginSourceCode,
  exposeGlobalPluginSdk,
  resolveOrFetchPluginFromUrl,
  runWithTimeout,
} from "./pluginSandboxLoader.ts";
import { PluginEventBus, PluginSlotRegistry } from "./pluginSlotRegistry.ts";
import { resolvePresetUrlPluginDefinition } from "./presetUrlPlugins.ts";
import { createVaultBridge } from "./vaultGraphIndex.ts";

// ============================================================================
// `KeystavePluginHost` Microkernel Implementation
// ============================================================================

export class KeystavePluginHost {
  private env: PluginHostEnvironment;
  private plugins = new Map<string, InstalledPluginRecord>();
  private activeDisposables = new Map<string, DisposableStore>();
  private lifecycleLocks = new Map<string, Promise<unknown>>();
  private thirdPartyEnabled = false;

  readonly slots = new PluginSlotRegistry();
  readonly events: PluginEventBus;
  private persistence = new PluginPersistenceStore();
  private domMounter: PluginDomMounter;

  // Direct slot registry accessors for backward compatibility & ergonomics
  get sidebarTabs() {
    return this.slots.sidebarTabs;
  }
  get sidebarHeaderActions() {
    return this.slots.sidebarHeaderActions;
  }
  get bottomDockTabs() {
    return this.slots.bottomDockTabs;
  }
  get rightDrawerTabs() {
    return this.slots.rightDrawerTabs;
  }
  get canvasDecorators() {
    return this.slots.canvasDecorators;
  }
  get cardActionChips() {
    return this.slots.cardActionChips;
  }
  get canvasOverlays() {
    return this.slots.canvasOverlays;
  }
  get layoutAlgorithms() {
    return this.slots.layoutAlgorithms;
  }
  get canvasToolbarItems() {
    return this.slots.canvasToolbarItems;
  }
  get overviewKpis() {
    return this.slots.overviewKpis;
  }
  get editorTokenRules() {
    return this.slots.editorTokenRules;
  }
  get docHeaderActions() {
    return this.slots.docHeaderActions;
  }
  get agentTools() {
    return this.slots.agentTools;
  }
  get slashCommands() {
    return this.slots.slashCommands;
  }
  get commands() {
    return this.slots.commands;
  }

  private spotlightOwnerPluginId: string | null = null;
  private pluginRegistryVersion = 0;

  // Frame-level / snapshot-level memoization caches for 120fps canvas loop
  private decoratorEvalCacheSig = "";
  private decoratorEvalCache = new Map<string, CanvasNodeDecoratorResult[]>();
  private cardChipEvalCacheSig = "";
  private cardChipEvalCache = new Map<string, CanvasCardActionChipResult[]>();

  // Runtime fault circuit breaker
  private pluginHookErrorCounts = new Map<string, number>();
  static readonly MAX_HOOK_ERRORS_BEFORE_CIRCUIT_BREAK = 3;
  static readonly DEFAULT_ACTIVATION_TIMEOUT_MS = 5000;
  static readonly DEFAULT_HOOK_TIMEOUT_MS = 5000;

  constructor(env: PluginHostEnvironment) {
    this.env = env;
    this.events = new PluginEventBus((pluginId, slotName, err) =>
      this.recordPluginHookError(pluginId, slotName, err),
    );
    this.domMounter = new PluginDomMounter(
      env,
      this.slots,
      () => this.pluginRegistryVersion,
      (pluginId, slotName, err) => this.recordPluginHookError(pluginId, slotName, err),
    );
    const persisted = this.persistence.loadPersistedState();
    this.thirdPartyEnabled = persisted.thirdPartyEnabled;
  }

  /** Serializes async lifecycle transitions per plugin to prevent concurrent activation races */
  private enqueueLifecycleTask<T>(pluginId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.lifecycleLocks.get(pluginId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.lifecycleLocks.set(
      pluginId,
      next.finally(() => {
        if (this.lifecycleLocks.get(pluginId) === next) {
          this.lifecycleLocks.delete(pluginId);
        }
      }),
    );
    return next;
  }

  getSpotlightOwnerPluginId(): string | null {
    return this.spotlightOwnerPluginId;
  }

  getPluginSetting<T = unknown>(pluginId: string, key: string, fallback?: T): T {
    const rec = this.plugins.get(pluginId);
    return this.persistence.getPluginSetting(pluginId, rec?.definition.manifest, key, fallback);
  }

  setPluginSetting<T = unknown>(pluginId: string, key: string, value: T): T {
    const rec = this.plugins.get(pluginId);
    return this.persistence.setPluginSetting(
      pluginId,
      rec?.definition.manifest,
      key,
      value,
      () => {
        this.pluginRegistryVersion++;
        this.decoratorEvalCache.clear();
        this.cardChipEvalCache.clear();
        this.refreshActiveDynamicPanels(true);
        this.env.onSlotsChanged?.();
      },
    );
  }

  getPluginSettings(pluginId: string): Record<string, unknown> {
    const rec = this.plugins.get(pluginId);
    return this.persistence.getPluginSettings(pluginId, rec?.definition.manifest);
  }

  resetPluginSettings(pluginId: string, key?: string): Record<string, unknown> {
    const rec = this.plugins.get(pluginId);
    return this.persistence.resetPluginSettings(
      pluginId,
      rec?.definition.manifest,
      key,
      () => {
        this.pluginRegistryVersion++;
        this.decoratorEvalCache.clear();
        this.cardChipEvalCache.clear();
        this.refreshActiveDynamicPanels(true);
        this.env.onSlotsChanged?.();
      },
    );
  }

  getService<T = unknown>(serviceId: string): T | undefined {
    return this.slots.getService<T>(serviceId);
  }

  private recordPluginHookError(pluginId: string, slotName: string, err: unknown): void {
    const count = (this.pluginHookErrorCounts.get(pluginId) ?? 0) + 1;
    this.pluginHookErrorCounts.set(pluginId, count);
    const msg = err instanceof Error ? err.message : String(err);
    const rec = this.plugins.get(pluginId);
    if (rec && count >= KeystavePluginHost.MAX_HOOK_ERRORS_BEFORE_CIRCUIT_BREAK) {
      rec.error = `[Circuit Breaker] Fault in ${slotName}: ${msg}`;
      rec.state = "circuit-broken";
      if (rec.trustTier !== "builtin") {
        this.teardownAndCascadeStandbySync(pluginId, new Set(), "circuit-broken");
        this.notifyRegistryChanged();
      }
    }
  }

  private teardownAndCascadeStandbySync(
    pluginId: string,
    visiting: Set<string>,
    targetState: "circuit-broken" | "standby",
  ): void {
    if (visiting.has(pluginId)) return;
    visiting.add(pluginId);

    const rec = this.plugins.get(pluginId);
    if (!rec) return;

    // First cascade-suspend any active plugins that depend on `pluginId`
    for (const [otherId, otherRec] of this.plugins.entries()) {
      if (
        otherId !== pluginId &&
        otherRec.active &&
        otherRec.definition.manifest.dependencies?.includes(pluginId)
      ) {
        this.teardownAndCascadeStandbySync(otherId, visiting, "standby");
      }
    }

    if (this.spotlightOwnerPluginId === pluginId) {
      this.spotlightOwnerPluginId = null;
      this.env.setSpotlight(null);
    }
    this.domMounter.closePluginModals(pluginId);
    const store = this.activeDisposables.get(pluginId);
    if (store) {
      store.dispose();
      this.activeDisposables.delete(pluginId);
    }
    try {
      const res = rec.definition.deactivate?.();
      if (res && typeof (res as Promise<void>).catch === "function") {
        (res as Promise<void>).catch(() => {});
      }
    } catch {
      // Ignore deactivation errors during circuit breaker trip
    }
    rec.active = false;
    rec.state =
      targetState === "circuit-broken"
        ? "circuit-broken"
        : rec.enabled
          ? "standby"
          : "disabled";
  }

  savePersistedState(): void {
    this.persistence.savePersistedState(this.thirdPartyEnabled, this.plugins);
  }

  isThirdPartyEnabled(): boolean {
    return this.thirdPartyEnabled;
  }

  async setThirdPartyEnabled(enabled: boolean): Promise<void> {
    this.thirdPartyEnabled = enabled;
    if (!enabled) {
      for (const [id, rec] of this.plugins.entries()) {
        if (rec.trustTier === "third-party" && rec.active) {
          await this.deactivatePlugin(id);
          rec.state = rec.enabled ? "standby" : "disabled";
        }
      }
    } else {
      for (const [id, rec] of this.plugins.entries()) {
        if (rec.trustTier === "third-party" && rec.enabled && !rec.active) {
          await this.activatePlugin(id);
        }
      }
    }
    this.savePersistedState();
    this.notifyRegistryChanged();
  }

  getInstalledPlugins(): InstalledPluginRecord[] {
    return Array.from(this.plugins.values());
  }

  getPlugin(pluginId: string): InstalledPluginRecord | undefined {
    return this.plugins.get(pluginId);
  }

  onRegistryChange(cb: () => void): Disposable {
    return this.events.on("registryChange", cb);
  }

  private notifyRegistryChanged(): void {
    this.pluginRegistryVersion++;
    this.decoratorEvalCache.clear();
    this.cardChipEvalCache.clear();
    this.syncDynamicDomSlots();
    this.refreshActiveDynamicPanels(true);
    this.env.onSlotsChanged?.();
    this.events.emit("registryChange", undefined);
  }

  getRegistryVersion(): number {
    return this.pluginRegistryVersion;
  }

  /** Verifies and activates declared `manifest.dependencies` before activating `pluginId` */
  private async ensureDependenciesActive(
    pluginId: string,
    visiting = new Set<string>(),
  ): Promise<void> {
    const rec = this.plugins.get(pluginId);
    const deps = rec?.definition.manifest.dependencies ?? [];
    if (deps.length === 0) return;

    if (visiting.has(pluginId)) {
      throw new Error(`[Circular Dependency] Cycle detected involving plugin '${pluginId}'`);
    }
    visiting.add(pluginId);

    for (const depId of deps) {
      const depRec = this.plugins.get(depId);
      if (!depRec) {
        throw new Error(
          `[Missing Dependency] Plugin '${pluginId}' requires '${depId}', which is not installed`,
        );
      }
      if (!depRec.enabled) {
        throw new Error(
          `[Missing Dependency] Plugin '${pluginId}' requires '${depId}', which is currently disabled`,
        );
      }
      if (!depRec.active) {
        await this.activatePluginInternal(depId, new Set(visiting));
        if (!depRec.active) {
          throw new Error(
            `[Missing Dependency] Required dependency '${depId}' failed to activate for '${pluginId}'`,
          );
        }
      }
    }
  }

  private ensureDependenciesActiveSync(
    pluginId: string,
    visiting = new Set<string>(),
  ): void {
    const rec = this.plugins.get(pluginId);
    const deps = rec?.definition.manifest.dependencies ?? [];
    if (deps.length === 0) return;

    if (visiting.has(pluginId)) {
      throw new Error(`[Circular Dependency] Cycle detected involving plugin '${pluginId}'`);
    }
    visiting.add(pluginId);

    for (const depId of deps) {
      const depRec = this.plugins.get(depId);
      if (!depRec || !depRec.enabled || !depRec.active) {
        throw new Error(
          `[Missing Dependency] Plugin '${pluginId}' requires active dependency '${depId}'`,
        );
      }
    }
  }

  /** Registers a builtin/official core plugin definition synchronously when `activate` is synchronous */
  registerBuiltinPlugin(
    def: KeystavePluginDefinition,
    options?: { silent?: boolean },
  ): InstalledPluginRecord {
    const id = def.manifest.id;
    const persisted = this.persistence.loadPersistedState();
    const trustTier: PluginTrustTier =
      def.manifest.trustTier ?? (id.startsWith("builtin.") ? "builtin" : "official");
    const defaultEnabled =
      trustTier === "builtin" ? true : (def.manifest.defaultEnabled ?? true);
    const enabled =
      trustTier === "builtin" ? true : (persisted.enabledMap[id] ?? defaultEnabled);

    const prevRecord = this.plugins.get(id);
    if (prevRecord) {
      const prevStore = this.activeDisposables.get(id);
      if (prevStore) {
        prevStore.dispose();
        this.activeDisposables.delete(id);
      }
      try {
        void prevRecord.definition.deactivate?.();
      } catch {
        // Ignore deactivation errors
      }
      prevRecord.active = false;
      prevRecord.state = "disabled";
    }

    const canActivate =
      enabled && (trustTier !== "third-party" || this.thirdPartyEnabled);
    const record: InstalledPluginRecord = {
      definition: def,
      enabled,
      active: false,
      state: !enabled ? "disabled" : canActivate ? "activating" : "standby",
      trustTier,
      sourceUrl: def.manifest.sourceUrl,
      error: null,
    };
    this.plugins.set(id, record);

    if (canActivate) {
      const store = new DisposableStore();
      this.activeDisposables.set(id, store);
      const ctx = this.createPluginContext(def.manifest, store);
      try {
        this.ensureDependenciesActiveSync(id);
        const res = def.activate(ctx);
        if (res && typeof (res as Promise<void>).then === "function") {
          (res as Promise<void>)
            .then(() => {
              record.active = true;
              record.state = "active";
              this.savePersistedState();
              this.notifyRegistryChanged();
            })
            .catch((err) => {
              record.error = err instanceof Error ? err.message : String(err);
              record.active = false;
              record.state = "error";
              store.dispose();
              this.activeDisposables.delete(id);
              this.notifyRegistryChanged();
            });
        } else {
          record.active = true;
          record.state = "active";
        }
      } catch (err) {
        record.error = err instanceof Error ? err.message : String(err);
        record.active = false;
        record.state = "error";
        store.dispose();
        this.activeDisposables.delete(id);
      }
    }

    if (!options?.silent) {
      this.savePersistedState();
      this.notifyRegistryChanged();
    }
    return record;
  }

  /** Batch-registers multiple builtin/official plugins in topological dependency order and notifies the host once */
  registerBuiltinPlugins(defs: KeystavePluginDefinition[]): void {
    const byId = new Map<string, KeystavePluginDefinition>();
    for (const d of defs) byId.set(d.manifest.id, d);

    const visited = new Set<string>();
    const sorted: KeystavePluginDefinition[] = [];
    const visit = (def: KeystavePluginDefinition, stack: Set<string>) => {
      const id = def.manifest.id;
      if (visited.has(id)) return;
      if (stack.has(id)) {
        sorted.push(def);
        visited.add(id);
        return;
      }
      stack.add(id);
      for (const depId of def.manifest.dependencies ?? []) {
        const depDef = byId.get(depId);
        if (depDef && !visited.has(depId)) {
          visit(depDef, stack);
        }
      }
      stack.delete(id);
      visited.add(id);
      sorted.push(def);
    };

    for (const def of defs) {
      visit(def, new Set());
    }

    for (const def of sorted) {
      this.registerBuiltinPlugin(def, { silent: true });
    }
    this.savePersistedState();
    this.notifyRegistryChanged();
  }

  getDynamicEditorTokenRules(): EditorTokenRuleExtension[] {
    return Array.from(this.slots.editorTokenRules.values()).map((entry) => entry.ext);
  }

  async registerPlugin(
    definition: KeystavePluginDefinition,
    options?: {
      trustTier?: PluginTrustTier;
      sourceUrl?: string;
      cachedSource?: string;
      forceEnable?: boolean;
    },
  ): Promise<InstalledPluginRecord> {
    const id = definition.manifest.id;
    const persisted = this.persistence.loadPersistedState();
    const trustTier: PluginTrustTier =
      options?.trustTier ?? definition.manifest.trustTier ?? "official";

    if (trustTier === "third-party") {
      if (id.startsWith("builtin.")) {
        throw new Error(
          `[Security Violation] Third-party plugin '${id}' cannot use reserved 'builtin.*' namespace`,
        );
      }
      const existing = this.plugins.get(id);
      if (existing && (existing.trustTier === "builtin" || existing.trustTier === "official")) {
        throw new Error(
          `[Security Violation] Third-party plugin cannot overwrite ${existing.trustTier} plugin '${id}'`,
        );
      }
    }

    const defaultEnabled =
      trustTier === "builtin" ? true : (definition.manifest.defaultEnabled ?? true);
    const enabled =
      options?.forceEnable !== undefined
        ? options.forceEnable
        : trustTier === "builtin"
          ? true
          : (persisted.enabledMap[id] ?? defaultEnabled);

    const prevRecord = this.plugins.get(id);
    if (prevRecord) {
      await this.deactivatePlugin(id);
    }

    const existingUrlMeta = persisted.installedThirdPartyUrls.find((item) => item.id === id);
    const canActivate =
      enabled && (trustTier !== "third-party" || this.thirdPartyEnabled);
    const record: InstalledPluginRecord = {
      definition,
      enabled,
      active: false,
      state: !enabled ? "disabled" : canActivate ? "installed" : "standby",
      trustTier,
      sourceUrl: options?.sourceUrl ?? definition.manifest.sourceUrl,
      cachedSource:
        options?.cachedSource ?? prevRecord?.cachedSource ?? existingUrlMeta?.cachedSource,
      error: null,
    };
    this.plugins.set(id, record);

    if (canActivate) {
      await this.activatePlugin(id);
    }

    this.savePersistedState();
    this.notifyRegistryChanged();
    return record;
  }

  async setPluginEnabled(pluginId: string, enabled: boolean): Promise<boolean> {
    const rec = this.plugins.get(pluginId);
    if (!rec) return false;
    if (rec.trustTier === "builtin" && !enabled) {
      return false;
    }
    rec.enabled = enabled;
    if (enabled) {
      if (rec.trustTier === "third-party" && !this.thirdPartyEnabled) {
        rec.state = "standby";
        rec.error =
          this.env.getLang() === "zh"
            ? "请先开启「允许第三方插件」总开关"
            : "Enable 'Allow Third-Party Plugins' first";
        this.savePersistedState();
        this.notifyRegistryChanged();
        return false;
      }
      await this.activatePlugin(pluginId);
    } else {
      await this.deactivatePlugin(pluginId);
      rec.state = "disabled";
    }
    this.savePersistedState();
    this.notifyRegistryChanged();
    return !rec.error;
  }

  async reloadPlugin(pluginId: string): Promise<boolean> {
    const rec = this.plugins.get(pluginId);
    if (!rec) return false;
    if (rec.trustTier === "third-party" && rec.sourceUrl) {
      try {
        await this.loadPluginFromUrl(rec.sourceUrl, {
          forceEnable: rec.enabled,
          cachedSource: rec.cachedSource,
          forceRefetch: true,
        });
        return true;
      } catch (err) {
        rec.error = err instanceof Error ? err.message : String(err);
        rec.state = "error";
        this.notifyRegistryChanged();
        return false;
      }
    }
    await this.deactivatePlugin(pluginId);
    if (rec.enabled) {
      await this.activatePlugin(pluginId);
    }
    this.notifyRegistryChanged();
    return !rec.error;
  }

  async uninstallPlugin(pluginId: string): Promise<boolean> {
    const rec = this.plugins.get(pluginId);
    if (!rec || rec.trustTier === "builtin") return false;
    await this.deactivatePlugin(pluginId);
    this.plugins.delete(pluginId);
    this.pluginHookErrorCounts.delete(pluginId);
    this.persistence.purgePluginStorage(pluginId);
    this.persistence.removePersistedPluginEntry(pluginId);

    this.notifyRegistryChanged();
    return true;
  }

  private async activatePlugin(pluginId: string): Promise<void> {
    return this.enqueueLifecycleTask(pluginId, () =>
      this.activatePluginInternal(pluginId, new Set()),
    );
  }

  private async activatePluginInternal(
    pluginId: string,
    visitingDeps: Set<string>,
  ): Promise<void> {
    const rec = this.plugins.get(pluginId);
    if (!rec || rec.active) return;

    rec.state = "activating";
    rec.error = null;
    this.pluginHookErrorCounts.delete(pluginId);

    const store = new DisposableStore();
    this.activeDisposables.set(pluginId, store);

    const ctx = this.createPluginContext(rec.definition.manifest, store);
    try {
      await this.ensureDependenciesActive(pluginId, visitingDeps);
      const timeoutMs =
        rec.definition.manifest.activationTimeoutMs ??
        KeystavePluginHost.DEFAULT_ACTIVATION_TIMEOUT_MS;
      await runWithTimeout(
        rec.definition.activate(ctx),
        timeoutMs,
        `[Activation Timeout] Plugin '${pluginId}' exceeded ${timeoutMs}ms activation timeout`,
      );
      rec.active = true;
      rec.state = "active";
      await this.activateReadyStandbyDependents(visitingDeps);
    } catch (err) {
      rec.error = err instanceof Error ? err.message : String(err);
      rec.active = false;
      rec.state = "error";
      this.domMounter.closePluginModals(pluginId);
      store.dispose();
      this.activeDisposables.delete(pluginId);
      console.error(`[KeystavePluginHost] Failed to activate plugin '${pluginId}':`, err);
    }
  }

  /**
   * Automatically cascade-activates any enabled plugins in `"standby"` whose declared
   * `manifest.dependencies` have all become active.
   */
  private async activateReadyStandbyDependents(visitingDeps: Set<string>): Promise<void> {
    for (const [otherId, otherRec] of this.plugins.entries()) {
      if (
        !otherRec.enabled ||
        otherRec.active ||
        otherRec.state !== "standby" ||
        visitingDeps.has(otherId)
      ) {
        continue;
      }
      if (otherRec.trustTier === "third-party" && !this.thirdPartyEnabled) {
        continue;
      }
      const deps = otherRec.definition.manifest.dependencies ?? [];
      if (deps.length === 0) continue;
      const allDepsActive = deps.every((depId) => {
        const depRec = this.plugins.get(depId);
        return Boolean(depRec?.enabled && depRec?.active);
      });
      if (allDepsActive) {
        await this.activatePluginInternal(otherId, new Set(visitingDeps));
      }
    }
  }

  private async deactivatePlugin(pluginId: string): Promise<void> {
    return this.enqueueLifecycleTask(pluginId, () =>
      this.deactivatePluginInternal(pluginId, new Set()),
    );
  }

  private async deactivatePluginInternal(
    pluginId: string,
    visiting = new Set<string>(),
  ): Promise<void> {
    if (visiting.has(pluginId)) return;
    visiting.add(pluginId);

    const rec = this.plugins.get(pluginId);
    if (!rec) return;

    // Cascade-deactivate any active plugins that depend on `pluginId`
    for (const [otherId, otherRec] of this.plugins.entries()) {
      if (
        otherId !== pluginId &&
        otherRec.active &&
        otherRec.definition.manifest.dependencies?.includes(pluginId)
      ) {
        await this.deactivatePluginInternal(otherId, visiting);
      }
    }

    rec.state = "deactivating";

    if (this.spotlightOwnerPluginId === pluginId) {
      this.spotlightOwnerPluginId = null;
      this.env.setSpotlight(null);
    }
    this.domMounter.closePluginModals(pluginId);

    const store = this.activeDisposables.get(pluginId);
    if (store) {
      store.dispose();
      this.activeDisposables.delete(pluginId);
    }
    if (rec.definition.deactivate) {
      const timeoutMs =
        rec.definition.manifest.activationTimeoutMs ??
        KeystavePluginHost.DEFAULT_ACTIVATION_TIMEOUT_MS;
      try {
        await runWithTimeout(
          rec.definition.deactivate(),
          timeoutMs,
          `[Deactivation Timeout] Plugin '${pluginId}' exceeded ${timeoutMs}ms deactivation timeout`,
        );
      } catch (err) {
        console.warn(`[KeystavePluginHost] Error during deactivate of '${pluginId}':`, err);
      }
    }
    rec.active = false;
    rec.state = rec.error ? "error" : rec.enabled ? "standby" : "disabled";
  }

  private createPluginContext(
    manifest: KeystavePluginManifest,
    store: DisposableStore,
  ): PluginContext {
    const pluginId = manifest.id;
    const host = this;

    const assertActiveContext = (actionName: string) => {
      if (store.disposed) {
        throw new Error(
          `[Context Disposed] Plugin '${pluginId}' attempted '${actionName}' after its context was disposed`,
        );
      }
    };

    const canvasBridge: CanvasBridge = {
      getSelectedNodeIds: () => host.env.getSelectedNodeIds(),
      getHoveredNodeId: () => host.env.getHoveredNodeId(),
      getViewportState: () => host.env.getViewportState(),
      focusNode: (nodeId, options) => {
        assertActiveContext("canvas.focusNode");
        host.env.focusNode(nodeId, options);
      },
      focusTerritory: (caseId) => {
        assertActiveContext("canvas.focusTerritory");
        host.env.focusTerritory(caseId);
      },
      selectNodes: (nodeIds, options) => {
        assertActiveContext("canvas.selectNodes");
        host.env.selectNodes(nodeIds, options);
      },
      pulseNodes: (nodeIds, colorHex) => {
        assertActiveContext("canvas.pulseNodes");
        host.env.pulseNodes(nodeIds, colorHex);
      },
      setSpotlight: (nodeIds) => {
        assertActiveContext("canvas.setSpotlight");
        host.decoratorEvalCache.clear();
        host.cardChipEvalCache.clear();
        if (!nodeIds) {
          if (host.spotlightOwnerPluginId === null || host.spotlightOwnerPluginId === pluginId) {
            host.spotlightOwnerPluginId = null;
            host.env.setSpotlight(null);
          }
          return;
        }
        const cleanSet = new Set<string>();
        for (const id of nodeIds) {
          cleanSet.add(id.replace(/^#/, ""));
        }
        host.spotlightOwnerPluginId = pluginId;
        host.env.setSpotlight(cleanSet);
      },
      getSpotlight: () => host.env.getSpotlight(),
      isSpotlightOwner: () =>
        !store.disposed &&
        host.spotlightOwnerPluginId === pluginId &&
        host.env.getSpotlight() !== null,
      setViewportDimension: (mode) => {
        assertActiveContext("canvas.setViewportDimension");
        host.env.setViewportDimension(mode);
      },
      setLayoutAlgorithm: (algoId) => {
        assertActiveContext("canvas.setLayoutAlgorithm");
        host.env.setLayoutAlgorithm(algoId);
      },
      onNodeSelect: (cb) => host.events.on("nodeSelect", cb, store, pluginId),
      onNodeHover: (cb) => host.events.on("nodeHover", cb, store, pluginId),
      onTerritoryClick: (cb) => host.events.on("territoryClick", cb, store, pluginId),
      onCameraDimensionChange: (cb) =>
        host.events.on("cameraDimensionChange", cb, store, pluginId),
      onTemporalChange: (cb) => host.events.on("temporalChange", cb, store, pluginId),
      onGraphChange: (cb) => host.events.on("graphChange", cb, store, pluginId),
    };

    const assertEditorWriteCapability = (actionName: string) => {
      assertActiveContext(`editor.${actionName}`);
      if (
        manifest.trustTier === "third-party" &&
        !manifest.slots.some(
          (s) =>
            s === "editor.headerAction" ||
            s === "command" ||
            s === "agent.tool" ||
            s === "agent.slashCommand",
        )
      ) {
        throw new Error(
          `[Capability Denied] Third-party plugin '${pluginId}' cannot ${actionName} without declaring 'editor.headerAction', 'command', or 'agent.tool' in manifest.slots`,
        );
      }
    };

    const editorBridge: EditorBridge = {
      getActiveFile: () => {
        const snap = host.env.getSnapshot();
        const content = host.env.getLiveActiveFileContent
          ? host.env.getLiveActiveFileContent()
          : (snap.active_file_content ?? "");
        return {
          relPath: snap.active_file_path ?? "",
          content,
        };
      },
      openFile: (relPath, options) => {
        assertActiveContext("editor.openFile");
        return host.env.openFile(relPath, options);
      },
      scrollToNode: (nodeId) => {
        assertActiveContext("editor.scrollToNode");
        host.env.scrollToNode(nodeId);
      },
      replaceActiveFileBody: (newBodyOrFullMarkdown) => {
        assertEditorWriteCapability("mutate active file");
        return host.env.replaceActiveFileBody
          ? host.env.replaceActiveFileBody(newBodyOrFullMarkdown)
          : false;
      },
      insertTextAtCursor: (text) => {
        assertEditorWriteCapability("insert text");
        return host.env.insertTextAtCursor ? host.env.insertTextAtCursor(text) : false;
      },
    };

    const agentBridge: AgentBridge = {
      openCopilotWithPrompt: (prompt) => {
        assertActiveContext("agent.openCopilotWithPrompt");
        host.env.openCopilotWithPrompt(prompt);
      },
    };

    const vaultBridge = createVaultBridge(
      () => host.env.getSnapshot(),
      () => host.env.getLang(),
    );

    const uiFactory: UiPrimitiveFactory = {
      showToast: (message, badge) => {
        assertActiveContext("ui.showToast");
        host.env.showToast(message, badge);
      },
      openModal: (options) => {
        assertActiveContext("ui.openModal");
        host.domMounter.openPluginCustomModal(pluginId, options);
      },
      activateSidebarTab: (tabId) => {
        assertActiveContext("ui.activateSidebarTab");
        host.env.activateSidebarTab(tabId);
      },
      activateBottomDockTab: (tabId, expandLayer2) => {
        assertActiveContext("ui.activateBottomDockTab");
        host.env.activateBottomDockTab(tabId, expandLayer2);
      },
      activateRightDrawerTab: (tabId, expandMode) => {
        assertActiveContext("ui.activateRightDrawerTab");
        host.env.activateRightDrawerTab(tabId, expandMode);
      },
      refreshPanels: () => host.refreshActiveDynamicPanels(true),
      renderIcon: (icon) => resolvePluginIconSvg(icon),
      primitives: {
        renderBadgeHtml: renderShadcnBadgeHtml,
        renderButtonHtml: renderShadcnButtonHtml,
        renderCardHtml: renderShadcnCardHtml,
        renderInputHtml: renderShadcnInputHtml,
        renderSwitchHtml: renderShadcnSwitchHtml,
      },
    };

    const scopedStorage = host.persistence.createScopedStorage(pluginId, store);

    const settingsBridge: PluginSettingsBridge = {
      get: <T = unknown>(key: string, fallback?: T): T =>
        host.getPluginSetting<T>(pluginId, key, fallback),
      set: <T = unknown>(key: string, value: T): void => {
        assertActiveContext("settings.set");
        host.setPluginSetting<T>(pluginId, key, value);
      },
      reset: (key?: string): void => {
        assertActiveContext("settings.reset");
        host.resetPluginSettings(pluginId, key);
      },
      getAll: () => host.getPluginSettings(pluginId),
      onChange: (cb) => host.persistence.onSettingChange(pluginId, store, cb),
    };

    return {
      pluginId,
      manifest,
      subscriptions: store,
      canvas: canvasBridge,
      editor: editorBridge,
      agent: agentBridge,
      vault: vaultBridge,
      ui: uiFactory,
      storage: scopedStorage,
      settings: settingsBridge,
      getSnapshot: () => host.env.getSnapshot(),
      getLang: () => host.env.getLang(),

      registerService: <T = unknown>(serviceId: string, implementation: T) =>
        host.slots.registerService(pluginId, store, serviceId, implementation),
      getService: <T = unknown>(serviceId: string): T | undefined =>
        host.slots.getService<T>(serviceId),

      registerSidebarTab: (ext) =>
        host.slots.registerSlot(manifest, store, "sidebar.tab", ext.id, ext, (id) =>
          host.domMounter.unmountDynamicSidebarTabDom(id),
        ),
      registerSidebarHeaderAction: (ext) =>
        host.slots.registerSlot(manifest, store, "sidebar.headerAction", ext.id, ext),
      registerBottomDockTab: (ext) =>
        host.slots.registerSlot(manifest, store, "bottomDock.tab", ext.id, ext, (id) =>
          host.domMounter.unmountDynamicBottomDockTabDom(id),
        ),
      registerRightDrawerTab: (ext) =>
        host.slots.registerSlot(manifest, store, "rightDrawer.tab", ext.id, ext, (id) =>
          host.domMounter.unmountDynamicRightDrawerTabDom(id),
        ),
      registerCanvasDecorator: (ext) =>
        host.slots.registerSlot(manifest, store, "canvas.decorator", ext.id, ext),
      registerCardActionChip: (ext) =>
        host.slots.registerSlot(manifest, store, "canvas.cardChip", ext.id, ext),
      registerCanvasOverlay: (ext) =>
        host.slots.registerSlot(manifest, store, "canvas.overlay", ext.id, ext),
      registerLayoutAlgorithm: (ext) =>
        host.slots.registerSlot(manifest, store, "canvas.layout", ext.id, ext),
      registerCanvasToolbarItem: (ext) =>
        host.slots.registerSlot(manifest, store, "canvas.toolbar", ext.id, ext),
      registerOverviewKpi: (ext) =>
        host.slots.registerSlot(manifest, store, "overview.kpi", ext.id, ext),
      registerEditorTokenRule: (ext) =>
        host.slots.registerSlot(manifest, store, "editor.tokenRule", ext.id, ext),
      registerDocHeaderAction: (ext) =>
        host.slots.registerSlot(manifest, store, "editor.headerAction", ext.id, ext),
      registerAgentTool: (ext) =>
        host.slots.registerSlot(manifest, store, "agent.tool", ext.name, ext),
      registerSlashCommand: (ext) => {
        const cleanCmd = ext.command.startsWith("/") ? ext.command : `/${ext.command}`;
        return host.slots.registerSlot(
          manifest,
          store,
          "agent.slashCommand",
          cleanCmd,
          { ...ext, command: cleanCmd },
        );
      },
      registerCommand: (ext) =>
        host.slots.registerSlot(manifest, store, "command", ext.id, ext),
    };
  }

  // ── Event Dispatchers ──

  emitNodeSelect(selectedIds: string[], focusedNode: NodeSpatialLayout | null): void {
    this.events.emit("nodeSelect", { selectedNodeIds: selectedIds, focusedNode });
  }

  emitNodeHover(node: NodeSpatialLayout | null): void {
    this.events.emit("nodeHover", node);
  }

  emitTerritoryClick(territory: { caseId: string; relPath: string }): void {
    this.events.emit("territoryClick", territory);
  }

  emitCameraDimensionChange(mode: "2d" | "3d"): void {
    this.events.emit("cameraDimensionChange", mode);
  }

  emitTemporalChange(scrubberTimestamp: string): void {
    this.events.emit("temporalChange", scrubberTimestamp);
  }

  emitGraphChange(snapshot: WorkbenchSnapshot): void {
    this.events.emit("graphChange", snapshot);
    this.refreshActiveDynamicPanels();
  }

  // ── Evaluation Hooks (120fps Memoized + Fault Circuit Breaker) ──

  evaluateNodeDecorators(node: NodeSpatialLayout): CanvasNodeDecoratorResult[] {
    if (this.slots.canvasDecorators.size === 0) return [];
    const snap = this.env.getSnapshot();
    const lang = this.env.getLang();
    const sig = `${this.pluginRegistryVersion}|${computeSnapshotCacheSignature(snap, lang)}`;
    if (this.decoratorEvalCacheSig !== sig) {
      this.decoratorEvalCacheSig = sig;
      this.decoratorEvalCache.clear();
    }
    const cacheKey = `${node.node_id}|${node.branch_id ?? "main"}|${node.status}`;
    const cached = this.decoratorEvalCache.get(cacheKey);
    if (cached) return cached;

    const results: CanvasNodeDecoratorResult[] = [];
    for (const { pluginId, ext } of Array.from(this.slots.canvasDecorators.values())) {
      try {
        const res = ext.evaluate(node, snap, lang);
        this.pluginHookErrorCounts.delete(pluginId);
        if (res) results.push(res);
      } catch (err) {
        this.recordPluginHookError(pluginId, "canvas.decorator", err);
      }
    }
    this.decoratorEvalCache.set(cacheKey, results);
    return results;
  }

  evaluateCardActionChips(node: NodeSpatialLayout): CanvasCardActionChipResult[] {
    if (this.slots.cardActionChips.size === 0) return [];
    const snap = this.env.getSnapshot();
    const lang = this.env.getLang();
    const sig = `${this.pluginRegistryVersion}|${computeSnapshotCacheSignature(snap, lang)}`;
    if (this.cardChipEvalCacheSig !== sig) {
      this.cardChipEvalCacheSig = sig;
      this.cardChipEvalCache.clear();
    }
    const cacheKey = `${node.node_id}|${node.branch_id ?? "main"}|${node.status}`;
    const cached = this.cardChipEvalCache.get(cacheKey);
    if (cached) return cached;

    const results: CanvasCardActionChipResult[] = [];
    for (const { pluginId, ext } of Array.from(this.slots.cardActionChips.values())) {
      try {
        const res = ext.evaluate(node, snap, lang);
        this.pluginHookErrorCounts.delete(pluginId);
        if (res) {
          const origOnClick = res.onClick;
          results.push({
            ...res,
            onClick: (clickedNode: NodeSpatialLayout) => {
              try {
                const clickRes = origOnClick(clickedNode) as unknown;
                if (clickRes && typeof (clickRes as Promise<void>).catch === "function") {
                  (clickRes as Promise<void>).catch((err) => {
                    this.recordPluginHookError(pluginId, "canvas.cardChip", err);
                  });
                }
              } catch (err) {
                this.recordPluginHookError(pluginId, "canvas.cardChip", err);
              }
            },
          });
        }
      } catch (err) {
        this.recordPluginHookError(pluginId, "canvas.cardChip", err);
      }
    }
    this.cardChipEvalCache.set(cacheKey, results);
    return results;
  }

  evaluateOverviewKpis(): Array<{
    id: string;
    label: string;
    value: string;
    subtext?: string;
    tone: "default" | "active" | "warning" | "danger";
    onClick?: () => void;
  }> {
    if (this.slots.overviewKpis.size === 0) return [];
    const snap = this.env.getSnapshot();
    const lang = this.env.getLang();
    const results: Array<{
      id: string;
      label: string;
      value: string;
      subtext?: string;
      tone: "default" | "active" | "warning" | "danger";
      onClick?: () => void;
    }> = [];
    for (const { pluginId, ext } of Array.from(this.slots.overviewKpis.values())) {
      try {
        const evaluated = ext.evaluate(snap, lang);
        this.pluginHookErrorCounts.delete(pluginId);
        if (evaluated) {
          const origOnClick = evaluated.onClick;
          results.push({
            id: ext.id,
            label: resolveLocalizedText(ext.label, lang),
            value: evaluated.value,
            subtext: evaluated.subtext,
            tone: evaluated.tone ?? "default",
            onClick: origOnClick
              ? () => {
                  try {
                    origOnClick();
                  } catch (err) {
                    this.recordPluginHookError(pluginId, "overview.kpi", err);
                  }
                }
              : undefined,
          });
        }
      } catch (err) {
        this.recordPluginHookError(pluginId, "overview.kpi", err);
      }
    }
    return results;
  }

  evaluateLayoutOffsets(
    algoId: string,
    params: { nodes: NodeSpatialLayout[]; edges: SceneEdge[]; mode: "2d" | "3d" },
  ): Map<string, { dx: number; dy: number }> | null {
    const entry = this.slots.layoutAlgorithms.get(algoId);
    if (!entry) return null;
    try {
      const res = entry.ext.computeNodeOffsets(params);
      this.pluginHookErrorCounts.delete(entry.pluginId);
      return res;
    } catch (err) {
      this.recordPluginHookError(entry.pluginId, "canvas.layout", err);
      return null;
    }
  }

  async executeAgentTool(
    toolName: string,
    params: Record<string, unknown> = {},
    timeoutMs = KeystavePluginHost.DEFAULT_HOOK_TIMEOUT_MS,
  ): Promise<{ executed: boolean; pluginId?: string; output: unknown; error?: string }> {
    const entry = this.slots.agentTools.get(toolName);
    if (!entry) return { executed: false, output: null };
    const snap = this.env.getSnapshot();
    try {
      const out = await runWithTimeout(
        entry.ext.execute(params, snap),
        timeoutMs,
        `[Tool Timeout] Agent tool '${toolName}' in '${entry.pluginId}' exceeded ${timeoutMs}ms`,
      );
      this.pluginHookErrorCounts.delete(entry.pluginId);
      return { executed: true, pluginId: entry.pluginId, output: out };
    } catch (err) {
      this.recordPluginHookError(entry.pluginId, "agent.tool", err);
      const msg = err instanceof Error ? err.message : String(err);
      return { executed: true, pluginId: entry.pluginId, output: null, error: msg };
    }
  }

  async executeSlashCommand(
    command: string,
    args = "",
    timeoutMs = KeystavePluginHost.DEFAULT_HOOK_TIMEOUT_MS,
  ): Promise<{ executed: boolean; pluginId?: string; output: unknown; error?: string }> {
    const cleanTarget = command.trim().replace(/^\//, "").toLowerCase();
    if (!cleanTarget) return { executed: false, output: null };

    let matchedEntry: { pluginId: string; ext: { command: string; execute: (a: string, s: WorkbenchSnapshot) => string | Promise<string> } } | null = null;
    for (const [cmdKey, entry] of this.slots.slashCommands.entries()) {
      if (cmdKey.replace(/^\//, "").toLowerCase() === cleanTarget) {
        matchedEntry = entry;
        break;
      }
    }
    if (!matchedEntry) return { executed: false, output: null };

    const snap = this.env.getSnapshot();
    try {
      const out = await runWithTimeout(
        matchedEntry.ext.execute(args, snap),
        timeoutMs,
        `[SlashCommand Timeout] Command '/${cleanTarget}' in '${matchedEntry.pluginId}' exceeded ${timeoutMs}ms`,
      );
      this.pluginHookErrorCounts.delete(matchedEntry.pluginId);
      return { executed: true, pluginId: matchedEntry.pluginId, output: out };
    } catch (err) {
      this.recordPluginHookError(matchedEntry.pluginId, "agent.slashCommand", err);
      const msg = err instanceof Error ? err.message : String(err);
      return { executed: true, pluginId: matchedEntry.pluginId, output: null, error: msg };
    }
  }

  executeCommand(commandId: string): boolean {
    const entry = this.slots.commands.get(commandId);
    if (!entry) return false;
    try {
      const res = entry.ext.run() as unknown;
      if (res && typeof (res as Promise<void>).then === "function") {
        (res as Promise<void>)
          .then(() => {
            this.pluginHookErrorCounts.delete(entry.pluginId);
          })
          .catch((err) => {
            this.recordPluginHookError(entry.pluginId, "command", err);
            console.warn(`[KeystavePluginHost] Async error running command '${commandId}':`, err);
          });
      } else {
        this.pluginHookErrorCounts.delete(entry.pluginId);
      }
      return true;
    } catch (err) {
      this.recordPluginHookError(entry.pluginId, "command", err);
      console.warn(`[KeystavePluginHost] Error running command '${commandId}':`, err);
      return false;
    }
  }

  matchAndExecuteShortcut(ev: {
    key: string;
    code?: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
  }): boolean {
    const normalizeShortcut = (raw: string): string => {
      const parts = raw
        .toLowerCase()
        .split("+")
        .map((p) => p.trim())
        .filter(Boolean);
      const mods: string[] = [];
      let mainKey = "";
      for (const p of parts) {
        if (p === "cmd" || p === "meta" || p === "ctrl" || p === "mod") {
          if (!mods.includes("mod")) mods.push("mod");
        } else if (p === "alt" || p === "opt" || p === "option") {
          if (!mods.includes("alt")) mods.push("alt");
        } else if (p === "shift") {
          if (!mods.includes("shift")) mods.push("shift");
        } else {
          mainKey = p;
        }
      }
      mods.sort();
      return [...mods, mainKey].join("+");
    };

    const normalizeCodeToKey = (code?: string): string => {
      if (!code) return "";
      if (/^Key[A-Z]$/i.test(code)) return code.slice(3).toLowerCase();
      if (/^Digit[0-9]$/i.test(code)) return code.slice(5);
      const codeMap: Record<string, string> = {
        Backslash: "\\",
        Slash: "/",
        Period: ".",
        Comma: ",",
        Minus: "-",
        Equal: "=",
        BracketLeft: "[",
        BracketRight: "]",
        Semicolon: ";",
        Quote: "'",
        Backquote: "`",
        Space: "space",
        Enter: "enter",
        Escape: "escape",
      };
      return codeMap[code] ?? "";
    };

    const evMods: string[] = [];
    if (ev.metaKey || ev.ctrlKey) evMods.push("mod");
    if (ev.altKey) evMods.push("alt");
    if (ev.shiftKey) evMods.push("shift");
    evMods.sort();

    const candidateKeys = new Set<string>();
    const rawKey = (ev.key || "").toLowerCase();
    if (rawKey) candidateKeys.add(rawKey);
    const codeKey = normalizeCodeToKey(ev.code);
    if (codeKey) candidateKeys.add(codeKey);

    const evSigs = new Set<string>();
    for (const k of candidateKeys) {
      evSigs.add([...evMods, k].join("+"));
    }

    for (const { pluginId, ext } of this.slots.commands.values()) {
      if (ext.shortcut && evSigs.has(normalizeShortcut(ext.shortcut))) {
        try {
          const res = ext.run() as unknown;
          if (res && typeof (res as Promise<void>).then === "function") {
            (res as Promise<void>)
              .then(() => {
                this.pluginHookErrorCounts.delete(pluginId);
              })
              .catch((err) => {
                this.recordPluginHookError(pluginId, "command", err);
                console.warn(
                  `[KeystavePluginHost] Async error running shortcut command '${ext.id}':`,
                  err,
                );
              });
          } else {
            this.pluginHookErrorCounts.delete(pluginId);
          }
          return true;
        } catch (err) {
          this.recordPluginHookError(pluginId, "command", err);
          console.warn(`[KeystavePluginHost] Error running shortcut command '${ext.id}':`, err);
          return false;
        }
      }
    }
    for (const { ext } of this.slots.rightDrawerTabs.values()) {
      if (ext.shortcut && evSigs.has(normalizeShortcut(ext.shortcut))) {
        this.env.activateRightDrawerTab(ext.id);
        return true;
      }
    }
    return false;
  }

  drawCanvasOverlays(layer: "under-nodes" | "over-nodes", params: CanvasOverlayDrawParams): void {
    if (this.slots.canvasOverlays.size === 0) return;
    for (const { pluginId, ext } of Array.from(this.slots.canvasOverlays.values())) {
      if (ext.layer !== layer) continue;
      try {
        params.ctx.save();
        ext.draw(params);
        params.ctx.restore();
        this.pluginHookErrorCounts.delete(pluginId);
      } catch (err) {
        params.ctx.restore();
        this.recordPluginHookError(pluginId, "canvas.overlay", err);
      }
    }
  }

  // ── DOM Slot Mounting Delegation & Tab Lifecycle Isolation ──

  notifyTabLifecycle(
    slot: "sidebar.tab" | "bottomDock.tab" | "rightDrawer.tab",
    tabId: string,
    event: "open" | "activate" | "close",
  ): void {
    const map = this.slots.getSlotMap(slot);
    const entry = map.get(tabId) as
      | {
          pluginId: string;
          ext: { onOpen?: () => void; onActivate?: () => void; onClose?: () => void };
        }
      | undefined;
    if (!entry) return;
    const fn =
      event === "open"
        ? entry.ext.onOpen
        : event === "activate"
          ? entry.ext.onActivate
          : entry.ext.onClose;
    if (!fn) return;
    try {
      fn.call(entry.ext);
      this.pluginHookErrorCounts.delete(entry.pluginId);
    } catch (err) {
      this.recordPluginHookError(entry.pluginId, slot, err);
    }
  }

  syncDynamicDomSlots(): void {
    this.domMounter.syncDynamicDomSlots();
  }

  refreshActiveDynamicPanels(force = false): void {
    if (force) {
      this.decoratorEvalCache.clear();
      this.cardChipEvalCache.clear();
    }
    this.domMounter.refreshActiveDynamicPanels(force);
  }

  // ── Third-Party URL Loading & Persistence Restoration ──

  async loadPluginFromUrl(
    rawUrl: string,
    options?: { forceEnable?: boolean; cachedSource?: string; forceRefetch?: boolean },
  ): Promise<InstalledPluginRecord> {
    const trimmedUrl = rawUrl.trim();
    if (!trimmedUrl) {
      throw new Error(
        this.env.getLang() === "zh"
          ? "请输入有效的插件链接 URL"
          : "Please enter a valid plugin URL",
      );
    }

    if (!this.thirdPartyEnabled) {
      throw new Error(
        this.env.getLang() === "zh"
          ? "请先在上方开启「允许加载第三方插件」开关"
          : "Please enable 'Allow Third-Party Plugins' first",
      );
    }

    const { definition, sourceCodeToCache } = await resolveOrFetchPluginFromUrl(
      trimmedUrl,
      this.env.getLang(),
      options?.cachedSource,
      options?.forceRefetch ?? false,
    );

    return this.registerPlugin(definition, {
      trustTier: "third-party",
      sourceUrl: trimmedUrl,
      cachedSource: sourceCodeToCache,
      forceEnable: options?.forceEnable ?? true,
    });
  }

  exposeGlobalPluginSdk(): void {
    exposeGlobalPluginSdk();
  }

  async restorePersistedThirdPartyPlugins(): Promise<void> {
    const state = this.persistence.loadPersistedState();
    if (!state.installedThirdPartyUrls.length) return;

    type ResolvedEntry = {
      id: string;
      url: string;
      cachedSource?: string;
      forceEnable: boolean;
      def: KeystavePluginDefinition;
    };
    const resolvedEntries: ResolvedEntry[] = [];
    const byId = new Map<string, ResolvedEntry>();

    for (const item of state.installedThirdPartyUrls) {
      if (this.plugins.has(item.id)) continue;
      try {
        const presetDef = resolvePresetUrlPluginDefinition(item.url);
        if (presetDef) {
          const entry: ResolvedEntry = {
            id: presetDef.manifest.id,
            url: item.url,
            cachedSource: item.cachedSource,
            forceEnable: state.enabledMap[presetDef.manifest.id] ?? state.enabledMap[item.id] ?? true,
            def: presetDef,
          };
          resolvedEntries.push(entry);
          byId.set(entry.id, entry);
        } else if (item.cachedSource) {
          const def = await evaluatePluginSourceCode(item.cachedSource, item.url);
          def.manifest.sourceUrl = item.url;
          def.manifest.trustTier = "third-party";
          const entry: ResolvedEntry = {
            id: def.manifest.id,
            url: item.url,
            cachedSource: item.cachedSource,
            forceEnable: state.enabledMap[def.manifest.id] ?? state.enabledMap[item.id] ?? true,
            def,
          };
          resolvedEntries.push(entry);
          byId.set(entry.id, entry);
        }
      } catch (err) {
        console.warn(`[KeystavePluginHost] Could not restore third-party plugin '${item.id}':`, err);
      }
    }

    // Topologically sort restored third-party plugins by `manifest.dependencies`
    const visited = new Set<string>();
    const sorted: ResolvedEntry[] = [];
    const visit = (entry: ResolvedEntry, stack: Set<string>) => {
      if (visited.has(entry.id)) return;
      if (stack.has(entry.id)) {
        sorted.push(entry);
        visited.add(entry.id);
        return;
      }
      stack.add(entry.id);
      for (const depId of entry.def.manifest.dependencies ?? []) {
        const depEntry = byId.get(depId);
        if (depEntry && !visited.has(depId)) {
          visit(depEntry, stack);
        }
      }
      stack.delete(entry.id);
      visited.add(entry.id);
      sorted.push(entry);
    };

    for (const entry of resolvedEntries) {
      visit(entry, new Set());
    }

    for (const entry of sorted) {
      try {
        await this.registerPlugin(entry.def, {
          trustTier: "third-party",
          sourceUrl: entry.url,
          cachedSource: entry.cachedSource,
          forceEnable: entry.forceEnable,
        });
      } catch (err) {
        console.warn(`[KeystavePluginHost] Could not register third-party plugin '${entry.id}':`, err);
      }
    }
  }
}
