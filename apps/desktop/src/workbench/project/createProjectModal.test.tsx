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
  upgradeSelectToCustomSelect,
} from "../toolbar/customSelect.ts";
import { wireToolbarControls } from "../toolbar/toolbarControls.ts";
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

test("project modes share one tab stop and arrow keys move selection and focus together", () => {
  act(() => openCreateProjectModal());
  fireEvent.click(document.querySelector('[data-proj-theme-tab="strategy"]')!);
  const [first, second] = document.querySelectorAll<HTMLButtonElement>('#new-proj-mode-cards [role="radio"]');
  expect([first.tabIndex, second.tabIndex]).toEqual([0, -1]);
  for (const [from, to, key] of [
    [first, second, "ArrowRight"], [second, first, "ArrowDown"],
    [first, second, "ArrowUp"], [second, first, "ArrowLeft"],
  ] as const) {
    fireEvent.keyDown(from, { key });
    expect(document.activeElement).toBe(to);
    expect(to.getAttribute("aria-checked")).toBe("true");
    expect([from.tabIndex, to.tabIndex]).toEqual([-1, 0]);
  }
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
  const optionsScroll = selectPortal.querySelector<HTMLElement>(".ks-cs-options-scroll")!;
  const footerDivider = selectPortal.querySelector<HTMLElement>(".ks-cs-footer-divider")!;
  const footerEl = selectPortal.querySelector<HTMLElement>(".ks-cs-footer")!;
  const searchHeader = selectPortal.querySelector<HTMLElement>(".ks-cs-search-header")!;
  expect(searchHeader.hidden).toBe(true);
  expect(optionsScroll.hidden).toBe(false);
  expect(footerDivider.hidden).toBe(false);
  expect(footerEl.hidden).toBe(false);
  const newProjBtn = footerEl.querySelector<HTMLButtonElement>(
    '#new-project-btn[data-cs-action="new-project"]',
  )!;
  expect(newProjBtn).not.toBeNull();
  expect(optionsScroll.contains(newProjBtn)).toBe(false);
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

test("a late folder choice cannot relocate a project after its dialog is replaced", async () => {
  let finish!: (path: string) => void;
  const calls: string[] = [];
  const invoke = async (command: string, args: { command: string }) => {
    if (command === "pick_project_directory") return new Promise<string>((resolve) => { finish = resolve; });
    calls.push(args.command);
    return { snapshot_omitted: true, error: null };
  };
  Object.assign(window, { __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } } });
  act(() => openRelocateProjectModal("old"));
  fireEvent.click(document.getElementById("relocate-proj-pick-btn")!);
  expect((document.getElementById("relocate-proj-remove-btn") as HTMLButtonElement).disabled).toBe(true);
  act(() => openRelocateProjectModal("other"));
  await act(async () => { finish("/moved"); });
  expect(calls).toEqual([]);
  expect(wb.pendingRelocateProjectId).toBe("other");
  expect((document.getElementById("relocate-proj-pick-btn") as HTMLButtonElement).disabled).toBe(false);
});

test("the project menu refreshes once on open and allows reselecting only an unavailable project", async () => {
  const project = { project_id: "proj-alpha", name: "Alpha", root_path: "/Alpha", path_missing: false };
  const snapshot = {
    active_project_id: project.project_id,
    active_project_root: project.root_path,
    has_active_project: true,
    active_file_path: "cases/doc.md",
    active_file_content: "active draft",
    revisions: { scene: 1, files: 1, config: 1, tray: 1, mutations: 1 },
    projects: [project],
    vault_files: [], entity_names: [], scene: { nodes: [], edges: [] },
  } as unknown as RuntimeSnapshot;
  wb.SNAP = snapshot;
  hudStore.getState().setSnapshot(snapshot);
  const calls: string[] = [];
  let missing = false;
  const invoke = async (_command: string, args: { command: string; knownRevisions?: unknown }) => {
    calls.push(args.command);
    const data = { ...snapshot, projects: [{ ...project, path_missing: missing }] };
    return args.knownRevisions
      ? { ...data, scene: undefined, vault_files: undefined, active_file_content: undefined,
          scene_omitted: true, files_omitted: true }
      : data;
  };
  Object.assign(window, { __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } } });
  wireCreateProjectModal();
  wireToolbarControls();
  wireToolbarControls();
  const select = document.querySelector<HTMLSelectElement>("#project-select")!;
  let changes = 0;
  select.addEventListener("change", () => { changes++; });
  const reselect = async () => {
    await act(async () => {
      document.querySelector<HTMLButtonElement>('.ks-custom-select[data-select-for="project-select"] .ks-custom-select-btn')!.click();
    });
    const button = document.querySelector<HTMLButtonElement>('[data-opt-value="proj-alpha"]')!;
    button.focus();
    if (wb.SNAP?.projects[0]?.path_missing) select.options[0]!.textContent = "[路径失效] Alpha";
    refreshAllCustomSelects();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
  };
  await reselect();
  expect(changes).toBe(0);
  expect(isModalOpen()).toBe(false);
  missing = true;
  await reselect();
  expect(calls).toEqual(["snapshot_state", "snapshot_state"]);
  expect(changes).toBe(1);
  expect(wb.SNAP?.active_file_content).toBe("active draft");
  expect(wb.pendingRelocateProjectId).toBe(project.project_id);
  expect(document.getElementById("relocate-proj-missing-path")?.textContent).toBe(project.root_path);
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
  const optionsScroll = selectPortal.querySelector<HTMLElement>(".ks-cs-options-scroll")!;
  const footerDivider = selectPortal.querySelector<HTMLElement>(".ks-cs-footer-divider")!;
  const footerEl = selectPortal.querySelector<HTMLElement>(".ks-cs-footer")!;
  expect(optionsScroll.hidden).toBe(true);
  expect(optionsScroll.querySelectorAll('[role="option"]').length).toBe(0);
  expect(footerDivider.hidden).toBe(true);
  expect(footerEl.hidden).toBe(false);
  expect(footerEl.querySelector('[data-cs-action="new-project"]')?.textContent?.trim()).toBe(
    "New Project",
  );

  // Other custom selects do not inherit #project-select's footer action or search
  const otherSelect = document.createElement("select");
  otherSelect.id = "other-custom-select";
  otherSelect.innerHTML = `<option value="all" selected>All Items</option>`;
  document.body.append(otherSelect);
  upgradeSelectToCustomSelect(otherSelect);
  const otherTrigger = document.querySelector<HTMLButtonElement>(
    '.ks-custom-select[data-select-for="other-custom-select"] .ks-custom-select-btn',
  )!;
  act(() => {
    otherTrigger.click();
  });
  expect(selectPortal.querySelector<HTMLElement>(".ks-cs-search-header")?.hidden).toBe(true);
  expect(footerEl.hidden).toBe(true);
  expect(footerDivider.hidden).toBe(true);
  expect(footerEl.querySelector('[data-cs-action="new-project"]')).toBeNull();
});

test("project dropdown auto-shows search at >= 8 projects, pins footer outside scroll area, scrolls active item into view, and supports keyboard filtering", () => {
  const projSelect = document.getElementById("project-select") as HTMLSelectElement;
  projSelect.innerHTML = Array.from({ length: 12 }, (_, idx) => {
    const n = idx + 1;
    const selected = n === 11 ? " selected" : "";
    return `<option value="proj-${n}"${selected}>项目 ${n} (${n})</option>`;
  }).join("");
  projSelect.value = "proj-11";
  refreshAllCustomSelects();

  const triggerBtn = document.querySelector<HTMLButtonElement>(
    '.ks-custom-select[data-select-for="project-select"] .ks-custom-select-btn',
  )!;
  const scrolledTargets: string[] = [];
  const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolledTargets.push(this.dataset.optValue ?? "");
  };

  try {
    // 1) Opening with 12 projects shows top search (auto-focused), scrolls selected #11 into view, and pins footer outside scroll container
    act(() => {
      triggerBtn.click();
    });
    const selectPortal = document.getElementById("ks-custom-select-portal")!;
    const searchHeader = selectPortal.querySelector<HTMLElement>(".ks-cs-search-header")!;
    const searchInput = selectPortal.querySelector<HTMLInputElement>(".ks-cs-search-input")!;
    const searchClearBtn = selectPortal.querySelector<HTMLButtonElement>(".ks-cs-search-clear")!;
    const optionsScroll = selectPortal.querySelector<HTMLElement>(".ks-cs-options-scroll")!;
    const footerEl = selectPortal.querySelector<HTMLElement>(".ks-cs-footer")!;
    const newProjBtn = footerEl.querySelector<HTMLButtonElement>("#new-project-btn")!;

    expect(selectPortal.dataset.hasSearch).toBe("true");
    expect(searchHeader.hidden).toBe(false);
    expect(searchInput.placeholder).toBe("搜索项目…");
    expect(document.activeElement).toBe(searchInput);
    expect(searchClearBtn.hidden).toBe(true);
    expect(optionsScroll.querySelectorAll('[role="option"]').length).toBe(12);
    expect(scrolledTargets).toContain("proj-11");
    expect(footerEl.hidden).toBe(false);
    expect(optionsScroll.contains(newProjBtn)).toBe(false);

    // 2) Typing filters options cleanly; IME Enter does not prematurely commit
    let changedValues: string[] = [];
    projSelect.addEventListener("change", () => {
      changedValues.push(projSelect.value);
    });
    fireEvent.input(searchInput, { target: { value: "项目 1" } });
    expect(searchClearBtn.hidden).toBe(false);
    const matchedIds = Array.from(
      optionsScroll.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ).map((el) => el.dataset.optValue);
    expect(matchedIds).toEqual(["proj-1", "proj-10", "proj-11", "proj-12"]);

    fireEvent.keyDown(searchInput, { key: "Enter", isComposing: true });
    expect(selectPortal.classList.contains("open")).toBe(true);
    expect(changedValues).toEqual([]);

    // 3) ArrowDown moves highlight from index 0 (proj-1) -> index 1 (proj-10); Enter selects proj-10 and closes dropdown
    fireEvent.keyDown(searchInput, { key: "ArrowDown" });
    fireEvent.keyDown(searchInput, { key: "Enter" });
    expect(selectPortal.classList.contains("open")).toBe(false);
    expect(projSelect.value).toBe("proj-10");
    expect(changedValues).toEqual(["proj-10"]);

    // 4) Re-opening resets search query; no-match query renders empty message while keeping pinned "+ 新建项目" accessible
    act(() => {
      triggerBtn.click();
    });
    expect(searchInput.value).toBe("");
    fireEvent.input(searchInput, { target: { value: "不存在的项目" } });
    expect(optionsScroll.querySelectorAll('[role="option"]').length).toBe(0);
    expect(optionsScroll.querySelector(".ks-cs-empty")?.textContent).toBe("无匹配项目");
    expect(footerEl.hidden).toBe(false);

    // Language switch updates search placeholder, empty state, and footer live without closing
    act(() => {
      applyLanguage("en");
    });
    expect(searchInput.placeholder).toBe("Search projects…");
    expect(optionsScroll.querySelector(".ks-cs-empty")?.textContent).toBe("No matching projects");
    expect(footerEl.querySelector("#new-project-btn")?.textContent?.trim()).toBe("New Project");

    // 5) Clear button restores full list and refocuses search input; Escape closes dropdown & returns focus to trigger
    fireEvent.click(searchClearBtn);
    expect(searchInput.value).toBe("");
    expect(searchClearBtn.hidden).toBe(true);
    expect(optionsScroll.querySelectorAll('[role="option"]').length).toBe(12);
    expect(document.activeElement).toBe(searchInput);

    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(selectPortal.classList.contains("open")).toBe(false);
    expect(document.activeElement).toBe(triggerBtn);
  } finally {
    HTMLElement.prototype.scrollIntoView = origScrollIntoView;
  }
});

test("single shared hover pill glides continuously across the divider between project options and pinned new-project footer", () => {
  const triggerBtn = document.querySelector<HTMLButtonElement>(
    '.ks-custom-select[data-select-for="project-select"] .ks-custom-select-btn',
  )!;
  act(() => {
    triggerBtn.click();
  });

  const selectPortal = document.getElementById("ks-custom-select-portal")!;
  const optionsScroll = selectPortal.querySelector<HTMLElement>(".ks-cs-options-scroll")!;
  const footerDivider = selectPortal.querySelector<HTMLElement>(".ks-cs-footer-divider")!;
  const footerEl = selectPortal.querySelector<HTMLElement>(".ks-cs-footer")!;
  const optionBtns = Array.from(
    optionsScroll.querySelectorAll<HTMLButtonElement>('[role="option"]'),
  );
  const newProjBtn = footerEl.querySelector<HTMLButtonElement>("#new-project-btn")!;

  // Only one shared hover pill exists at the portal root (no split nested pills)
  const pills = selectPortal.querySelectorAll<HTMLElement>(".ks-menu-hover-pill");
  expect(pills.length).toBe(1);
  const sharedPill = pills[0]!;
  expect(sharedPill.parentElement).toBe(selectPortal);
  expect(optionsScroll.querySelector(".ks-menu-hover-pill")).toBeNull();
  expect(footerEl.querySelector(".ks-menu-hover-pill")).toBeNull();

  // Stub geometry to simulate stacked scroll list + divider + pinned footer
  Object.defineProperty(optionsScroll, "offsetTop", { value: 0, configurable: true });
  Object.defineProperty(optionsScroll, "clientHeight", { value: 78, configurable: true });
  Object.defineProperty(optionBtns[1]!, "offsetTop", { value: 39, configurable: true });
  Object.defineProperty(optionBtns[1]!, "offsetHeight", { value: 32, configurable: true });
  Object.defineProperty(footerEl, "offsetTop", { value: 79, configurable: true });
  Object.defineProperty(newProjBtn, "offsetTop", { value: 5, configurable: true });
  Object.defineProperty(newProjBtn, "offsetHeight", { value: 32, configurable: true });

  // 1) Hover project option -> shared pill lights up at option Y (39px)
  fireEvent.pointerOver(optionBtns[1]!);
  expect(sharedPill.style.opacity).toBe("1");
  expect(sharedPill.style.transform).toBe("translate3d(0, 39px, 0)");
  expect(sharedPill.style.height).toBe("32px");

  // 2) Crossing the divider does NOT fade the pill out (zero blink)
  fireEvent.pointerOver(footerDivider);
  expect(sharedPill.style.opacity).toBe("1");
  expect(sharedPill.style.transform).toBe("translate3d(0, 39px, 0)");

  // 3) Entering "+ 新建项目" glides the SAME shared pill continuously to footer Y (79 + 5 = 84px)
  fireEvent.pointerOver(newProjBtn);
  expect(sharedPill.style.opacity).toBe("1");
  expect(sharedPill.style.transform).toBe("translate3d(0, 84px, 0)");
  expect(sharedPill.style.height).toBe("32px");

  // 4) Scrolling while hovering an option clamps the pill inside optionsScroll so it never bleeds into footer
  Object.defineProperty(optionBtns[1]!, "offsetTop", { value: 60, configurable: true });
  fireEvent.pointerOver(optionBtns[1]!);
  expect(sharedPill.style.opacity).toBe("1");
  expect(sharedPill.style.transform).toBe("translate3d(0, 60px, 0)");
  expect(sharedPill.style.height).toBe("18px"); // clamped at viewportBottom (78 - 60)

  // 5) Leaving the portal hides the pill
  fireEvent.mouseLeave(selectPortal);
  expect(sharedPill.style.opacity).toBe("0");
});

test.each([false, true])("explicit picker submit repairs a legacy path or reopens a moved project (moved=%s)", async (moved) => {
  const path = moved ? String.raw`C:\Research\旧目录\Legacy` : "/Users/alice/Legacy";
  const snapshot = {
    projects: [{ project_id: "old-id", root_path: moved ? "/old" : path, name: "Notes", path_missing: moved }],
  } as RuntimeSnapshot;
  wb.SNAP = snapshot;
  hudStore.setState({ snapshot });
  const calls: unknown[] = [];
  const invoke = async (cmd: string, args: { command: string; payload: unknown }) => {
    if (cmd === "pick_project_directory") return path;
    if (args.command === "inspect_project_directory") {
      return {
        snapshot_omitted: true,
        result: { path, inspection_revision: "checked", has_keystave_dir: true, already_registered_project_id: null,
          relocate_project_id: moved ? "old-id" : null, suggested_name: "Notes" },
      };
    }
    if (["switch_project", "open_or_init_project_directory", "relocate_project_directory"].includes(args.command)) {
      calls.push([args.command, args.payload]);
      if (moved && calls.length === 1) throw new Error("Project identity changed");
    }
    return { snapshot_omitted: true, error: null };
  };
  Object.assign(window, { __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } } });
  act(() => openCreateProjectModal());
  await act(async () => { fireEvent.click(document.getElementById("new-proj-repick-btn")!); });
  expect(document.getElementById("new-proj-init-fields")?.hidden).toBe(true);
  expect(calls).toEqual([]);
  const relocate = ["relocate_project_directory", { project_id: "old-id", new_path: path, reopen: true }];
  expect(document.querySelector("#create-project-modal .ks-modal-title")?.textContent)
    .toBe(moved ? "重新定位项目" : "打开已有项目");
  const modal = document.getElementById("create-project-modal")!;
  expect(modal.querySelector(".ks-modal-subtitle [role=status]")).toBe(document.getElementById("new-proj-detect-banner"));
  expect(modal.querySelector(".ks-proj-folder-name")?.textContent).toBe("Legacy");
  expect(modal.querySelector("#new-proj-path-display")?.textContent).toBe(path);
  expect(modal.querySelector("#new-proj-folder-bar svg, .ks-proj-detect-dot")).toBeNull();
  if (moved) {
    expect(document.getElementById("create-project-submit-label")?.textContent).toBe("重新定位并打开");
    expect(document.getElementById("new-proj-detect-banner")?.textContent).toContain("Notes");
    expect(document.getElementById("new-proj-detect-banner")?.textContent).toContain("项目 ID 保持不变");
    await act(async () => { fireEvent.submit(document.getElementById("create-project-form")!); });
    expect(isModalOpen()).toBe(true);
    expect(calls).toEqual([relocate]);
  }
  await act(async () => { fireEvent.submit(document.getElementById("create-project-form")!); });
  expect(calls).toEqual(moved
    ? [relocate, relocate]
    : [["open_or_init_project_directory", { path, inspection_revision: "checked" }]]);
  expect(isModalOpen()).toBe(false);
});

test.each(["new", "registered"])("only submits the checked %s folder and keeps a rejected selection open", async (kind) => {
  const writes: unknown[] = [];
  let valid = false;
  const invoke = async (cmd: string, args: {command: string; payload: unknown}) => {
    if (cmd === "pick_project_directory") return "/chosen";
    if (args.command === "inspect_project_directory") {
      return { snapshot_omitted: true, result: {
        path: "/chosen", exists: true, is_dir: valid, suggested_name: "Test", existing_source_count: 0,
        inspection_revision: "picked", already_registered_project_id: kind === "registered" ? "reg" : null,
      } };
    }
    if (["open_or_init_project_directory", "switch_project"].includes(args.command)) {
      writes.push([args.command, args.payload]);
      throw new Error("Project folder changed. Select the folder again.");
    }
    return { snapshot_omitted: true };
  };
  Object.assign(window, { __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } } });
  act(() => openCreateProjectModal());
  const pick = () => act(async () => { fireEvent.click(document.getElementById("new-proj-repick-btn")!); });
  await pick();
  expect((document.getElementById("create-project-submit-btn") as HTMLButtonElement).disabled).toBe(true);
  valid = true;
  await pick();
  await act(async () => { fireEvent.submit(document.getElementById("create-project-form")!); });
  expect(writes).toEqual(kind === "registered"
    ? [["switch_project", { project_id: "reg", inspection_revision: "picked" }]]
    : [["open_or_init_project_directory", expect.objectContaining({ path: "/chosen", inspection_revision: "picked" })]]);
  expect(isModalOpen()).toBe(true);
  expect(document.getElementById("new-proj-path-display")?.textContent).toBe("/chosen");
});

test("folder checks retire the previous target immediately, preserve manual fields and ignore stale results", async () => {
  let picked: string | null = "/A";
  const pending = new Map<string, (result: unknown) => void>();
  const writes: string[] = [];
  const invoke = async (cmd: string, args: { command: string; payload: { path: string } }) => {
    if (cmd === "pick_project_directory") return picked;
    if (args.command === "inspect_project_directory") {
      return new Promise(resolve => pending.set(args.payload.path, resolve));
    }
    if (args.command === "open_or_init_project_directory") writes.push(args.payload.path);
    return { snapshot_omitted: true, error: null };
  };
  Object.assign(window, { __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } } });
  act(() => openCreateProjectModal());
  const submit = document.getElementById("create-project-submit-btn") as HTMLButtonElement;
  const path = () => document.getElementById("new-proj-path-display")?.textContent;
  const name = document.getElementById("new-proj-name") as HTMLInputElement;
  const desc = document.getElementById("new-proj-desc") as HTMLTextAreaElement;
  const pick = async (value: string | null) => {
    picked = value;
    await act(async () => { fireEvent.click(document.getElementById("new-proj-repick-btn")!); });
  };
  const finish = async (dir: string, error: string | null = null) => {
    await act(async () => {
      pending.get(dir)!({
        snapshot_omitted: true, error,
        result: { path: dir, suggested_name: dir.slice(1), exists: true, is_dir: true, existing_source_count: 0 },
      });
    });
  };
  fireEvent.change(desc, { target: { value: "My notes" } });
  await pick("/A");
  await finish("/A");
  expect(name.value).toBe("A");
  fireEvent.change(name, { target: { value: "Custom" } });
  await pick("/A");
  await finish("/A");
  await pick(null);
  expect(submit.disabled).toBe(false);
  expect(name.value).toBe("Custom");
  expect(desc.value).toBe("My notes");

  await pick("/B");
  expect(path()).toBe("/B");
  expect(submit.disabled).toBe(true);
  fireEvent.submit(document.getElementById("create-project-form")!);
  expect(writes).toEqual([]);
  await pick("/C");
  await finish("/C");
  await finish("/B");
  expect(path()).toBe("/C");
  expect(submit.disabled).toBe(false);
  expect(name.value).toBe("Custom");
  expect(desc.value).toBe("My notes");
  await pick("/bad");
  await finish("/bad", "Unavailable");
  expect(submit.disabled).toBe(true);
  await pick("/late");
  act(() => { closeAllKsModals(); openCreateProjectModal(); });
  await finish("/late");
  expect(path()).not.toBe("/late");
  expect((document.getElementById("create-project-submit-btn") as HTMLButtonElement).disabled).toBe(true);
});
