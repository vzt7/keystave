// State store for plugin modals rendered by Base UI `<Dialog>` inside `<PluginModalHost />`.
import { createStore } from "zustand/vanilla";
import { sanitizePluginHtmlFragment } from "../../plugins/pluginContracts.ts";

export interface PluginModalRequest {
  id: string;
  pluginId: string;
  title: string;
  subtitle?: string;
  bodyHtml: string;
  confirmText?: string;
  cancelText?: string;
  onConfirm?: (modalEl: HTMLElement) => void | boolean | Promise<void | boolean>;
  onError?: (err: unknown) => void;
}

export interface PluginModalState {
  modals: PluginModalRequest[];
  openModal(request: Omit<PluginModalRequest, "id"> & { id?: string }): string;
  closeModal(id: string): void;
  closePluginModals(pluginId: string): void;
  closeAll(): boolean;
}

export const pluginModalStore = createStore<PluginModalState>()((set, get) => ({
  modals: [],
  openModal: (request) => {
    const id = request.id?.trim() || `ks-plugin-modal-${request.pluginId}`;
    const entry: PluginModalRequest = {
      ...request,
      id,
      bodyHtml: sanitizePluginHtmlFragment(request.bodyHtml),
    };
    set((state) => {
      const filtered = state.modals.filter((m) => m.id !== id);
      return { modals: [...filtered, entry] };
    });
    return id;
  },
  closeModal: (id) =>
    set((state) => ({
      modals: state.modals.filter((m) => m.id !== id),
    })),
  closePluginModals: (pluginId) =>
    set((state) => ({
      modals: state.modals.filter((m) => m.pluginId !== pluginId),
    })),
  closeAll: () => {
    const hadAny = get().modals.length > 0;
    if (hadAny) {
      set({ modals: [] });
    }
    return hadAny;
  },
}));

export function openPluginModal(request: Omit<PluginModalRequest, "id"> & { id?: string }): string {
  return pluginModalStore.getState().openModal(request);
}

export function closePluginModal(id: string): void {
  pluginModalStore.getState().closeModal(id);
}

export function closePluginModalsByPlugin(pluginId: string): void {
  pluginModalStore.getState().closePluginModals(pluginId);
}

export function closeAllPluginModals(): boolean {
  return pluginModalStore.getState().closeAll();
}
