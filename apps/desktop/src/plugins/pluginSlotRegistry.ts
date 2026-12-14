import type { NodeSpatialLayout, WorkbenchSnapshot } from "../types.ts";
import {
  CORE_STATIC_TABS,
  type Disposable,
  type DisposableStore,
  type KeystavePluginManifest,
  type PluginSlotKind,
  type PluginSlotTypeMap,
} from "./pluginContracts.ts";

// ============================================================================
// 1. Generic Slot Registry & Service Registry (`PluginSlotRegistry`)
// ============================================================================

export type SlotEntry<T> = { pluginId: string; ext: T; store: DisposableStore };

/** How each slot derives the registry key from its extension (slash commands are normalized to `/name`). */
const SLOT_KEY_OF: { [K in PluginSlotKind]: (ext: PluginSlotTypeMap[K]) => string } = {
  "sidebar.tab": (ext) => ext.id,
  "sidebar.headerAction": (ext) => ext.id,
  "bottomDock.tab": (ext) => ext.id,
  "rightDrawer.tab": (ext) => ext.id,
  "canvas.decorator": (ext) => ext.id,
  "canvas.cardChip": (ext) => ext.id,
  "canvas.view": (ext) => ext.id,
  "canvas.layout": (ext) => ext.id,
  "canvas.style": (ext) => `${ext.slot}:${ext.id}`,
  "canvas.toolbar": (ext) => ext.id,
  "editor.tokenRule": (ext) => ext.id,
  "editor.headerAction": (ext) => ext.id,
  "agent.tool": (ext) => ext.name,
  "agent.slashCommand": (ext) => ext.command,
  command: (ext) => ext.id,
  "lint.rule": (ext) => ext.id,
  "source.importer": (ext) => ext.id,
  "vault.exporter": (ext) => ext.id,
  "recall.seedProvider": (ext) => ext.id,
};

export function isValidPluginSlotKind(slot: unknown): slot is PluginSlotKind {
  return typeof slot === "string" && Object.prototype.hasOwnProperty.call(SLOT_KEY_OF, slot);
}

const RESERVED_TAB_IDS = new Map<PluginSlotKind, Set<string>>([
  ...Object.entries(CORE_STATIC_TABS).map(
    ([slot, tabs]) => [slot as PluginSlotKind, new Set(tabs.map((t) => t.id))] as [PluginSlotKind, Set<string>],
  ),
  [
    "canvas.view",
    new Set([
      "builtin",
      "2d",
      "2.5d",
      "3d",
      "2d_workflow",
      "3d_iso",
      "3d_low",
      "3d_west",
      "3d_top",
      "3d_space_iso",
      "3d_space_horizon",
      "3d_space_zenith",
    ]),
  ],
]);

export class PluginSlotRegistry {
  private readonly bySlot = new Map<PluginSlotKind, Map<string, SlotEntry<unknown>>>();
  private readonly services = new Map<
    string,
    { pluginId: string; implementation: unknown; store: DisposableStore }
  >();

  /** Live, read-only view of one slot's registrations keyed by extension id. */
  map<K extends PluginSlotKind>(slot: K): ReadonlyMap<string, SlotEntry<PluginSlotTypeMap[K]>> {
    return this.mutableMap(slot);
  }

  /** Snapshot of one slot's registrations (safe to iterate while hooks register/dispose). */
  entries<K extends PluginSlotKind>(slot: K): SlotEntry<PluginSlotTypeMap[K]>[] {
    return Array.from(this.mutableMap(slot).values());
  }

  private mutableMap<K extends PluginSlotKind>(slot: K): Map<string, SlotEntry<PluginSlotTypeMap[K]>> {
    let map = this.bySlot.get(slot);
    if (!map) {
      map = new Map();
      this.bySlot.set(slot, map);
    }
    return map as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
  }

  /**
   * Registers `ext` under `slot` for `manifest.id`. Fails fast when the plugin did not declare the
   * slot, reuses a core tab id, or collides with another plugin's key. Disposal removes the entry
   * only if it still belongs to this registration.
   */
  register<K extends PluginSlotKind>(
    manifest: KeystavePluginManifest,
    store: DisposableStore,
    slot: K,
    ext: PluginSlotTypeMap[K],
    onDispose?: (key: string) => void,
  ): Disposable {
    const pluginId = manifest.id;
    if (!isValidPluginSlotKind(slot)) {
      throw new Error(
        `[Unknown Slot] Plugin '${pluginId}' attempted to register unknown slot '${String(slot)}'`,
      );
    }
    const key = SLOT_KEY_OF[slot](ext);
    if (store.disposed) {
      throw new Error(
        `[Context Disposed] Plugin '${pluginId}' attempted to register '${slot}' (${key}) after its context was disposed`,
      );
    }
    if (!manifest.slots.includes(slot)) {
      throw new Error(
        `[Undeclared Slot] Plugin '${pluginId}' registered '${slot}' without listing it in manifest.slots`,
      );
    }
    if (slot === "canvas.view" && !/^[a-z0-9][a-z0-9._-]*$/i.test(key)) {
      throw new Error(
        `[Invalid Slot ID] Plugin '${pluginId}' registered invalid 'canvas.view' id '${key}'`,
      );
    }
    if (RESERVED_TAB_IDS.get(slot)?.has(key)) {
      throw new Error(
        `[Protected Slot ID] Plugin '${pluginId}' cannot overwrite core workbench slot '${key}'`,
      );
    }
    const map = this.mutableMap(slot);
    const existing = map.get(key);
    if (existing && existing.pluginId !== pluginId) {
      throw new Error(
        `[Slot ID Collision] '${key}' in '${slot}' is already registered by active plugin '${existing.pluginId}'`,
      );
    }

    const entry: SlotEntry<PluginSlotTypeMap[K]> = { pluginId, ext, store };
    map.set(key, entry);
    return store.addFn(() => {
      if (map.get(key) === entry) {
        map.delete(key);
        onDispose?.(key);
      }
    });
  }

  registerService<T = unknown>(
    pluginId: string,
    store: DisposableStore,
    serviceId: string,
    implementation: T,
  ): Disposable {
    if (store.disposed) {
      throw new Error(
        `[Context Disposed] Plugin '${pluginId}' attempted to register service '${serviceId}' after its context was disposed`,
      );
    }
    const existing = this.services.get(serviceId);
    if (existing && existing.pluginId !== pluginId) {
      throw new Error(
        `[Service Collision] Service '${serviceId}' is already registered by active plugin '${existing.pluginId}'`,
      );
    }
    const entry = { pluginId, implementation, store };
    this.services.set(serviceId, entry);
    return store.addFn(() => {
      if (this.services.get(serviceId) === entry) {
        this.services.delete(serviceId);
      }
    });
  }

  getService<T = unknown>(serviceId: string): T | undefined {
    return this.services.get(serviceId)?.implementation as T | undefined;
  }
}

// ============================================================================
// 2. Typed Fault-Isolated Event Bus (`PluginEventBus`)
// ============================================================================

export interface PluginEventMap {
  nodeSelect: { selectedNodeIds: string[]; focusedNode: NodeSpatialLayout | null };
  nodeHover: NodeSpatialLayout | null;
  territoryClick: { caseId: string; relPath: string };
  cameraDimensionChange: "2d" | "3d";
  temporalChange: string;
  graphChange: WorkbenchSnapshot;
  registryChange: void;
}

export class PluginEventBus {
  private listeners = new Map<
    keyof PluginEventMap,
    Set<{ cb: (payload: unknown) => void; pluginId?: string }>
  >();
  private onPluginError?: (pluginId: string, slotName: string, err: unknown) => void;
  private onPluginSuccess?: (pluginId: string, slotName: string) => void;

  constructor(
    onPluginError?: (pluginId: string, slotName: string, err: unknown) => void,
    onPluginSuccess?: (pluginId: string, slotName: string) => void,
  ) {
    this.onPluginError = onPluginError;
    this.onPluginSuccess = onPluginSuccess;
  }

  on<K extends keyof PluginEventMap>(
    event: K,
    cb: (payload: PluginEventMap[K]) => void,
    store?: DisposableStore,
    pluginId?: string,
  ): Disposable {
    if (store?.disposed) {
      return { dispose: () => {} };
    }
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const entry = { cb: cb as (payload: unknown) => void, pluginId };
    set.add(entry);
    const disp: Disposable = {
      dispose: () => {
        this.listeners.get(event)?.delete(entry);
      },
    };
    return store ? store.add(disp) : disp;
  }

  emit<K extends keyof PluginEventMap>(event: K, payload: PluginEventMap[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const entry of Array.from(set)) {
      try {
        const res = entry.cb(payload) as unknown;
        if (res && typeof (res as Promise<unknown>).then === "function") {
          (res as Promise<unknown>).then(
            () => {
              if (entry.pluginId) this.onPluginSuccess?.(entry.pluginId, `event.${String(event)}`);
            },
            (err) => {
              if (entry.pluginId) {
                this.onPluginError?.(entry.pluginId, `event.${String(event)}`, err);
              }
              console.warn(`[KeystavePluginHost] Async ${String(event)} listener error:`, err);
            },
          );
        } else if (entry.pluginId) {
          this.onPluginSuccess?.(entry.pluginId, `event.${String(event)}`);
        }
      } catch (err) {
        if (entry.pluginId) {
          this.onPluginError?.(entry.pluginId, `event.${String(event)}`, err);
        }
        console.warn(`[KeystavePluginHost] ${String(event)} listener error:`, err);
      }
    }
  }
}
