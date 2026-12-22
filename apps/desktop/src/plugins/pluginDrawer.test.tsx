import { expect, test, vi } from "vitest";
import { DisposableStore, type PluginHostEnvironment } from "./pluginContracts.ts";
import { PluginDomMounter } from "./pluginDomMounter.ts";
import { PluginSlotRegistry } from "./pluginSlotRegistry.ts";
import { createRiskRadarExtensionPlugin } from "./riskRadarPlugin.ts";

test("a plugin drawer mounts on demand, releases hidden rows and remounts on reopen", () => {
  const slots = new PluginSlotRegistry();
  const store = new DisposableStore();
  const teardown = vi.fn();
  const renderView = vi.fn((el: HTMLElement) => {
    el.textContent = "audit rows";
    return teardown;
  });
  slots.register(createRiskRadarExtensionPlugin().manifest, store, "rightDrawer.tab", {
    id: "risk-radar", icon: "shieldAlert", title: "Risk", renderView,
  });
  const mount = new PluginDomMounter({
    getLang: () => "en", getSnapshot: () => ({}), getSelectedNodeIds: () => [],
  } as unknown as PluginHostEnvironment, slots, () => 0);
  document.body.innerHTML = `<div id="unified-main-stage" data-stage-mode="canvas">
    <section id="ks-editor-pane" data-drawer-state="closed" data-right-view="risk-radar">
      <div class="drawer-head"><div id="drawer-view-seg"></div></div>
      <div class="drawer-full-body"></div>
    </section></div>`;
  try {
    mount.syncDynamicDomSlots();
    mount.refreshActiveDynamicPanels(true);
    expect(renderView).not.toHaveBeenCalled();
    const drawer = document.getElementById("ks-editor-pane")!;
    drawer.dataset.drawerState = "expanded";
    mount.refreshActiveDynamicPanels();
    expect(renderView).toHaveBeenCalledOnce();
    drawer.dataset.rightView = "doc";
    mount.refreshActiveDynamicPanels();
    expect(teardown).toHaveBeenCalledOnce();
    expect(document.getElementById("drawer-view-risk-radar")?.childElementCount).toBe(0);
    expect(document.getElementById("drawer-view-risk-radar")?.textContent).toBe("");
    drawer.dataset.rightView = "risk-radar";
    mount.refreshActiveDynamicPanels();
    expect(renderView).toHaveBeenCalledTimes(2);
  } finally {
    store.dispose();
    document.body.replaceChildren();
  }
});
