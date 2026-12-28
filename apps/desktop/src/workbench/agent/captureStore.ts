import { createStore } from "zustand/vanilla";
import { projectScope } from "../core/projectScope.ts";
import type { RuntimeSnapshot } from "../core/types.ts";

// Local note drafts outlive tab changes. They are never chat history, model context or browser storage.
interface CaptureDraft {
  text: string;
  saving: boolean;
  error: string;
  receipts: { path: string; preview: string }[];
}
export const emptyCapture: CaptureDraft = { text: "", saving: false, error: "", receipts: [] };
export const captureStore = createStore<{
  scope: string | null;
  drafts: Record<string, CaptureDraft>;
}>(() => ({ scope: null, drafts: {} }));

export function captureScope(snapshot: RuntimeSnapshot | null): string {
  return JSON.stringify(projectScope(snapshot));
}

export function modelIdentity(snapshot: RuntimeSnapshot | null) {
  const cfg = snapshot?.byok?.effective_config;
  return JSON.stringify([cfg?.provider, cfg?.base_url, cfg?.model, cfg?.enabled, snapshot?.agent_permission]);
}

export function showChat() {
  captureStore.setState({ scope: null });
}

export function patchCapture(key: string, changes: Partial<CaptureDraft>) {
  captureStore.setState(({ drafts }) => ({
    drafts: { ...drafts, [key]: { ...(drafts[key] ?? emptyCapture), ...changes } },
  }));
}
