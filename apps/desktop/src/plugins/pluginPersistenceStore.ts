import {
  type Disposable,
  type DisposableStore,
  type InstalledPluginRecord,
  type KeystavePluginManifest,
  PLUGIN_REGISTRY_STORAGE_KEY,
  type PersistedPluginRegistryState,
  type PluginScopedStorage,
  resolveLocalizedText,
} from "./pluginContracts.ts";
import { clearRiskAssessmentMemoCache } from "./vaultGraphIndex.ts";

// ============================================================================
// Dedicated Plugin Persistence, Scoped Storage & Declarative Settings Store
// ============================================================================

export class PluginPersistenceStore {
  private settingListeners = new Map<string, Set<(key: string, value: unknown) => void>>();

  loadPersistedState(): PersistedPluginRegistryState {
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(PLUGIN_REGISTRY_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<PersistedPluginRegistryState>;
          return {
            thirdPartyEnabled: Boolean(parsed.thirdPartyEnabled),
            enabledMap: parsed.enabledMap ?? {},
            installedThirdPartyUrls: Array.isArray(parsed.installedThirdPartyUrls)
              ? parsed.installedThirdPartyUrls
              : [],
          };
        }
      }
    } catch {
      // Ignore storage read errors
    }
    return {
      thirdPartyEnabled: false,
      enabledMap: {},
      installedThirdPartyUrls: [],
    };
  }

  savePersistedState(
    thirdPartyEnabled: boolean,
    plugins: ReadonlyMap<string, InstalledPluginRecord>,
  ): void {
    try {
      if (typeof localStorage === "undefined") return;
      const prev = this.loadPersistedState();
      const enabledMap: Record<string, boolean> = { ...prev.enabledMap };
      const installedThirdPartyUrls: PersistedPluginRegistryState["installedThirdPartyUrls"] = [];

      for (const [id, rec] of plugins.entries()) {
        enabledMap[id] = rec.enabled;
        if (rec.trustTier === "third-party" && rec.sourceUrl) {
          const existing = prev.installedThirdPartyUrls.find((item) => item.id === id);
          installedThirdPartyUrls.push({
            id,
            url: rec.sourceUrl,
            name: resolveLocalizedText(rec.definition.manifest.name, "zh"),
            version: rec.definition.manifest.version,
            description: resolveLocalizedText(rec.definition.manifest.description, "zh"),
            author: rec.definition.manifest.author,
            slots: rec.definition.manifest.slots,
            cachedSource: rec.cachedSource ?? existing?.cachedSource,
            installedAt: existing?.installedAt ?? new Date().toISOString().slice(0, 10),
          });
        }
      }

      const payload: PersistedPluginRegistryState = {
        thirdPartyEnabled,
        enabledMap,
        installedThirdPartyUrls,
      };
      localStorage.setItem(PLUGIN_REGISTRY_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage write errors
    }
  }

  removePersistedPluginEntry(pluginId: string): void {
    try {
      if (typeof localStorage !== "undefined") {
        const state = this.loadPersistedState();
        state.installedThirdPartyUrls = state.installedThirdPartyUrls.filter(
          (item) => item.id !== pluginId,
        );
        delete state.enabledMap[pluginId];
        localStorage.setItem(PLUGIN_REGISTRY_STORAGE_KEY, JSON.stringify(state));
      }
    } catch {
      // Ignore storage errors
    }
  }

  createScopedStorage(pluginId: string, store?: DisposableStore): PluginScopedStorage {
    const storagePrefix = `keystave_plugin_kv::${pluginId}::`;
    const assertActive = (op: string) => {
      if (store?.disposed) {
        throw new Error(
          `[Context Disposed] Plugin '${pluginId}' attempted storage.${op} after its context was disposed`,
        );
      }
    };
    return {
      get<T>(key: string, fallback: T): T {
        try {
          if (typeof localStorage === "undefined") return fallback;
          const raw = localStorage.getItem(storagePrefix + key);
          return raw !== null ? (JSON.parse(raw) as T) : fallback;
        } catch {
          return fallback;
        }
      },
      set<T>(key: string, value: T): void {
        assertActive("set");
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem(storagePrefix + key, JSON.stringify(value));
          }
        } catch {
          // Ignore quota errors
        }
      },
      remove(key: string): void {
        assertActive("remove");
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

  purgePluginStorage(pluginId: string): void {
    this.settingListeners.delete(pluginId);
    try {
      if (typeof localStorage === "undefined") return;
      const prefix = `keystave_plugin_kv::${pluginId}::`;
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) {
          keysToRemove.push(k);
        }
      }
      for (const k of keysToRemove) {
        localStorage.removeItem(k);
      }
    } catch {
      // Ignore storage errors
    }
  }

  getPluginSetting<T = unknown>(
    pluginId: string,
    manifest: KeystavePluginManifest | undefined,
    key: string,
    fallback?: T,
  ): T {
    const schemaField = manifest?.settingsSchema?.find((f) => f.key === key);
    const defaultVal = (fallback !== undefined ? fallback : schemaField?.default) as T;
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(`keystave_plugin_kv::${pluginId}::setting::${key}`);
        if (raw !== null) {
          return JSON.parse(raw) as T;
        }
      }
    } catch {
      // Ignore storage read errors
    }
    return defaultVal;
  }

  setPluginSetting<T = unknown>(
    pluginId: string,
    manifest: KeystavePluginManifest | undefined,
    key: string,
    value: T,
    onMutated?: () => void,
  ): T {
    const schemaField = manifest?.settingsSchema?.find((f) => f.key === key);
    let normalizedValue: unknown = value;
    if (schemaField?.type === "number") {
      let num = Number(value);
      if (!Number.isFinite(num)) num = Number(schemaField.default) || 0;
      if (typeof schemaField.min === "number") num = Math.max(schemaField.min, num);
      if (typeof schemaField.max === "number") num = Math.min(schemaField.max, num);
      normalizedValue = num;
    } else if (schemaField?.type === "boolean") {
      normalizedValue = Boolean(value);
    } else if (schemaField?.type === "string") {
      normalizedValue = String(value ?? "");
    } else if (
      schemaField?.type === "select" &&
      schemaField.options &&
      !schemaField.options.some((o) => o.value === String(value))
    ) {
      normalizedValue = schemaField.default;
    }

    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(
          `keystave_plugin_kv::${pluginId}::setting::${key}`,
          JSON.stringify(normalizedValue),
        );
      }
    } catch {
      // Ignore quota errors
    }

    clearRiskAssessmentMemoCache();
    onMutated?.();

    const listeners = this.settingListeners.get(pluginId);
    if (listeners) {
      for (const cb of listeners) {
        try {
          cb(key, normalizedValue);
        } catch (err) {
          console.warn(`[KeystavePluginHost] settings.onChange error in '${pluginId}':`, err);
        }
      }
    }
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
  ): Record<string, unknown> {
    const schema = manifest?.settingsSchema ?? [];
    const targetFields = key ? schema.filter((f) => f.key === key) : schema;

    try {
      if (typeof localStorage !== "undefined") {
        const settingPrefix = `keystave_plugin_kv::${pluginId}::setting::`;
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

    clearRiskAssessmentMemoCache();
    onMutated?.();

    const listeners = this.settingListeners.get(pluginId);
    if (listeners) {
      for (const field of targetFields) {
        for (const cb of listeners) {
          try {
            cb(field.key, field.default);
          } catch (err) {
            console.warn(`[KeystavePluginHost] settings.onChange error in '${pluginId}':`, err);
          }
        }
      }
    }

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
