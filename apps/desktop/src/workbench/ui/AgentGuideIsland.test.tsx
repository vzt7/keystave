import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { buildUserActionTools, type NavigateAction } from "../../piUserActions.ts";
import { navigateForAgent, onAgentFeedClick, toggleAgentFollowCanvas } from "../agent/agentFeedActions.ts";
import { returnFromAgentGuide, visitAgentTarget } from "../agent/agentGuide.ts";
import { agentGuideStore, beginAgentGuideTurn, resetAgentGuide, setAgentFollowing } from "../agent/agentGuideStore.ts";
import { linkifyAgentRefs, pushAgentMessage, resetAgentSessionFeedsForTest, syncAgentProjectScope } from "../agent/agentRender.ts";
import { setSingleCanvasNodeSelection, syncCanvasSelectionState } from "../canvas/selection.ts";
import { hudStore } from "../core/hudStore.ts";
import { installHeadlessSnapshot } from "../core/ipcSnapshots.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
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
    <div id="agent-guide-controls"></div>
    <div id="ks-graph-pane"><canvas></canvas><div id="canvas-help-popover"></div></div>
    <div id="agent-chat-feed"></div>
    <textarea id="agent-composer-input">Keep my draft</textarea>`;
  agentGuideStore.setState(agentGuideStore.getInitialState(), true);
  wb.activeStageMode = "canvas";
  wb.canvasScope = "project";
  wb.activeViewMode = "2d";
  wb.activeViewPreset = "2d_workflow";
  wb.agentFollowCanvas = true;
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

test("the top bar can pause before a turn independently of composer selection and resume without replay", async () => {
  render(<AgentGuideIsland />);
  const toggle = btn("toggle");
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  toggleAgentFollowCanvas();
  expect(wb.agentFollowCanvas).toBe(false);
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(toggle);
  expect(toggle.textContent).toContain("仅给引用");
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
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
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
