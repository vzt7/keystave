import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { buildUserActionTools, type NavigateAction } from "../../piUserActions.ts";
import { navigateForAgent, onAgentFeedClick, toggleAgentFollowCanvas } from "../agent/agentFeedActions.ts";
import { returnFromAgentGuide, visitAgentTarget } from "../agent/agentGuide.ts";
import { detectExternalAgentMutationAndFollow, openMcpEdit, resolveMcpTarget } from "../agent/mcpGuide.ts";
import { readMcpFollowPreference } from "../core/mcpFollowPreference.ts";
import { agentGuideStore, beginAgentGuideTurn, resetAgentGuide, setAgentFollowing, setMcpFollowing } from "../agent/agentGuideStore.ts";
import { linkifyAgentRefs, pushAgentMessage, renderAgentChatFeed, resetAgentSessionFeedsForTest, syncAgentProjectScope } from "../agent/agentRender.ts";
import { setSingleCanvasNodeSelection, syncCanvasSelectionState } from "../canvas/selection.ts";
import { hudStore } from "../core/hudStore.ts";
import { resolveHudTooltipModel } from "../core/hudTooltip.ts";
import { installHeadlessSnapshot } from "../core/ipcSnapshots.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { fitCanvasToolbar } from "../toolbar/canvasToolbarFit.ts";
import { wireTopbarFit } from "../toolbar/topbarFit.ts";
import { wireGlobalShortcuts } from "../globalInput.ts";
import { AgentGuideIsland } from "./AgentGuideIsland.tsx";

const guide = agentGuideStore.getState;
const btn = (id: string) => document.querySelector<HTMLButtonElement>("#agent-guide-" + id)!;
const canvas = () => document.querySelector("canvas")!;
const focus = (node: string) => setSingleCanvasNodeSelection(node);
const start = () => beginAgentGuideTurn("answer");

beforeAll(() => wireGlobalShortcuts());
beforeEach(() => {
  document.body.innerHTML = `
    <div class="topbar-left"></div>
    <div class="topbar-right"><div id="agent-guide-controls"></div><div id="top-open-target-split"></div></div>
    <div id="ks-react-portal"></div>
    <div id="unified-main-stage" data-stage-mode="canvas">
      <div id="ks-graph-pane">
        <div class="pane-tab-bar" style="padding: 0 12px 0 260px; gap: 8px">
          <div class="pane-tab-group"><div id="scope-dropdown-wrap"></div></div>
          <div class="pane-tab-context"></div><div class="pane-tab-group"></div>
        </div>
        <canvas></canvas><div id="canvas-help-popover"></div>
      </div>
    </div>
    <div id="agent-chat-feed"></div>
    <textarea id="agent-composer-input">Keep my draft</textarea>`;
  agentGuideStore.setState(agentGuideStore.getInitialState(), true);
  wb.activeStageMode = "canvas";
  wb.canvasScope = "project";
  wb.activeViewMode = "2d";
  wb.activeViewPreset = "2d_workflow";
  wb.agentFollowCanvas = true;
  wb.autoFollowExternalAgent = true;
  wb.agentUnreadActivity = 0;
  wb.activeSidebarTab = "docs";
  wb.lastKnownMutationId = "";
  wb.showAllWhatIfBranches = false;
  wb.pendingScrubberTimestamp = undefined;
  wb.currentLang = "zh";
  installHeadlessSnapshot({
    active_project_id: "test", active_project_root: "/test", active_branch_id: "main",
    projects: [], vault_files: [{ rel_path: "cases/a.md", kind: "case", id: "a" }],
    active_file_path: "cases/a.md", scrubber_timestamp: null, entity_names: [],
    overview: { what_if_details: [], branches: ["main"], recent_mutations: [] },
    scene: { nodes: ["m-101", "m-102", "d-401"].map(node_id => ({
      node_id, branch_id: "main", case_id: "a", line_number: 2, status: "active", content: node_id + " example",
      kind: "fact", class: "evidence", event_time: "2026-09-09", recorded_at: "2026-09-09",
    })), edges: [] },
  } as unknown as RuntimeSnapshot);
  hudStore.getState().setSnapshot(wb.SNAP!);
  focus("m-101");
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  resetAgentGuide();
  resetAgentSessionFeedsForTest();
  wb.agentChatHistory = [];
  wb.agentLockedNodeId = null;
  syncCanvasSelectionState({ selectedNodeIds: [], pinnedDetailNodeIds: [], focusedNodeId: null });
  installHeadlessSnapshot(null);
  hudStore.setState({ snapshot: null });
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

test("Follow moves beside Canvas documents and releases its header space without duplicating controls", async () => {
  render(<AgentGuideIsland />);
  const left = document.querySelector<HTMLElement>(".topbar-left")!;
  const right = document.querySelector<HTMLElement>(".topbar-right")!;
  const bar = document.querySelector<HTMLElement>(".pane-tab-bar")!;
  const scope = document.getElementById("scope-dropdown-wrap")!;
  let width = 528;
  Object.defineProperty(bar, "clientWidth", { get: () => width });
  const target = document.getElementById("top-open-target-split")!;
  const controls = document.getElementById("agent-guide-controls")!;
  const trigger = btn("settings");
  let resize!: () => void;
  let edge = 130;
  Object.defineProperties(left, { scrollWidth: { value: 160 }, clientWidth: { get: () => edge } });
  right.getBoundingClientRect = () => ({ left: edge }) as DOMRect;
  target.getBoundingClientRect = () => ({ left: 200 }) as DOMRect;
  const starts: Record<string, number> = { full: 90, compact: 120, short: 145 };
  controls.getBoundingClientRect = () => ({ left: starts[right.dataset.topbarDensity!] }) as DOMRect;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  const dispose = wireTopbarFit();
  expect(right.dataset.topbarDensity).toBe("short");
  expect(left.dataset.topbarDensity).toBe("tight");
  fitCanvasToolbar(bar);
  await waitFor(() => expect(right.dataset.topbarDensity).toBe("full"));
  expect(scope.nextElementSibling).toBe(controls);
  expect(btn("settings")).toBe(trigger);
  expect(trigger.closest(".topbar-right")).toBeNull();
  edge = 170;
  resize();
  expect(left.dataset.topbarDensity).toBe("full");
  edge = 100;
  width = 420;
  fitCanvasToolbar(bar);
  expect(target.previousElementSibling).toBe(controls);
  width = 528;
  fitCanvasToolbar(bar);
  expect(scope.nextElementSibling).toBe(controls);
  document.getElementById("unified-main-stage")!.dataset.stageMode = "preview";
  fitCanvasToolbar(bar);
  await waitFor(() => expect(right.dataset.topbarDensity).toBe("compact"));
  expect(target.previousElementSibling).toBe(controls);
  expect(btn("settings")).toBe(trigger);
  expect(document.querySelectorAll("#agent-guide-controls")).toHaveLength(1);
  dispose?.();
});

test("Follow can pause before a turn independently of composer selection and resume without replay", async () => {
  render(<AgentGuideIsland />);
  const trigger = btn("settings");
  expect(trigger.textContent).toBe("跟随");
  expect(trigger.querySelector('[data-mgc="mgc_navigation_line"]')).not.toBeNull();
  expect(document.querySelectorAll("#agent-guide-controls button")).toHaveLength(1);
  fireEvent.click(trigger);
  const toggle = await screen.findByRole("switch", { name: "跟随助理" });
  const external = screen.getByRole("switch", { name: "跟随 MCP" });
  expect(toggle.closest("#ks-react-portal")).not.toBeNull();
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  toggleAgentFollowCanvas();
  expect(wb.agentFollowCanvas).toBe(false);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(external.getAttribute("aria-checked")).toBe("true");
  expect(trigger.textContent).toBe("跟随 MCP");
  const invoke = vi.fn();
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  const targets: [NavigateAction, string][] = [
    ["open_document", "sources/note.md"], ["highlight_entity", "@Alice"], ["focus_node", "d-401"],
    ["set_view", "3d"], ["switch_branch", "what-if/other"], ["set_time_slice", "2026-09-09"],
  ];
  for (const [action, value] of targets) expect(await navigateForAgent(action, value)).toBe("suggested");
  expect(guide().origin).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  expect(wb.focusedNodeKey).toBe("m-101");
  expect(wb.agentFollowCanvas).toBe(false);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
});

test("hovering Follow shows both switches without changing preferences or stealing focus", async () => {
  render(<AgentGuideIsland />);
  const trigger = btn("settings");
  const composer = document.querySelector<HTMLTextAreaElement>("#agent-composer-input")!;
  composer.focus();
  fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
  fireEvent.mouseEnter(trigger);
  fireEvent.mouseMove(trigger);
  const agent = await screen.findByRole("switch", { name: "跟随助理" });
  expect(agent.getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("switch", { name: "跟随 MCP" }).getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(composer);
  fireEvent.mouseLeave(trigger, { relatedTarget: document.body });
  fireEvent.mouseMove(document.body, { clientX: 500, clientY: 500 });
  await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
});

test("Follow settings reflect MCP preferences and close on Escape without leaving Chat", async () => {
  wb.activeStageMode = "preview";
  render(<AgentGuideIsland />);
  const trigger = btn("settings");
  fireEvent.click(trigger);
  const external = await screen.findByRole("switch", { name: "跟随 MCP" });
  fireEvent.click(external);
  expect(readMcpFollowPreference()).toBe(false);
  expect(guide().following).toBe(true);
  expect(trigger.textContent).toBe("跟随助理");
  act(() => setAgentFollowing(false));
  expect(trigger.textContent).toBe("跟随已暂停");
  act(() => setMcpFollowing(true));
  expect(external.getAttribute("aria-checked")).toBe("true");
  fireEvent.keyDown(external, { key: "Escape" });
  await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
  expect(wb.activeStageMode).toBe("preview");
});

test("one-click pause is available before the first tool and clears after a turn without a visit", () => {
  render(<AgentGuideIsland />);
  let end!: () => void;
  act(() => { end = start(); });
  expect(btn("toggle").textContent).toBe("暂停跟随");
  fireEvent.click(btn("toggle"));
  expect(guide().following).toBe(false);
  expect(btn("toggle").textContent).toBe("仅给引用");
  act(end);
  expect(btn("toggle")).toBeNull();
  expect(btn("settings").textContent).toBe("跟随 MCP");
});

test("manual navigation before the first tool wins, including keyboard and wheel, but reading the answer does not pause", async () => {
  fireEvent.pointerDown(canvas());
  expect(guide().following).toBe(true);
  const end = start();
  fireEvent.wheel(document.querySelector("#agent-chat-feed")!);
  fireEvent.pointerDown(document.querySelector("#canvas-help-popover")!);
  fireEvent.keyDown(canvas(), { key: "Enter", isComposing: true });
  expect(guide().following).toBe(true);
  fireEvent.pointerDown(canvas());
  focus("m-102");
  expect(await navigateForAgent("focus_node", "d-401")).toBe("suggested");
  expect(wb.focusedNodeKey).toBe("m-102");
  expect(guide().origin).toBeNull();
  setAgentFollowing(true);
  fireEvent.keyDown(canvas(), { key: "ArrowDown" });
  expect(guide().following).toBe(false);
  setAgentFollowing(true);
  fireEvent.wheel(canvas());
  expect(guide().following).toBe(false);
  end();
});

test("a paused tool reports a suggestion and a manual link only visits its target once", async () => {
  syncAgentProjectScope();
  setAgentFollowing(false);
  const tool = buildUserActionTools({
    navigate: navigateForAgent, activeBranch: () => "main", runCommand: vi.fn(),
  }).find(t => t.name === "keystave_navigate")!;
  const result = await tool.execute("id", { action: "focus_node", value: "#d-401" });
  expect(result.details.traceResult).toBe("suggested");
  expect(JSON.stringify(result.content)).not.toContain("Showing");
  pushAgentMessage({
    role: "agent", htmlBody: "", markdownBody: "You choose.",
    trace: [{ tool: tool.name, detail: "", result: "suggested", suggestion: result.details.suggestion }],
  });
  const button = document.querySelector<HTMLButtonElement>("[data-guide-open]")!;
  expect(button.textContent).toContain("#d-401");
  expect(wb.focusedNodeKey).toBe("m-101");
  button.addEventListener("click", ev => void onAgentFeedClick(ev));
  fireEvent.click(button);
  await waitFor(() => expect(wb.focusedNodeKey).toBe("d-401"));
  expect(guide().following).toBe(false);
  expect(await navigateForAgent("focus_node", "m-102")).toBe("suggested");
  fireEvent.keyDown(document.body, { altKey: true, key: "ArrowLeft" });
  await waitFor(() => expect(wb.focusedNodeKey).toBe("m-101"));
  expect(guide().origin).toBeNull();
});

test("a new gesture overrides a pending manual reference even when following is paused", async () => {
  setAgentFollowing(false);
  const visit = visitAgentTarget(false, async current => {
    await Promise.resolve();
    if (current()) focus("d-401");
  });
  fireEvent.pointerDown(canvas());
  focus("m-102");
  expect(await visit).toBe("interrupted");
  expect(wb.focusedNodeKey).toBe("m-102");
  expect(guide()).toMatchObject({ following: false, pending: null });
});

test("return after multiple jumps restores the first location, pauses and keeps the draft", async () => {
  render(<AgentGuideIsland />);
  await act(async () => {
    start();
    await navigateForAgent("focus_node", "m-102");
    await navigateForAgent("focus_node", "d-401");
  });
  expect(wb.focusedNodeKey).toBe("d-401");
  fireEvent.click(btn("return"));
  await waitFor(() => expect(btn("return")).toBeNull());
  expect(wb.focusedNodeKey).toBe("m-101");
  expect(guide().following).toBe(false);
  expect(btn("toggle").getAttribute("aria-pressed")).toBe("false");
  expect(document.querySelector("textarea")!.value).toBe("Keep my draft");
});

test("return waits for a dispatched host action, suppressing its late focus even after a fast resume", async () => {
  start();
  let release!: () => void;
  const delay = new Promise<void>(resolve => { release = resolve; });
  const visiting = visitAgentTarget(true, async current => {
    await delay;
    if (current()) focus("d-401");
    wb.targetPanX = 700;
  });
  fireEvent.wheel(canvas());
  setAgentFollowing(true);
  const returning = returnFromAgentGuide();
  expect(guide().restoring).toBe(true);
  release();
  expect(await visiting).toBe("interrupted");
  await returning;
  expect(wb.targetPanX).not.toBe(700);
  expect(wb.focusedNodeKey).toBe("m-101");
  expect(guide()).toMatchObject({ following: false, restoring: false, origin: null, pending: null });
});

test("reset on project change invalidates continuations and discards the previous return point", async () => {
  const visit = visitAgentTarget(true, async current => {
    await Promise.resolve();
    if (current()) focus("d-401");
  });
  resetAgentGuide();
  expect(await visit).toBe("interrupted");
  expect(guide().origin).toBeNull();
  expect(wb.focusedNodeKey).toBe("m-101");
});

test("assistant references and tooltips follow dated status without replacing the reader's controls", () => {
  const snap = wb.SNAP!;
  snap.scrubber_timestamp = "2026-09-10";
  const [claim, dependent] = snap.scene.nodes;
  claim.status = "falsified";
  claim.invalidated_at = "2026-09-12";
  dependent.status_changes = [
    { day: "2026-09-12", status: "stale" },
    { day: "2026-09-14", status: "active" },
  ];
  syncAgentProjectScope();
  pushAgentMessage({
    role: "agent", htmlBody: "Check #m-101 and <code>#m-102</code>",
    confirmations: [{ id: "a", risk: "write", title: "Save", detail: "Save claim", state: "pending" }],
  });
  const feed = document.getElementById("agent-chat-feed")!;
  const reference = feed.querySelector<HTMLButtonElement>('[data-ref-node="m-101"]')!;
  const linked = feed.querySelector<HTMLButtonElement>('[data-ref-node="m-102"]')!;
  const approval = feed.querySelector(".ap-confirm")!;
  expect(approval).toBeTruthy();
  expect(reference.classList.contains("st-active")).toBe(true);
  expect(reference.querySelector("svg")).toBeNull();
  expect(resolveHudTooltipModel(reference)).toMatchObject({ badge: { tone: "active" } });
  reference.focus();

  snap.scrubber_timestamp = "2026-09-12";
  renderAgentChatFeed();
  expect(document.activeElement).toBe(reference);
  expect(feed.querySelector(".ap-confirm")).toBe(approval);
  expect(reference.getAttribute("aria-description")).toBe("已证伪");
  expect(reference.querySelectorAll("svg")).toHaveLength(1);
  expect(linked.getAttribute("aria-description")).toBe("待复核");
  expect(resolveHudTooltipModel(linked)).toMatchObject({ status: { tone: "stale" } });

  snap.scrubber_timestamp = null;
  renderAgentChatFeed();
  expect(reference.getAttribute("aria-description")).toBe("已证伪");
  expect(linked.hasAttribute("aria-description")).toBe(false);
  expect(linked.querySelector("svg")).toBeNull();
  expect(linked.classList.contains("st-active")).toBe(true);
  expect(resolveHudTooltipModel(linked)).toMatchObject({ badge: { tone: "active" } });
});

test("plain node references link only real IDs outside markup, links, samples and existing buttons", () => {
  const html = linkifyAgentRefs(
    '<p title="#m-101">看 #m-101，#missing <code>#d-401</code> <strong>#m-102</strong></p>' +
    '<a href="https://example.org/#m-101">#m-101</a><pre>#m-101</pre><code>literal #m-101</code>',
  );
  const box = document.createElement("div");
  box.innerHTML = html;
  expect(Array.from(box.querySelectorAll<HTMLElement>("[data-ref-node]"), el => el.dataset.refNode))
    .toEqual(["m-101", "d-401", "m-102"]);
  expect(box.querySelector("p")?.title).toBe("#m-101");
  expect(box.querySelector("pre, a")?.textContent).toBe("#m-101");
});

type Mutation = RuntimeSnapshot["overview"]["recent_mutations"][number];

function mcpEdit(id: string, nodes = ["m-102", "d-401"]): Mutation {
  return {
    mutation_id: id, case_id: "a", file_path: "cases/a.md", source_channel: "mcp:client",
    summary: "User-supplied title mentions #m-101 and what-if/other", undone: false, created_at: "2026-09-11",
    canvas_target: {
      node_ids: nodes, principle_ids: [], principles_set: "", branch_id: "main", generation_id: "",
    },
  };
}

async function publish(...changes: Mutation[]) {
  await act(async () => {
    wb.SNAP!.overview.recent_mutations.unshift(...changes);
    detectExternalAgentMutationAndFollow();
    await guide().pending;
  });
}

test("MCP follows structured writes in a mixed batch without guessing from titles or overriding the built-in preference", async () => {
  setAgentFollowing(false);
  render(<AgentGuideIsland />);
  await publish({ ...mcpEdit("local"), source_channel: "editor" }, mcpEdit("two"), mcpEdit("one"));
  expect(wb.agentUnreadActivity).toBe(2);
  expect([...wb.selectedNodeIds]).toEqual(["m-102", "d-401"]);
  expect(wb.focusedNodeKey).toBe("m-102");
  expect(guide().owner).toBe("mcp");
  expect(guide().following).toBe(false);
  await publish(mcpEdit("three", ["d-401"]));
  expect(wb.focusedNodeKey).toBe("d-401");
  fireEvent.wheel(canvas());
  expect(wb.autoFollowExternalAgent).toBe(false);
  expect(readMcpFollowPreference()).toBe(false);
  await publish(mcpEdit("paused"));
  expect(wb.focusedNodeKey).toBe("d-401");
  fireEvent.click(btn("return"));
  await waitFor(() => expect(guide().origin).toBeNull());
  expect(wb.focusedNodeKey).toBe("m-101");
  expect(guide().following).toBe(false);
  expect(wb.autoFollowExternalAgent).toBe(false);
});

test.each(["MCP pause", "canvas gesture", "built-in pause"])("%s stops the in-flight camera at the displayed frame", async action => {
  render(<AgentGuideIsland />);
  if (action === "built-in pause") await navigateForAgent("focus_node", "d-401");
  else await publish(mcpEdit("moving"));
  const origin = guide().origin;
  expect(origin).not.toBeNull();
  const frame = {
    panX: 442, panY: 228, zoom: 0.4, cameraYaw: 0.2, cameraPitch: 0.6, activeSandboxLookAtZ: 11,
    targetPanX: 760, targetPanY: 70, targetZoom: 0.62, targetCameraYaw: 0.4, targetCameraPitch: 0.7,
    targetSandboxLookAtZ: 25, panVelX: 24, panVelY: -10, logZoomVelocity: 2, cameraTimelineLeadSec: 0.5,
  };
  const saved = Object.fromEntries(Object.keys(frame).map(k => [k, wb[k as keyof typeof frame]]));
  try {
    Object.assign(wb, frame);
    const toggle = action === "built-in pause" ? btn("toggle") : document.getElementById("mcp-guide-toggle")!;
    if (action === "canvas gesture") fireEvent.pointerDown(canvas());
    else fireEvent.click(toggle);
    expect(guide().origin).toBe(origin);
    expect([wb.targetPanX, wb.targetPanY, wb.targetZoom]).toEqual([442, 228, 0.4]);
    expect([wb.targetCameraYaw, wb.targetCameraPitch, wb.targetSandboxLookAtZ]).toEqual([0.2, 0.6, 11]);
    expect([wb.panVelX, wb.panVelY, wb.logZoomVelocity, wb.cameraTimelineLeadSec]).toEqual([0, 0, 0, 0]);
    // Resuming must not interrupt a new zoom started by the user.
    wb.targetZoom = 1.2;
    fireEvent.click(toggle);
    expect(wb.targetZoom).toBe(1.2);
  } finally {
    Object.assign(wb, saved);
  }
});

test("the separate MCP switch works without BYOK, persists, and resumes future writes only", async () => {
  hudStore.getState().setSnapshot({ ...wb.SNAP!, byok: { byok_configured: false } } as RuntimeSnapshot);
  render(<AgentGuideIsland />);
  const external = document.getElementById("mcp-guide-toggle")!;
  expect(btn("toggle")).toBeNull();
  expect(btn("settings")).toBeNull();
  expect(external.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(external);
  await publish(mcpEdit("paused"));
  expect(external.getAttribute("aria-pressed")).toBe("false");
  expect(readMcpFollowPreference()).toBe(false);
  expect(guide().origin).toBeNull();
  fireEvent.click(external);
  expect(readMcpFollowPreference()).toBe(true);
  await publish();
  expect(wb.focusedNodeKey).toBe("m-101");
  await publish(mcpEdit("next"));
  expect(wb.focusedNodeKey).toBe("m-102");
  fireEvent.pointerDown(canvas());
  expect(readMcpFollowPreference()).toBe(false);
  expect(guide().following).toBe(true);
  expect(wb.agentFollowCanvas).toBe(true);
});

test("Chat, a historical slice, a scrub in progress and a built-in answer stay in user control", async () => {
  wb.activeStageMode = "preview";
  await publish(mcpEdit("chat"));
  wb.activeStageMode = "canvas";
  wb.SNAP!.scrubber_timestamp = "2026-09-09";
  await publish(mcpEdit("history"));
  wb.SNAP!.scrubber_timestamp = null;
  wb.pendingScrubberTimestamp = "2026-09-10";
  await publish(mcpEdit("scrub"));
  wb.pendingScrubberTimestamp = undefined;
  const end = start();
  await publish(mcpEdit("answer"));
  end();
  await publish({ ...mcpEdit("unverified"), canvas_target: undefined });
  await publish({ ...mcpEdit("undone"), undone: true });
  expect(wb.focusedNodeKey).toBe("m-101");
  expect(guide().origin).toBeNull();
  expect(wb.autoFollowExternalAgent).toBe(true);
});

test("MCP History checks the document, branch generation and actual step owner, never a mainline twin", async () => {
  const snap = wb.SNAP!;
  const branch = "what-if/other";
  const item = mcpEdit("step", ["m-102"]);
  Object.assign(item.canvas_target!, { branch_id: branch, generation_id: "first" });
  snap.overview.what_if_details = [{ branch_id: branch, generation_id: "first" }] as typeof snap.overview.what_if_details;
  snap.scene.nodes.push({ ...snap.scene.nodes[1], branch_id: branch, is_branch_step: true });
  await publish(item);
  expect(wb.focusedNodeKey).toBe("m-101");
  expect(resolveMcpTarget(item)?.keys).toEqual(["m-102::what-if/other"]);
  await openMcpEdit(item, { project_id: "test", project_root: "/copied", branch_id: "main" });
  expect(wb.focusedNodeKey).toBe("m-101");
  expect(wb.autoFollowExternalAgent).toBe(true);
  expect(resolveMcpTarget({ ...item, case_id: "another" })).toBeNull();
  wb.showAllWhatIfBranches = true;
  await openMcpEdit(item);
  expect(snap.active_branch_id).toBe("main");
  expect(wb.showAllWhatIfBranches).toBe(true);
  expect(wb.focusedNodeKey).toBe("m-102::what-if/other");
  expect(wb.autoFollowExternalAgent).toBe(false);
  snap.scene.nodes = snap.scene.nodes.map(n => ({ ...n, is_branch_step: false }));
  expect(resolveMcpTarget(item)).toBeNull();
  item.canvas_target!.inherited = true;
  expect(resolveMcpTarget(item)?.keys).toEqual(["m-102"]);
  item.canvas_target!.inherited = false;
  snap.overview.what_if_details![0].generation_id = "replacement";
  snap.scene.nodes = snap.scene.nodes.map(n => ({ ...n, is_branch_step: true }));
  expect(resolveMcpTarget(item)).toBeNull();
});

test("MCP follows a principle in its own set, and a manual visit can be interrupted while paused", async () => {
  const item = mcpEdit("principle", []);
  Object.assign(item.canvas_target!, { principle_ids: ["p-1"], principles_set: "rules" });
  wb.SNAP!.scene.nodes.push({ ...wb.SNAP!.scene.nodes[0], node_id: "p-1", case_id: "rules", tier: "principle" });
  await publish(item);
  expect(wb.focusedNodeKey).toBe("p-1");
  setMcpFollowing(false);
  const action = visitAgentTarget(false, async current => {
    await Promise.resolve();
    if (current()) focus("m-102");
  }, undefined, "mcp");
  fireEvent.pointerDown(canvas());
  focus("d-401");
  expect(await action).toBe("interrupted");
  expect(wb.focusedNodeKey).toBe("d-401");
  expect(guide().following).toBe(true);
});
