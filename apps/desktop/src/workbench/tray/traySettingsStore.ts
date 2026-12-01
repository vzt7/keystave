// Pure `.ts` leaf store notifying `<SettingsMcpIsland />` of tray/follow runtime changes.
import { createStore } from "zustand/vanilla";

export interface TraySettingsStoreState {
  revision: number;
  bump(): void;
}

export const traySettingsStore = createStore<TraySettingsStoreState>()((set) => ({
  revision: 0,
  bump: () => set((prev) => ({ revision: prev.revision + 1 })),
}));

export function bumpTraySettingsRevision(): void {
  traySettingsStore.getState().bump();
}
