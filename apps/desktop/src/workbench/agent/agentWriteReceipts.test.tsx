// Exercise the desktop adapter with the same envelopes as desktop_shell::dispatch_ipc.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { notifyToastProviderMounted, toastManager } from "../../lib/toast.ts";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import { installHeadlessSnapshot } from "../core/ipcSnapshots.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { wireToolbarControls } from "../toolbar/toolbarControls.ts";
import { callWriteWithReceipt } from "../core/writeReceipts.ts";
import { triggerAgentConversationDelete } from "./agentConversations.ts";
import { pushAgentMessage, renderAgentChatFeed } from "./agentRender.ts";
import { onAgentFeedClick, onAgentFeedInput } from "./agentFeedActions.ts";
import { piAgentRuntime } from "./agentRuntime.ts";
import {
  confirmAgentQuickConfirmPopover, executeDistillPrincipleWrite, requestAgentTurnWithPopover,
} from "./agentSkills.ts";

// The runtime selects the native conversation store at module initialization.
const invoke = vi.hoisted(() => {
  const invoke = vi.fn<(name: string, args: Record<string, unknown>) => Promise<unknown>>();
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  return invoke;
});
const receipt = {
  project_id: "A", branch_id: "main", case_id: "written", file_path: "cases/written.md",
  mutation_id: "mut-here", upserted_node_ids: ["n-1", "n-2"],
};

function snapshot(revision: number, project = "A") {
  return {
    has_active_project: true,
    active_project_id: project, active_project_root: "/" + project, active_branch_id: "main",
    projects: [{ project_id: "A", name: "Alpha" }, { project_id: "B", name: "Beta" }],
    active_file_path: "sources/safe.md", active_file_content: "independent prior edit",
    revisions: { scene: revision, files: revision, mutations: revision, config: 1, tray: 1 },
    vault_files: [],
    overview: { recent_mutations: [{ mutation_id: "mut-prior", summary: "Distilled principle #old (old)" }] },
    scene: { nodes: [{ node_id: "other-" + revision, content: "unrelated", branch_id: "main" }], edges: [] },
  } as unknown as RuntimeSnapshot;
}

function capture() {
  return piAgentRuntime.invokeEvalTool("keystave_upsert", { raw_text: "note", case_id: "written" });
}

beforeEach(() => {
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  vi.spyOn(hooks, "onSnapshotApplied").mockImplementation(() => {});
  installHeadlessSnapshot(snapshot(1));
  wb.lastKnownMutationId = null;
  piAgentRuntime.syncSessionBranch("A", "main");
});

afterEach(() => {
  invoke.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  installHeadlessSnapshot(null);
  hudStore.setState({ snapshot: null });
  document.body.replaceChildren();
});

test("native transcript saves and deletes include the root and a two-click delete cannot cross roots", async () => {
  const project = { projectId: "A", projectRoot: "/A", branchId: "main" };
  const conversationId = piAgentRuntime.getActiveConversationId("A", "main");
  piAgentRuntime.resetCurrentBranchSession();
  expect(invoke).toHaveBeenCalledWith("agent_session_save", expect.objectContaining({
    ...project, conversationId, messages: [],
  }));
  triggerAgentConversationDelete("other");
  installHeadlessSnapshot({ ...snapshot(2), active_project_root: "/moved" });
  triggerAgentConversationDelete("other");
  expect(invoke).toHaveBeenCalledTimes(1);
  installHeadlessSnapshot(snapshot(3));
  await piAgentRuntime.deleteConversation("A", "main", "other");
  expect(invoke).toHaveBeenCalledWith("agent_session_delete", { ...project, conversationId: "other" });
});

test.each([
  ["case", "中文标题", "cases/new-case.md"],
  ["source", "会议记录.md", "sources/会议记录.md"],
  ["source", "docs/file.txt", "sources/docs/file.txt"],
])("document cards use the host path for %s %s and only the matching receipt", async (kind, id, file_path) => {
  const create = () => piAgentRuntime.invokeEvalTool("keystave_create_document", { kind, id, title: "Title" });
  const result = { project_id: "A", branch_id: "main", file_path, mutation_id: "mut-create" };
  invoke.mockResolvedValueOnce({ snapshot: snapshot(2), result });
  const card = await create();
  expect(card.details).toMatchObject({
    kind: "write_diff", filePath: file_path, traceDetail: file_path,
    mutationId: "mut-create", diffCode: `+ ${file_path} — Title`,
  });
  for (const invalid of [null, { ...result, project_id: "B" }, { ...result, mutation_id: "" }]) {
    invoke.mockResolvedValueOnce({ snapshot: snapshot(3), result: invalid });
    await expect(create()).rejects.toThrow(/creation receipt/);
  }
});

test("a rejected capture cannot claim the last successful mutation or offer to undo it", async () => {
  invoke.mockResolvedValueOnce({ snapshot: snapshot(2), error: "invalid case path" });
  await expect(capture()).rejects.toThrow("invalid case path");
  expect(wb.SNAP?.overview.recent_mutations[0]?.mutation_id).toBe("mut-prior");
  expect(wb.lastKnownMutationId).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke.mock.calls[0]?.[1]).toMatchObject({
    command: "submit_cmd_k_dump",
    payload: {
      expected_project_id: "A", expected_branch_id: "main", raw_text: "note",
      _origin: { project_id: "A", project_root: "/A", branch_id: "main" },
    },
  });
});

test("a tool invocation captures the project root before yielding to its permission gate", async () => {
  const pending = capture();
  installHeadlessSnapshot({ ...snapshot(2), active_project_root: "/other" });
  await expect(pending).rejects.toThrow(/project or branch changed/);
  expect(invoke).not.toHaveBeenCalled();
});

test("a deferred receipt write cannot be rebound to a moved root or switched branch", async () => {
  const origin = { project_id: "A", project_root: "/A", branch_id: "main" };
  for (const changed of [{ active_project_root: "/moved" }, { active_branch_id: "what-if/other" }]) {
    installHeadlessSnapshot({ ...snapshot(2), ...changed });
    await expect(callWriteWithReceipt("submit_cmd_k_dump", { raw_text: "old" }, origin)).rejects.toThrow();
  }
  expect(invoke).not.toHaveBeenCalled();
});

test("a mode draft validated after a project switch is never applied to the new project", async () => {
  document.body.innerHTML = `<div data-mode-draft-card="true">
    <code data-mode-yaml>id: custom</code><button data-mode-draft-action="apply-project"></button>
  </div>`;
  invoke.mockResolvedValueOnce({ snapshot: snapshot(2, "B"), result: { valid: true, id: "custom" } });
  await onAgentFeedClick({ target: document.querySelector("button") } as unknown as MouseEvent);
  expect(wb.SNAP?.active_project_id).toBe("B");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke.mock.calls[0]?.[1]).toMatchObject({ command: "validate_mode_draft" });
});

test("a pending onboarding confirmation cannot start a turn for another root, branch or conversation", () => {
  const start = vi.fn();
  const ask = () => requestAgentTurnWithPopover(document.createElement("button"), "extract", {
    kind: "confirm_agent_turn", title: "Extract", badge: "Write", targetCode: "Alpha",
    description: "Extract sources", submitLabel: "Confirm", tone: "write",
  }, start);
  for (const changed of [{ active_project_root: "/moved" }, { active_branch_id: "what-if/other" }]) {
    ask();
    installHeadlessSnapshot({ ...snapshot(2), ...changed });
    confirmAgentQuickConfirmPopover();
    installHeadlessSnapshot(snapshot(3));
  }
  ask();
  piAgentRuntime.startConversation("A", "main", "other");
  confirmAgentQuickConfirmPopover();
  expect(start).not.toHaveBeenCalled();
  ask();
  confirmAgentQuickConfirmPopover();
  expect(start).toHaveBeenCalledTimes(1);
});

test("a sandbox card uses the host's assigned ID, exact file and single batch mutation", async () => {
  const snap = snapshot(2);
  const branch = "what-if/probe";
  snap.active_branch_id = branch;
  snap.overview.what_if_details = [{
    branch_id: branch, parent_branch_id: "main", pivot_node_id: "base", case_id: "one",
    title: "Probe", hypothesis: "", node_count: 0, generation_id: "generation-A",
  }];
  installHeadlessSnapshot(snap);
  piAgentRuntime.syncSessionBranch("A", branch);
  invoke.mockImplementation(async (name) => name === "dispatch_ipc" ? {
    snapshot: snap,
    result: {
      upserted_node_ids: ["w-base"], remapped_node_ids: { base: "w-base" },
      file_path: "what-if/probe.md", mutation_id: "mut-batch",
    },
  } : []);
  const result = await piAgentRuntime.invokeEvalTool("keystave_upsert", {
    nodes: [{ id: "#base", kind: "fact", content: "Alternative" }],
  });
  expect(invoke).toHaveBeenCalledWith("dispatch_ipc", expect.objectContaining({
    command: "upsert_what_if_nodes",
    payload: expect.objectContaining({
      branch_id: branch, generation_id: "generation-A",
      _origin: { project_id: "A", project_root: "/A", branch_id: branch },
    }),
  }));
  expect(result.details).toMatchObject({
    kind: "write_diff", nodeId: "w-base", nodeIds: ["w-base"], mutationId: "mut-batch",
    filePath: "what-if/probe.md", diffCode: expect.stringContaining("#w-base Alternative"),
  });
});

test("two captures keep their own receipt when a newer snapshot is installed first", async () => {
  let resolveFirst!: (response: unknown) => void;
  invoke.mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }));
  invoke.mockResolvedValueOnce({
    snapshot: snapshot(3),
    result: { ...receipt, mutation_id: "mut-next", upserted_node_ids: ["other"] },
  });
  const first = capture();
  const second = await capture();
  resolveFirst({ snapshot: snapshot(2), result: receipt });
  expect(second.details).toMatchObject({ mutationId: "mut-next", nodeIds: ["other"] });
  expect((await first).details).toMatchObject({
    kind: "write_diff", mutationId: "mut-here", nodeIds: ["n-1", "n-2"], filePath: "cases/written.md",
  });
  expect(wb.SNAP?.revisions?.scene).toBe(3);
  expect(invoke).toHaveBeenCalledTimes(2);
});

test("missing, empty and cross-project receipts fail closed even with a usable snapshot", async () => {
  for (const result of [null, {}, { ...receipt, mutation_id: "" },
    { ...receipt, upserted_node_ids: [] }, { ...receipt, project_id: "B" }]) {
    invoke.mockResolvedValueOnce({ snapshot_omitted: true, result });
    await expect(capture()).rejects.toThrow();
  }
  invoke.mockResolvedValueOnce({ snapshot: snapshot(4, "B"), result: receipt });
  await expect(capture()).rejects.toThrow();
  expect(wb.SNAP?.active_project_id).toBe("B");
});

test("a principle draft only submits once, freezes the inputs and unlocks on failure for retry", async () => {
  document.body.innerHTML = '<div id="agent-chat-feed"></div>';
  renderAgentChatFeed(true);
  const draft = {
    title: "Rule", content: "Keep this", sources: ["one"],
    candidates: [{ id: "one", label: "One", status: "active" }],
  };
  pushAgentMessage({
    role: "agent", id: "draft", htmlBody: "",
    card: { kind: "principle_draft", title: "Draft", tone: "gold", draft },
  });
  const button = () => document.querySelector<HTMLButtonElement>('[data-card-action="write-principle"]')!;
  const staleButton = button();
  invoke.mockClear();
  const click = (target: Element) => onAgentFeedClick({ target } as unknown as MouseEvent);
  let release!: (value: unknown) => void;
  invoke.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
  const pending = click(staleButton);
  await click(staleButton);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(document.querySelectorAll("[data-msg-id=draft]:disabled")).toHaveLength(4);
  await click(document.querySelector('[data-card-action="toggle-source"]')!);
  const field = document.querySelector("textarea")!;
  field.value = "late input";
  onAgentFeedInput({ target: field } as unknown as Event);
  release({ snapshot: snapshot(2), error: "conflict" });
  await pending;
  expect(button().disabled).toBe(false);
  expect(document.querySelector("textarea")!.value).toBe("Keep this");
  expect(draft.sources).toEqual(["one"]);
  invoke.mockResolvedValueOnce({ snapshot: snapshot(3), result: {
    project_id: "A", branch_id: "main", file_path: "principles/core-principles.md",
    principle_id: "assigned", mutation_id: "mut-principle",
  } });
  await click(button());
  await click(staleButton);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(button()).toBeNull();
});

test("principle and branch errors cannot be converted into an unrelated success", async () => {
  invoke.mockResolvedValue({ snapshot: snapshot(2), error: "write failed" });
  await expect(piAgentRuntime.invokeEvalTool("keystave_distill_principle", {
    title: "new", content: "test", derived_from: [], commit_immediately: true,
  })).rejects.toThrow("write failed");
  await expect(piAgentRuntime.invokeEvalTool("keystave_branch_what_if", {
    branch_slug: "draft", title: "test", pivot_node_id: "#p", hypothesis: "test",
    decision_content: "", auto_execute: true,
  })).rejects.toThrow("write failed");
  await expect(executeDistillPrincipleWrite("new", "test", [])).rejects.toThrow("write failed");
  expect(wb.lastKnownMutationId).toBeNull();

  invoke.mockResolvedValueOnce({ snapshot: snapshot(3), result: {
    project_id: "A", branch_id: "main", file_path: "principles/core-principles.md",
    principle_id: "assigned", mutation_id: "mut-principle",
  } });
  const principle = await piAgentRuntime.invokeEvalTool("keystave_distill_principle", {
    title: "new", content: "test", derived_from: [], commit_immediately: true,
  });
  expect(principle.details).toMatchObject({
    kind: "write_diff", mutationId: "mut-principle", nodeId: "assigned",
  });
});

test("a rejected project switch restores the active selection and reports the error", async () => {
  document.body.innerHTML = '<select id="project-select"><option>A</option><option>B</option></select>';
  const select = document.querySelector("select")!;
  const release = notifyToastProviderMounted();
  const add = vi.spyOn(toastManager, "add");
  try {
    wireToolbarControls();
    select.value = "B";
    invoke.mockResolvedValueOnce({ snapshot: snapshot(1), error: "Duplicate node" });
    await select.onchange?.(new Event("change"));
    expect(select.value).toBe("A");
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0]?.[0]).toMatchObject({ type: "error", title: "Duplicate node" });
  } finally {
    release();
  }
});
