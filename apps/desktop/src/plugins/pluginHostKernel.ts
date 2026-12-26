import {
  renderShadcnBadgeHtml,
  renderShadcnButtonHtml,
  renderShadcnCardHtml,
  renderShadcnInputHtml,
  renderShadcnSwitchHtml,
} from "../shadcnPrimitives.ts";
import { matchesScope, projectScope } from "../workbench/core/projectScope.ts";
import type { NodeSpatialLayout, SceneEdge, WorkbenchSnapshot } from "../types.ts";
import {
  type AgentBridge,
  type BottomDockUiState,
  type CanvasBridge,
  type CanvasCardActionChipResult,
  type CanvasNodeDecoratorResult,
  type CommandExtension,
  type Disposable,
  DisposableStore,
  type EditorBridge,
  type EditorTokenRuleExtension,
  type ExportedVaultArtifact,
  type HoldBottomDockOpenOptions,
  type ImportedSourceDraft,
  type InstalledPluginRecord,
  type KeystavePluginDefinition,
  type KeystavePluginManifest,
  type LintRuleFinding,
  type PluginActivationEvent,
  type PluginContext,
  type PluginHostEnvironment,
  type PluginLifecycleState,
  type PluginSettingsBridge,
  type PluginSlotKind,
  type PluginSlotTypeMap,
  type PluginStorageScopeOptions,
  type RecallSeedCandidate,
  type RecallSeedQueryContext,
  type SetBottomDockOpenOptions,
  type SourceImporterInput,
  type UiPrimitiveFactory,
  computeSnapshotCacheSignature,
  resolveLocalizedText,
  resolvePluginIconSvg,
} from "./pluginContracts.ts";
import { PluginDomMounter } from "./pluginDomMounter.ts";
import { PluginPersistenceStore } from "./pluginPersistenceStore.ts";
import {
  PluginEventBus,
  PluginSlotRegistry,
  type SlotEntry,
  isValidPluginSlotKind,
} from "./pluginSlotRegistry.ts";
import { createVaultBridge } from "./vaultGraphIndex.ts";

// ============================================================================
// `KeystavePluginHost` — in-process kernel for bundled plugins
// ============================================================================
//
// Lifecycle is one state machine:
//   install -> start (dependencies first) -> active
//   stop (dependents first -> standby) -> disabled | standby | error | circuit-broken
// `start` runs synchronously for synchronous `activate` hooks (boot relies on that) and only
// awaits when a hook or dependency is genuinely async. Each activation attempt owns a
// `DisposableStore`; a late async continuation whose store was disposed is ignored.

/** Read through a call so TypeScript does not keep a narrowing from before `start()` mutated the record. */
function isActivating(rec: InstalledPluginRecord): boolean {
  return rec.state === "activating";
}

function isThenable<T>(value: unknown): value is PromiseLike<T> {
  return Boolean(value) && typeof (value as PromiseLike<T>).then === "function";
}

export async function runWithTimeout<T>(
  valueOrPromise: T | PromiseLike<T>,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  if (!isThenable<T>(valueOrPromise) || timeoutMs <= 0) {
    return valueOrPromise as T;
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      Promise.resolve(valueOrPromise),
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

type EnvMethodKey = {
  [K in keyof PluginHostEnvironment]-?: PluginHostEnvironment[K] extends ((...args: never[]) => unknown) | undefined
    ? K
    : never;
}[keyof PluginHostEnvironment];

export type ResolvedLintFinding = LintRuleFinding & {
  id: string;
  ruleId: string;
  pluginId: string;
};

export type SourceImporterDescriptor = {
  pluginId: string;
  id: string;
  label: string;
  description?: string;
  extensions?: string[];
};

export type VaultExporterDescriptor = {
  pluginId: string;
  id: string;
  label: string;
  description?: string;
  format: string;
};

export type RecallSeedProviderDescriptor = {
  pluginId: string;
  id: string;
  label: string;
  description?: string;
};

export type CollectedExternalRecallSeed = {
  node_id: string;
  score: number;
  provider: string;
  max_hops?: number;
};

function isEagerManifest(manifest: KeystavePluginManifest): boolean {
  const events = manifest.activationEvents;
  if (!events || events.length === 0) return true;
  return events.includes("*") || events.includes("onStartup");
}

function normalizeActivationEvent(event: string): string {
  if (!event.startsWith("onSlashCommand:")) return event;
  const rest = event.slice("onSlashCommand:".length).trim().replace(/^\//, "").toLowerCase();
  return `onSlashCommand:${rest}`;
}

function matchesActivationEvent(
  manifest: KeystavePluginManifest,
  event: PluginActivationEvent,
): boolean {
  if (isEagerManifest(manifest)) return true;
  const normalized = normalizeActivationEvent(event);
  return (manifest.activationEvents ?? []).some(
    (candidate) => normalizeActivationEvent(candidate) === normalized,
  );
}

export class KeystavePluginHost {
  static readonly MAX_HOOK_ERRORS_BEFORE_CIRCUIT_BREAK = 3;
  static readonly DEFAULT_ACTIVATION_TIMEOUT_MS = 5000;
  static readonly DEFAULT_HOOK_TIMEOUT_MS = 5000;

  readonly slots = new PluginSlotRegistry();
  readonly events: PluginEventBus;

  private readonly env: PluginHostEnvironment;
  private readonly persistence: PluginPersistenceStore;
  private readonly domMounter: PluginDomMounter;
  private hydratePromise: Promise<void> | null = null;
  private readonly plugins = new Map<string, InstalledPluginRecord>();
  /** Subscriptions of each plugin's current activation attempt. */
  private readonly stores = new Map<string, DisposableStore>();
  /** In-flight async activations, shared by concurrent `start` calls. */
  private readonly activations = new Map<string, Promise<void>>();
  /** Consecutive faults per plugin and hook kind (`slotName`). */
  private readonly hookErrorCounts = new Map<string, Map<string, number>>();
  /** Normalized activation events fired during this host session. */
  private readonly firedActivationEvents = new Set<string>();

  private spotlightOwnerPluginId: string | null = null;
  private nextBottomDockHoldToken = 1;
  private readonly bottomDockHolds = new Map<
    string,
    Map<number, { lockOutsideClick: boolean }>
  >();
  private fallbackBottomDockState = {
    isOpen: false,
    pinned: false,
    activeTabId: "timeline",
  };
  private registryVersion = 0;

  // Per-snapshot memoization for the 120fps canvas loop & workflow lint rules
  private decoratorCacheSig = "";
  private readonly decoratorCache = new Map<string, CanvasNodeDecoratorResult[]>();
  private cardChipCacheSig = "";
  private readonly cardChipCache = new Map<string, CanvasCardActionChipResult[]>();
  private lintCacheSig = "";
  private lintCache: ResolvedLintFinding[] = [];

  constructor(env: PluginHostEnvironment) {
    this.env = env;
    this.persistence = new PluginPersistenceStore(env.persistenceBackend);
    const onHookError = (pluginId: string, slotName: string, err: unknown) =>
      this.recordHookError(pluginId, slotName, err);
    this.events = new PluginEventBus(onHookError, (pluginId, slotName) =>
      this.hookSucceeded(pluginId, slotName),
    );
    this.domMounter = new PluginDomMounter(env, this.slots, () => this.registryVersion, onHookError);
  }

  // ── Registry queries ──

  getInstalledPlugins(): InstalledPluginRecord[] {
    return Array.from(this.plugins.values());
  }

  getPlugin(pluginId: string): InstalledPluginRecord | undefined {
    return this.plugins.get(pluginId);
  }

  getRegistryVersion(): number {
    return this.registryVersion;
  }

  getSpotlightOwnerPluginId(): string | null {
    return this.spotlightOwnerPluginId;
  }

  hasBottomDockHold(pluginId?: string): boolean {
    if (pluginId !== undefined) {
      return (this.bottomDockHolds.get(pluginId)?.size ?? 0) > 0;
    }
    for (const tokens of this.bottomDockHolds.values()) {
      if (tokens.size > 0) return true;
    }
    return false;
  }

  getBottomDockHoldPluginIds(): string[] {
    const ids: string[] = [];
    for (const [id, tokens] of this.bottomDockHolds) {
      if (tokens.size > 0) ids.push(id);
    }
    return ids;
  }

  hasBottomDockOutsideClickLock(): boolean {
    for (const tokens of this.bottomDockHolds.values()) {
      for (const spec of tokens.values()) {
        if (spec.lockOutsideClick) return true;
      }
    }
    return false;
  }

  private syncBottomDockHoldToEnv(closeIfUnheld = false): void {
    const held = this.hasBottomDockHold();
    if (!held && closeIfUnheld && !this.fallbackBottomDockState.pinned) {
      this.fallbackBottomDockState.isOpen = false;
    }
    this.env.setBottomDockPluginHold?.(held, {
      closeIfUnheld,
      lockOutsideClick: this.hasBottomDockOutsideClickLock(),
    });
  }

  getService<T = unknown>(serviceId: string): T | undefined {
    return this.slots.getService<T>(serviceId);
  }

  getDynamicEditorTokenRules(): EditorTokenRuleExtension[] {
    return this.slots.entries("editor.tokenRule").map((entry) => entry.ext);
  }

  onRegistryChange(cb: () => void): Disposable {
    return this.events.on("registryChange", cb);
  }

  // ── Registration & lifecycle (public) ──

  /** Installs and activates eager bundled plugins at boot; deferred `activationEvents` start in `dormant`. */
  registerBuiltinPlugins(defs: KeystavePluginDefinition[]): void {
    for (const def of defs) this.install(def);
    for (const def of defs) {
      const rec = this.plugins.get(def.manifest.id);
      if (rec && rec.enabled && this.hasMatchedActivationEvent(def.manifest)) {
        void this.start(def.manifest.id);
      }
    }
    this.savePersistedState();
    this.notifyRegistryChanged();
  }

  async registerPlugin(
    definition: KeystavePluginDefinition,
    options?: { forceEnable?: boolean },
  ): Promise<InstalledPluginRecord> {
    const rec = this.install(definition, options?.forceEnable);
    if (rec.enabled && this.hasMatchedActivationEvent(definition.manifest)) {
      await this.start(definition.manifest.id);
    }
    this.savePersistedState();
    this.notifyRegistryChanged();
    return rec;
  }

  async setPluginEnabled(pluginId: string, enabled: boolean): Promise<boolean> {
    const rec = this.plugins.get(pluginId);
    if (!rec) return false;
    if (rec.trustTier === "builtin" && !enabled) return false;
    rec.enabled = enabled;
    if (enabled) {
      rec.error = null;
      if (this.hasMatchedActivationEvent(rec.definition.manifest)) {
        await this.start(pluginId);
      } else {
        rec.state = "dormant";
      }
    } else {
      this.stop(pluginId, "disabled");
    }
    this.savePersistedState(true);
    this.notifyRegistryChanged();
    return !rec.error;
  }

  private hasMatchedActivationEvent(manifest: KeystavePluginManifest): boolean {
    if (isEagerManifest(manifest)) return true;
    for (const event of this.firedActivationEvents) {
      if (matchesActivationEvent(manifest, event as PluginActivationEvent)) return true;
    }
    return false;
  }

  private triggerActivationEventSync(event: PluginActivationEvent): {
    syncActivatedIds: string[];
    pending: Array<{ id: string; promise: Promise<void> }>;
  } {
    const normalized = normalizeActivationEvent(event) as PluginActivationEvent;
    this.firedActivationEvents.add(normalized);
    const activeBefore = new Set<string>();
    for (const [id, rec] of this.plugins) {
      if (rec.active) activeBefore.add(id);
    }
    const pending: Array<{ id: string; promise: Promise<void> }> = [];
    for (const [id, rec] of this.plugins) {
      if (!rec.enabled || rec.active) continue;
      if (rec.state !== "dormant" && rec.state !== "standby") continue;
      if (!matchesActivationEvent(rec.definition.manifest, normalized)) continue;
      if (rec.state === "dormant") {
        rec.state = "standby";
      }
      const promise = this.start(id);
      if (isActivating(rec)) {
        pending.push({ id, promise });
      }
    }
    const syncActivatedIds: string[] = [];
    for (const [id, rec] of this.plugins) {
      if (rec.active && !activeBefore.has(id)) {
        syncActivatedIds.push(id);
      }
    }
    if (syncActivatedIds.length > 0) {
      this.notifyRegistryChanged();
    }
    return { syncActivatedIds, pending };
  }

  /**
   * Activates any enabled `dormant` (or `standby`) plugins matching `event`.
   * Synchronous `activate` hooks complete before yielding; async ones resolve before returning.
   */
  async triggerActivationEvent(event: PluginActivationEvent): Promise<string[]> {
    const { syncActivatedIds, pending } = this.triggerActivationEventSync(event);
    if (pending.length === 0) {
      return syncActivatedIds;
    }
    const activated = [...syncActivatedIds];
    await Promise.all(
      pending.map(async ({ id, promise }) => {
        await promise;
        if (this.plugins.get(id)?.active && !activated.includes(id)) {
          activated.push(id);
        }
      }),
    );
    return activated;
  }

  private manifestMap(): Map<string, KeystavePluginManifest> {
    const map = new Map<string, KeystavePluginManifest>();
    for (const [id, rec] of this.plugins.entries()) {
      map.set(id, rec.definition.manifest);
    }
    return map;
  }

  /**
   * Hydrates global (`~/.keystave/plugins.json`) and optional active-project
   * (`.keystave/plugin-state.json`) plugin state from the host persistence backend, migrating any
   * legacy `localStorage` entries once and reconciling plugin activation & settings listeners.
   */
  hydratePersistenceFromHost(projectId: string | null = null, projectRoot?: string): Promise<void> {
    const run = async () => {
      const { enabledMap, changedSettings } = await this.persistence.hydrateFromHost(
        projectId,
        this.manifestMap(),
        projectRoot,
      );
      let lifecycleChanged = false;
      for (const [id, rec] of this.plugins.entries()) {
        if (rec.trustTier === "builtin") continue;
        if (!Object.prototype.hasOwnProperty.call(enabledMap, id)) continue;
        const targetEnabled = Boolean(enabledMap[id]);
        if (rec.enabled === targetEnabled) continue;
        rec.enabled = targetEnabled;
        if (targetEnabled) {
          rec.error = null;
          if (this.hasMatchedActivationEvent(rec.definition.manifest)) {
            await this.start(id);
          } else {
            rec.state = "dormant";
          }
        } else {
          this.stop(id, "disabled");
        }
        lifecycleChanged = true;
      }
      if (lifecycleChanged) {
        this.notifyRegistryChanged();
      } else if (changedSettings.length > 0) {
        this.onSettingsMutated();
      }
    };
    this.hydratePromise = run();
    return this.hydratePromise;
  }

  /**
   * Reloads the `.keystave/plugin-state.json` override layer when switching projects and fires
   * `settings.onChange` listeners for any setting whose effective value changed.
   */
  async switchPersistenceProject(projectId: string | null, projectRoot?: string): Promise<void> {
    if (this.hydratePromise) {
      await this.hydratePromise;
    }
    const cleanNext = projectId && projectId.trim().length > 0 ? projectId.trim() : null;
    const changes = await this.persistence.switchProject(cleanNext, this.manifestMap(), projectRoot);
    if (changes.length > 0) {
      this.onSettingsMutated();
    }
  }

  async flushPersistence(): Promise<void> {
    if (this.hydratePromise) {
      await this.hydratePromise;
    }
    await this.persistence.flushPendingSaves();
  }

  async mergeSemanticSourceIndexConsent(projectRoot: string, builtin: boolean): Promise<boolean> {
    const merged = await this.persistence.mergeSemanticSourceIndexConsent(projectRoot, builtin);
    if (merged) this.onSettingsMutated();
    return merged;
  }

  /** Restarts a plugin, e.g. to retry after `error` or `circuit-broken`. */
  async reloadPlugin(pluginId: string): Promise<boolean> {
    const rec = this.plugins.get(pluginId);
    if (!rec) return false;
    const shouldActivate =
      rec.enabled &&
      (this.hasMatchedActivationEvent(rec.definition.manifest) ||
        rec.state === "error" ||
        rec.state === "circuit-broken");
    this.stop(pluginId, !rec.enabled ? "disabled" : shouldActivate ? "standby" : "dormant");
    rec.error = null;
    if (shouldActivate) {
      await this.start(pluginId);
    }
    this.notifyRegistryChanged();
    return !rec.error;
  }

  // ── Lifecycle state machine (private) ──

  private install(def: KeystavePluginDefinition, forceEnable?: boolean): InstalledPluginRecord {
    const id = def.manifest.id;
    if (this.plugins.has(id)) {
      this.stop(id, "disabled");
    }
    const trustTier = def.manifest.trustTier ?? "official";
    const enabled =
      trustTier === "builtin" ||
      (forceEnable ??
        this.persistence.loadPersistedState().enabledMap[id] ??
        def.manifest.defaultEnabled ??
        true);
    const state: PluginLifecycleState = !enabled
      ? "disabled"
      : this.hasMatchedActivationEvent(def.manifest)
        ? "standby"
        : "dormant";
    const rec: InstalledPluginRecord = {
      definition: def,
      enabled,
      active: false,
      state,
      trustTier,
      error: null,
    };
    this.plugins.set(id, rec);
    return rec;
  }

  private start(id: string, chain: readonly string[] = []): Promise<void> {
    const rec = this.plugins.get(id);
    if (!rec || !rec.enabled || rec.active) return Promise.resolve();
    const inflight = this.activations.get(id);
    if (inflight) return inflight;
    return this.startInternal(rec, [...chain, id]);
  }

  private async startInternal(rec: InstalledPluginRecord, chain: string[]): Promise<void> {
    const manifest = rec.definition.manifest;
    const id = manifest.id;

    for (const slot of manifest.slots) {
      if (!isValidPluginSlotKind(slot)) {
        this.markFailed(rec, `[Unknown Slot] Plugin '${id}' declares unknown slot '${String(slot)}'`);
        return;
      }
    }

    for (const depId of manifest.dependencies ?? []) {
      const dep = this.plugins.get(depId);
      if (!dep) {
        this.markFailed(rec, `[Missing Dependency] Plugin '${id}' requires '${depId}', which is not installed`);
        return;
      }
      if (chain.includes(depId)) {
        this.markFailed(rec, `[Circular Dependency] Cycle detected involving plugin '${depId}'`);
        return;
      }
      // Start dependencies that have not been tried yet; failed or disabled ones keep this
      // plugin in `standby`. Only yield when an activation is genuinely asynchronous.
      if (dep.state === "standby" || dep.state === "dormant") {
        const pending = this.start(depId, chain);
        if (isActivating(dep)) await pending;
      } else if (dep.state === "activating") {
        await this.activations.get(depId);
      }
      if (!dep.active) {
        rec.state = "standby";
        return;
      }
    }
    if (rec.active || !rec.enabled) return;

    rec.state = "activating";
    rec.error = null;
    this.hookErrorCounts.delete(id);
    const store = new DisposableStore();
    this.stores.set(id, store);

    let result: void | Promise<void>;
    try {
      result = rec.definition.activate(this.createPluginContext(manifest, store));
    } catch (err) {
      this.abortActivation(rec, store, err);
      return;
    }
    if (!isThenable(result)) {
      this.markActive(rec);
      return;
    }

    const timeoutMs =
      manifest.activationTimeoutMs ?? KeystavePluginHost.DEFAULT_ACTIVATION_TIMEOUT_MS;
    const isCurrent = () => this.stores.get(id) === store && !store.disposed;
    const attempt = runWithTimeout(
      result,
      timeoutMs,
      `[Activation Timeout] Plugin '${id}' exceeded ${timeoutMs}ms activation timeout`,
    ).then(
      () => {
        if (isCurrent()) {
          this.markActive(rec);
          this.notifyRegistryChanged();
        }
      },
      (err) => {
        if (isCurrent()) {
          this.abortActivation(rec, store, err);
          this.notifyRegistryChanged();
        }
      },
    );
    const tracked = attempt.finally(() => {
      if (this.activations.get(id) === tracked) this.activations.delete(id);
    });
    this.activations.set(id, tracked);
    await tracked;
  }

  private markActive(rec: InstalledPluginRecord): void {
    rec.active = true;
    rec.state = "active";
    void this.startReadyDependents();
  }

  private markFailed(rec: InstalledPluginRecord, message: string): void {
    rec.active = false;
    rec.state = "error";
    rec.error = message;
    console.error(`[KeystavePluginHost] ${message}`);
  }

  private abortActivation(rec: InstalledPluginRecord, store: DisposableStore, err: unknown): void {
    const id = rec.definition.manifest.id;
    this.domMounter.closePluginModals(id);
    store.dispose();
    if (this.stores.get(id) === store) this.stores.delete(id);
    this.activations.delete(id);
    this.markFailed(rec, err instanceof Error ? err.message : String(err));
  }

  /** Starts enabled `standby` plugins whose dependencies are all active again. */
  private async startReadyDependents(): Promise<void> {
    for (const [id, rec] of this.plugins) {
      if (!rec.enabled || rec.state !== "standby") continue;
      const deps = rec.definition.manifest.dependencies ?? [];
      if (deps.length === 0) continue;
      if (deps.every((depId) => this.plugins.get(depId)?.active)) {
        const pending = this.start(id);
        if (isActivating(rec)) await pending;
      }
    }
  }

  /**
   * Tears a plugin down synchronously: active dependents first (they fall back to `standby`),
   * then the plugin's own `deactivate()` while its subscriptions still exist, then the subscriptions.
   */
  private stop(id: string, nextState: PluginLifecycleState, visiting = new Set<string>()): void {
    if (visiting.has(id)) return;
    visiting.add(id);
    const rec = this.plugins.get(id);
    if (!rec) return;

    for (const [otherId, other] of this.plugins) {
      if (
        otherId !== id &&
        (other.active || other.state === "activating") &&
        other.definition.manifest.dependencies?.includes(id)
      ) {
        this.stop(otherId, "standby", visiting);
      }
    }

    const store = this.stores.get(id);
    this.stores.delete(id);
    this.activations.delete(id);
    if (this.spotlightOwnerPluginId === id) {
      this.spotlightOwnerPluginId = null;
      this.env.setSpotlight(null);
    }
    this.domMounter.closePluginModals(id);

    if (rec.active && rec.definition.deactivate) {
      const timeoutMs =
        rec.definition.manifest.activationTimeoutMs ??
        KeystavePluginHost.DEFAULT_ACTIVATION_TIMEOUT_MS;
      try {
        const res = rec.definition.deactivate();
        if (isThenable(res)) {
          runWithTimeout(
            res,
            timeoutMs,
            `[Deactivation Timeout] Plugin '${id}' exceeded ${timeoutMs}ms deactivation timeout`,
          ).catch((err) => {
            console.warn(`[KeystavePluginHost] Error during deactivate of '${id}':`, err);
          });
        }
      } catch (err) {
        console.warn(`[KeystavePluginHost] Error during deactivate of '${id}':`, err);
      }
    }
    store?.dispose();
    if (this.bottomDockHolds.delete(id)) {
      this.syncBottomDockHoldToEnv(true);
    }
    rec.active = false;
    rec.state = nextState;
  }

  /**
   * Faults are counted per plugin and hook kind: three in a row in the same hook trip the
   * breaker, and only a success of that same hook resets its count.
   */
  private recordHookError(pluginId: string, slotName: string, err: unknown): void {
    let perSlot = this.hookErrorCounts.get(pluginId);
    if (!perSlot) {
      perSlot = new Map();
      this.hookErrorCounts.set(pluginId, perSlot);
    }
    const count = (perSlot.get(slotName) ?? 0) + 1;
    perSlot.set(slotName, count);
    const rec = this.plugins.get(pluginId);
    if (!rec || count < KeystavePluginHost.MAX_HOOK_ERRORS_BEFORE_CIRCUIT_BREAK) return;
    const msg = err instanceof Error ? err.message : String(err);
    rec.error = `[Circuit Breaker] Fault in ${slotName}: ${msg}`;
    if (rec.trustTier === "builtin") return; // core plugins keep running; the error is surfaced
    this.stop(pluginId, "circuit-broken");
    this.notifyRegistryChanged();
  }

  private hookSucceeded(pluginId: string, slotName: string): void {
    this.hookErrorCounts.get(pluginId)?.delete(slotName);
  }

  private savePersistedState(fromUserToggle = false): void {
    this.persistence.savePersistedState(this.plugins, fromUserToggle);
  }

  private notifyRegistryChanged(): void {
    this.registryVersion++;
    this.decoratorCache.clear();
    this.cardChipCache.clear();
    this.lintCacheSig = "";
    this.lintCache = [];
    this.syncDynamicDomSlots();
    this.refreshActiveDynamicPanels(true);
    this.env.onSlotsChanged?.();
    this.events.emit("registryChange", undefined);
  }

  // ── Declarative settings ──

  getPluginSetting<T = unknown>(
    pluginId: string,
    key: string,
    fallback?: T,
    options?: PluginStorageScopeOptions,
  ): T {
    const rec = this.plugins.get(pluginId);
    return this.persistence.getPluginSetting(
      pluginId,
      rec?.definition.manifest,
      key,
      fallback,
      options,
    );
  }

  setPluginSetting<T = unknown>(
    pluginId: string,
    key: string,
    value: T,
    options?: PluginStorageScopeOptions,
  ): T {
    const rec = this.plugins.get(pluginId);
    return this.persistence.setPluginSetting(
      pluginId,
      rec?.definition.manifest,
      key,
      value,
      () => this.onSettingsMutated(),
      options,
    );
  }

  getPluginSettings(pluginId: string): Record<string, unknown> {
    const rec = this.plugins.get(pluginId);
    return this.persistence.getPluginSettings(pluginId, rec?.definition.manifest);
  }

  resetPluginSettings(
    pluginId: string,
    key?: string,
    options?: PluginStorageScopeOptions,
  ): Record<string, unknown> {
    const rec = this.plugins.get(pluginId);
    return this.persistence.resetPluginSettings(
      pluginId,
      rec?.definition.manifest,
      key,
      () => this.onSettingsMutated(),
      options,
    );
  }

  hasProjectPluginSettingOverride(pluginId: string, key: string): boolean {
    return this.persistence.hasProjectSettingOverride(pluginId, key);
  }

  private onSettingsMutated(): void {
    this.registryVersion++;
    this.decoratorCache.clear();
    this.cardChipCache.clear();
    this.lintCacheSig = "";
    this.lintCache = [];
    this.refreshActiveDynamicPanels(true);
    this.env.onSlotsChanged?.();
  }

  // ── Plugin context ──

  private createPluginContext(manifest: KeystavePluginManifest, store: DisposableStore): PluginContext {
    const pluginId = manifest.id;
    const host = this;
    const env = this.env;

    const assertActiveContext = (actionName: string) => {
      if (store.disposed) {
        throw new Error(
          `[Context Disposed] Plugin '${pluginId}' attempted '${actionName}' after its context was disposed`,
        );
      }
    };
    const guarded =
      <A extends unknown[], R>(actionName: string, fn: (...args: A) => R) =>
      (...args: A): R => {
        assertActiveContext(actionName);
        return fn(...args);
      };
    /** Guarded pass-through to a host method, looked up at call time like the host's own callers. */
    const fromEnv = <K extends EnvMethodKey>(actionName: string, key: K) =>
      ((...args: unknown[]) => {
        assertActiveContext(actionName);
        return (env[key] as (...a: unknown[]) => unknown)(...args);
      }) as PluginHostEnvironment[K];
    const register = <K extends PluginSlotKind>(
      slot: K,
      ext: PluginSlotTypeMap[K],
      onDispose?: (key: string) => void,
    ) => host.slots.register(manifest, store, slot, ext, onDispose);

    const canvas: CanvasBridge = {
      getSelectedNodeIds: () => env.getSelectedNodeIds(),
      getHoveredNodeId: () => env.getHoveredNodeId(),
      getViewportState: () => env.getViewportState(),
      focusNode: fromEnv("canvas.focusNode", "focusNode"),
      focusTerritory: fromEnv("canvas.focusTerritory", "focusTerritory"),
      selectNodes: fromEnv("canvas.selectNodes", "selectNodes"),
      pulseNodes: fromEnv("canvas.pulseNodes", "pulseNodes"),
      setSpotlight: guarded("canvas.setSpotlight", (nodeIds: Iterable<string> | null) => {
        host.decoratorCache.clear();
        host.cardChipCache.clear();
        if (!nodeIds) {
          if (host.spotlightOwnerPluginId === null || host.spotlightOwnerPluginId === pluginId) {
            host.spotlightOwnerPluginId = null;
            env.setSpotlight(null);
          }
          return;
        }
        const cleanSet = new Set<string>();
        for (const id of nodeIds) cleanSet.add(id.replace(/^#/, ""));
        host.spotlightOwnerPluginId = pluginId;
        env.setSpotlight(cleanSet);
      }),
      getSpotlight: () => env.getSpotlight(),
      isSpotlightOwner: () =>
        !store.disposed && host.spotlightOwnerPluginId === pluginId && env.getSpotlight() !== null,
      setViewportDimension: fromEnv("canvas.setViewportDimension", "setViewportDimension"),
      setLayoutAlgorithm: fromEnv("canvas.setLayoutAlgorithm", "setLayoutAlgorithm"),
      onNodeSelect: (cb) => host.events.on("nodeSelect", cb, store, pluginId),
      onNodeHover: (cb) => host.events.on("nodeHover", cb, store, pluginId),
      onTerritoryClick: (cb) => host.events.on("territoryClick", cb, store, pluginId),
      onCameraDimensionChange: (cb) => host.events.on("cameraDimensionChange", cb, store, pluginId),
      onTemporalChange: (cb) => host.events.on("temporalChange", cb, store, pluginId),
      onGraphChange: (cb) => host.events.on("graphChange", cb, store, pluginId),
    };

    const editor: EditorBridge = {
      getActiveFile: () => {
        const snap = env.getSnapshot();
        return {
          relPath: snap.active_file_path ?? "",
          content: env.getLiveActiveFileContent
            ? env.getLiveActiveFileContent()
            : (snap.active_file_content ?? ""),
        };
      },
      openFile: fromEnv("editor.openFile", "openFile"),
      scrollToNode: fromEnv("editor.scrollToNode", "scrollToNode"),
      replaceActiveFileBody: guarded("editor.replaceActiveFileBody", (body: string) =>
        env.replaceActiveFileBody ? env.replaceActiveFileBody(body) : false,
      ),
      insertTextAtCursor: guarded("editor.insertTextAtCursor", (text: string) =>
        env.insertTextAtCursor ? env.insertTextAtCursor(text) : false,
      ),
    };

    const agent: AgentBridge = {
      openAgentWithPrompt: fromEnv("agent.openAgentWithPrompt", "openAgentWithPrompt"),
    };

    const ui: UiPrimitiveFactory = {
      showToast: fromEnv("ui.showToast", "showToast"),
      openModal: guarded("ui.openModal", (options: Parameters<UiPrimitiveFactory["openModal"]>[0]) =>
        host.domMounter.openPluginCustomModal(pluginId, options),
      ),
      activateSidebarTab: fromEnv("ui.activateSidebarTab", "activateSidebarTab"),
      activateBottomDockTab: guarded(
        "ui.activateBottomDockTab",
        (tabId: string, expandLayer2?: boolean) => {
          host.fallbackBottomDockState.activeTabId = tabId;
          if (expandLayer2) {
            host.fallbackBottomDockState.isOpen = true;
            host.fallbackBottomDockState.pinned = true;
          }
          env.activateBottomDockTab(tabId, expandLayer2);
        },
      ),
      getBottomDockState: (): BottomDockUiState => {
        if (env.getBottomDockState) {
          const live = env.getBottomDockState();
          return {
            ...live,
            heldOpen: live.heldOpen || host.hasBottomDockHold(),
          };
        }
        return {
          isOpen: host.fallbackBottomDockState.isOpen,
          pinned: host.fallbackBottomDockState.pinned,
          heldOpen: host.hasBottomDockHold(),
          activeTabId: host.fallbackBottomDockState.activeTabId,
        };
      },
      setBottomDockOpen: guarded(
        "ui.setBottomDockOpen",
        (open: boolean, options?: SetBottomDockOpenOptions) => {
          if (options?.tabId) {
            host.fallbackBottomDockState.activeTabId = options.tabId;
          }
          host.fallbackBottomDockState.isOpen = open;
          host.fallbackBottomDockState.pinned = open ? (options?.pin ?? true) : false;
          if (env.setBottomDockOpen) {
            env.setBottomDockOpen(open, options);
          } else if (options?.tabId) {
            env.activateBottomDockTab(options.tabId, open);
          }
        },
      ),
      holdBottomDockOpen: guarded(
        "ui.holdBottomDockOpen",
        (options?: HoldBottomDockOpenOptions): Disposable => {
          const token = host.nextBottomDockHoldToken++;
          let tokenMap = host.bottomDockHolds.get(pluginId);
          if (!tokenMap) {
            tokenMap = new Map();
            host.bottomDockHolds.set(pluginId, tokenMap);
          }
          tokenMap.set(token, { lockOutsideClick: Boolean(options?.lockOutsideClick) });
          host.syncBottomDockHoldToEnv(false);

          const shouldOpen = options?.open ?? true;
          const closeOnDispose = Boolean(options?.closeOnDispose);
          if (shouldOpen) {
            ui.setBottomDockOpen(true, {
              tabId: options?.tabId,
              pin: Boolean(options?.pin),
            });
          } else if (options?.tabId) {
            ui.activateBottomDockTab(options.tabId, false);
          }

          let released = false;
          return store.addFn(() => {
            if (released) return;
            released = true;
            const currentMap = host.bottomDockHolds.get(pluginId);
            if (currentMap) {
              currentMap.delete(token);
              if (currentMap.size === 0) {
                host.bottomDockHolds.delete(pluginId);
              }
            }
            host.syncBottomDockHoldToEnv(closeOnDispose);
          });
        },
      ),
      activateRightDrawerTab: fromEnv("ui.activateRightDrawerTab", "activateRightDrawerTab"),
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

    const settings: PluginSettingsBridge = {
      get: <T = unknown>(key: string, fallback?: T, options?: PluginStorageScopeOptions): T =>
        host.getPluginSetting<T>(pluginId, key, fallback, options),
      set: <T = unknown>(key: string, value: T, options?: PluginStorageScopeOptions): void => {
        assertActiveContext("settings.set");
        host.setPluginSetting<T>(pluginId, key, value, options);
      },
      reset: (key?: string, options?: PluginStorageScopeOptions): void => {
        assertActiveContext("settings.reset");
        host.resetPluginSettings(pluginId, key, options);
      },
      getAll: () => host.getPluginSettings(pluginId),
      hasProjectOverride: (key: string) => host.hasProjectPluginSettingOverride(pluginId, key),
      onChange: (cb) => host.persistence.onSettingChange(pluginId, store, cb),
    };

    return {
      pluginId,
      manifest,
      subscriptions: store,
      canvas,
      editor,
      agent,
      vault: createVaultBridge(() => env.getSnapshot()),
      ui,
      storage: host.persistence.createScopedStorage(pluginId, store),
      settings,
      getSnapshot: () => env.getSnapshot(),
      getLang: () => env.getLang(),

      registerService: <T = unknown>(serviceId: string, implementation: T) =>
        host.slots.registerService(pluginId, store, serviceId, implementation),
      getService: <T = unknown>(serviceId: string): T | undefined =>
        host.slots.getService<T>(serviceId),

      registerSidebarTab: (ext) =>
        register("sidebar.tab", ext, (id) => host.domMounter.unmountDynamicSidebarTabDom(id)),
      registerSidebarHeaderAction: (ext) => register("sidebar.headerAction", ext),
      registerBottomDockTab: (ext) =>
        register("bottomDock.tab", ext, (id) => host.domMounter.unmountDynamicBottomDockTabDom(id)),
      registerRightDrawerTab: (ext) =>
        register("rightDrawer.tab", ext, (id) =>
          host.domMounter.unmountDynamicRightDrawerTabDom(id),
        ),
      registerCanvasDecorator: (ext) => register("canvas.decorator", ext),
      registerCardActionChip: (ext) => register("canvas.cardChip", ext),
      registerCanvasView: (ext) =>
        register("canvas.view", ext, (viewId) => env.onCanvasViewUnregistered?.(viewId)),
      registerLayoutAlgorithm: (ext) => register("canvas.layout", ext),
      registerCanvasStyle: (ext) => {
        let uninstall: (() => void) | null = null;
        const registration = register("canvas.style", ext, () => uninstall?.());
        try {
          if (!env.registerCanvasStyle) {
            throw new Error("[Canvas Style] this host has no canvas to style");
          }
          uninstall = env.registerCanvasStyle(ext);
        } catch (err) {
          registration.dispose();
          throw err;
        }
        return registration;
      },
      registerCanvasToolbarItem: (ext) => register("canvas.toolbar", ext),
      registerEditorTokenRule: (ext) => register("editor.tokenRule", ext),
      registerDocHeaderAction: (ext) => register("editor.headerAction", ext),
      registerAgentTool: (ext) => register("agent.tool", ext),
      registerSlashCommand: (ext) =>
        register("agent.slashCommand", {
          ...ext,
          command: ext.command.startsWith("/") ? ext.command : `/${ext.command}`,
        }),
      registerCommand: (ext) => register("command", ext),
      registerLintRule: (ext) => register("lint.rule", ext),
      registerSourceImporter: (ext) => register("source.importer", ext),
      registerVaultExporter: (ext) => register("vault.exporter", ext),
      registerRecallSeedProvider: (ext) => register("recall.seedProvider", ext),
    };
  }

  // ── Event dispatchers ──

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

  // ── Evaluation hooks (memoized per snapshot, fault-isolated) ──

  /** Wraps a plugin callback so faults (sync or async) feed the circuit breaker instead of escaping. */
  private isolate<A extends unknown[]>(
    pluginId: string,
    slotName: string,
    fn: (...args: A) => unknown,
  ): (...args: A) => void {
    return (...args: A) => {
      try {
        const res = fn(...args);
        if (isThenable(res)) {
          Promise.resolve(res).then(
            () => this.hookSucceeded(pluginId, slotName),
            (err) => this.recordHookError(pluginId, slotName, err),
          );
        } else {
          this.hookSucceeded(pluginId, slotName);
        }
      } catch (err) {
        this.recordHookError(pluginId, slotName, err);
      }
    };
  }

  /**
   * Runs a synchronous plugin hook (`canvas.view.*`, etc.) inside the host circuit breaker and
   * returns whether it completed without throwing.
   */
  runIsolatedPluginHook<T>(
    pluginId: string,
    slotName: string,
    fn: () => T,
  ): { ok: true; value: T } | { ok: false; error: unknown } {
    try {
      const value = fn();
      this.hookSucceeded(pluginId, slotName);
      return { ok: true, value };
    } catch (err) {
      this.recordHookError(pluginId, slotName, err);
      return { ok: false, error: err };
    }
  }

  private snapshotSignature(snap: WorkbenchSnapshot, lang: "zh" | "en"): string {
    return `${this.registryVersion}|${computeSnapshotCacheSignature(snap, lang)}`;
  }

  evaluateNodeDecorators(node: NodeSpatialLayout): CanvasNodeDecoratorResult[] {
    return this.createNodeDecoratorResolver()(node);
  }

  /**
   * Per-render-pass decorator lookup. The snapshot signature hashes every node's content, so it is
   * validated once here rather than once per node: a frame that draws N cards stays O(N) instead of
   * O(N × scene). Callers must not keep the resolver past the pass that created it.
   */
  createNodeDecoratorResolver(): (node: NodeSpatialLayout) => CanvasNodeDecoratorResult[] {
    const entries = this.slots.entries("canvas.decorator");
    if (entries.length === 0) return () => [];
    const snap = this.env.getSnapshot();
    const lang = this.env.getLang();
    const sig = this.snapshotSignature(snap, lang);
    if (this.decoratorCacheSig !== sig) {
      this.decoratorCacheSig = sig;
      this.decoratorCache.clear();
    }
    return (node) => {
      const cacheKey = `${node.node_id}|${node.branch_id ?? "main"}|${node.status}`;
      const cached = this.decoratorCache.get(cacheKey);
      if (cached) return cached;

      const results: CanvasNodeDecoratorResult[] = [];
      for (const { pluginId, ext } of entries) {
        try {
          const res = ext.evaluate(node, snap, lang);
          this.hookSucceeded(pluginId, "canvas.decorator");
          if (res) results.push(res);
        } catch (err) {
          this.recordHookError(pluginId, "canvas.decorator", err);
        }
      }
      this.decoratorCache.set(cacheKey, results);
      return results;
    };
  }

  evaluateCardActionChips(node: NodeSpatialLayout): CanvasCardActionChipResult[] {
    const entries = this.slots.entries("canvas.cardChip");
    if (entries.length === 0) return [];
    const snap = this.env.getSnapshot();
    const lang = this.env.getLang();
    const sig = this.snapshotSignature(snap, lang);
    if (this.cardChipCacheSig !== sig) {
      this.cardChipCacheSig = sig;
      this.cardChipCache.clear();
    }
    const cacheKey = `${node.node_id}|${node.branch_id ?? "main"}|${node.status}`;
    const cached = this.cardChipCache.get(cacheKey);
    if (cached) return cached;

    const results: CanvasCardActionChipResult[] = [];
    for (const { pluginId, ext } of entries) {
      try {
        const res = ext.evaluate(node, snap, lang);
        this.hookSucceeded(pluginId, "canvas.cardChip");
        if (res) {
          results.push({ ...res, onClick: this.isolate(pluginId, "canvas.cardChip", res.onClick) });
        }
      } catch (err) {
        this.recordHookError(pluginId, "canvas.cardChip", err);
      }
    }
    this.cardChipCache.set(cacheKey, results);
    return results;
  }

  evaluateLayoutOffsets(
    algoId: string,
    params: { nodes: NodeSpatialLayout[]; edges: SceneEdge[]; mode: "2d" | "3d" },
  ): Map<string, { dx: number; dy: number }> | null {
    const entry = this.slots.map("canvas.layout").get(algoId);
    if (!entry) return null;
    try {
      const res = entry.ext.computeNodeOffsets(params);
      this.hookSucceeded(entry.pluginId, "canvas.layout");
      return res;
    } catch (err) {
      this.recordHookError(entry.pluginId, "canvas.layout", err);
      return null;
    }
  }

  private async runTimedHook(
    entry: SlotEntry<unknown> | null | undefined,
    slotName: string,
    label: string,
    timeoutMs: number,
    invoke: () => unknown,
  ): Promise<{ executed: boolean; pluginId?: string; output: unknown; error?: string }> {
    if (!entry) return { executed: false, output: null };
    try {
      const output = await runWithTimeout(
        invoke(),
        timeoutMs,
        `[${slotName} Timeout] ${label} in '${entry.pluginId}' exceeded ${timeoutMs}ms`,
      );
      this.hookSucceeded(entry.pluginId, slotName);
      return { executed: true, pluginId: entry.pluginId, output };
    } catch (err) {
      this.recordHookError(entry.pluginId, slotName, err);
      const msg = err instanceof Error ? err.message : String(err);
      return { executed: true, pluginId: entry.pluginId, output: null, error: msg };
    }
  }

  evaluateLintRules(): ResolvedLintFinding[] {
    this.triggerActivationEventSync("onLint");
    const entries = this.slots.entries("lint.rule");
    if (entries.length === 0) {
      this.lintCacheSig = "";
      this.lintCache = [];
      return [];
    }
    const snap = this.env.getSnapshot();
    const lang = this.env.getLang();
    const sig = this.snapshotSignature(snap, lang);
    if (this.lintCacheSig === sig) {
      return this.lintCache;
    }
    const beforeRegistryVersion = this.registryVersion;
    const findings: ResolvedLintFinding[] = [];
    for (const { pluginId, ext } of entries) {
      try {
        const rawList = ext.evaluate(snap, lang);
        if (!Array.isArray(rawList)) {
          throw new Error(`[lint.rule] '${ext.id}' in '${pluginId}' must return an array`);
        }
        rawList.forEach((item, idx) => {
          findings.push({
            ...item,
            pluginId,
            ruleId: item.ruleId ?? ext.id,
            id: item.id ?? `${pluginId}:${ext.id}:${item.code}:${item.nodeId ?? item.caseId ?? idx}`,
          });
        });
        this.hookSucceeded(pluginId, "lint.rule");
      } catch (err) {
        this.recordHookError(pluginId, "lint.rule", err);
      }
    }
    if (this.registryVersion === beforeRegistryVersion) {
      this.lintCacheSig = sig;
      this.lintCache = findings;
    }
    return findings;
  }

  listSourceImporters(): SourceImporterDescriptor[] {
    const lang = this.env.getLang();
    return this.slots.entries("source.importer").map(({ pluginId, ext }) => ({
      pluginId,
      id: ext.id,
      label: resolveLocalizedText(ext.label, lang),
      description: ext.description ? resolveLocalizedText(ext.description, lang) : undefined,
      extensions: ext.extensions ? [...ext.extensions] : undefined,
    }));
  }

  async runSourceImporter(
    importerId: string,
    input: SourceImporterInput,
    options?: { writeToVault?: boolean; timeoutMs?: number },
  ): Promise<{
    executed: boolean;
    pluginId?: string;
    drafts: ImportedSourceDraft[];
    writtenCount: number;
    error?: string;
  }> {
    const snapshot = this.env.getSnapshot();
    const origin = projectScope(snapshot);
    await this.triggerActivationEvent(`onImport:${importerId}`);
    const entry = this.slots.map("source.importer").get(importerId);
    if (!entry) {
      return { executed: false, drafts: [], writtenCount: 0 };
    }
    if (entry.ext.accepts && !entry.ext.accepts(input)) {
      return {
        executed: false,
        pluginId: entry.pluginId,
        drafts: [],
        writtenCount: 0,
        error: `Source importer '${importerId}' rejected input '${input.sourceName ?? "untitled"}'`,
      };
    }
    const timeoutMs = options?.timeoutMs ?? KeystavePluginHost.DEFAULT_HOOK_TIMEOUT_MS;
    const hookRes = await this.runTimedHook(
      entry,
      "source.importer",
      `Source importer '${importerId}'`,
      timeoutMs,
      async () => {
        const raw = await entry.ext.importSources(
          input,
          snapshot,
          this.env.getLang(),
        );
        if (!Array.isArray(raw)) {
          throw new Error(`Source importer '${importerId}' must return an array of drafts`);
        }
        return raw.map((draft): ImportedSourceDraft => {
          if (
            !draft ||
            typeof draft.sourceId !== "string" ||
            !draft.sourceId.trim() ||
            typeof draft.content !== "string"
          ) {
            throw new Error(
              `Source importer '${importerId}' produced invalid draft without sourceId/content`,
            );
          }
          return {
            ...draft,
            sourceId: draft.sourceId.trim(),
            title:
              typeof draft.title === "string" && draft.title.trim()
                ? draft.title
                : draft.sourceId.trim(),
          };
        });
      },
    );
    if (hookRes.error) {
      return {
        executed: true,
        pluginId: entry.pluginId,
        drafts: [],
        writtenCount: 0,
        error: hookRes.error,
      };
    }
    const drafts = hookRes.output as ImportedSourceDraft[];
    if (options?.writeToVault === false || drafts.length === 0) {
      return { executed: true, pluginId: entry.pluginId, drafts, writtenCount: 0 };
    }
    if (!this.env.createSourceFile) {
      return {
        executed: true,
        pluginId: entry.pluginId,
        drafts,
        writtenCount: 0,
        error: "Host createSourceFile bridge is unavailable",
      };
    }
    let writtenCount = 0;
    try {
      for (const draft of drafts) {
        if (!matchesScope(origin, this.env.getSnapshot())) {
          throw new Error("The project or branch changed during import");
        }
        const ok = await this.env.createSourceFile(draft, origin);
        if (ok) writtenCount++;
      }
      return { executed: true, pluginId: entry.pluginId, drafts, writtenCount };
    } catch (err) {
      return {
        executed: true,
        pluginId: entry.pluginId,
        drafts,
        writtenCount,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  listVaultExporters(): VaultExporterDescriptor[] {
    const lang = this.env.getLang();
    return this.slots.entries("vault.exporter").map(({ pluginId, ext }) => ({
      pluginId,
      id: ext.id,
      label: resolveLocalizedText(ext.label, lang),
      description: ext.description ? resolveLocalizedText(ext.description, lang) : undefined,
      format: ext.format,
    }));
  }

  async runVaultExporter(
    exporterId: string,
    options?: Record<string, unknown>,
    timeoutMs = KeystavePluginHost.DEFAULT_HOOK_TIMEOUT_MS,
  ): Promise<{
    executed: boolean;
    pluginId?: string;
    artifact: ExportedVaultArtifact | null;
    error?: string;
  }> {
    await this.triggerActivationEvent(`onExport:${exporterId}`);
    const entry = this.slots.map("vault.exporter").get(exporterId);
    if (!entry) {
      return { executed: false, artifact: null };
    }
    const hookRes = await this.runTimedHook(
      entry,
      "vault.exporter",
      `Vault exporter '${exporterId}'`,
      timeoutMs,
      async () => {
        const res = await entry.ext.exportVault(
          this.env.getSnapshot(),
          this.env.getLang(),
          options,
        );
        if (
          !res ||
          typeof res.filename !== "string" ||
          !res.filename.trim() ||
          typeof res.mimeType !== "string" ||
          typeof res.content !== "string"
        ) {
          throw new Error(
            `Vault exporter '${exporterId}' must return { filename, mimeType, content }`,
          );
        }
        return res;
      },
    );
    if (hookRes.error) {
      return { executed: true, pluginId: entry.pluginId, artifact: null, error: hookRes.error };
    }
    return {
      executed: true,
      pluginId: entry.pluginId,
      artifact: hookRes.output as ExportedVaultArtifact,
    };
  }

  listRecallSeedProviders(): RecallSeedProviderDescriptor[] {
    const lang = this.env.getLang();
    return this.slots.entries("recall.seedProvider").map(({ pluginId, ext }) => ({
      pluginId,
      id: ext.id,
      label: resolveLocalizedText(ext.label, lang),
      description: ext.description ? resolveLocalizedText(ext.description, lang) : undefined,
    }));
  }

  /**
   * Queries all active `recall.seedProvider` plugins in parallel (Route 3 semantic/cloud vector seam).
   * Wakes dormant `onRecall` plugins, enforces per-provider timeout and circuit-breaker isolation,
   * and fails open so lexical recall never stalls or errors when an external provider is unavailable.
   */
  async collectRecallSeeds(
    ctx: RecallSeedQueryContext,
    defaultTimeoutMs = 2500,
  ): Promise<CollectedExternalRecallSeed[]> {
    await this.triggerActivationEvent("onRecall");
    const entries = this.slots.entries("recall.seedProvider");
    if (entries.length === 0) return [];
    const snapshot = this.env.getSnapshot();
    const initialProjectId = snapshot?.active_project_id;
    if (
      initialProjectId &&
      ctx.projectId &&
      ctx.projectId !== "default" &&
      initialProjectId !== ctx.projectId
    ) {
      return [];
    }

    const perProvider = await Promise.all(
      entries.map(async (entry) => {
        const timeoutMs =
          typeof entry.ext.timeoutMs === "number" &&
          Number.isFinite(entry.ext.timeoutMs) &&
          entry.ext.timeoutMs > 0
            ? Math.min(entry.ext.timeoutMs, 10000)
            : defaultTimeoutMs;
        const hookRes = await this.runTimedHook(
          entry,
          "recall.seedProvider",
          `Recall seed provider '${entry.ext.id}'`,
          timeoutMs,
          async () => {
            const raw = await entry.ext.findSeeds(ctx, snapshot);
            if (!Array.isArray(raw)) {
              throw new Error(
                `Recall seed provider '${entry.ext.id}' must return an array of { nodeId, score } candidates`,
              );
            }
            // Deduplicate by `node_id` before capping so chunk-level hits for one node don't crowd out others.
            const byNode = new Map<string, CollectedExternalRecallSeed>();
            for (const item of raw as RecallSeedCandidate[]) {
              if (!item || typeof item.nodeId !== "string") continue;
              const cleanId = item.nodeId.trim().replace(/^#/, "");
              if (!cleanId) continue;
              if (typeof item.score !== "number" || !Number.isFinite(item.score) || item.score <= 0) {
                continue;
              }
              const maxHops =
                typeof item.maxHops === "number" &&
                Number.isSafeInteger(item.maxHops) &&
                item.maxHops >= 0
                  ? Math.min(item.maxHops, 6)
                  : undefined;
              const prev = byNode.get(cleanId);
              if (!prev) {
                const seed: CollectedExternalRecallSeed = {
                  node_id: cleanId,
                  score: item.score,
                  provider: entry.ext.id,
                };
                if (maxHops !== undefined) seed.max_hops = maxHops;
                byNode.set(cleanId, seed);
              } else {
                if (item.score > prev.score) prev.score = item.score;
                if (prev.max_hops !== undefined || maxHops !== undefined) {
                  // Match Rust's default `max_hops = 1` when omitted so a `maxHops: 0` chunk never downgrades an omitted chunk.
                  prev.max_hops = Math.max(prev.max_hops ?? 1, maxHops ?? 1);
                }
              }
            }
            const cap = Math.max(1, Math.min(ctx.limit || 24, 64));
            const normalized = Array.from(byNode.values());
            normalized.sort((a, b) => b.score - a.score || a.node_id.localeCompare(b.node_id));
            return normalized.slice(0, cap);
          },
        );
        return hookRes.error ? [] : ((hookRes.output as CollectedExternalRecallSeed[]) ?? []);
      }),
    );

    const latestProjectId = this.env.getSnapshot()?.active_project_id;
    if (
      (initialProjectId && latestProjectId !== initialProjectId) ||
      (latestProjectId &&
        ctx.projectId &&
        ctx.projectId !== "default" &&
        latestProjectId !== ctx.projectId)
    ) {
      return [];
    }

    return perProvider.flat();
  }

  async executeAgentTool(
    toolName: string,
    params: Record<string, unknown> = {},
    timeoutMs = KeystavePluginHost.DEFAULT_HOOK_TIMEOUT_MS,
  ): Promise<{ executed: boolean; pluginId?: string; output: unknown; error?: string }> {
    await this.triggerActivationEvent(`onTool:${toolName}`);
    const entry = this.slots.map("agent.tool").get(toolName);
    return this.runTimedHook(entry, "agent.tool", `Agent tool '${toolName}'`, timeoutMs, () =>
      entry!.ext.execute(params, this.env.getSnapshot()),
    );
  }

  async executeSlashCommand(
    command: string,
    args = "",
    timeoutMs = KeystavePluginHost.DEFAULT_HOOK_TIMEOUT_MS,
  ): Promise<{ executed: boolean; pluginId?: string; output: unknown; error?: string }> {
    const target = command.trim().replace(/^\//, "").toLowerCase();
    if (target) {
      await this.triggerActivationEvent(`onSlashCommand:${target}`);
    }
    const entry = target
      ? this.slots
          .entries("agent.slashCommand")
          .find((e) => e.ext.command.replace(/^\//, "").toLowerCase() === target)
      : undefined;
    return this.runTimedHook(entry, "agent.slashCommand", `Command '/${target}'`, timeoutMs, () =>
      entry!.ext.execute(args, this.env.getSnapshot()),
    );
  }

  /** Runs a command; returns false only when it is unknown or throws synchronously. */
  private runCommand(entry: SlotEntry<CommandExtension>): boolean {
    const { pluginId, ext } = entry;
    try {
      const res = ext.run() as unknown;
      if (isThenable(res)) {
        Promise.resolve(res).then(
          () => this.hookSucceeded(pluginId, "command"),
          (err) => {
            this.recordHookError(pluginId, "command", err);
            console.warn(`[KeystavePluginHost] Async error running command '${ext.id}':`, err);
          },
        );
      } else {
        this.hookSucceeded(pluginId, "command");
      }
      return true;
    } catch (err) {
      this.recordHookError(pluginId, "command", err);
      console.warn(`[KeystavePluginHost] Error running command '${ext.id}':`, err);
      return false;
    }
  }

  executeCommand(commandId: string): boolean {
    this.triggerActivationEventSync(`onCommand:${commandId}`);
    const entry = this.slots.map("command").get(commandId);
    return entry ? this.runCommand(entry) : false;
  }

  async executeCommandAsync(commandId: string): Promise<boolean> {
    await this.triggerActivationEvent(`onCommand:${commandId}`);
    const entry = this.slots.map("command").get(commandId);
    return entry ? this.runCommand(entry) : false;
  }

  matchAndExecuteShortcut(ev: {
    key: string;
    code?: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
  }): boolean {
    const evSigs = shortcutSignaturesOfEvent(ev);
    for (const entry of this.slots.entries("command")) {
      if (entry.ext.shortcut && evSigs.has(normalizeShortcut(entry.ext.shortcut))) {
        return this.runCommand(entry);
      }
    }
    for (const { ext } of this.slots.entries("rightDrawer.tab")) {
      if (ext.shortcut && evSigs.has(normalizeShortcut(ext.shortcut))) {
        this.env.activateRightDrawerTab(ext.id);
        return true;
      }
    }
    return false;
  }

  // ── DOM slot mounting delegation ──

  notifyTabLifecycle(
    slot: "sidebar.tab" | "bottomDock.tab" | "rightDrawer.tab",
    tabId: string,
    event: "open" | "activate" | "close",
  ): void {
    if (event === "open" || event === "activate") {
      const triggerEvent: PluginActivationEvent =
        slot === "sidebar.tab"
          ? `onSidebarTab:${tabId}`
          : slot === "bottomDock.tab"
            ? `onBottomDockTab:${tabId}`
            : `onRightDrawerTab:${tabId}`;
      this.triggerActivationEventSync(triggerEvent);
    }
    const entry = this.slots.map(slot).get(tabId) as
      | SlotEntry<{ onOpen?: () => void; onActivate?: () => void; onClose?: () => void }>
      | undefined;
    if (!entry) return;
    const fn =
      event === "open"
        ? entry.ext.onOpen
        : event === "activate"
          ? entry.ext.onActivate
          : entry.ext.onClose;
    if (fn) this.isolate(entry.pluginId, slot, () => fn.call(entry.ext))();
  }

  syncDynamicDomSlots(): void {
    this.domMounter.syncDynamicDomSlots();
  }

  refreshActiveDynamicPanels(force = false): void {
    if (force) {
      this.decoratorCache.clear();
      this.cardChipCache.clear();
      this.lintCacheSig = "";
      this.lintCache = [];
    }
    this.domMounter.refreshActiveDynamicPanels(force);
  }
}

// ── Keyboard shortcut matching ──

/** Normalizes `"Cmd+Shift+K"`-style shortcuts to `"mod+shift+k"` (modifiers sorted). */
function normalizeShortcut(raw: string): string {
  const mods: string[] = [];
  let mainKey = "";
  for (const part of raw.toLowerCase().split("+").map((p) => p.trim()).filter(Boolean)) {
    if (part === "cmd" || part === "meta" || part === "ctrl" || part === "mod") {
      if (!mods.includes("mod")) mods.push("mod");
    } else if (part === "alt" || part === "opt" || part === "option") {
      if (!mods.includes("alt")) mods.push("alt");
    } else if (part === "shift") {
      if (!mods.includes("shift")) mods.push("shift");
    } else {
      mainKey = part;
    }
  }
  mods.sort();
  return [...mods, mainKey].join("+");
}

const KEY_CODE_ALIASES: Record<string, string> = {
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

/** macOS Option+key changes `ev.key`, so `ev.code` is matched too. */
function shortcutSignaturesOfEvent(ev: {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}): Set<string> {
  const mods: string[] = [];
  if (ev.metaKey || ev.ctrlKey) mods.push("mod");
  if (ev.altKey) mods.push("alt");
  if (ev.shiftKey) mods.push("shift");
  mods.sort();

  const keys = new Set<string>();
  if (ev.key) keys.add(ev.key.toLowerCase());
  const code = ev.code ?? "";
  if (/^Key[A-Z]$/i.test(code)) keys.add(code.slice(3).toLowerCase());
  else if (/^Digit[0-9]$/i.test(code)) keys.add(code.slice(5));
  else if (KEY_CODE_ALIASES[code]) keys.add(KEY_CODE_ALIASES[code]);

  return new Set(Array.from(keys, (k) => [...mods, k].join("+")));
}
