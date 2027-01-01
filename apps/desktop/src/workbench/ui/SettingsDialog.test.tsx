import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { dialogStore } from "../core/dialogStore.ts";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import * as ipc from "../core/ipc.ts";
import { closeAllKsModals, isModalOpen, openActionConfirmModal } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { appUpdateStore, openUpdatesSettingsAndCheck } from "../settings/appUpdater.ts";
import { resetAppZoomForTest, appZoomStore, APP_ZOOM_STORAGE_KEY } from "../settings/appZoom.ts";
import {
  addByokModels,
  removeByokModel,
  resetByokSyncStateForTest,
  selectByokProjectPolicy,
  selectByokScopeTab,
  setByokApiKey,
  setByokBaseUrl,
  syncByokSettingsAndRuntimeUi,
} from "../settings/byokSettings.ts";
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
  vi.restoreAllMocks();
  hooks.openFirstRunOnboarding = origOpenOnboarding;
  closeAllKsModals();
  cleanup();
  wb.SNAP = null;
  resetAppZoomForTest();
  appUpdateStore.getState().reset();
  resetByokSyncStateForTest();
  resetByokSettingsStoreForTest();
});

const clickId = (id: string) => fireEvent.click(document.getElementById(id)!);

test("closing a modified model list offers to keep editing or explicitly discard it", () => {
  render(<SettingsDialog />);
  act(() => openSettingsModalAtTab("byok"));
  expect(document.getElementById("byok-unsaved")).toBeNull();
  act(() => addByokModels(["local-1", "local-2"]));
  expect(document.getElementById("byok-unsaved")?.textContent).toBe("未保存");
  clickId("close-settings-modal-btn");
  expect(document.getElementById("byok-exit-primary-btn")?.textContent).toBe("保存并关闭");
  clickId("byok-keep-editing-btn");
  expect(byokSettingsStore.getState().models).toEqual(["local-1", "local-2"]);
  clickId("close-settings-modal-btn");
  clickId("byok-discard-btn");
  expect(dialogStore.getState().settings.open).toBe(false);
  expect(byokSettingsStore.getState().models).toEqual([]);
  expect(byokSettingsStore.getState().pendingExit).toBeNull();
});

test("save and close waits for the host and reopens with the saved models and default", async () => {
  render(<SettingsDialog />);
  act(() => openSettingsModalAtTab("byok"));
  act(() => addByokModels(["local-1", "local-2"]));
  const save = vi.spyOn(ipc, "callIpcResult").mockImplementationOnce(async () => {
    const saved = wb.SNAP!;
    const byok = saved.byok!;
    byok.global_config = { ...byok.global_config, enabled: true,
      model: "local-1", models: ["local-1", "local-2"] };
    return { snapshot: saved, result: null, error: null };
  });
  clickId("close-settings-modal-btn");
  clickId("byok-exit-primary-btn");
  expect(dialogStore.getState().settings.open).toBe(true);
  expect(save).toHaveBeenCalledWith("configure_byok_provider", expect.objectContaining({
    scope: "global", model: "local-1", models: ["local-1", "local-2"],
  }));
  await waitFor(() => expect(dialogStore.getState().settings.open).toBe(false));
  act(() => openSettingsModalAtTab("byok"));
  expect(byokSettingsStore.getState()).toMatchObject({ models: ["local-1", "local-2"], activeModel: "local-1" });
  expect(document.getElementById("byok-unsaved")).toBeNull();
});

test("a failed exit save leaves the form open, and undoing changes clears the guard", async () => {
  render(<SettingsDialog />);
  act(() => openSettingsModalAtTab("byok"));
  act(() => setByokBaseUrl("http://localhost:1234/v1"));
  clickId("close-settings-modal-btn");
  clickId("byok-exit-primary-btn");
  await waitFor(() => expect(byokSettingsStore.getState().pendingExit).toBeNull());
  expect(byokSettingsStore.getState().probeStatus.state).toBe("error");
  expect(dialogStore.getState().settings.open).toBe(true);
  expect(byokSettingsStore.getState().baseUrl).toBe("http://localhost:1234/v1");
  act(() => setByokBaseUrl("http://127.0.0.1:11434/v1"));
  act(() => addByokModels(["local-1"]));
  act(() => removeByokModel("local-1"));
  clickId("close-settings-modal-btn");
  expect(dialogStore.getState().settings.open).toBe(false);
});

test("closing from another pane protects both scopes and offers review without saving a hidden form", () => {
  render(<SettingsDialog />);
  act(() => openSettingsModalAtTab("byok"));
  act(() => addByokModels(["global-model"]));
  act(() => setByokApiKey("ephemeral"));
  act(() => selectByokScopeTab("project"));
  expect(document.getElementById("byok-unsaved")?.textContent).toBe("全局默认未保存");
  act(() => selectByokProjectPolicy("custom"));
  act(() => addByokModels(["project-model"]));
  act(() => selectByokProjectPolicy("inherit"));
  expect(document.getElementById("byok-unsaved")?.textContent).toBe("全局和项目均未保存");
  fireEvent.click(document.querySelector('[data-settings-tab="about"]')!);
  clickId("settings-open-onboarding-btn");
  expect(byokSettingsStore.getState().pendingExit?.scope).toBe("both");
  expect(JSON.stringify(byokSettingsStore.getState().drafts)).not.toContain("ephemeral");
  expect(document.getElementById("byok-exit-primary-btn")?.textContent).toBe("查看更改");
  clickId("byok-exit-primary-btn");
  expect(dialogStore.getState().settings.activeTab).toBe("byok");
  expect(byokSettingsStore.getState().models).toEqual(["project-model"]);
  expect(byokSettingsStore.getState().drafts.global?.models).toEqual(["global-model"]);
  act(() => selectByokScopeTab("global"));
  expect(byokSettingsStore.getState().models).toEqual(["global-model"]);
  expect(byokSettingsStore.getState().apiKey).toBe("");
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

  // About exposes the same localized status as the updater, including before the tab opens.
  const aboutTab = document.querySelector('[data-settings-tab="about"]')!;
  expect(aboutTab.hasAttribute("aria-describedby")).toBe(false);
  expect(document.getElementById("settings-about-update")).toBeNull();
  act(() => {
    appUpdateStore.getState().setState({
      ...appUpdateStore.getState().state,
      phase: "available",
      targetVersion: "0.2.0",
    });
  });
  expect(document.getElementById("settings-about-update")?.getAttribute("data-update-state")).toBe(
    "available",
  );
  act(() => {
    appUpdateStore.getState().setState({
      ...appUpdateStore.getState().state,
      phase: "installed",
      targetVersion: "0.2.0",
    });
  });
  expect(document.getElementById("settings-about-update")?.getAttribute("data-update-state")).toBe(
    "installed",
  );

  const statusId = aboutTab.getAttribute("aria-describedby");
  expect(statusId).toBe("settings-update-status-text");
  expect(document.getElementById(statusId!)?.textContent).toContain("更新已就绪");
  fireEvent.click(aboutTab);
  expect(modal?.getAttribute("data-active-settings-tab")).toBe("about");
  const aboutPane = document.getElementById("settings-about-pane");
  expect(aboutPane?.hidden).toBe(false);
  expect(aboutPane?.contains(document.getElementById("settings-app-update-group"))).toBe(true);
  expect(aboutPane?.contains(document.getElementById("settings-open-onboarding-btn"))).toBe(true);
  expect(aboutPane?.querySelector(".ks-about-tagline")?.textContent).toBe("你记录想法，Agent 建立关联，一起探索。");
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
