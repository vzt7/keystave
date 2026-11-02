import { afterEach, expect, test } from "vitest";
import { HUD_ROOT_ID, mountHudRoot, renderRootSync } from "./hudRoot.tsx";

afterEach(() => {
  document.body.replaceChildren();
});

function addRootContainer(): HTMLElement {
  const container = document.createElement("div");
  container.id = HUD_ROOT_ID;
  container.hidden = true;
  document.body.append(container);
  return container;
}

test("renderRootSync commits before it returns", () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = renderRootSync(container, <span data-probe="committed" />);
  // No await and no act(): `mountPanels()` relies on the commit having happened already.
  expect(container.querySelector('[data-probe="committed"]')).not.toBeNull();
  root.unmount();
});

// Runs before the mount test below: the HUD root is a module-level singleton.
test("mountHudRoot does nothing without its container", () => {
  expect(() => mountHudRoot()).not.toThrow();
  expect(document.getElementById(HUD_ROOT_ID)).toBeNull();
});

test("mountHudRoot mounts once into #ks-react-root", () => {
  const container = addRootContainer();
  mountHudRoot();
  expect(container.dataset.hudMounted).toBe("true");
  expect(container.childElementCount).toBe(0);

  const second = addRootContainer();
  mountHudRoot();
  expect(second.dataset.hudMounted).toBeUndefined();
});
