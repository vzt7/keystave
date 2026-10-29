import type { NodeSpatialLayout, WorkbenchSnapshot } from "../types.ts";
import { BUILTIN_STATIC_SLOT_IDS } from "./builtinCorePlugins.ts";
import type {
  AgentSlashCommandExtension,
  AgentToolExtension,
  BottomDockTabExtension,
  CanvasCardActionChipExtension,
  CanvasLayoutExtension,
  CanvasNodeDecoratorExtension,
  CanvasOverlayExtension,
  CanvasToolbarItemExtension,
  CommandExtension,
  Disposable,
  DisposableStore,
  DocHeaderActionExtension,
  EditorTokenRuleExtension,
  KeystavePluginManifest,
  OverviewKpiExtension,
  PluginSlotKind,
  PluginSlotTypeMap,
  RightDrawerTabExtension,
  SidebarHeaderActionSpec,
  SidebarTabExtension,
} from "./pluginContracts.ts";

// ============================================================================
// 1. Generic Schema-Driven Slot Registry & Service Registry (`PluginSlotRegistry`)
// ============================================================================

export type SlotEntry<T> = { pluginId: string; ext: T; store?: DisposableStore };

const PROTECTED_STATIC_SLOT_KINDS = new Set<PluginSlotKind>([
  "sidebar.tab",
  "bottomDock.tab",
  "rightDrawer.tab",
]);

export class PluginSlotRegistry {
  readonly sidebarTabs = new Map<string, SlotEntry<SidebarTabExtension>>();
  readonly sidebarHeaderActions = new Map<string, SlotEntry<SidebarHeaderActionSpec>>();
  readonly bottomDockTabs = new Map<string, SlotEntry<BottomDockTabExtension>>();
  readonly rightDrawerTabs = new Map<string, SlotEntry<RightDrawerTabExtension>>();
  readonly canvasDecorators = new Map<string, SlotEntry<CanvasNodeDecoratorExtension>>();
  readonly cardActionChips = new Map<string, SlotEntry<CanvasCardActionChipExtension>>();
  readonly canvasOverlays = new Map<string, SlotEntry<CanvasOverlayExtension>>();
  readonly layoutAlgorithms = new Map<string, SlotEntry<CanvasLayoutExtension>>();
  readonly canvasToolbarItems = new Map<string, SlotEntry<CanvasToolbarItemExtension>>();
  readonly overviewKpis = new Map<string, SlotEntry<OverviewKpiExtension>>();
  readonly editorTokenRules = new Map<string, SlotEntry<EditorTokenRuleExtension>>();
  readonly docHeaderActions = new Map<string, SlotEntry<DocHeaderActionExtension>>();
  readonly agentTools = new Map<string, SlotEntry<AgentToolExtension>>();
  readonly slashCommands = new Map<string, SlotEntry<AgentSlashCommandExtension>>();
  readonly commands = new Map<string, SlotEntry<CommandExtension>>();

  readonly services = new Map<
    string,
    { pluginId: string; implementation: unknown; store?: DisposableStore }
  >();

  getSlotMap<K extends PluginSlotKind>(slot: K): Map<string, SlotEntry<PluginSlotTypeMap[K]>> {
    switch (slot) {
      case "sidebar.tab":
        return this.sidebarTabs as unknown as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
      case "sidebar.headerAction":
        return this.sidebarHeaderActions as unknown as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
      case "bottomDock.tab":
        return this.bottomDockTabs as unknown as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
      case "rightDrawer.tab":
        return this.rightDrawerTabs as unknown as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
      case "canvas.decorator":
        return this.canvasDecorators as unknown as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
      case "canvas.cardChip":
        return this.cardActionChips as unknown as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
      case "canvas.overlay":
        return this.canvasOverlays as unknown as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
      case "canvas.layout":
        return this.layoutAlgorithms as unknown as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
      case "canvas.toolbar":
        return this.canvasToolbarItems as unknown as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
      case "overview.kpi":
        return this.overviewKpis as unknown as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
      case "editor.tokenRule":
        return this.editorTokenRules as unknown as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
      case "editor.headerAction":
        return this.docHeaderActions as unknown as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
      case "agent.tool":
        return this.agentTools as unknown as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
      case "agent.slashCommand":
        return this.slashCommands as unknown as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
      case "command":
        return this.commands as unknown as Map<string, SlotEntry<PluginSlotTypeMap[K]>>;
    }
  }

  registerSlot<K extends PluginSlotKind>(
    manifest: KeystavePluginManifest,
    store: DisposableStore,
    slot: K,
    key: string,
    ext: PluginSlotTypeMap[K],
    onDispose?: (key: string) => void,
  ): Disposable {
    const pluginId = manifest.id;
    if (store.disposed) {
      throw new Error(
        `[Context Disposed] Plugin '${pluginId}' attempted to register '${slot}' (${key}) after its context was disposed`,
      );
    }

    const isBuiltinPlugin =
      manifest.trustTier === "builtin" || pluginId.startsWith("builtin.");
    const map = this.getSlotMap(slot);

    if (manifest.trustTier === "third-party" && !manifest.slots.includes(slot)) {
      throw new Error(
        `[Capability Denied] Third-party plugin '${pluginId}' attempted to register undeclared slot '${slot}'`,
      );
    }

    if (
      PROTECTED_STATIC_SLOT_KINDS.has(slot) &&
      !isBuiltinPlugin &&
      BUILTIN_STATIC_SLOT_IDS.has(key)
    ) {
      throw new Error(
        `[Protected Slot ID] Plugin '${pluginId}' cannot overwrite core workbench slot '${key}'`,
      );
    }

    const existing = map.get(key);
    if (existing && existing.pluginId !== pluginId) {
      throw new Error(
        `[Slot ID Collision] '${key}' in '${slot}' is already registered by active plugin '${existing.pluginId}'`,
      );
    }

    map.set(key, { pluginId, ext, store });
    return store.addFn(() => {
      const cur = map.get(key);
      if (cur && cur.pluginId === pluginId && (!cur.store || cur.store === store)) {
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
    this.services.set(serviceId, { pluginId, implementation, store });
    return store.addFn(() => {
      const cur = this.services.get(serviceId);
      if (cur && cur.pluginId === pluginId && (!cur.store || cur.store === store)) {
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

  constructor(onPluginError?: (pluginId: string, slotName: string, err: unknown) => void) {
    this.onPluginError = onPluginError;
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
        if (res && typeof (res as Promise<unknown>).catch === "function") {
          (res as Promise<unknown>).catch((err) => {
            if (entry.pluginId) {
              this.onPluginError?.(entry.pluginId, `event.${String(event)}`, err);
            }
            console.warn(`[KeystavePluginHost] Async ${String(event)} listener error:`, err);
          });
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
