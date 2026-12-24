import { afterEach, beforeEach, expect, test } from "vitest";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { computeAgentContextItems } from "./agentContext.ts";
import { discussNodesWithAgent, removeAgentContextKey, toggleAgentFollowCanvas } from "./agentFeedActions.ts";
import { piAgentRuntime } from "./agentRuntime.ts";
import { renderContextChipHtml } from "./agentRender.ts";

const node = (node_id: string, content: string, branch_id = "main") => ({
  node_id, branch_id, content, kind: "fact", class: "evidence" as const, status: "active" as const,
  is_branch_step: branch_id !== "main", recorded_at: "2026-09-08", event_time: "2026-09-08",
});
function select(...keys: string[]) {
  wb.selectedNodeIds = new Set(keys);
  wb.focusedNodeKey = keys.at(-1) ?? null;
}
const keys = () => computeAgentContextItems().map(item => item.key);
const context = () => piAgentRuntime.describeEvalSurface().systemPrompt.split("<keystave_context>\n").at(-1)!;

beforeEach(() => {
  wb.SNAP = {
    active_project_id: "adr", active_branch_id: "main", active_file_path: "cases/incident.md",
    projects: [], entity_names: [], vault_files: [], overview: { what_if_details: [] },
    scene: { nodes: [node("a", "first"), node("b", "second")], edges: [] },
  } as unknown as RuntimeSnapshot;
});
afterEach(() => {
  wb.SNAP = null;
  wb.agentFollowCanvas = true;
  wb.showAllWhatIfBranches = false;
  wb.agentPinnedContext = [];
  wb.agentIntentOverride = null;
  document.body.replaceChildren();
  wb.agentLockedNodeId = null;
  wb.agentDismissedContext.clear();
  select();
});

test("the inspected tab determines focus and a removed last chip stays out of the request", () => {
  select("a", "b");
  expect(context()).toContain("Focused node: #b ");
  expect(context()).toContain("Pinned: #a ");
  wb.focusedNodeKey = "a";
  expect(context()).toContain("Focused node: #a ");
  removeAgentContextKey("node:a");
  expect(context()).not.toContain("#a ");
  removeAgentContextKey("node:b");
  expect(keys()).toEqual([]);
  expect(context()).not.toMatch(/Focused node:|Pinned:/);
});

test("following off with no lock, dismissed filters and overlapping pins cannot leak back in", () => {
  toggleAgentFollowCanvas();
  select("b");
  wb.SNAP!.highlighted_entity = "Gateway";
  wb.SNAP!.scrubber_timestamp = "2026-09-09";
  expect(context()).not.toContain("#b ");
  toggleAgentFollowCanvas();
  wb.agentPinnedContext.push({ ...computeAgentContextItems()[0], pinned: true });
  for (const key of keys()) removeAgentContextKey(key);
  expect(keys()).toEqual([]);
  expect(context()).toContain("Time slice: live");
  expect(context()).not.toMatch(/Gateway|#b |2026-09-09/);
});

test("every manual file, entity and node reference reaches the prompt, including the tenth", () => {
  for (const [kind, value] of [["entity", "A"], ["entity", "B"], ["doc", "sources/oncall.md"]] as const) {
    wb.agentPinnedContext.push({ kind, value, label: value, key: kind + ":" + value, pinned: true, removable: true });
  }
  for (let i = 0; i < 10; i++) {
    const id = "n" + i;
    wb.SNAP!.scene.nodes.push({ ...wb.SNAP!.scene.nodes[0], node_id: id });
    wb.agentPinnedContext.push({ kind: "node", value: id, label: id, key: "node:" + id, pinned: true, removable: true });
  }
  const block = context();
  expect(keys()).toHaveLength(13);
  for (const text of ["@A", "@B", "sources/oncall.md", "cases/incident.md"]) expect(block).toContain(text);
  expect(block.match(/#n\d\b/g)).toHaveLength(10);
});

test("the date filters followed and manual nodes, and status agrees in the chip, bubble and prompt", () => {
  const [a, b] = wb.SNAP!.scene.nodes;
  Object.assign(a, { status: "stale", status_changes: [{ day: "2026-09-10", status: "stale" }] });
  b.recorded_at = "2026-09-11";
  select("a", "b");
  wb.agentPinnedContext.push({ kind: "node", key: "node:b", value: "b", label: "second", pinned: true, removable: true });
  wb.SNAP!.scrubber_timestamp = "2026-09-09";
  expect(keys()).toEqual(["node:a", "slice:2026-09-09"]);
  const chip = computeAgentContextItems()[0];
  expect(renderContextChipHtml(chip)).toContain("st-active");
  expect(context()).toContain("active, @2026-09-08");
  expect(context()).not.toMatch(/second|#b /);
  wb.SNAP!.scrubber_timestamp = null;
  expect(renderContextChipHtml(chip)).toContain("st-active");
  expect(context()).toContain("stale, @2026-09-08");
  expect(context()).toContain("second");
});

test("compare keeps equal IDs independent through focus, dismissal and lock", () => {
  wb.showAllWhatIfBranches = true;
  const a = "a::what-if/left", b = "a::what-if/right";
  for (const item of [node("a", "left claim", "what-if/left"), node("a", "right claim", "what-if/right")]) {
    wb.SNAP!.scene.nodes.push({ ...wb.SNAP!.scene.nodes[0], ...item });
  }
  select(a, b);
  expect(keys()).toEqual(["node:" + a, "node:" + b]);
  const [left, right] = computeAgentContextItems();
  expect(left.label).not.toEqual(right.label);
  expect(renderContextChipHtml(right)).toContain("right claim");
  expect(context()).toMatch(/Focused node: #a .*right claim/);
  expect(context()).toMatch(/Pinned: #a .*left claim/);
  expect(context()).toContain("what-if/right");
  removeAgentContextKey(left.key);
  toggleAgentFollowCanvas();
  select("b");
  expect(keys()).toEqual(["node:" + b]);
  expect(context()).toContain("right claim");
  expect(context()).not.toContain("left claim");
});

test("discussing board twins pins the two displayed identities even with canvas following off", () => {
  toggleAgentFollowCanvas();
  wb.showAllWhatIfBranches = true;
  wb.SNAP!.scene.nodes.push({ ...wb.SNAP!.scene.nodes[0], ...node("a", "alternate", "what-if/alt") });
  discussNodesWithAgent(["a", "a::what-if/alt"]);
  expect(keys()).toEqual(["node:a", "node:a::what-if/alt"]);
  expect(context()).toMatch(/Pinned: #a .*first/);
  expect(context()).toMatch(/Pinned: #a .*branch=what-if\/alt.*alternate/);
  removeAgentContextKey("node:a");
  expect(context()).not.toContain("first");
  expect(context()).toContain("alternate");
});

test("discussing a selection preserves an existing draft, intent, cursor and unrelated pinned references", () => {
  const input = document.createElement("textarea");
  input.id = "agent-composer-input";
  document.body.appendChild(input);
  wb.agentIntentOverride = "weave";
  wb.agentPinnedContext = [{
    key: "doc:sources/intro.md", kind: "doc", label: "intro", value: "sources/intro.md",
    pinned: true, removable: true,
  }];
  wb.agentDismissedContext.add("node:a");
  const historyLength = wb.agentChatHistory.length;
  for (const draft of ["保留第一行\n第二行继续编辑", "  "]) {
    input.value = draft;
    input.setSelectionRange(0, 1, "backward");
    input.blur();
    discussNodesWithAgent(["a", "b", "b"]);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe(draft);
    expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([0, 1, "backward"]);
    expect(wb.agentIntentOverride).toBe("weave");
    expect(keys()).toEqual(["doc:sources/intro.md", "node:a", "node:b"]);
    expect(wb.agentChatHistory).toHaveLength(historyLength);
  }
  input.value = "";
  discussNodesWithAgent(["a", "b"]);
  expect(input.value).toMatch(/#a.*#b/);
  expect(wb.agentIntentOverride).toBe("ask");
  expect(wb.agentChatHistory).toHaveLength(historyLength);
});
