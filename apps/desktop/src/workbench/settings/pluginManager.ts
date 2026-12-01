// Pure `.ts` store bridge for `<SettingsPluginsIsland />` (`workbench/ui/SettingsPluginsIsland.tsx`).
import { createStore } from "zustand/vanilla";

export interface PluginsSettingsStoreState {
  revision: number;
  bump(): void;
}

export const pluginsSettingsStore = createStore<PluginsSettingsStoreState>()((set) => ({
  revision: 0,
  bump: () => set((prev) => ({ revision: prev.revision + 1 })),
}));

/** Signals `<SettingsPluginsIsland />` to re-read installed plugin state from `wb.pluginHost`. */
export function renderSettingsPluginsManager(): void {
  pluginsSettingsStore.getState().bump();
}
