import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { hudStore } from "../core/hudStore.ts";
import { closeAllKsModals } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { ModeLibraryEntry, RuntimeSnapshot } from "../core/types.ts";
import { HUD_ROOT_ID, renderRootSync } from "../hudRoot.tsx";
import {
  applyModeDraftToProject,
  modeLibraryStore,
  refreshModeLibrarySettingsUi,
  resetModeLibraryStoreForTest,
} from "../settings/modeLibrarySettings.ts";
import { ActionConfirmDialog } from "./ActionConfirmDialog.tsx";
import { SettingsModeLibraryIsland } from "./SettingsModeLibraryIsland.tsx";

interface DispatchCall {
  command: string;
  payload: Record<string, unknown>;
}

const calls: DispatchCall[] = [];
let mockModes: ModeLibraryEntry[] = [];
let portal: HTMLElement;
let groupEl: HTMLElement;
let rootEl: HTMLElement;
let unmountRoot: (() => void) | null = null;

function makeSnapshot(): RuntimeSnapshot {
  return {
    has_active_project: true,
    active_project_id: "proj-mode",
    active_project_root: "/proj-mode",
    active_branch_id: "main",
    active_theme_id: "studio",
    active_dimension: "2d",
    active_file_path: "cases/c1.md",
    active_file_content: "",
    projects: [],
    vault_files: [],
    entity_names: [],
    active_mode_schema: {
      id: "decision_os",
      name: { zh: "决策推演", en: "Decision OS" },
      kinds: {
        fact: { class: "evidence", label: { zh: "事实", en: "Fact" } },
      },
    },
    overview: {
      total_cases: 1,
      active_nodes: 2,
      stale_nodes: 0,
      falsified_nodes: 0,
      total_edges: 0,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [],
      unclassified_kinds: [{ kind: "痛点2", count: 3, case_ids: ["c1"] }],
    },
    scene: { nodes: [], edges: [] },
  } as unknown as RuntimeSnapshot;
}

beforeAll(() => {
  (window as unknown as { __TAURI__: unknown }).__TAURI__ = {
    core: {
      invoke: async (_cmd: string, args: DispatchCall) => {
        calls.push({ command: args.command, payload: args.payload });
        if (args.command === "list_mode_library") {
          return { snapshot_omitted: true, result: { modes: mockModes }, error: null };
        }
        if (args.command === "validate_mode_draft") {
          return {
            snapshot_omitted: true,
            result: {
              valid: true,
              id: "custom_ops",
              errors: [],
              warnings: [],
              resolved: { kinds: { fact: { class: "evidence" } } },
            },
            error: null,
          };
        }
        if (args.command === "preview_mode_change") {
          return {
            snapshot_omitted: true,
            result: { valid: true, total_nodes: 3, newly_classified: 1, class_changed: 0 },
            error: null,
          };
        }
        if (args.command === "save_mode_to_library") {
          const entry: ModeLibraryEntry = {
            schema: 1,
            id: "custom_ops",
            source: "user",
            kind_count: 1,
            name: { zh: "运维推演", en: "Ops Mode" },
            description: { zh: "运维", en: "Ops" },
            raw_yaml: String(args.payload.yaml ?? ""),
          };
          mockModes = [...mockModes.filter((m) => m.id !== "custom_ops"), entry];
          return { snapshot_omitted: true, result: { entry, modes: mockModes }, error: null };
        }
        if (args.command === "delete_mode_from_library") {
          mockModes = mockModes.filter((m) => m.id !== args.payload.mode_id);
          return { snapshot_omitted: true, result: { modes: mockModes }, error: null };
        }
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
  resetModeLibraryStoreForTest();
  mockModes = [
    {
      schema: 1,
      id: "decision_os",
      source: "builtin",
      kind_count: 6,
      name: { zh: "决策推演", en: "Decision OS" },
      description: { zh: "通用决策", en: "Decision OS" },
    },
    {
      schema: 1,
      id: "custom_ops",
      source: "user",
      kind_count: 1,
      name: { zh: "运维推演", en: "Ops Mode" },
      description: { zh: "运维", en: "Ops" },
      raw_yaml: "schema: 1\nid: custom_ops\n",
    },
  ];
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");

  portal = document.createElement("div");
  portal.id = HUD_PORTAL_ID;
  document.body.append(portal);

  groupEl = document.createElement("div");
  groupEl.id = "settings-mode-library-group";
  groupEl.dataset.reactIsland = "settings-mode-library";
  document.body.append(groupEl);

  rootEl = document.createElement("div");
  rootEl.id = HUD_ROOT_ID;
  rootEl.hidden = true;
  document.body.append(rootEl);

  const snap = makeSnapshot();
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  const root = renderRootSync(
    rootEl,
    <>
      <SettingsModeLibraryIsland />
      <ActionConfirmDialog />
    </>,
  );
  unmountRoot = () => root.unmount();
});

afterEach(() => {
  closeAllKsModals();
  resetModeLibraryStoreForTest();
  unmountRoot?.();
  unmountRoot = null;
  cleanup();
  document.body.replaceChildren();
});

test("mode validation cannot authorize applying the draft to a relocated project", async () => {
  modeLibraryStore.setState({ editorOpen: true, yamlDraft: "id: custom_ops" });
  await act(async () => {
    const applying = applyModeDraftToProject();
    wb.SNAP = { ...makeSnapshot(), active_project_root: "/relocated" };
    await applying;
  });
  expect(calls.some(c => c.command === "validate_mode_draft")).toBe(true);
  expect(calls.some(c => c.command === "apply_mode_to_project")).toBe(false);
});

test("SettingsModeLibraryIsland loads modes, validates/applies YAML, classifies unclassified tags, and confirms delete", async () => {
  await act(async () => {
    await refreshModeLibrarySettingsUi(true);
  });

  expect(groupEl.querySelectorAll("[data-mode-lib-card]").length).toBe(2);
  expect(document.getElementById("mode-current-name")?.textContent).toContain("decision_os");
  expect(document.getElementById("mode-unclassified-strip")?.hidden).toBe(false);

  // Mode library cards & YAML actions start collapsed and toggle cleanly via #mode-library-expand-btn
  const collapseEl = groupEl.querySelector<HTMLElement>(".ks-mode-lib-collapse")!;
  const expandBtn = document.getElementById("mode-library-expand-btn")!;
  expect(collapseEl.getAttribute("data-expanded")).toBe("false");
  fireEvent.click(expandBtn);
  expect(collapseEl.getAttribute("data-expanded")).toBe("true");
  fireEvent.click(expandBtn);
  expect(collapseEl.getAttribute("data-expanded")).toBe("false");

  // Quick-classify unclassified tag `[痛点2]`
  const uncRow = groupEl.querySelector<HTMLElement>('[data-unc-kind="痛点2"]')!;
  fireEvent.change(uncRow.querySelector(".ks-mode-unc-class")!, { target: { value: "claim" } });
  fireEvent.click(uncRow.querySelector("[data-unc-classify-btn]")!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "classify_unclassified_kind")).toBe(true);
  });
  expect(calls.find((c) => c.command === "classify_unclassified_kind")?.payload).toEqual({
    _origin: { project_id: "proj-mode", project_root: "/proj-mode", branch_id: "main" },
    kind: "痛点2",
    target_class: "claim",
  });

  // Select user mode -> auto-expands container, opens YAML editor, validates, shows delete button
  fireEvent.click(groupEl.querySelector('[data-mode-lib-card="custom_ops"]')!);
  expect(collapseEl.getAttribute("data-expanded")).toBe("true");
  expect(document.getElementById("mode-yaml-editor-panel")?.hidden).toBe(false);
  expect(document.getElementById("mode-yaml-delete-btn")?.hidden).toBe(false);
  await waitFor(() => {
    expect(document.getElementById("mode-yaml-preview-status")?.getAttribute("data-state")).toBe(
      "ok",
    );
  });

  // Apply to project dispatches apply_mode_to_project
  fireEvent.click(document.getElementById("mode-yaml-apply-project-btn")!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "apply_mode_to_project")).toBe(true);
  });

  // Delete user mode opens ActionConfirmDialog -> confirming dispatches delete_mode_from_library
  fireEvent.click(document.getElementById("mode-yaml-delete-btn")!);
  expect(portal.querySelector("#ks-action-confirm-modal:not([data-closed])")).not.toBeNull();
  fireEvent.click(document.getElementById("submit-action-confirm-modal-btn")!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "delete_mode_from_library")).toBe(true);
  });
  expect(calls.find((c) => c.command === "delete_mode_from_library")?.payload).toEqual({
    mode_id: "custom_ops",
  });
});
