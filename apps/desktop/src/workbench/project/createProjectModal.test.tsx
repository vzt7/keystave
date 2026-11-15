// Create-project modal theme tabs and mode cards synchronization test.
import { expect, test } from "vitest";
import { wb } from "../core/state.ts";
import { applyLanguage } from "../language.ts";
import {
  applyInspectionToCreateProjectModal,
  wireCreateProjectModal,
} from "./createProjectModal.ts";

test("new project modal theme tabs switch cleanly without mismatch between strategy and humanistic", () => {
  document.body.innerHTML = `
    <button type="button" id="new-project-btn"></button>
    <div class="ks-modal-backdrop" id="create-project-modal" data-active-theme-tab="universal">
      <div id="new-proj-theme-tabs" role="tablist">
        <span class="ks-proj-theme-slider"></span>
        <button type="button" class="ks-proj-theme-tab active" data-proj-theme-tab="universal">通用全景</button>
        <button type="button" class="ks-proj-theme-tab" data-proj-theme-tab="strategy">工程与博弈</button>
        <button type="button" class="ks-proj-theme-tab" data-proj-theme-tab="humanistic">求真与复盘</button>
        <button type="button" class="ks-proj-theme-tab" data-proj-theme-tab="creative">专题与叙事</button>
      </div>
      <div id="new-proj-mode-cards">
        <button type="button" class="ks-proj-mode-card" data-proj-mode-card="universal_core" data-proj-theme-group="universal" data-i18n-title="mode.universalDesc" title="通用全景描述">
          <span class="ks-proj-mode-title" data-i18n="mode.universalCore" data-i18n-title="mode.universalCore" title="全维通用 · 个人万象记录">全维通用</span>
          <div class="ks-proj-mode-card-desc" data-i18n="mode.universalDesc" data-i18n-title="mode.universalDesc" title="通用全景描述">通用全景描述</div>
        </button>
        <button type="button" class="ks-proj-mode-card" data-proj-mode-card="adr_architect" data-proj-theme-group="strategy" data-i18n-title="mode.adrDesc" title="系统架构描述" hidden>
          <span class="ks-proj-mode-title" data-i18n="mode.adrArchitect" data-i18n-title="mode.adrArchitect" title="系统架构 · 决策与排障复盘">系统架构</span>
          <div class="ks-proj-mode-card-desc" data-i18n="mode.adrDesc" data-i18n-title="mode.adrDesc" title="系统架构描述">系统架构描述</div>
        </button>
        <button type="button" class="ks-proj-mode-card" data-proj-mode-card="venture_decision" data-proj-theme-group="strategy" data-i18n-title="mode.ventureDesc" title="筹划博弈描述" hidden>
          <span class="ks-proj-mode-title" data-i18n="mode.ventureDecision" data-i18n-title="mode.ventureDecision" title="筹划博弈 · 商业与财富操盘">筹划博弈</span>
          <div class="ks-proj-mode-card-desc" data-i18n="mode.ventureDesc" data-i18n-title="mode.ventureDesc" title="筹划博弈描述">筹划博弈描述</div>
        </button>
        <button type="button" class="ks-proj-mode-card" data-proj-mode-card="research_inquiry" data-proj-theme-group="humanistic" data-i18n-title="mode.researchDesc" title="抽丝剥茧描述" hidden>
          <span class="ks-proj-mode-title" data-i18n="mode.researchInquiry" data-i18n-title="mode.researchInquiry" title="抽丝剥茧 · 深度背调与求真">抽丝剥茧</span>
          <div class="ks-proj-mode-card-desc" data-i18n="mode.researchDesc" data-i18n-title="mode.researchDesc" title="抽丝剥茧描述">抽丝剥茧描述</div>
        </button>
        <button type="button" class="ks-proj-mode-card" data-proj-mode-card="decision_os" data-proj-theme-group="humanistic" data-i18n-title="mode.decisionOsDesc" title="知行破局描述" hidden>
          <span class="ks-proj-mode-title" data-i18n="mode.decisionOs" data-i18n-title="mode.decisionOs" title="知行破局 · 习惯与心智重塑">知行破局</span>
          <div class="ks-proj-mode-card-desc" data-i18n="mode.decisionOsDesc" data-i18n-title="mode.decisionOsDesc" title="知行破局描述">知行破局描述</div>
        </button>
        <button type="button" class="ks-proj-mode-card" data-proj-mode-card="knowledge_inquiry" data-proj-theme-group="creative" data-i18n-title="mode.inquiryDesc" title="格物致知描述" hidden>
          <span class="ks-proj-mode-title" data-i18n="mode.knowledgeInquiry" data-i18n-title="mode.knowledgeInquiry" title="格物致知 · 读书与思想碰撞">格物致知</span>
          <div class="ks-proj-mode-card-desc" data-i18n="mode.inquiryDesc" data-i18n-title="mode.inquiryDesc" title="格物致知描述">格物致知描述</div>
        </button>
      </div>
      <select id="new-proj-mode">
        <option value="universal_core">universal_core</option>
        <option value="adr_architect">adr_architect</option>
        <option value="venture_decision">venture_decision</option>
        <option value="research_inquiry">research_inquiry</option>
        <option value="decision_os">decision_os</option>
        <option value="knowledge_inquiry">knowledge_inquiry</option>
      </select>
      <input type="text" id="new-proj-name" />
      <input type="text" id="new-proj-id" />
      <input type="text" id="new-proj-desc" />
      <div id="new-proj-import-md-status"></div>
    </div>
  `;

  wireCreateProjectModal();

  const modal = document.getElementById("create-project-modal");
  const tabs = document.querySelectorAll<HTMLButtonElement>("#new-proj-theme-tabs [data-proj-theme-tab]");
  const tabUniversal = tabs[0];
  const tabStrategy = tabs[1];
  const tabHumanistic = tabs[2];
  const tabCreative = tabs[3];

  const adrCard = document.querySelector<HTMLElement>('[data-proj-mode-card="adr_architect"]');
  const researchCard = document.querySelector<HTMLElement>('[data-proj-mode-card="research_inquiry"]');

  // Verify initial tab order in DOM: universal (0), strategy (1), humanistic (2), creative (3)
  expect(tabUniversal.dataset.projThemeTab).toBe("universal");
  expect(tabStrategy.dataset.projThemeTab).toBe("strategy");
  expect(tabHumanistic.dataset.projThemeTab).toBe("humanistic");
  expect(tabCreative.dataset.projThemeTab).toBe("creative");

  // Click 2nd tab: strategy (工程与博弈)
  tabStrategy.click();
  expect(modal?.getAttribute("data-active-theme-tab")).toBe("strategy");
  expect(tabStrategy.classList.contains("active")).toBe(true);
  expect(tabStrategy.getAttribute("aria-selected")).toBe("true");
  expect(tabHumanistic.classList.contains("active")).toBe(false);
  expect(tabUniversal.classList.contains("active")).toBe(false);
  expect(adrCard?.hidden).toBe(false);
  expect(researchCard?.hidden).toBe(true);

  // Click 3rd tab: humanistic (求真与复盘)
  tabHumanistic.click();
  expect(modal?.getAttribute("data-active-theme-tab")).toBe("humanistic");
  expect(tabHumanistic.classList.contains("active")).toBe(true);
  expect(tabHumanistic.getAttribute("aria-selected")).toBe("true");
  expect(tabStrategy.classList.contains("active")).toBe(false);
  expect(tabUniversal.classList.contains("active")).toBe(false);
  expect(adrCard?.hidden).toBe(true);
  expect(researchCard?.hidden).toBe(false);

  // Click 1st tab: universal (通用全景)
  tabUniversal.click();
  expect(modal?.getAttribute("data-active-theme-tab")).toBe("universal");
  expect(tabUniversal.classList.contains("active")).toBe(true);
  expect(tabStrategy.classList.contains("active")).toBe(false);
  expect(tabHumanistic.classList.contains("active")).toBe(false);

  // Verify title tooltip attributes are present on cards and descriptions
  expect(adrCard?.getAttribute("title")).toBe("系统架构描述");
  expect(adrCard?.querySelector(".ks-proj-mode-card-desc")?.getAttribute("title")).toBe("系统架构描述");
  expect(researchCard?.getAttribute("title")).toBe("抽丝剥茧描述");
  expect(researchCard?.querySelector(".ks-proj-mode-card-desc")?.getAttribute("title")).toBe("抽丝剥茧描述");
});

test("new project modal localizes 5-layer node tags and timeless defaults across zh and en", () => {
  wb.createProjFieldsManuallyEdited = false;
  wb.currentLang = "zh";
  document.body.innerHTML = `
    <button type="button" id="new-project-btn"></button>
    <div class="ks-modal-backdrop" id="create-project-modal" data-active-theme-tab="universal">
      <div id="new-proj-theme-tabs" role="tablist">
        <button type="button" class="ks-proj-theme-tab active" data-proj-theme-tab="universal">通用全景</button>
      </div>
      <div id="new-proj-mode-cards">
        <button type="button" class="ks-proj-mode-card active" data-proj-mode-card="universal_core" data-proj-theme-group="universal">
          <div class="ks-mode-chain-row">
            <span class="ks-mode-tag-pill l1" data-i18n="mode.universal.tag1">记录</span>
            <span class="ks-mode-tag-pill l2" data-i18n="mode.universal.tag2">剖析</span>
            <span class="ks-mode-tag-pill l3" data-i18n="mode.universal.tag3">灵感</span>
            <span class="ks-mode-tag-pill l4" data-i18n="mode.universal.tag4">定夺</span>
            <span class="ks-mode-tag-pill l5" data-i18n="mode.universal.tag5">准则</span>
          </div>
        </button>
      </div>
      <select id="new-proj-mode">
        <option value="universal_core" selected>universal_core</option>
      </select>
      <input type="text" id="new-proj-name" data-i18n-placeholder="modal.projNamePlaceholder" value="个人全景主库" />
      <input type="text" id="new-proj-id" data-i18n-placeholder="modal.projIdPlaceholder" value="proj-personal-vault" />
      <input type="text" id="new-proj-desc" data-i18n-placeholder="modal.projDescPlaceholder" value="统一记录重要事件、思考、关系与决策，沉淀长期经验准则" />
      <div id="new-proj-import-md-status"></div>
    </div>
  `;

  wireCreateProjectModal();

  const pills = () =>
    Array.from(document.querySelectorAll<HTMLElement>(".ks-mode-tag-pill")).map((el) => el.textContent);
  const nameInput = document.getElementById("new-proj-name") as HTMLInputElement;
  const idInput = document.getElementById("new-proj-id") as HTMLInputElement;
  const descInput = document.getElementById("new-proj-desc") as HTMLInputElement;

  applyLanguage("en");
  expect(pills()).toEqual(["Fact", "Note", "Idea", "Decision", "Principle"]);
  expect(nameInput.value).toBe("Personal Vault");
  expect(nameInput.placeholder).toBe("e.g. Personal Vault");
  expect(idInput.value).toBe("proj-personal-vault");
  expect(descInput.value).toContain("personal vault");

  // Manual user edits stay intact when switching language back
  nameInput.value = "My Custom Workspace";
  nameInput.dispatchEvent(new Event("input"));
  expect(wb.createProjFieldsManuallyEdited).toBe(true);

  applyLanguage("zh");
  expect(pills()).toEqual(["记录", "剖析", "灵感", "定夺", "准则"]);
  expect(nameInput.value).toBe("My Custom Workspace");
  expect(nameInput.placeholder).toBe("例如：个人全景主库");

  wb.createProjFieldsManuallyEdited = false;
});

test("clicking + opens #create-project-modal immediately before folder selection and adapts 3 folder states", () => {
  wb.currentLang = "zh";
  let pickerInvocations = 0;
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    invoke: async (cmd: string) => {
      if (cmd === "pick_project_directory") {
        pickerInvocations += 1;
      }
      return null;
    },
  };

  try {
    document.body.innerHTML = `
      <button type="button" id="new-project-btn"></button>
      <div class="ks-modal-backdrop" id="create-project-modal" data-active-theme-tab="universal">
        <div class="ks-proj-folder-bar" id="new-proj-folder-bar" data-empty="true">
          <code id="new-proj-path-display" data-empty="true"></code>
          <button type="button" id="new-proj-repick-btn"><span id="new-proj-repick-label"></span></button>
        </div>
        <div id="new-proj-detect-banner" hidden></div>
        <div id="new-proj-init-fields">
          <div id="new-proj-theme-tabs" role="tablist">
            <button type="button" class="ks-proj-theme-tab active" data-proj-theme-tab="universal">通用全景</button>
            <button type="button" class="ks-proj-theme-tab" data-proj-theme-tab="strategy">工程与博弈</button>
          </div>
          <div id="new-proj-mode-cards">
            <button type="button" class="ks-proj-mode-card active" data-proj-mode-card="universal_core" data-proj-theme-group="universal"></button>
            <button type="button" class="ks-proj-mode-card" data-proj-mode-card="adr_architect" data-proj-theme-group="strategy" hidden></button>
          </div>
          <select id="new-proj-mode">
            <option value="universal_core" selected>universal_core</option>
            <option value="adr_architect">adr_architect</option>
          </select>
          <input type="text" id="new-proj-name" required />
          <input type="text" id="new-proj-id" required />
          <input type="text" id="new-proj-desc" />
        </div>
        <button type="submit" id="create-project-submit-btn"><span id="create-project-submit-label"></span></button>
      </div>
    `;

    wireCreateProjectModal();

    const newProjBtn = document.getElementById("new-project-btn") as HTMLButtonElement;
    const modalEl = document.getElementById("create-project-modal")!;
    const folderBarEl = document.getElementById("new-proj-folder-bar")!;
    const pathEl = document.getElementById("new-proj-path-display")!;
    const repickLabelEl = document.getElementById("new-proj-repick-label")!;
    const bannerEl = document.getElementById("new-proj-detect-banner")!;
    const initFieldsEl = document.getElementById("new-proj-init-fields")!;
    const nameInput = document.getElementById("new-proj-name") as HTMLInputElement;
    const idInput = document.getElementById("new-proj-id") as HTMLInputElement;
    const submitBtn = document.getElementById("create-project-submit-btn") as HTMLButtonElement;
    const submitLabelEl = document.getElementById("create-project-submit-label")!;

    // 1) Clicking `+` opens modal immediately in empty-folder state WITHOUT invoking OS directory picker
    newProjBtn.click();
    expect(pickerInvocations).toBe(0);
    expect(modalEl.classList.contains("open")).toBe(true);
    expect(folderBarEl.dataset.empty).toBe("true");
    expect(pathEl.dataset.empty).toBe("true");
    expect(pathEl.textContent).toContain("选择目录");
    expect(repickLabelEl.textContent).toBe("选择目录…");
    expect(bannerEl.hidden).toBe(true);
    expect(initFieldsEl.hidden).toBe(false);
    expect(submitBtn.disabled).toBe(true);
    expect(document.getElementById("new-proj-git-exclude-row")).toBeNull();

    // 2) Inspecting a folder with existing notes enables submit, switches button to "更换目录…", and fills name/slug
    applyInspectionToCreateProjectModal({
      path: "/Users/alice/Notes/ResearchVault",
      exists: true,
      is_dir: true,
      has_keystave_dir: false,
      existing_source_count: 14,
      already_registered_project_id: null,
      suggested_name: "ResearchVault",
      suggested_project_id: "researchvault",
    });

    expect(folderBarEl.dataset.empty).toBe("false");
    expect(pathEl.dataset.empty).toBe("false");
    expect(pathEl.textContent).toBe("/Users/alice/Notes/ResearchVault");
    expect(repickLabelEl.textContent).toBe("更换目录…");
    expect(submitBtn.disabled).toBe(false);
    expect(submitLabelEl.textContent).toBe("创建并进入项目");
    expect(bannerEl.hidden).toBe(false);
    expect(bannerEl.dataset.detectState).toBe("existing_notes");
    expect(bannerEl.textContent).toContain("14");
    expect(initFieldsEl.hidden).toBe(false);
    expect(nameInput.disabled).toBe(false);
    expect(nameInput.value).toBe("ResearchVault");
    expect(idInput.value).toBe("researchvault");

    // Switching scenario tab keeps the inspected folder's name & slug instead of overwriting with boilerplate
    const strategyTab = document.querySelector<HTMLButtonElement>('[data-proj-theme-tab="strategy"]')!;
    strategyTab.click();
    expect(nameInput.value).toBe("ResearchVault");
    expect(idInput.value).toBe("researchvault");

    // 3) Empty directory marks `empty_dir`
    applyInspectionToCreateProjectModal({
      path: "/Users/alice/FreshProject",
      exists: true,
      is_dir: true,
      has_keystave_dir: false,
      existing_source_count: 0,
      already_registered_project_id: null,
      suggested_name: "FreshProject",
      suggested_project_id: "freshproject",
    });
    expect(bannerEl.dataset.detectState).toBe("empty_dir");
    expect(initFieldsEl.hidden).toBe(false);
    expect(nameInput.value).toBe("FreshProject");
    expect(idInput.value).toBe("freshproject");

    // 4) Existing `.keystave/` directory hides init form fields, disables required inputs, and changes CTA to open directly
    applyInspectionToCreateProjectModal({
      path: "/Users/alice/ExistingKsVault",
      exists: true,
      is_dir: true,
      has_keystave_dir: true,
      existing_source_count: 8,
      already_registered_project_id: null,
      suggested_name: "ExistingKsVault",
      suggested_project_id: "existingksvault",
    });
    expect(bannerEl.dataset.detectState).toBe("existing_project");
    expect(initFieldsEl.hidden).toBe(true);
    expect(nameInput.disabled).toBe(true);
    expect(idInput.disabled).toBe(true);
    expect(submitBtn.disabled).toBe(false);
    expect(submitLabelEl.textContent).toBe("直接进入项目");
  } finally {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    wb.pendingProjectDirectoryInspection = null;
    wb.createProjFieldsManuallyEdited = false;
  }
});
