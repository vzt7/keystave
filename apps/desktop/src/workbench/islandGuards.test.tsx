// Document-wide legacy walkers must leave React-owned DOM alone (docs/engineering/hud-react-migration.md §4.2).
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { hudStore } from "./core/hudStore.ts";
import { I18N } from "./core/i18n.ts";
import { closeAllKsModals, wireModalBackdrops } from "./core/modals.ts";
import { applyLanguage } from "./language.ts";
import { initCustomSelectsAndMenuHoverTransitions } from "./toolbar/customSelect.ts";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

/** Renders `children` through React into a `data-react-island` container appended to the body. */
function renderIsland(children: React.ReactNode): HTMLElement {
  const island = document.createElement("div");
  island.dataset.reactIsland = "test";
  document.body.append(island);
  render(<>{children}</>, { container: island });
  return island;
}

test("applyLanguage translates legacy [data-i18n] nodes only and records lang in the store", () => {
  const legacy = document.createElement("span");
  legacy.dataset.i18n = "top.undo";
  legacy.textContent = "legacy";
  document.body.append(legacy);
  const island = renderIsland(<span data-i18n="top.undo">react</span>);

  applyLanguage("en");

  expect(legacy.textContent).toBe(I18N.en["top.undo"]);
  expect(island.querySelector("span")?.textContent).toBe("react");
  expect(hudStore.getState().lang).toBe("en");
});

test("custom select upgrade skips selects inside an island", () => {
  const legacy = document.createElement("select");
  legacy.id = "project-select";
  legacy.innerHTML = "<option>A</option>";
  document.body.append(legacy);
  const island = renderIsland(
    <select id="lang-select" defaultValue="zh">
      <option value="zh">zh</option>
    </select>,
  );

  initCustomSelectsAndMenuHoverTransitions();

  expect(document.querySelector('.ks-custom-select[data-select-for="project-select"]')).not.toBeNull();
  expect(island.querySelector(".ks-custom-select")).toBeNull();
  expect(document.querySelector('[data-select-for="lang-select"]')).toBeNull();
});

test("modal backdrop wiring and close-all skip island backdrops", () => {
  const legacy = document.createElement("div");
  legacy.className = "ks-modal-backdrop open";
  document.body.append(legacy);
  const island = renderIsland(<div className="ks-modal-backdrop open" />);
  const islandBackdrop = island.querySelector<HTMLElement>(".ks-modal-backdrop");

  wireModalBackdrops();
  fireEvent.click(islandBackdrop as HTMLElement);
  expect(islandBackdrop?.classList.contains("open")).toBe(true);

  expect(closeAllKsModals()).toBe(true);
  expect(legacy.classList.contains("open")).toBe(false);
  expect(islandBackdrop?.classList.contains("open")).toBe(true);
});
