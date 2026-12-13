// Create-project and relocate-project React Base UI dialog tests (`<CreateProjectDialog />`, `<RelocateProjectDialog />`).
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { hudStore } from "../core/hudStore.ts";
import { closeAllKsModals, isModalOpen } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { HUD_ROOT_ID, renderRootSync } from "../hudRoot.tsx";
import { applyLanguage } from "../language.ts";
import {
  closeActiveCustomSelect,
  initCustomSelectsAndMenuHoverTransitions,
  refreshAllCustomSelects,
} from "../toolbar/customSelect.ts";
import { CreateProjectDialog, RelocateProjectDialog } from "../ui/ProjectDialogs.tsx";
import {
  applyInspectionToCreateProjectModal,
  openCreateProjectModal,
  openRelocateProjectModal,
  wireCreateProjectModal,
} from "./createProjectModal.ts";

let portal: HTMLElement;
let rootEl: HTMLElement;
let unmountRoot: (() => void) | null = null;

beforeEach(() => {
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");
  wb.SNAP = null;
  hudStore.setState({ snapshot: null });
  wb.pendingProjectDirectoryInspection = null;
  wb.pendingRelocateProjectId = null;
  wb.createProjFieldsManuallyEdited = false;

  document.body.innerHTML = `<select class="ks-select" id="project-select"><option value="proj-alpha" selected>Alpha (2)</option><option value="proj-beta">Beta (1)</option></select>`;
  portal = document.createElement("div");
  portal.id = HUD_PORTAL_ID;
  document.body.append(portal);

  rootEl = document.createElement("div");
  rootEl.id = HUD_ROOT_ID;
  rootEl.hidden = true;
  document.body.append(rootEl);

  initCustomSelectsAndMenuHoverTransitions();
  wireCreateProjectModal();
  const root = renderRootSync(
    rootEl,
    <>
      <CreateProjectDialog />
      <RelocateProjectDialog />
    </>,
  );
  unmountRoot = () => root.unmount();
});

afterEach(() => {
  closeActiveCustomSelect();
  closeAllKsModals();
  unmountRoot?.();
  unmountRoot = null;
  cleanup();
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  wb.SNAP = null;
  hudStore.setState({ snapshot: null });
  wb.pendingProjectDirectoryInspection = null;
  wb.pendingRelocateProjectId = null;
  wb.createProjFieldsManuallyEdited = false;
  document.body.replaceChildren();
});

test("new project modal theme tabs switch cleanly without mismatch between strategy and humanistic", () => {
  act(() => {
    openCreateProjectModal();
  });

  const modal = document.getElementById("create-project-modal");
  const tabList = document.getElementById("new-proj-theme-tabs")!;
  const tabs = document.querySelectorAll<HTMLButtonElement>("#new-proj-theme-tabs [data-proj-theme-tab]");
  const [tabUniversal, tabStrategy, tabHumanistic, tabCreative] = Array.from(tabs);

  const getGrid = () => document.querySelector<HTMLElement>("#new-proj-mode-cards .ks-proj-mode-grid");
  const getVisibleModeIds = () =>
    Array.from(document.querySelectorAll<HTMLElement>("#new-proj-mode-cards [data-proj-mode-card]")).map(
      (el) => el.dataset.projModeCard,
    );

  expect(tabUniversal.dataset.projThemeTab).toBe("universal");
  expect(tabStrategy.dataset.projThemeTab).toBe("strategy");
  expect(tabHumanistic.dataset.projThemeTab).toBe("humanistic");
  expect(tabCreative.dataset.projThemeTab).toBe("creative");

  // 1) Initial universal tab uses a dedicated 1-column grid with only universal_core (no is-full-span)
  const initialGrid = getGrid();
  expect(initialGrid?.getAttribute("data-columns")).toBe("1");
  expect(getVisibleModeIds()).toEqual(["universal_core"]);
  expect(document.querySelector('[data-proj-mode-card="universal_core"]')?.classList.contains("is-full-span")).toBe(
    false,
  );
  expect(document.querySelector('[data-proj-mode-card="universal_core"]')?.getAttribute("aria-checked")).toBe("true");

  // 2) Strategy tab renders 2 cards in a 2-column grid; re-clicking the active tab preserves selection of card #2
  fireEvent.click(tabStrategy);
  expect(modal?.getAttribute("data-active-theme-tab")).toBe("strategy");
  expect(tabStrategy.getAttribute("aria-selected")).toBe("true");
  expect(tabHumanistic.getAttribute("aria-selected")).toBe("false");
  expect(getGrid()?.getAttribute("data-columns")).toBe("2");
  expect(getVisibleModeIds()).toEqual(["adr_architect", "venture_decision"]);
  expect(document.querySelector('[data-proj-mode-card="research_inquiry"]')).toBeNull();

  const ventureCard = document.querySelector<HTMLElement>('[data-proj-mode-card="venture_decision"]')!;
  fireEvent.click(ventureCard);
  expect(ventureCard.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(tabStrategy);
  expect(
    document.querySelector<HTMLElement>('[data-proj-mode-card="venture_decision"]')?.getAttribute("aria-checked"),
  ).toBe("true");

  // 3) Humanistic tab renders its 2 cards
  fireEvent.click(tabHumanistic);
  const gridHumanistic = getGrid();
  expect(modal?.getAttribute("data-active-theme-tab")).toBe("humanistic");
  expect(tabHumanistic.getAttribute("aria-selected")).toBe("true");
  expect(tabStrategy.getAttribute("aria-selected")).toBe("false");
  expect(gridHumanistic?.getAttribute("data-columns")).toBe("2");
  expect(getVisibleModeIds()).toEqual(["research_inquiry", "decision_os"]);
  expect(document.querySelector('[data-proj-mode-card="adr_architect"]')).toBeNull();
  expect(document.querySelector('[data-proj-mode-card="research_inquiry"]')?.getAttribute("title")).toBeTruthy();

  // 4) Switching back to universal remounts a fresh 1-column grid DOM node (PIT-50 WebKit repaint guard)
  fireEvent.click(tabUniversal);
  const gridAfterReturn = getGrid();
  expect(modal?.getAttribute("data-active-theme-tab")).toBe("universal");
  expect(tabUniversal.getAttribute("aria-selected")).toBe("true");
  expect(gridAfterReturn).not.toBeNull();
  expect(gridAfterReturn).not.toBe(gridHumanistic);
  expect(gridAfterReturn?.getAttribute("data-columns")).toBe("1");
  expect(getVisibleModeIds()).toEqual(["universal_core"]);
  expect(document.querySelector('[data-proj-mode-card="universal_core"]')?.getAttribute("aria-checked")).toBe("true");

  // 5) Keyboard roving navigation across #new-proj-theme-tabs (ArrowRight, ArrowLeft, End, Home)
  tabUniversal.focus();
  fireEvent.keyDown(tabList, { key: "ArrowRight" });
  expect(modal?.getAttribute("data-active-theme-tab")).toBe("strategy");
  expect(document.activeElement).toBe(tabStrategy);

  fireEvent.keyDown(tabList, { key: "ArrowLeft" });
  expect(modal?.getAttribute("data-active-theme-tab")).toBe("universal");
  expect(document.activeElement).toBe(tabUniversal);

  fireEvent.keyDown(tabList, { key: "End" });
  expect(modal?.getAttribute("data-active-theme-tab")).toBe("creative");
  expect(document.activeElement).toBe(tabCreative);
  expect(getVisibleModeIds()).toEqual(["knowledge_inquiry", "narrative_engine"]);

  fireEvent.keyDown(tabList, { key: "Home" });
  expect(modal?.getAttribute("data-active-theme-tab")).toBe("universal");
  expect(document.activeElement).toBe(tabUniversal);
});

test("new project modal localizes 5-layer node tags and timeless defaults across zh and en", () => {
  act(() => {
    openCreateProjectModal();
  });

  const universalCard = () =>
    document.querySelector<HTMLElement>('[data-proj-mode-card="universal_core"]')!;
  const pills = () =>
    Array.from(universalCard().querySelectorAll<HTMLElement>("[data-mode-tag-layer]")).map(
      (el) => el.textContent,
    );
  const nameInput = () => document.getElementById("new-proj-name") as HTMLInputElement;
  const descInput = () => document.getElementById("new-proj-desc") as HTMLTextAreaElement;
  const nameLabel = () => nameInput().closest("label")?.querySelector(".ks-proj-field-label");

  act(() => {
    applyLanguage("en");
  });
  expect(pills()).toEqual(["Fact", "Note", "Idea", "Decision", "Principle"]);
  expect(nameLabel()?.textContent).toBe("Project Name");
  expect(nameInput().value).toBe("Personal Vault");
  expect(nameInput().placeholder).toBe("e.g. Personal Vault");
  expect(descInput().tagName).toBe("TEXTAREA");
  expect(descInput().getAttribute("rows")).toBe("2");
  expect(descInput().value).toContain("personal vault");

  // Manual user edits stay intact when switching language back
  fireEvent.change(nameInput(), { target: { value: "My Custom Workspace" } });
  expect(wb.createProjFieldsManuallyEdited).toBe(true);

  act(() => {
    applyLanguage("zh");
  });
  expect(pills()).toEqual(["记录", "剖析", "灵感", "定夺", "准则"]);
  expect(nameLabel()?.textContent).toBe("项目名称");
  expect(nameInput().value).toBe("My Custom Workspace");
  expect(nameInput().placeholder).toBe("例如：个人全景主库");
});

test("clicking new project inside #project-select dropdown opens #create-project-modal immediately before folder selection and adapts 3 folder states", () => {
  let pickerInvocations = 0;
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    invoke: async (cmd: string) => {
      if (cmd === "pick_project_directory") {
        pickerInvocations += 1;
      }
      return null;
    },
  };

  const triggerBtn = document.querySelector<HTMLButtonElement>(
    '.ks-custom-select[data-select-for="project-select"] .ks-custom-select-btn',
  )!;
  expect(triggerBtn).not.toBeNull();

  // 1) Open the project switcher dropdown and click the docked "新建项目" action at the bottom
  act(() => {
    triggerBtn.click();
  });
  const selectPortal = document.getElementById("ks-custom-select-portal")!;
  expect(selectPortal.classList.contains("open")).toBe(true);
  expect(selectPortal.querySelector(".ks-cs-divider")).not.toBeNull();
  const newProjBtn = selectPortal.querySelector<HTMLButtonElement>(
    '#new-project-btn[data-cs-action="new-project"]',
  )!;
  expect(newProjBtn).not.toBeNull();
  expect(newProjBtn.textContent?.trim()).toBe("新建项目");

  // Clicking the docked action closes the dropdown and opens modal immediately WITHOUT invoking OS directory picker
  act(() => {
    newProjBtn.click();
  });
  expect(selectPortal.classList.contains("open")).toBe(false);
  expect(pickerInvocations).toBe(0);
  expect(isModalOpen()).toBe(true);

  const folderBarEl = () => document.getElementById("new-proj-folder-bar")!;
  const pathEl = () => document.getElementById("new-proj-path-display")!;
  const repickLabelEl = () => document.getElementById("new-proj-repick-label")!;
  const bannerEl = () => document.getElementById("new-proj-detect-banner")!;
  const initFieldsEl = () => document.getElementById("new-proj-init-fields")!;
  const nameInput = () => document.getElementById("new-proj-name") as HTMLInputElement;
  const submitBtn = () => document.getElementById("create-project-submit-btn") as HTMLButtonElement;
  const submitLabelEl = () => document.getElementById("create-project-submit-label")!;

  expect(folderBarEl().dataset.empty).toBe("true");
  expect(pathEl().dataset.empty).toBe("true");
  expect(pathEl().textContent).toContain("选择目录");
  expect(repickLabelEl().textContent).toBe("选择目录…");
  expect(bannerEl().hidden).toBe(true);
  expect(initFieldsEl().hidden).toBe(false);
  expect(submitBtn().disabled).toBe(true);
  expect(document.getElementById("new-proj-id")).toBeNull();
  expect(document.getElementById("new-proj-git-exclude-row")).toBeNull();

  // 2) Inspecting a folder with existing notes enables submit, switches button to "更换目录…", and shows friendly copy
  act(() => {
    applyInspectionToCreateProjectModal({
      path: "/Users/alice/Notes/ResearchVault",
      exists: true,
      is_dir: true,
      has_keystave_dir: false,
      existing_source_count: 14,
      already_registered_project_id: null,
      suggested_name: "ResearchVault",
    });
  });

  expect(folderBarEl().dataset.empty).toBe("false");
  expect(pathEl().dataset.empty).toBe("false");
  expect(pathEl().textContent).toBe("/Users/alice/Notes/ResearchVault");
  expect(repickLabelEl().textContent).toBe("更换目录…");
  expect(submitBtn().disabled).toBe(false);
  expect(submitLabelEl().textContent).toBe("创建并进入项目");
  expect(bannerEl().hidden).toBe(false);
  expect(bannerEl().dataset.detectState).toBe("existing_notes");
  expect(bannerEl().textContent).toContain("14");
  expect(bannerEl().textContent).not.toContain("零拷贝");
  expect(bannerEl().textContent).not.toContain("挂载");
  expect(initFieldsEl().hidden).toBe(false);
  expect(nameInput().disabled).toBe(false);
  expect(nameInput().value).toBe("ResearchVault");

  // Switching scenario tab keeps the inspected folder's name instead of overwriting with boilerplate
  const strategyTab = document.querySelector<HTMLButtonElement>('[data-proj-theme-tab="strategy"]')!;
  fireEvent.click(strategyTab);
  expect(nameInput().value).toBe("ResearchVault");

  // 3) Empty directory marks `empty_dir`
  act(() => {
    applyInspectionToCreateProjectModal({
      path: "/Users/alice/FreshProject",
      exists: true,
      is_dir: true,
      has_keystave_dir: false,
      existing_source_count: 0,
      already_registered_project_id: null,
      suggested_name: "FreshProject",
    });
  });
  expect(bannerEl().dataset.detectState).toBe("empty_dir");
  expect(initFieldsEl().hidden).toBe(false);
  expect(nameInput().value).toBe("FreshProject");

  // 4) Existing `.keystave/` directory hides init form fields, disables required inputs, and changes CTA to open directly
  act(() => {
    applyInspectionToCreateProjectModal({
      path: "/Users/alice/ExistingKsVault",
      exists: true,
      is_dir: true,
      has_keystave_dir: true,
      existing_source_count: 8,
      already_registered_project_id: null,
      suggested_name: "ExistingKsVault",
    });
  });
  expect(bannerEl().dataset.detectState).toBe("existing_project");
  expect(initFieldsEl().hidden).toBe(true);
  expect(nameInput().disabled).toBe(true);
  expect(submitBtn().disabled).toBe(false);
  expect(submitLabelEl().textContent).toBe("直接进入项目");
});

test("RelocateProjectDialog displays missing path and dispatches remove_project_from_registry", async () => {
  const calls: Array<{ command: string; payload: Record<string, unknown> }> = [];
  (window as unknown as { __TAURI__: unknown }).__TAURI__ = {
    core: {
      invoke: async (_cmd: string, args: { command: string; payload: Record<string, unknown> }) => {
        calls.push({ command: args.command, payload: args.payload });
        return { snapshot_omitted: true };
      },
    },
  };

  const snap = {
    active_project_id: "proj-missing",
    projects: [
      {
        project_id: "proj-missing",
        name: "Moved Vault",
        root_path: "/Users/alice/OldPath",
        path_missing: true,
      },
    ],
    vault_files: [],
    entity_names: [],
    scene: { nodes: [], edges: [] },
  } as unknown as RuntimeSnapshot;
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  act(() => {
    openRelocateProjectModal("proj-missing");
  });

  expect(portal.querySelector("#relocate-project-modal")).not.toBeNull();
  expect(document.getElementById("relocate-proj-name")?.textContent).toBe("Moved Vault");
  expect(document.getElementById("relocate-proj-missing-path")?.textContent).toBe(
    "/Users/alice/OldPath",
  );
  expect(isModalOpen()).toBe(true);

  fireEvent.click(document.getElementById("relocate-proj-remove-btn")!);

  await waitFor(() => {
    expect(calls.some((c) => c.command === "remove_project_from_registry")).toBe(true);
  });
  expect(calls[0].payload).toEqual({ project_id: "proj-missing" });
  expect(isModalOpen()).toBe(false);
});

test("project dropdown footer action localizes live, skips disabled empty placeholder, and stays scoped to #project-select", () => {
  const triggerBtn = document.querySelector<HTMLButtonElement>(
    '.ks-custom-select[data-select-for="project-select"] .ks-custom-select-btn',
  )!;

  act(() => {
    triggerBtn.click();
  });
  const selectPortal = document.getElementById("ks-custom-select-portal")!;
  expect(selectPortal.querySelector('[data-cs-action="new-project"]')?.textContent?.trim()).toBe(
    "新建项目",
  );

  // Language switch refreshes the open dropdown action label cleanly
  act(() => {
    applyLanguage("en");
  });
  expect(selectPortal.querySelector('[data-cs-action="new-project"]')?.textContent?.trim()).toBe(
    "New Project",
  );

  // Empty workspace placeholder (<option disabled>) is omitted from the dropdown list along with the top divider
  const projSelect = document.getElementById("project-select") as HTMLSelectElement;
  projSelect.innerHTML = `<option value="" selected disabled>No Active Project</option>`;
  act(() => {
    refreshAllCustomSelects();
  });
  expect(selectPortal.querySelectorAll('[role="option"]').length).toBe(0);
  expect(selectPortal.querySelector(".ks-cs-divider")).toBeNull();
  expect(selectPortal.querySelector('[data-cs-action="new-project"]')?.textContent?.trim()).toBe(
    "New Project",
  );

  // Other selects (e.g. #tray-project-select) do not inherit #project-select's footer action
  const traySelect = document.createElement("select");
  traySelect.id = "tray-project-select";
  traySelect.innerHTML = `<option value="all" selected>All Projects</option>`;
  document.body.append(traySelect);
  initCustomSelectsAndMenuHoverTransitions();
  const trayTrigger = document.querySelector<HTMLButtonElement>(
    '.ks-custom-select[data-select-for="tray-project-select"] .ks-custom-select-btn',
  )!;
  act(() => {
    trayTrigger.click();
  });
  expect(selectPortal.querySelector('[data-cs-action="new-project"]')).toBeNull();
  expect(selectPortal.querySelector(".ks-cs-divider")).toBeNull();
});
