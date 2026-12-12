// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { notifyToastProviderMounted, toastManager } from "../lib/toast.ts";
import { defineKeystavePlugin } from "../pluginSystem.ts";
import { hooks } from "../workbench/core/hooks.ts";
import { wb } from "../workbench/core/state.ts";
import { initKeystavePluginSystem } from "../workbench/pluginHostBootstrap.ts";

function mountAgentDrawerDom(byokReady: boolean) {
  document.body.innerHTML = `
    <section id="ks-editor-pane" data-drawer-state="closed" data-right-view="doc">
      <div class="drawer-view-seg" id="drawer-view-seg">
        <span class="drawer-seg-slider"></span>
        <button type="button" data-right-view-btn="agent"></button>
        <button type="button" data-right-view-btn="doc" class="active"></button>
      </div>
      <div id="agent-subview-seg" data-active-subview="activity">
        <span class="ap-subview-slider"></span>
        <button type="button" data-agent-subview-btn="chat"></button>
        <button type="button" data-agent-subview-btn="activity" class="active"></button>
      </div>
      <div id="agent-panel-view" data-agent-subview="activity" data-byok-ready="${byokReady ? "true" : "false"}">
        <div class="ap-composer">
          <div class="ap-popover" id="agent-composer-popover"></div>
          <div class="ap-composer-box">
            <textarea id="agent-composer-input" rows="1"${byokReady ? "" : " disabled"}></textarea>
          </div>
        </div>
      </div>
    </section>
  `;
}

let prevPluginHost = wb.pluginHost;
let prevSnap = wb.SNAP;
let prevStageMode = wb.activeStageMode;
let prevRightPanelView = wb.rightPanelView;
let prevAgentSubView = wb.agentSubView;
let prevCanvasDrawerState = wb.canvasDrawerState;
let prevDrawerState = wb.rightDrawerState;
let prevRenderAgentPanel = hooks.renderAgentPanel;

beforeEach(() => {
  prevPluginHost = wb.pluginHost;
  prevSnap = wb.SNAP;
  prevStageMode = wb.activeStageMode;
  prevRightPanelView = wb.rightPanelView;
  prevAgentSubView = wb.agentSubView;
  prevCanvasDrawerState = wb.canvasDrawerState;
  prevDrawerState = { ...wb.rightDrawerState };
  prevRenderAgentPanel = hooks.renderAgentPanel;

  wb.pluginHost = null;
  wb.activeStageMode = "canvas";
  wb.rightPanelView = "doc";
  wb.agentSubView = "activity";
  wb.canvasDrawerState = "closed";
  wb.rightDrawerState = {
    stageMode: "canvas",
    drawerState: "closed",
    isOpen: false,
    expandMode: "temporary",
    lastExpandMode: "temporary",
    hoverOpen: false,
    hoverClickedInside: false,
  };
});

afterEach(() => {
  wb.pluginHost = prevPluginHost;
  wb.SNAP = prevSnap;
  wb.activeStageMode = prevStageMode;
  wb.rightPanelView = prevRightPanelView;
  wb.agentSubView = prevAgentSubView;
  wb.canvasDrawerState = prevCanvasDrawerState;
  wb.rightDrawerState = prevDrawerState;
  hooks.renderAgentPanel = prevRenderAgentPanel;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function makeMinimalSnap(byokReady: boolean) {
  return {
    active_project_id: "proj-test",
    projects: [],
    vault_files: [],
    overview: {
      active_nodes: 0,
      stale_nodes: 0,
      falsified_nodes: 0,
      recent_mutations: [],
    },
    scene: {
      nodes: [],
      edges: [],
      cases: [],
      active_branch: "main",
      timeline_dates: [],
      entity_ribbons: [],
    },
    byok: {
      byok_configured: byokReady,
      effective_config: { enabled: byokReady },
    },
  } as unknown as typeof wb.SNAP;
}

test("bootstrap openAgentWithPrompt expands drawer once, switches activity->chat, and prefills composer", async () => {
  mountAgentDrawerDom(true);
  wb.SNAP = makeMinimalSnap(true);

  const renderAgentSpy = vi.fn();
  hooks.renderAgentPanel = renderAgentSpy;

  const host = initKeystavePluginSystem();
  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.test-open-agent",
        name: "Test Open Agent",
        version: "1.0.0",
        description: "Triggers openAgentWithPrompt",
        slots: ["command"],
      },
      activate(ctx) {
        ctx.registerCommand({
          id: "ext.test-open-agent.run",
          title: "Run",
          run: () => {
            ctx.agent.openAgentWithPrompt("/risk #node-1");
          },
        });
      },
    }),
    { forceEnable: true },
  );

  expect(host.executeCommand("ext.test-open-agent.run")).toBe(true);

  const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
  const panel = document.getElementById("agent-panel-view")!;
  const box = input.closest(".ap-composer-box")!;

  expect(wb.rightPanelView).toBe("agent");
  expect(wb.rightDrawerState.isOpen).toBe(true);
  expect(wb.agentSubView).toBe("chat");
  expect(panel.getAttribute("data-agent-subview")).toBe("chat");
  expect(renderAgentSpy).toHaveBeenCalledTimes(1);
  expect(input.value).toBe("/risk #node-1");
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe("/risk #node-1".length);
  expect(box.getAttribute("data-expanded")).toBe("true");
});

test("bootstrap openAgentWithPrompt opens chat launchpad and toasts without mutating disabled input when BYOK is off", async () => {
  mountAgentDrawerDom(false);
  wb.SNAP = makeMinimalSnap(false);

  const unmountToastProvider = notifyToastProviderMounted();
  const toastAddSpy = vi.spyOn(toastManager, "add");
  hooks.renderAgentPanel = vi.fn();

  try {
    const host = initKeystavePluginSystem();
    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.test-open-agent-byok-off",
          name: "Test Open Agent BYOK Off",
          version: "1.0.0",
          description: "Triggers openAgentWithPrompt without BYOK",
          slots: ["command"],
        },
        activate(ctx) {
          ctx.registerCommand({
            id: "ext.test-open-agent-byok-off.run",
            title: "Run",
            run: () => {
              ctx.agent.openAgentWithPrompt("/risk #node-2");
            },
          });
        },
      }),
      { forceEnable: true },
    );

    expect(host.executeCommand("ext.test-open-agent-byok-off.run")).toBe(true);

    const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
    const panel = document.getElementById("agent-panel-view")!;

    expect(wb.rightPanelView).toBe("agent");
    expect(wb.rightDrawerState.isOpen).toBe(true);
    expect(wb.agentSubView).toBe("chat");
    expect(panel.getAttribute("data-agent-subview")).toBe("chat");
    expect(input.value).toBe("");
    expect(toastAddSpy).toHaveBeenCalledTimes(1);
  } finally {
    unmountToastProvider();
  }
});
