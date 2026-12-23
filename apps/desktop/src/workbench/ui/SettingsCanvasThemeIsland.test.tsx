import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { hudStore } from "../core/hudStore.ts";
import { closeAllKsModals } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { HUD_ROOT_ID, renderRootSync } from "../hudRoot.tsx";
import { resetCanvasThemeSettingsStoreForTest } from "../settings/themeSettings.ts";
import { ActionConfirmDialog } from "./ActionConfirmDialog.tsx";
import { SettingsCanvasThemeIsland } from "./SettingsCanvasThemeIsland.tsx";

interface DispatchCall {
  command: string;
  payload: Record<string, unknown>;
}

const calls: DispatchCall[] = [];
let portal: HTMLElement;
let groupEl: HTMLElement;
let rootEl: HTMLElement;
let unmountRoot: (() => void) | null = null;

function makeSnapshot(): RuntimeSnapshot {
  return {
    active_project_id: "proj-theme",
    active_branch_id: "main",
    active_theme_id: "cosmos",
    active_dimension: "2d",
    active_file_path: "cases/c1.md",
    active_file_content: "",
    projects: [],
    vault_files: [],
    entity_names: [],
    overview: {
      total_cases: 0,
      active_nodes: 0,
      stale_nodes: 0,
      falsified_nodes: 0,
      total_edges: 0,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [],
    },
    scene: { nodes: [], edges: [] },
  } as unknown as RuntimeSnapshot;
}

beforeAll(() => {
  (window as unknown as { __TAURI__: unknown }).__TAURI__ = {
    core: {
      invoke: async (_cmd: string, args: DispatchCall) => {
        calls.push({ command: args.command, payload: args.payload });
        return { snapshot_omitted: true, result: null, error: null };
      },
    },
  };
});

afterAll(() => {
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
});

beforeEach(() => {
  calls.length = 0;
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");

  const snap = makeSnapshot();
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  resetCanvasThemeSettingsStoreForTest();

  portal = document.createElement("div");
  portal.id = HUD_PORTAL_ID;
  document.body.append(portal);

  groupEl = document.createElement("div");
  groupEl.id = "settings-canvas-theme-group";
  groupEl.dataset.reactIsland = "settings-canvas-theme";
  document.body.append(groupEl);

  rootEl = document.createElement("div");
  rootEl.id = HUD_ROOT_ID;
  rootEl.hidden = true;
  document.body.append(rootEl);

  const root = renderRootSync(
    rootEl,
    <>
      <SettingsCanvasThemeIsland />
      <ActionConfirmDialog />
    </>,
  );
  unmountRoot = () => root.unmount();
});

afterEach(() => {
  closeAllKsModals();
  resetCanvasThemeSettingsStoreForTest();
  unmountRoot?.();
  unmountRoot = null;
  cleanup();
  document.body.replaceChildren();
});

test("SettingsCanvasThemeIsland renders built-in gallery, creates custom theme draft, and dispatches save_canvas_theme", async () => {
  const cards = groupEl.querySelectorAll("[data-theme-card]");
  expect(cards.length).toBeGreaterThanOrEqual(5);
  expect(groupEl.querySelector('[data-theme-card="cosmos"]')?.classList.contains("active")).toBe(
    true,
  );
  expect(document.getElementById("canvas-theme-customize")?.hidden).toBe(true);

  // Open create mode via New Theme button
  fireEvent.click(document.getElementById("theme-action-new-btn")!);
  expect(document.getElementById("canvas-theme-customize")?.hidden).toBe(false);
  expect(document.getElementById("theme-custom-mode-badge")?.getAttribute("data-mode")).toBe(
    "create",
  );

  // Typing theme name auto-suggests file ID and changing accent updates draft token
  fireEvent.change(document.getElementById("theme-custom-name")!, {
    target: { value: "Midnight Lab" },
  });
  expect((document.getElementById("theme-custom-id") as HTMLInputElement).value).toBe(
    "midnight-lab",
  );
  fireEvent.change(document.getElementById("theme-custom-accent")!, {
    target: { value: "#34d399" },
  });

  // Save dispatches save_canvas_theme with extends: cosmos and modified token
  fireEvent.click(document.getElementById("theme-custom-save")!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "save_canvas_theme")).toBe(true);
  });
  const saveCall = calls.find((c) => c.command === "save_canvas_theme");
  expect(saveCall?.payload).toMatchObject({
    theme: {
      id: "midnight-lab",
      extends: "cosmos",
      tokens: {
        "accent.primary": "#34D399",
      },
    },
  });
  expect(document.getElementById("canvas-theme-customize")?.hidden).toBe(true);
});

test("SettingsCanvasThemeIsland edit mode toggles open/closed and switches Colors / 3D / 2D tabs", async () => {
  fireEvent.click(document.getElementById("theme-action-edit-btn")!);
  expect(document.getElementById("canvas-theme-customize")?.hidden).toBe(false);
  expect(document.getElementById("theme-custom-mode-badge")?.getAttribute("data-mode")).toBe(
    "update",
  );
  expect(document.getElementById("theme-custom-base-field")?.hidden).toBe(true);

  const panelBase = document.getElementById("theme-custom-panel-base")!;
  const panel3d = document.getElementById("theme-custom-panel-3d")!;
  const panel2d = document.getElementById("theme-custom-panel-2d")!;
  expect(panelBase.hidden).toBe(false);
  expect(panel3d.hidden).toBe(true);
  expect(panel2d.hidden).toBe(true);

  // Switch to 3D Style tab and confirm only 3D modules & parameter groups show
  fireEvent.click(document.getElementById("theme-custom-tab-3d")!);
  expect(panelBase.hidden).toBe(true);
  expect(panel3d.hidden).toBe(false);
  expect(panel2d.hidden).toBe(true);
  expect(panel3d.querySelector('[data-theme-module="backdrop3d"]')).not.toBeNull();
  expect(panel3d.querySelector('[data-theme-module="backdrop2d"]')).toBeNull();

  // Switch to 2D Style tab via keyboard ArrowRight
  fireEvent.keyDown(document.getElementById("theme-custom-tabs")!, { key: "ArrowRight" });
  expect(panel3d.hidden).toBe(true);
  expect(panel2d.hidden).toBe(false);
  expect(panel2d.querySelector('[data-theme-module="backdrop2d"]')).not.toBeNull();
  expect(panel2d.querySelector('[data-theme-module="card"]')).not.toBeNull();

  // Clicking edit again closes the panel, and reopening resets back to Colors & Motion tab
  fireEvent.click(document.getElementById("theme-action-edit-btn")!);
  expect(document.getElementById("canvas-theme-customize")?.hidden).toBe(true);
  fireEvent.click(document.getElementById("theme-action-edit-btn")!);
  expect(panelBase.hidden).toBe(false);
  expect(panel2d.hidden).toBe(true);
});
