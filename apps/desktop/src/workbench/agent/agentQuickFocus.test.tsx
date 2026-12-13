// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test } from "vitest";
import { wb } from "../core/state.ts";
import { wireGlobalShortcuts } from "../globalInput.ts";
import {
  resetAgentAreaFocusTrackingForTest,
  wireAgentAreaFocusTracking,
} from "./agentPanel.ts";

let wired = false;

function mountAgentStageDom(byokReady = true) {
  document.body.innerHTML = `
    <div id="ks-sidebar"><button id="sidebar-btn" type="button">Sidebar</button></div>
    <div id="ks-graph-pane"><canvas id="bitemporal-graph-canvas"></canvas></div>
    <section id="ks-editor-pane">
      <div id="agent-panel-view" data-agent-subview="chat" data-byok-ready="${byokReady ? "true" : "false"}">
        <div id="agent-chat-feed">
          <div class="ap-body"><p id="agent-reply-para">Hello</p></div>
          <button id="agent-action-btn" type="button">Action</button>
        </div>
        <div class="ap-composer">
          <div class="ap-popover" id="agent-composer-popover"></div>
          <div class="ap-composer-box">
            <textarea id="agent-composer-input" rows="1"></textarea>
          </div>
        </div>
      </div>
    </section>
  `;
  wireAgentAreaFocusTracking();
}

beforeEach(() => {
  if (!wired) {
    wireGlobalShortcuts();
    wired = true;
  }
  resetAgentAreaFocusTrackingForTest();
  wb.activeStageMode = "preview";
  wb.rightPanelView = "agent";
  wb.canvasDrawerState = "expanded";
  wb.actionConfirmModalState = { ...wb.actionConfirmModalState, isOpen: false };
  mountAgentStageDom(true);
});

afterEach(() => {
  resetAgentAreaFocusTrackingForTest();
  document.body.replaceChildren();
});

test("Enter focuses #agent-composer-input in full-stage Chat mode without inserting a newline", () => {
  const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
  expect(document.activeElement).not.toBe(input);

  const ev = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(ev);

  expect(ev.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("");
});

test("/ focuses #agent-composer-input, seeds '/' and opens slash popover when empty, and preserves existing drafts", () => {
  const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
  const pop = document.getElementById("agent-composer-popover")!;

  const slashEv = new KeyboardEvent("keydown", {
    key: "/",
    code: "Slash",
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(slashEv);

  expect(slashEv.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("/");
  expect(pop.classList.contains("open")).toBe(true);

  // If a draft already exists and composer loses focus, pressing / focuses without clobbering it
  input.value = "现有草稿";
  input.blur();
  expect(document.activeElement).not.toBe(input);

  const slashWithDraft = new KeyboardEvent("keydown", {
    key: "/",
    code: "Slash",
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(slashWithDraft);

  expect(slashWithDraft.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("现有草稿");
});

test("Enter keeps native button activation, while / skips when BYOK is unconfigured or user clicked canvas", () => {
  const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
  const btn = document.getElementById("agent-action-btn") as HTMLButtonElement;
  btn.focus();

  const enterOnBtn = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  btn.dispatchEvent(enterOnBtn);
  expect(enterOnBtn.defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(btn);

  // In Canvas mode with docked Agent drawer, clicking canvas keeps Enter/slash out of Agent drawer;
  // clicking inside Agent feed enables Enter/slash quick-focus.
  wb.activeStageMode = "canvas";
  wb.canvasDrawerState = "expanded";
  btn.blur();

  const canvas = document.getElementById("bitemporal-graph-canvas")!;
  canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  const enterOnCanvas = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(enterOnCanvas);
  expect(enterOnCanvas.defaultPrevented).toBe(false);
  expect(document.activeElement).not.toBe(input);

  const replyPara = document.getElementById("agent-reply-para")!;
  replyPara.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  const enterInAgentDrawer = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(enterInAgentDrawer);
  expect(enterInAgentDrawer.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(input);

  // When BYOK is not configured (launchpad shown), quick-focus stays off
  mountAgentStageDom(false);
  wb.activeStageMode = "preview";
  const inputOff = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
  const evOff = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(evOff);
  expect(evOff.defaultPrevented).toBe(false);
  expect(document.activeElement).not.toBe(inputOff);

  // When Activity subview is active, Enter and / never focus the hidden composer
  mountAgentStageDom(true);
  wb.activeStageMode = "preview";
  document.getElementById("agent-panel-view")!.setAttribute("data-agent-subview", "activity");
  const inputAct = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
  const enterAct = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(enterAct);
  expect(enterAct.defaultPrevented).toBe(false);
  expect(document.activeElement).not.toBe(inputAct);

  const slashAct = new KeyboardEvent("keydown", {
    key: "/",
    code: "Slash",
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(slashAct);
  expect(slashAct.defaultPrevented).toBe(false);
  expect(document.activeElement).not.toBe(inputAct);
});
