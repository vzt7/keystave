import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { dialogStore } from "../core/dialogStore.ts";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import { closeAllKsModals, isModalOpen, openActionConfirmModal } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { appUpdateStore, openUpdatesSettingsAndCheck } from "../settings/appUpdater.ts";
import { resetAppZoomForTest, appZoomStore, APP_ZOOM_STORAGE_KEY } from "../settings/appZoom.ts";
import { resetByokSyncStateForTest, syncByokSettingsAndRuntimeUi } from "../settings/byokSettings.ts";
import { byokSettingsStore, resetByokSettingsStoreForTest } from "../settings/byokSettingsStore.ts";
import { closeSettingsModal, openSettingsModalAtTab } from "../settings/settingsModal.ts";
import { ActionConfirmDialog } from "./ActionConfirmDialog.tsx";
import { SettingsDialog } from "./SettingsDialog.tsx";

function makeSnapshot(): RuntimeSnapshot {
  return {
    active_project_id: "settings-proj",
    active_branch_id: "main",
    active_theme_id: "cosmos",
    active_dimension: "2d",
    active_file_path: "sources/notes.md",
    active_file_content: "",
    agent_permission: "confirm_risky",
    mcp_permission: "allow_writes",
    projects: [
      {
        project_id: "settings-proj",
        name: "Settings Project",
        root_path: "/tmp/settings-proj",
        case_count: 1,
        source_count: 1,
        principle_count: 0,
      },
    ],
    vault_files: [],
    entity_names: [],
    overview: {
      total_cases: 1,
      active_nodes: 0,
      stale_nodes: 0,
      falsified_nodes: 0,
      total_edges: 0,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [],
    },
    scene: { nodes: [], edges: [] },
    byok: {
      byok_configured: false,
      project_override_enabled: false,
      api_key_env_present: false,
      global_config: {
        enabled: false,
        provider: "openai-compatible",
        model: "qwen2.5:14b",
        models: ["qwen2.5:14b"],
        base_url: "http://127.0.0.1:11434/v1",
        api_key_env: "",
        api_key_set: false,
        api_key_available: false,
      },
      project_config: {
        enabled: false,
        provider: "openai-compatible",
        model: "qwen2.5:14b",
        models: ["qwen2.5:14b"],
        base_url: "http://127.0.0.1:11434/v1",
        api_key_env: "",
        api_key_set: false,
        api_key_available: false,
      },
      effective_config: {
        enabled: false,
        provider: "openai-compatible",
        model: "qwen2.5:14b",
        models: ["qwen2.5:14b"],
        base_url: "http://127.0.0.1:11434/v1",
        api_key_env: "",
        api_key_set: false,
        api_key_available: false,
      },
    },
  } as unknown as RuntimeSnapshot;
}

const origOpenOnboarding = hooks.openFirstRunOnboarding;

beforeEach(() => {
  wb.currentLang = "zh";
  wb.activeSettingsTab = "workspace";
  wb.activeLayoutAlgo = "dag_layered";
  wb.activeEdgeIntensity = "focus_reactive";
  wb.activeTerritoryPadding = "standard";
  wb.activeByokScopeTab = "global";
  wb.activeProjectByokPolicy = "inherit";
  hudStore.getState().setLang("zh");
  const snap = makeSnapshot();
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  resetAppZoomForTest();
  appUpdateStore.getState().reset();
  resetByokSyncStateForTest();
  resetByokSettingsStoreForTest();
  closeAllKsModals();

  document.body.innerHTML = `<div id="${HUD_PORTAL_ID}"></div>`;
  syncByokSettingsAndRuntimeUi(true);
});

afterEach(() => {
  hooks.openFirstRunOnboarding = origOpenOnboarding;
  closeAllKsModals();
  cleanup();
  wb.SNAP = null;
  resetAppZoomForTest();
  appUpdateStore.getState().reset();
  resetByokSyncStateForTest();
  resetByokSettingsStoreForTest();
});

test("SettingsDialog opens into #ks-react-portal, switches all 5 tabs, updates workspace prefs, and clears ephemeral BYOK key on close", async () => {
  let onboardingOpened = false;
  hooks.openFirstRunOnboarding = () => {
    onboardingOpened = true;
  };

  render(
    <>
      <SettingsDialog />
      <ActionConfirmDialog />
    </>,
  );

  expect(document.getElementById("ks-settings-modal")).toBeNull();

  act(() => {
    openSettingsModalAtTab("workspace");
  });

  const modal = document.getElementById("ks-settings-modal");
  expect(modal).not.toBeNull();
  expect(modal?.getAttribute("data-active-settings-tab")).toBe("workspace");
  expect(isModalOpen()).toBe(true);

  // Switch through MCP -> BYOK -> Plugins tabs
  fireEvent.click(document.querySelector('[data-settings-tab="mcp"]')!);
  expect(modal?.getAttribute("data-active-settings-tab")).toBe("mcp");
  expect(document.getElementById("settings-mcp-pane")?.hidden).toBe(false);

  fireEvent.click(document.querySelector('[data-settings-tab="byok"]')!);
  expect(modal?.getAttribute("data-active-settings-tab")).toBe("byok");
  expect(document.getElementById("settings-byok-section")?.hidden).toBe(false);

  // Type an ephemeral API key, then verify closing SettingsDialog wipes it immediately (Invariant 8)
  fireEvent.click(document.getElementById("byok-edit-connection")!);
  fireEvent.change(document.getElementById("settings-byok-apikey-input")!, {
    target: { value: "sk-ephemeral-close-check" },
  });
  expect(byokSettingsStore.getState().apiKey).toBe("sk-ephemeral-close-check");

  fireEvent.click(document.querySelector('[data-settings-tab="plugins"]')!);
  expect(modal?.getAttribute("data-active-settings-tab")).toBe("plugins");
  expect(document.getElementById("settings-plugins-section")?.hidden).toBe(false);

  // Switch to About tab and verify updater + onboarding + update indicator dot live there
  expect(document.getElementById("settings-about-update-dot")).toBeNull();
  act(() => {
    appUpdateStore.getState().setState({
      ...appUpdateStore.getState().state,
      phase: "available",
      targetVersion: "0.2.0",
    });
  });
  expect(document.getElementById("settings-about-update-dot")?.getAttribute("data-update-tone")).toBe(
    "available",
  );
  act(() => {
    appUpdateStore.getState().setState({
      ...appUpdateStore.getState().state,
      phase: "installed",
      targetVersion: "0.2.0",
    });
  });
  expect(document.getElementById("settings-about-update-dot")?.getAttribute("data-update-tone")).toBe(
    "installed",
  );

  fireEvent.click(document.querySelector('[data-settings-tab="about"]')!);
  expect(modal?.getAttribute("data-active-settings-tab")).toBe("about");
  const aboutPane = document.getElementById("settings-about-pane");
  expect(aboutPane?.hidden).toBe(false);
  expect(aboutPane?.contains(document.getElementById("settings-app-update-group"))).toBe(true);
  expect(aboutPane?.contains(document.getElementById("settings-open-onboarding-btn"))).toBe(true);
  expect(aboutPane?.querySelector(".ks-about-tagline")?.textContent).toBe("随手记录，交给 Agent 提炼，一起探索。");
  expect(aboutPane?.textContent).toContain("~/.keystave/config.toml");
  expect(aboutPane?.textContent).toContain("~/.keystave/secrets.enc");
  expect(aboutPane?.textContent).not.toContain("配置与密钥");
  expect(aboutPane?.textContent).not.toContain("Config & Keys");

  // Return to workspace tab and update Interface Zoom via stepper buttons, preset Select, and Reset button
  fireEvent.click(document.querySelector('[data-settings-tab="workspace"]')!);
  const zoomControl = document.getElementById("settings-app-zoom-control")!;
  const zoomResetBtn = document.getElementById("settings-app-zoom-reset-btn") as HTMLButtonElement;
  const zoomStepper = zoomControl.querySelector(".ks-app-zoom-stepper") as HTMLElement;
  expect(
    Boolean(zoomResetBtn.compareDocumentPosition(zoomStepper) & Node.DOCUMENT_POSITION_FOLLOWING),
  ).toBe(true);
  const zoomInBtn = document.getElementById("settings-app-zoom-in-btn") as HTMLButtonElement;
  const zoomOutBtn = document.getElementById("settings-app-zoom-out-btn") as HTMLButtonElement;
  expect(zoomResetBtn.disabled).toBe(true);

  fireEvent.click(zoomInBtn);
  expect(appZoomStore.getState().factor).toBe(1.1);
  expect(window.localStorage.getItem(APP_ZOOM_STORAGE_KEY)).toBe("1.1");
  expect(document.documentElement.dataset.appZoom).toBe("110");
  expect(zoomResetBtn.disabled).toBe(false);

  fireEvent.click(document.getElementById("settings-app-zoom-select")!);
  const zoom140Opt = await waitFor(() => {
    const items = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
    const match = items.find((el) => el.textContent?.includes("140%"));
    if (!match) throw new Error("140% zoom option not found yet");
    return match;
  });
  await act(async () => {
    fireEvent.pointerDown(zoom140Opt);
    fireEvent.mouseUp(zoom140Opt);
    fireEvent.click(zoom140Opt);
  });
  expect(appZoomStore.getState().factor).toBe(1.4);

  fireEvent.click(zoomOutBtn);
  expect(appZoomStore.getState().factor).toBe(1.25);

  fireEvent.click(zoomResetBtn);
  expect(appZoomStore.getState().factor).toBe(1.0);
  expect(window.localStorage.getItem(APP_ZOOM_STORAGE_KEY)).toBeNull();
  expect(zoomResetBtn.disabled).toBe(true);

  // Update Edge Intensity via Base UI Select
  fireEvent.click(document.getElementById("settings-edge-intensity-select")!);
  const fullEdgeOpt = await waitFor(() => {
    const items = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
    const match = items.find((el) => el.textContent?.includes("始终显示全部连线"));
    if (!match) throw new Error("edge option not found yet");
    return match;
  });
  await act(async () => {
    fireEvent.pointerDown(fullEdgeOpt);
    fireEvent.mouseUp(fullEdgeOpt);
    fireEvent.click(fullEdgeOpt);
  });
  expect(wb.activeEdgeIntensity).toBe("full");

  // Update 4-tier Node & Group Spacing via Base UI Select (`疏朗` / `wide`)
  fireEvent.click(document.getElementById("settings-territory-padding-select")!);
  const wideSpacingOpt = await waitFor(() => {
    const items = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
    const match = items.find((el) => el.textContent?.includes("疏朗"));
    if (!match) throw new Error("wide spacing option not found yet");
    return match;
  });
  await act(async () => {
    fireEvent.pointerDown(wideSpacingOpt);
    fireEvent.mouseUp(wideSpacingOpt);
    fireEvent.click(wideSpacingOpt);
  });
  expect(wb.activeTerritoryPadding).toBe("wide");
  expect(dialogStore.getState().settings.territoryPadding).toBe("wide");

  // Stacking: opening ActionConfirmDialog while SettingsDialog is open keeps SettingsDialog alive when confirm cancels
  act(() => {
    openActionConfirmModal({
      actionKey: "test-settings-stack",
      title: "Reset item?",
      description: "Confirm stacking behavior",
      onConfirm: () => {},
    });
  });
  expect(document.getElementById("ks-action-confirm-modal")).not.toBeNull();
  fireEvent.click(document.getElementById("cancel-action-confirm-modal-btn")!);
  expect(dialogStore.getState().settings.open).toBe(true);

  // Switch to About tab and click "Open Onboarding" -> closes SettingsDialog, clears ephemeral BYOK key, and triggers onboarding hook
  fireEvent.click(document.querySelector('[data-settings-tab="about"]')!);
  fireEvent.click(document.getElementById("settings-open-onboarding-btn")!);
  expect(dialogStore.getState().settings.open).toBe(false);
  expect(byokSettingsStore.getState().apiKey).toBe("");
  expect(onboardingOpened).toBe(true);

  // openUpdatesSettingsAndCheck() opens Settings directly on the About tab
  act(() => {
    openUpdatesSettingsAndCheck();
  });
  expect(dialogStore.getState().settings.open).toBe(true);
  expect(dialogStore.getState().settings.activeTab).toBe("about");

  // Reopen on MCP and close via closeSettingsModal()
  act(() => {
    openSettingsModalAtTab("mcp");
  });
  expect(dialogStore.getState().settings.open).toBe(true);
  act(() => {
    closeSettingsModal();
  });
  expect(dialogStore.getState().settings.open).toBe(false);
});
