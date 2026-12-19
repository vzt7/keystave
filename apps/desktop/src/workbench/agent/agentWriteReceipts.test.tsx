// Exercise the desktop adapter with the same envelopes as desktop_shell::dispatch_ipc.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { notifyToastProviderMounted, toastManager } from "../../lib/toast.ts";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import { installHeadlessSnapshot } from "../core/ipcSnapshots.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { wireToolbarControls } from "../toolbar/toolbarControls.ts";
import { piAgentRuntime } from "./agentRuntime.ts";
import { executeDistillPrincipleWrite } from "./agentSkills.ts";

const invoke = vi.fn<(name: string, args: Record<string, unknown>) => Promise<unknown>>();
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

test("a rejected capture cannot claim the last successful mutation or offer to undo it", async () => {
  invoke.mockResolvedValueOnce({ snapshot: snapshot(2), error: "invalid case path" });
  await expect(capture()).rejects.toThrow("invalid case path");
  expect(wb.SNAP?.overview.recent_mutations[0]?.mutation_id).toBe("mut-prior");
  expect(wb.lastKnownMutationId).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke.mock.calls[0]?.[1]).toMatchObject({
    command: "submit_cmd_k_dump",
    payload: { expected_project_id: "A", expected_branch_id: "main", raw_text: "note" },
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
