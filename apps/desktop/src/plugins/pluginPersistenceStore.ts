import {
  type Disposable,
  type DisposableStore,
  type InstalledPluginRecord,
  type KeystavePluginManifest,
  PLUGIN_REGISTRY_STORAGE_KEY,
  type PersistedGlobalPluginStore,
  type PersistedPluginRegistryState,
  type PersistedProjectPluginStore,
  type PluginPersistenceBackend,
  type PluginScopedStorage,
  type PluginStateBundle,
  type PluginStorageScopeOptions,
} from "./pluginContracts.ts";
import { SEMANTIC_RECALL_PLUGIN_ID, semanticSourceIndexKeys } from "./semanticRecallPlugin.ts";

// ============================================================================
// Dedicated Plugin Persistence, Layered Global/Project Storage & Settings Store
// ============================================================================

const LEGACY_KV_PREFIX = "keystave_plugin_kv::";
const VALID_PLUGIN_ID_RE = /^[A-Za-z0-9._-]{1,80}$/;

function createEmptyGlobalStore(): PersistedGlobalPluginStore {
  return { version: 1, enabledMap: {}, settings: {}, kv: {} };
}

function createEmptyProjectStore(): PersistedProjectPluginStore {
  return { version: 1, settings: {}, kv: {} };
}

function cloneNestedRecord(
  src: Record<string, Record<string, unknown>> | undefined,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  if (!src) return out;
  for (const [pluginId, entries] of Object.entries(src)) {
    if (!entries || typeof entries !== "object") continue;
    const keys = Object.keys(entries);
    if (keys.length === 0) continue;
    out[pluginId] = { ...entries };
  }
  return out;
}

function cloneGlobalStore(src: PersistedGlobalPluginStore): PersistedGlobalPluginStore {
  return {
    version: src.version,
    enabledMap: { ...(src.enabledMap ?? {}) },
    settings: cloneNestedRecord(src.settings),
    kv: cloneNestedRecord(src.kv),
  };
}

function cloneProjectStore(src: PersistedProjectPluginStore): PersistedProjectPluginStore {
  return {
    version: src.version,
    settings: cloneNestedRecord(src.settings),
    kv: cloneNestedRecord(src.kv),
  };
}

function isValidPluginId(pluginId: string): boolean {
  return (
    VALID_PLUGIN_ID_RE.test(pluginId) &&
    !pluginId.includes("..") &&
    !pluginId.startsWith(".") &&
    !pluginId.endsWith(".")
  );
}

function isGlobalStoreEmpty(store: PersistedGlobalPluginStore): boolean {
  return (
    Object.keys(store.enabledMap ?? {}).length === 0 &&
    Object.keys(store.settings ?? {}).length === 0 &&
    Object.keys(store.kv ?? {}).length === 0
  );
}

function setNestedValue(
  root: Record<string, Record<string, unknown>>,
  pluginId: string,
  key: string,
  value: unknown,
): void {
  let pluginMap = root[pluginId];
  if (!pluginMap) {
    pluginMap = {};
    root[pluginId] = pluginMap;
  }
  pluginMap[key] = value;
}

function deleteNestedValue(
  root: Record<string, Record<string, unknown>>,
  pluginId: string,
  key: string,
): boolean {
  const pluginMap = root[pluginId];
  if (!pluginMap || !Object.prototype.hasOwnProperty.call(pluginMap, key)) {
    return false;
  }
  delete pluginMap[key];
  if (Object.keys(pluginMap).length === 0) {
    delete root[pluginId];
  }
  return true;
}

function normalizeSettingValue(
  manifest: KeystavePluginManifest | undefined,
  key: string,
  value: unknown,
): unknown {
  const schemaField = manifest?.settingsSchema?.find((f) => f.key === key);
  if (!schemaField) return value;
  if (schemaField.type === "number") {
    let num = Number(value);
    if (!Number.isFinite(num)) num = Number(schemaField.default) || 0;
    if (schemaField.step === 1) num = Math.round(num);
    if (typeof schemaField.min === "number") num = Math.max(schemaField.min, num);
    if (typeof schemaField.max === "number") num = Math.min(schemaField.max, num);
    return num;
  }
  if (schemaField.type === "boolean") {
    return Boolean(value);
  }
  if (schemaField.type === "string") {
    return String(value ?? "");
  }
  if (
    schemaField.type === "select" &&
    schemaField.options &&
    !schemaField.options.some((o) => o.value === String(value))
  ) {
    return schemaField.default;
  }
  return value;
}

export class PluginPersistenceStore {
  private readonly backend?: PluginPersistenceBackend;
  private readonly settingListeners = new Map<string, Set<(key: string, value: unknown) => void>>();

  private hydratedFromHost = false;
  private activeProjectId: string | null = null;
  private activeProjectRoot: string | null = null;
  private globalState: PersistedGlobalPluginStore = createEmptyGlobalStore();
  private projectStates = new Map<string, PersistedProjectPluginStore>();

  private loadSeq = 0;
  private globalUnavailable = false;
  private projectUnavailable = false;
  private globalSaveQueued = false;
  private globalSaveChainActive = false;
  private globalSavePromise: Promise<void> = Promise.resolve();
  /** Keep the original bytes until a snapshot from this hydration reaches the host. */
  private pendingMigration?: ReadonlyMap<string, string>;
  private readonly projectSaveQueued = new Map<string, PersistedProjectPluginStore>();
  private readonly projectSavePromises = new Map<string, Promise<void>>();
  private readonly dirtyEnabledBeforeHydration = new Set<string>();

  constructor(backend?: PluginPersistenceBackend) {
    this.backend = backend;
  }

  getActiveProjectId(): string | null {
    return this.activeProjectId;
  }

  hasHostBackend(): boolean {
    return Boolean(this.backend);
  }

  private getOrCreateProjectStore(projectId: string): PersistedProjectPluginStore {
    let store = this.projectStates.get(projectId);
    if (!store) {
      store = createEmptyProjectStore();
      this.projectStates.set(projectId, store);
    }
    return store;
  }

  private getActiveProjectStore(): PersistedProjectPluginStore | null {
    if (!this.activeProjectId) return null;
    return this.projectStates.get(this.activeProjectId) ?? null;
  }

  private scheduleSaveGlobal(): void {
    if (!this.backend || !this.hydratedFromHost || this.globalUnavailable) return;
    this.globalSaveQueued = true;
    if (this.globalSaveChainActive) return;
    this.globalSaveChainActive = true;
    const run = async () => {
      try {
        // Yield one microtask so synchronous multi-field updates in the same tick
        // (e.g. switching provider + baseUrl + model) coalesce into a single atomic save (P1-2).
        await Promise.resolve();
        while (this.globalSaveQueued) {
          this.globalSaveQueued = false;
          const snapshot = cloneGlobalStore(this.globalState);
          const migration = this.pendingMigration;
          try {
            await this.backend!.saveGlobal(snapshot);
            if (migration && migration === this.pendingMigration) {
              this.pendingMigration = undefined;
              for (const [key, raw] of migration) {
                try {
                  // A second window may have edited the old store during the save.
                  if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
                } catch {
                  // Cleanup is optional once the host has acknowledged the migration.
                }
              }
            }
          } catch (err) {
            console.warn("[KeystavePluginHost] Failed saving global plugin state:", err);
          }
        }
      } finally {
        this.globalSaveChainActive = false;
      }
    };
    this.globalSavePromise = run();
  }

  private scheduleSaveProject(projectId: string): void {
    const projectRoot = this.activeProjectRoot;
    const state = this.projectStates.get(projectId);
    if (!this.backend || !this.hydratedFromHost || !projectRoot || !state || this.projectUnavailable) return;
    // A relocation can reuse the id before an older save settles. Capture both
    // the loaded directory and its store, never look them up again by id.
    const key = JSON.stringify([projectId, projectRoot]);
    this.projectSaveQueued.set(key, state);
    if (this.projectSavePromises.has(key)) return;
    const run = async () => {
      try {
        await Promise.resolve();
        while (this.projectSaveQueued.has(key)) {
          const snapshot = cloneProjectStore(this.projectSaveQueued.get(key)!);
          this.projectSaveQueued.delete(key);
          try {
            await this.backend!.saveProject(projectId, snapshot, projectRoot);
          } catch (err) {
            console.warn(
              `[KeystavePluginHost] Failed saving project plugin state (${projectId}):`,
              err,
            );
          }
        }
      } finally {
        this.projectSavePromises.delete(key);
      }
    };
    this.projectSavePromises.set(key, run());
  }

  async flushPendingSaves(): Promise<void> {
    await this.globalSavePromise;
    await Promise.all(Array.from(this.projectSavePromises.values()));
  }

  /** Merges host-only source-index consent through the backend's locked read-modify-write path. */
  async mergeSemanticSourceIndexConsent(projectRoot: string, builtin: boolean): Promise<boolean> {
    if (!this.backend?.mergeSemanticSourceIndexConsent || this.globalUnavailable) return false;
    await this.flushPendingSaves();
    try {
      const merged = await this.backend.mergeSemanticSourceIndexConsent(projectRoot, builtin);
      const key = semanticSourceIndexKeys(builtin).consent;
      const consent = merged.settings[SEMANTIC_RECALL_PLUGIN_ID]?.[key] ?? {};
      setNestedValue(this.globalState.settings, SEMANTIC_RECALL_PLUGIN_ID, key, consent);
      this.notifyListeners(SEMANTIC_RECALL_PLUGIN_ID, key, consent);
      return true;
    } catch (err) {
      console.warn("[KeystavePluginHost] Failed merging source-index consent:", err);
      return false;
    }
  }

  private notifyListeners(pluginId: string, key: string, value: unknown): void {
    const listeners = this.settingListeners.get(pluginId);
    if (!listeners) return;
    for (const cb of listeners) {
      try {
        cb(key, value);
      } catch (err) {
        console.warn(`[KeystavePluginHost] settings.onChange error in '${pluginId}':`, err);
      }
    }
  }

  private collectEffectiveSettingsSnapshot(
    manifests: ReadonlyMap<string, KeystavePluginManifest | undefined>,
  ): Map<string, Map<string, unknown>> {
    const out = new Map<string, Map<string, unknown>>();
    for (const [pluginId, manifest] of manifests.entries()) {
      const m = new Map<string, unknown>();
      for (const field of manifest?.settingsSchema ?? []) {
        m.set(field.key, this.getPluginSetting(pluginId, manifest, field.key, field.default));
      }
      out.set(pluginId, m);
    }
    return out;
  }

  private emitChangedSettingsDiff(
    before: Map<string, Map<string, unknown>>,
    manifests: ReadonlyMap<string, KeystavePluginManifest | undefined>,
  ): Array<{ pluginId: string; key: string; value: unknown }> {
    const changes: Array<{ pluginId: string; key: string; value: unknown }> = [];
    for (const [pluginId, manifest] of manifests.entries()) {
      const prevMap = before.get(pluginId);
      for (const field of manifest?.settingsSchema ?? []) {
        const nextVal = this.getPluginSetting(pluginId, manifest, field.key, field.default);
        const prevVal = prevMap?.get(field.key);
        if (!Object.is(prevVal, nextVal)) {
          changes.push({ pluginId, key: field.key, value: nextVal });
          this.notifyListeners(pluginId, field.key, nextVal);
        }
      }
    }
    return changes;
  }

  private migrateLegacyLocalStorageIntoGlobal(target: PersistedGlobalPluginStore): ReadonlyMap<string, string> | undefined {
    if (typeof localStorage === "undefined") return;
    const imported = new Map<string, string>();

    try {
      const rawRegistry = localStorage.getItem(PLUGIN_REGISTRY_STORAGE_KEY);
      if (rawRegistry) {
        const parsed = JSON.parse(rawRegistry) as Partial<PersistedPluginRegistryState>;
        for (const [pid, val] of Object.entries(parsed.enabledMap ?? {})) {
          if (typeof val === "boolean" && isValidPluginId(pid)) {
            target.enabledMap[pid] = val;
            imported.set(PLUGIN_REGISTRY_STORAGE_KEY, rawRegistry);
          }
        }
      }
    } catch {
      // Ignore malformed legacy registry payload
    }

    try {
      for (let i = 0; i < localStorage.length; i++) {
        const fullKey = localStorage.key(i);
        if (!fullKey || !fullKey.startsWith(LEGACY_KV_PREFIX)) continue;
        const tail = fullKey.slice(LEGACY_KV_PREFIX.length);
        const sepIdx = tail.indexOf("::");
        if (sepIdx <= 0) continue;
        const pid = tail.slice(0, sepIdx);
        const entryKey = tail.slice(sepIdx + 2);
        if (!isValidPluginId(pid) || !entryKey) continue;
        const rawVal = localStorage.getItem(fullKey);
        if (rawVal === null) continue;
        try {
          const parsedVal = JSON.parse(rawVal) as unknown;
          if (entryKey.startsWith("setting::")) {
            const settingKey = entryKey.slice("setting::".length);
            if (!settingKey) continue;
            setNestedValue(target.settings, pid, settingKey, parsedVal);
          } else {
            setNestedValue(target.kv, pid, entryKey, parsedVal);
          }
          imported.set(fullKey, rawVal);
        } catch {
          // Ignore malformed individual entry
        }
      }
    } catch {
      // Ignore storage iteration errors
    }

    return imported.size ? imported : undefined;
  }

  private installProject(
    bundle: PluginStateBundle,
    expectedId: string | null,
    expectedRoot?: string,
  ): void {
    const { projectId, projectRoot } = bundle;
    this.activeProjectId = null;
    this.activeProjectRoot = null;
    if (
      !projectId ||
      !projectRoot ||
      (expectedId && expectedId !== projectId) ||
      (expectedRoot && expectedRoot !== projectRoot)
    ) return;
    this.activeProjectId = projectId;
    this.activeProjectRoot = projectRoot;
    this.projectUnavailable = !!bundle.projectUnavailable || bundle.project.version > 1;
    this.projectStates.set(projectId, this.projectUnavailable ? createEmptyProjectStore() : cloneProjectStore(bundle.project));
  }

  async hydrateFromHost(
    projectId: string | null,
    manifests: ReadonlyMap<string, KeystavePluginManifest | undefined>,
    projectRoot?: string,
  ): Promise<{
    enabledMap: Record<string, boolean>;
    changedSettings: Array<{ pluginId: string; key: string; value: unknown }>;
  }> {
    if (!this.backend) {
      this.activeProjectId = projectId;
      this.hydratedFromHost = true;
      return {
        enabledMap: { ...this.loadPersistedState().enabledMap },
        changedSettings: [],
      };
    }

    const seq = ++this.loadSeq;
    const beforeSettings = this.collectEffectiveSettingsSnapshot(manifests);
    const bundle = await this.backend.load(projectId);
    if (seq !== this.loadSeq) {
      return { enabledMap: { ...this.globalState.enabledMap }, changedSettings: [] };
    }

    this.globalUnavailable = !!bundle.globalUnavailable || bundle.global.version > 1;
    const nextGlobal = this.globalUnavailable ? createEmptyGlobalStore() : cloneGlobalStore(bundle.global);
    // Check the disk layer before overlaying early toggles. A single click during
    // startup must not prevent every other legacy setting from being imported.
    this.pendingMigration = !this.globalUnavailable && isGlobalStoreEmpty(nextGlobal)
      ? this.migrateLegacyLocalStorageIntoGlobal(nextGlobal) : undefined;

    // Preserve explicit toggles the user made synchronously before hydration finished.
    for (const pid of this.dirtyEnabledBeforeHydration) {
      if (Object.prototype.hasOwnProperty.call(this.globalState.enabledMap, pid)) {
        nextGlobal.enabledMap[pid] = this.globalState.enabledMap[pid];
      }
    }

    // Reapply any in-memory global writes made before hydration finished.
    for (const [pid, entries] of Object.entries(this.globalState.settings)) {
      for (const [k, v] of Object.entries(entries)) {
        setNestedValue(nextGlobal.settings, pid, k, v);
      }
    }
    for (const [pid, entries] of Object.entries(this.globalState.kv)) {
      for (const [k, v] of Object.entries(entries)) {
        setNestedValue(nextGlobal.kv, pid, k, v);
      }
    }

    this.globalState = nextGlobal;
    this.installProject(bundle, projectId, projectRoot);
    this.hydratedFromHost = true;

    if (this.pendingMigration || this.dirtyEnabledBeforeHydration.size > 0) {
      this.dirtyEnabledBeforeHydration.clear();
      this.scheduleSaveGlobal();
    }

    const changedSettings = this.emitChangedSettingsDiff(beforeSettings, manifests);
    return {
      enabledMap: { ...this.globalState.enabledMap },
      changedSettings,
    };
  }

  async switchProject(
    projectId: string | null,
    manifests: ReadonlyMap<string, KeystavePluginManifest | undefined>,
    projectRoot?: string,
  ): Promise<Array<{ pluginId: string; key: string; value: unknown }>> {
    const cleanId = projectId && projectId.trim().length > 0 ? projectId.trim() : null;
    const beforeSettings = this.collectEffectiveSettingsSnapshot(manifests);
    if (!this.backend) {
      this.activeProjectId = cleanId;
      return this.emitChangedSettingsDiff(beforeSettings, manifests);
    }

    // Invalidate in-flight loads even on a rapid A → B → A switch.
    const seq = ++this.loadSeq;
    if (cleanId && cleanId === this.activeProjectId && projectRoot === this.activeProjectRoot) {
      return [];
    }
    this.activeProjectId = null;
    this.activeProjectRoot = null;
    if (!cleanId) return this.emitChangedSettingsDiff(beforeSettings, manifests);
    const bundle = await this.backend.load(cleanId);
    if (seq !== this.loadSeq) return [];
    this.installProject(bundle, cleanId, projectRoot);
    return this.emitChangedSettingsDiff(beforeSettings, manifests);
  }

  loadPersistedState(): PersistedPluginRegistryState {
    if (this.backend) {
      return { enabledMap: { ...this.globalState.enabledMap } };
    }
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(PLUGIN_REGISTRY_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<PersistedPluginRegistryState>;
          return { enabledMap: parsed.enabledMap ?? {} };
        }
      }
    } catch {
      // Ignore storage read errors
    }
    return { enabledMap: {} };
  }

  /**
   * Persists each plugin's enabled flag. Rewriting the whole payload also drops fields from the
   * retired third-party loader (`thirdPartyEnabled`, `installedThirdPartyUrls` with cached code).
   */
  savePersistedState(
    plugins: ReadonlyMap<string, InstalledPluginRecord>,
    fromUserToggle = false,
  ): void {
    if (this.backend) {
      const nextMap: Record<string, boolean> = { ...this.globalState.enabledMap };
      for (const [id, rec] of plugins.entries()) {
        nextMap[id] = rec.enabled;
        if (!this.hydratedFromHost && fromUserToggle) {
          this.dirtyEnabledBeforeHydration.add(id);
        }
      }
      this.globalState.enabledMap = nextMap;
      if (this.hydratedFromHost) {
        this.scheduleSaveGlobal();
      }
      return;
    }
    try {
      if (typeof localStorage === "undefined") return;
      const enabledMap: Record<string, boolean> = { ...this.loadPersistedState().enabledMap };
      for (const [id, rec] of plugins.entries()) {
        enabledMap[id] = rec.enabled;
      }
      const payload: PersistedPluginRegistryState = { enabledMap };
      localStorage.setItem(PLUGIN_REGISTRY_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage write errors
    }
  }

  createScopedStorage(pluginId: string, store?: DisposableStore): PluginScopedStorage {
    const storagePrefix = `${LEGACY_KV_PREFIX}${pluginId}::`;
    const assertActive = (op: string) => {
      if (store?.disposed) {
        throw new Error(
          `[Context Disposed] Plugin '${pluginId}' attempted storage.${op} after its context was disposed`,
        );
      }
    };
    return {
      get: <T>(key: string, fallback: T, options?: PluginStorageScopeOptions): T => {
        if (options?.scope === "project") {
          const proj = this.getActiveProjectStore();
          const projMap = proj?.kv[pluginId];
          if (projMap && Object.prototype.hasOwnProperty.call(projMap, key)) {
            return projMap[key] as T;
          }
          return fallback;
        }
        if (this.backend) {
          const gMap = this.globalState.kv[pluginId];
          if (gMap && Object.prototype.hasOwnProperty.call(gMap, key)) {
            return gMap[key] as T;
          }
          return fallback;
        }
        try {
          if (typeof localStorage === "undefined") return fallback;
          const raw = localStorage.getItem(storagePrefix + key);
          return raw !== null ? (JSON.parse(raw) as T) : fallback;
        } catch {
          return fallback;
        }
      },
      set: <T>(key: string, value: T, options?: PluginStorageScopeOptions): void => {
        assertActive("set");
        if (options?.scope === "project") {
          if (!this.activeProjectId) return;
          const proj = this.getOrCreateProjectStore(this.activeProjectId);
          setNestedValue(proj.kv, pluginId, key, value);
          this.scheduleSaveProject(this.activeProjectId);
          return;
        }
        if (this.backend) {
          setNestedValue(this.globalState.kv, pluginId, key, value);
          this.scheduleSaveGlobal();
          return;
        }
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem(storagePrefix + key, JSON.stringify(value));
          }
        } catch {
          // Ignore quota errors
        }
      },
      remove: (key: string, options?: PluginStorageScopeOptions): void => {
        assertActive("remove");
        if (options?.scope === "project") {
          if (!this.activeProjectId) return;
          const proj = this.getActiveProjectStore();
          if (proj && deleteNestedValue(proj.kv, pluginId, key)) {
            this.scheduleSaveProject(this.activeProjectId);
          }
          return;
        }
        if (this.backend) {
          if (deleteNestedValue(this.globalState.kv, pluginId, key)) {
            this.scheduleSaveGlobal();
          }
          return;
        }
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.removeItem(storagePrefix + key);
          }
        } catch {
          // Ignore errors
        }
      },
    };
  }

  hasProjectSettingOverride(pluginId: string, key: string): boolean {
    const projMap = this.getActiveProjectStore()?.settings[pluginId];
    return Boolean(projMap && Object.prototype.hasOwnProperty.call(projMap, key));
  }

  private readGlobalSettingRaw(pluginId: string, key: string): { found: boolean; value: unknown } {
    if (this.backend) {
      const gMap = this.globalState.settings[pluginId];
      if (gMap && Object.prototype.hasOwnProperty.call(gMap, key)) {
        return { found: true, value: gMap[key] };
      }
      return { found: false, value: undefined };
    }
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(`${LEGACY_KV_PREFIX}${pluginId}::setting::${key}`);
        if (raw !== null) {
          return { found: true, value: JSON.parse(raw) as unknown };
        }
      }
    } catch {
      // Ignore storage read errors
    }
    return { found: false, value: undefined };
  }

  getPluginSetting<T = unknown>(
    pluginId: string,
    manifest: KeystavePluginManifest | undefined,
    key: string,
    fallback?: T,
    options?: PluginStorageScopeOptions,
  ): T {
    const schemaField = manifest?.settingsSchema?.find((f) => f.key === key);
    const defaultVal = (fallback !== undefined ? fallback : schemaField?.default) as T;

    if (options?.scope !== "global") {
      const projMap = this.getActiveProjectStore()?.settings[pluginId];
      if (projMap && Object.prototype.hasOwnProperty.call(projMap, key)) {
        return projMap[key] as T;
      }
      if (options?.scope === "project") {
        return defaultVal;
      }
    }

    const globalEntry = this.readGlobalSettingRaw(pluginId, key);
    if (globalEntry.found) {
      return globalEntry.value as T;
    }
    return defaultVal;
  }

  setPluginSetting<T = unknown>(
    pluginId: string,
    manifest: KeystavePluginManifest | undefined,
    key: string,
    value: T,
    onMutated?: () => void,
    options?: PluginStorageScopeOptions,
  ): T {
    const normalizedValue = normalizeSettingValue(manifest, key, value);
    const prevEffective = this.getPluginSetting(pluginId, manifest, key);

    if (options?.scope === "project") {
      if (this.activeProjectId) {
        const proj = this.getOrCreateProjectStore(this.activeProjectId);
        setNestedValue(proj.settings, pluginId, key, normalizedValue);
        this.scheduleSaveProject(this.activeProjectId);
      }
    } else if (this.backend) {
      setNestedValue(this.globalState.settings, pluginId, key, normalizedValue);
      this.scheduleSaveGlobal();
    } else {
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem(
            `${LEGACY_KV_PREFIX}${pluginId}::setting::${key}`,
            JSON.stringify(normalizedValue),
          );
        }
      } catch {
        // Ignore quota errors
      }
    }

    const nextEffective = this.getPluginSetting(pluginId, manifest, key);
    if (options?.scope !== "project" || !this.hasProjectSettingOverride(pluginId, key) || !Object.is(prevEffective, nextEffective)) {
      this.notifyListeners(pluginId, key, nextEffective);
    }

    onMutated?.();
    return normalizedValue as T;
  }

  getPluginSettings(
    pluginId: string,
    manifest: KeystavePluginManifest | undefined,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const field of manifest?.settingsSchema ?? []) {
      out[field.key] = this.getPluginSetting(pluginId, manifest, field.key, field.default);
    }
    return out;
  }

  resetPluginSettings(
    pluginId: string,
    manifest: KeystavePluginManifest | undefined,
    key?: string,
    onMutated?: () => void,
    options?: PluginStorageScopeOptions,
  ): Record<string, unknown> {
    const schema = manifest?.settingsSchema ?? [];
    const targetFields = key ? schema.filter((f) => f.key === key) : schema;
    const clearProject = options?.scope !== "global";
    const clearGlobal = options?.scope !== "project";

    if (clearProject && this.activeProjectId) {
      const proj = this.getActiveProjectStore();
      if (proj) {
        let projChanged = false;
        if (key) {
          projChanged = deleteNestedValue(proj.settings, pluginId, key);
        } else if (proj.settings[pluginId]) {
          delete proj.settings[pluginId];
          projChanged = true;
        }
        if (projChanged) {
          this.scheduleSaveProject(this.activeProjectId);
        }
      }
    }

    if (clearGlobal) {
      if (this.backend) {
        let globalChanged = false;
        if (key) {
          globalChanged = deleteNestedValue(this.globalState.settings, pluginId, key);
        } else if (this.globalState.settings[pluginId]) {
          delete this.globalState.settings[pluginId];
          globalChanged = true;
        }
        if (globalChanged) {
          this.scheduleSaveGlobal();
        }
      } else {
        try {
          if (typeof localStorage !== "undefined") {
            const settingPrefix = `${LEGACY_KV_PREFIX}${pluginId}::setting::`;
            if (key) {
              localStorage.removeItem(settingPrefix + key);
            } else {
              for (const field of targetFields) {
                localStorage.removeItem(settingPrefix + field.key);
              }
              const extraKeys: string[] = [];
              for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && k.startsWith(settingPrefix)) {
                  extraKeys.push(k);
                }
              }
              for (const k of extraKeys) {
                localStorage.removeItem(k);
              }
            }
          }
        } catch {
          // Ignore storage errors
        }
      }
    }

    for (const field of targetFields) {
      const effectiveVal = this.getPluginSetting(pluginId, manifest, field.key, field.default);
      this.notifyListeners(pluginId, field.key, effectiveVal);
    }

    onMutated?.();
    return this.getPluginSettings(pluginId, manifest);
  }

  onSettingChange(
    pluginId: string,
    store: DisposableStore,
    cb: (key: string, value: unknown) => void,
  ): Disposable {
    if (store.disposed) {
      return { dispose: () => {} };
    }
    let set = this.settingListeners.get(pluginId);
    if (!set) {
      set = new Set();
      this.settingListeners.set(pluginId, set);
    }
    set.add(cb);
    return store.addFn(() => {
      this.settingListeners.get(pluginId)?.delete(cb);
    });
  }
}
