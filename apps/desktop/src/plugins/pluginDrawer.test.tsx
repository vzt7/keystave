import { expect, test, vi } from "vitest";
import type { NodeSpatialLayout } from "../types.ts";
import { DisposableStore, type PluginHostEnvironment } from "./pluginContracts.ts";
import { PluginDomMounter } from "./pluginDomMounter.ts";
import { KeystavePluginHost } from "./pluginHostKernel.ts";
import { PluginSlotRegistry } from "./pluginSlotRegistry.ts";
import { createRiskRadarExtensionPlugin } from "./riskRadarPlugin.ts";

function mountDrawer() {
  document.body.innerHTML = `<div id="unified-main-stage" data-stage-mode="canvas">
    <section id="ks-editor-pane" data-drawer-state="closed" data-right-view="risk-radar">
      <div class="drawer-head"><div id="drawer-view-seg"></div></div>
      <div class="drawer-full-body"></div>
    </section></div>`;
  return document.getElementById("ks-editor-pane")!;
}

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
  const drawer = mountDrawer();
  try {
    mount.syncDynamicDomSlots();
    mount.refreshActiveDynamicPanels(true);
    expect(renderView).not.toHaveBeenCalled();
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

test("risk audit restores only the last matching list after the host removes its rows", async () => {
  const drawer = mountDrawer();
  const node = { node_id: "#a", status: "falsified", content: "Alpha" } as NodeSpatialLayout;
  const snap = {
    active_project_id: "audit", active_project_root: "/one", active_branch_id: "main",
    active_file_path: "cases/a.md", scene: { nodes: [node, { ...node, node_id: "#b", content: "Beta" }], edges: [] },
  };
  const host = new KeystavePluginHost({
    getLang: () => "en", getSnapshot: () => snap, getSelectedNodeIds: () => [],
    setSpotlight: vi.fn(), activateRightDrawerTab: vi.fn(),
  } as unknown as PluginHostEnvironment);
  const wrap = () => drawer.querySelector<HTMLElement>(".ks-plugin-drawer-wrap")!;
  const show = (state: "closed" | "expanded", view = "risk-radar") => {
    drawer.dataset.drawerState = state;
    drawer.dataset.rightView = view;
    host.refreshActiveDynamicPanels();
  };
  try {
    await host.registerPlugin(createRiskRadarExtensionPlugin(), { forceEnable: true });
    host.syncDynamicDomSlots();
    show("expanded");
    const search = drawer.querySelector<HTMLInputElement>("[data-audit-search]")!;
    search.value = "Beta";
    search.dispatchEvent(new Event("input"));
    wrap().scrollTop = 148;
    show("expanded", "doc");
    expect(wrap()).toBeNull();
    snap.active_file_path = "cases/b.md";
    show("expanded");
    expect(wrap().scrollTop).toBe(148);

    wrap().scrollTop = 226;
    show("closed");
    expect(wrap()).toBeNull();
    show("expanded");
    expect(wrap().scrollTop).toBe(226);

    show("closed");
    // The card action clears a query that would hide the target.
    host.evaluateCardActionChips(node)[0]!.onClick(node);
    show("expanded");
    expect(drawer.querySelector<HTMLInputElement>("[data-audit-search]")!.value).toBe("");
    expect(wrap().scrollTop).toBe(0);

    for (const change of [{ active_branch_id: "what-if/test" }, { active_project_root: "/two" }, { active_project_id: "other" }]) {
      wrap().scrollTop = 312;
      show("closed");
      Object.assign(snap, change);
      show("expanded");
      expect(wrap().scrollTop).toBe(0);
    }
  } finally {
    document.body.replaceChildren();
  }
});
