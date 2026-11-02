// HUD state shared by React components and legacy modules (docs/engineering/hud-react-migration.md D3).
// Updates replace objects, never mutate them. Per-frame canvas state stays on `wb` and never enters here.
import { createStore } from "zustand/vanilla";
import type { LangCode, RuntimeSnapshot } from "./types.ts";

export interface HudState {
  /** The current snapshot; `callIpcResult` writes it next to `wb.SNAP`, behind the same digest gate. */
  snapshot: RuntimeSnapshot | null;
  lang: LangCode;
  setSnapshot(snapshot: RuntimeSnapshot): void;
  /** Mirrors a legacy in-place write to `wb.SNAP` (theme switch, plugin edits) as a replaced copy. */
  patchSnapshot(patch: Partial<RuntimeSnapshot>): void;
  setLang(lang: LangCode): void;
}

export const hudStore = createStore<HudState>()((set) => ({
  snapshot: null,
  lang: "zh",
  // A copy, because legacy code writes fields of `wb.SNAP` in place (`latest_frame` on every gated poll).
  setSnapshot: (snapshot) => set({ snapshot: { ...snapshot } }),
  patchSnapshot: (patch) =>
    set((state) => (state.snapshot ? { snapshot: { ...state.snapshot, ...patch } } : state)),
  setLang: (lang) => set({ lang }),
}));
