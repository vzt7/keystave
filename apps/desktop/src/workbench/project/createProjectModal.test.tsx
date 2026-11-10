// Create-project modal theme tabs and mode cards synchronization test.
import { expect, test } from "vitest";
import { wireCreateProjectModal } from "./createProjectModal.ts";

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
        <button type="button" class="ks-proj-mode-card" data-proj-mode-card="universal_core" data-proj-theme-group="universal"></button>
        <button type="button" class="ks-proj-mode-card" data-proj-mode-card="adr_architect" data-proj-theme-group="strategy" hidden></button>
        <button type="button" class="ks-proj-mode-card" data-proj-mode-card="venture_decision" data-proj-theme-group="strategy" hidden></button>
        <button type="button" class="ks-proj-mode-card" data-proj-mode-card="research_inquiry" data-proj-theme-group="humanistic" hidden></button>
        <button type="button" class="ks-proj-mode-card" data-proj-mode-card="decision_os" data-proj-theme-group="humanistic" hidden></button>
        <button type="button" class="ks-proj-mode-card" data-proj-mode-card="knowledge_inquiry" data-proj-theme-group="creative" hidden></button>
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
});
