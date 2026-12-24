import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { KeystavePiAgentRuntime, type KeystavePiHostAdapter } from "./piAgentRuntime.ts";
import {
  buildHostDocumentTools,
  hostInvalidate,
  hostRecall,
  hostUpsert,
  type HostToolDeps,
  type HostVaultView,
  type WhatIfBatch,
} from "./piHostTools.ts";
import { buildSourceExtractionAgentPrompt } from "./workbench/agent/agentSkills.ts";
import {
  stepSourceExtractConfirmPopoverState,
  type SourceExtractConfirmPopoverState,
} from "./workbench/editor/sourceCitations.ts";

const view = (over: Partial<HostVaultView> = {}): HostVaultView => ({
  active_branch_id: "main",
  active_file_path: "cases/w.md",
  scrubber_timestamp: null,
  nodes: [
    { node_id: "d-401", case_id: "w", kind: "decision", class: "decision", content: "终止谈判", branch_id: "main" },
    { node_id: "f-102", case_id: "w", kind: "fact", class: "evidence", content: "关键节点失约", branch_id: "main" },
  ],
  edges: [{ source_id: "f-102", target_id: "d-401" }],
  ...over,
});

function fakeHost(over: Partial<HostVaultView> = {}, results: Record<string, unknown> = {}) {
  const calls: Array<{ tool: string; args: any }> = [];
  const steps: WhatIfBatch[] = [];
  const deps: HostToolDeps = {
    callTool: async (tool, args) => {
      calls.push({ tool, args });
      return results[tool] ?? {};
    },
    upsertWhatIfNodes: async (batch) => {
      steps.push(batch);
      return {
        upserted_node_ids: batch.nodes.map((n, i) => n.id || `w-hyp-0${i + 1}`),
        file_path: `${batch.branch_id}.md`,
        mutation_id: "mut-1",
      };
    },
    getVaultContext: () => view(over),
  };
  return { calls, steps, deps };
}

const text = (r: any) => r.content[0].text as string;

test("recall asks the host for the active branch and the user's time slice", async () => {
  const { calls, deps } = fakeHost(
    { active_branch_id: "what-if/a", scrubber_timestamp: "2026-06-01" },
    { keystave_recall: { nodes: [{ id: "f-102", content: "x".repeat(20000) }], matched_principles: [{}] } },
  );
  const result = await hostRecall(deps, { seed_node_id: "#d-401" });
  assert.equal(calls[0].tool, "keystave_recall");
  assert.equal(calls[0].args.branch_id, "what-if/a");
  assert.equal(calls[0].args.as_of_time, "2026-06-01");
  assert.equal(calls[0].args.query, "终止谈判", "a seed node recalls around its text");
  assert.match(text(result), /clipped/);
  assert.equal(result.details.recalledCount, 1);
  assert.equal(result.details.principlesRecalled, 0, "the principles table has no historical projection");
});

test("historical recall does not reveal the outcome in case summaries, zero-hit hints or undated matches", async () => {
  const postmortem = { case_id: "w", title: "future outcome", status: "closed", summary: "Redis 已证伪" };
  const point = {
    case_id: "w", status: "active", content: "Redis 假设", event_time: "2026-09-08",
    invalidated_at: "2026-09-10", status_changes: [{ day: "2026-09-10", status: "falsified" }],
  };
  const raw = {
    nodes: [{ id: "h-201", ...point }],
    entity_trajectories: { Redis: [{ node_id: "h-201", ...point }] },
    related_cases: [postmortem],
    vault_hints: { cases: [postmortem], available_tags: ["future"], top_entities: [{ entity_name: "Redis" }] },
    matched_principles: [{ content: "future lesson" }],
    source_hits: [{ rel_path: "sources/future.md" }],
  };
  const { deps, calls } = fakeHost({}, { keystave_recall: raw });
  const result = await hostRecall(deps, { query: "Redis", as_of_time: "2026-09-09" });
  const historical = JSON.parse(text(result));
  assert.doesNotMatch(text(result), /future|已证伪|closed|2026-09-10|falsified/);
  assert.equal(historical.as_of_time, "2026-09-09");
  assert.ok(historical.omitted.length);
  assert.equal(historical.nodes[0].status, "active");
  assert.equal(historical.entity_trajectories.Redis[0].content, "Redis 假设");
  assert.deepEqual(historical.related_cases, [{ case_id: "w" }]);
  assert.deepEqual(historical.vault_hints.cases, [{ case_id: "w" }]);
  assert.deepEqual(historical.vault_hints.top_entities, raw.vault_hints.top_entities);
  assert.equal(calls[0].args.include_principles, false);

  const live = await hostRecall(deps, { query: "Redis" });
  assert.deepEqual(JSON.parse(text(live)), raw, "the historical view must leave live responses intact");
  assert.equal(live.details.principlesRecalled, 1);
  assert.equal(calls[1].args.include_principles, true);

  deps.callTool = async () => ({ nodes: [{ ...point, id: "h-201", status: "falsified" }] });
  const after = await hostRecall(deps, { query: "Redis", as_of_time: "2026-09-10" });
  assert.equal(JSON.parse(text(after)).nodes[0].invalidated_at, "2026-09-10");
});

test("a comparison recalls each referenced branch with its own seed and keeps same-ID results separate", async () => {
  const branches = ["what-if/a", "what-if/a-copy"];
  const { deps } = fakeHost({
    scrubber_timestamp: "2026-09-09",
    comparison_branch_ids: [...branches, branches[0]],
    nodes: ["main", ...branches, "what-if/unselected"].map((branch_id) => ({
      node_id: "w-hyp-01", case_id: "w", kind: "hypothesis", content: `premise in ${branch_id}`, branch_id,
    })),
  });
  const plugins: string[] = [];
  deps.collectRecallSeeds = async ({ branch_id, query }) => {
    plugins.push(branch_id);
    return [{ node_id: String(query), score: 1 }];
  };
  const calls: Record<string, unknown>[] = [];
  deps.callTool = async (tool, args) => {
    assert.equal(tool, "keystave_recall");
    calls.push(args);
    return {
      nodes: [{ id: "w-hyp-01", content: args.query }],
      edges: [{ source_id: "w-hyp-01", target_id: "d-401" }],
    };
  };
  const result = await hostRecall(deps, { seed_node_id: "#w-hyp-01" });
  assert.deepEqual(plugins, branches);
  assert.deepEqual(calls.map((args) => args.branch_id), branches);
  const grouped = JSON.parse(text(result)).branches;
  for (const [i, branch] of branches.entries()) {
    assert.equal(calls[i].as_of_time, "2026-09-09");
    assert.equal(calls[i].query, `premise in ${branch}`);
    assert.deepEqual(calls[i].external_seeds, [{ node_id: `premise in ${branch}`, score: 1 }]);
    assert.equal(grouped[i].branch_id, branch);
    assert.equal(grouped[i].nodes[0].content, `premise in ${branch}`);
    assert.equal(grouped[i].edges[0].source_id, "w-hyp-01");
  }
  assert.equal(result.details.recalledCount, 2);
  assert.equal(result.details.externalSeedCount, 2);
});

test("a lone comparison step never falls back to main, even with zero hits and an explicit query and date", async () => {
  const { deps, calls } = fakeHost(
    { comparison_branch_ids: ["what-if/a"], scrubber_timestamp: "2026-09-09" },
    { keystave_recall: { nodes: [], vault_hints: { cases: [] } } },
  );
  const result = await hostRecall(deps, { query: "限流", seed_node_id: "#d-401", as_of_time: "2026-09-11" });
  assert.deepEqual(calls.map(({ args }) => [args.branch_id, args.query, args.as_of_time]), [
    ["what-if/a", "限流", "2026-09-11"],
  ]);
  assert.equal(JSON.parse(text(result)).branches[0].branch_id, "what-if/a");
  assert.equal(result.details.hasVaultHints, true);
});

test("a large mainline result cannot crowd a second branch out of the comparison", async () => {
  const { deps, calls } = fakeHost(
    { comparison_branch_ids: ["main", "what-if/b"] },
    { keystave_recall: { nodes: [{ id: "d-401", content: "x".repeat(20000) }] } },
  );
  const result = await hostRecall(deps, { query: "test" });
  assert.deepEqual(calls.map(({ args }) => args.branch_id), ["main", "what-if/b"]);
  assert.ok(text(result).length <= 12000);
  const groups = JSON.parse(text(result)).branches;
  assert.deepEqual(groups.map((b: { branch_id: string }) => b.branch_id), ["main", "what-if/b"]);
  assert.ok(groups.every((b: { nodes: { id: string }[] }) => b.nodes[0].id === "d-401"));
  assert.match(text(result), /clipped/);
});

test("historical seed lookup cannot borrow future text or a same-ID step from another branch", async () => {
  const { deps, calls } = fakeHost({
    scrubber_timestamp: "2026-09-09",
    comparison_branch_ids: [],
    nodes: [
      { ...view().nodes[0], branch_id: "what-if/unselected", content: "unrelated step" },
      { ...view().nodes[0], recorded_at: "2026-09-11", event_time: "2026-09-08" },
    ],
  });
  await hostRecall(deps, { seed_node_id: "#d-401" });
  assert.equal(calls[0].args.branch_id, "main");
  assert.equal(calls[0].args.query, "#d-401");
  await hostRecall(deps, { seed_node_id: "#d-401", as_of_time: "2026-09-11" });
  assert.equal(calls[1].args.query, "终止谈判");
});

test("upsert on main writes structured nodes into the open case", async () => {
  const { calls, deps } = fakeHost({}, {
    keystave_upsert: { file_path: "cases/w.md", mutation_id: "mut-1", upserted_node_ids: ["c-105"] },
  });
  const result = await hostUpsert(deps, {
    nodes: [{ kind: "note", content: "补充复盘", supports: ["#d-401"] }],
  });
  const sent = calls[0].args;
  assert.equal(calls[0].tool, "keystave_upsert");
  assert.equal(sent.case_id, "w");
  assert.equal(sent.nodes[0].id, "");
  assert.equal(result.details.nodeId, "c-105");
  assert.match(text(result), /Wrote #c-105/);
  assert.match(result.details.diffCode, /#c-105/);
  assert.deepEqual(sent.nodes[0].supports, ["d-401"]);
  assert.equal(result.details.kind, "write_diff");
  assert.equal(result.details.mutationId, "mut-1");
});

test("main upsert distinguishes explicit rewrites from anonymous rows, including mixed-mode kinds", async () => {
  const { calls, deps } = fakeHost(
    { project_mode: "adr_architect" },
    { keystave_upsert: { upserted_node_ids: ["f-102", "c-105", "d-101", "n-102"] } },
  );
  const result = await hostUpsert(deps, {
    nodes: [
      { id: "#f-102", kind: "现象", content: "数据库连接池打满" },
      { kind: "根因", content: "重试风暴放大连接占用" },
      { kind: "决议", content: "引入指数退避与熔断" },
      { kind: "自定义词", content: "未归类自定义记录" },
    ],
  });
  const ids = calls[0].args.nodes.map((n: { id: string }) => n.id);
  assert.deepEqual(ids, ["f-102", "", "", ""]);
  assert.deepEqual(result.details.nodeIds, ["f-102", "c-105", "d-101", "n-102"]);
});

test("concurrent anonymous upserts with one stale scene use the ids returned by each write", async () => {
  const { deps } = fakeHost({ nodes: [] });
  let seq = 101;
  deps.callTool = async (_tool, args) => {
    assert.equal((args.nodes as Array<{ id: string }>)[0].id, "");
    return { upserted_node_ids: [`c-${++seq}`] };
  };
  const [a, b] = await Promise.all(["alpha", "beta"].map((content) =>
    hostUpsert(deps, { nodes: [{ kind: "claim", content }] }),
  ));
  assert.equal(a.details.nodeId, "c-102");
  assert.equal(b.details.nodeId, "c-103");
});

test("upsert fails closed on incomplete or empty node receipts", async () => {
  for (const ids of [undefined, [], ["#"], ["c-1", "c-2"]]) {
    const { deps } = fakeHost({}, { keystave_upsert: { upserted_node_ids: ids } });
    await assert.rejects(hostUpsert(deps, { nodes: [{ content: "new" }] }), /receipt/);
  }
  const { deps } = fakeHost({ active_branch_id: "what-if/a" });
  for (const ids of [[], [""], ["n-1", "n-1"]]) {
    deps.upsertWhatIfNodes = async () => ({
      upserted_node_ids: ids, file_path: "what-if/a.md", mutation_id: "mut-2",
    });
    const nodes = ids.length === 2 ? [{ content: "one" }, { content: "two" }] : [{ content: "new" }];
    await assert.rejects(hostUpsert(deps, { nodes }), /receipt/);
  }
});

test("one sandbox batch returns the host's ordered ids and mapping for future edges", async () => {
  const { deps } = fakeHost({ active_branch_id: "what-if/a" });
  const requested: string[][] = [];
  deps.upsertWhatIfNodes = async ({ nodes }) => {
    requested.push(nodes.map((node) => node.id));
    return {
      upserted_node_ids: ["w-hyp-03", "w-d-401"], remapped_node_ids: { "d-401": "w-d-401" },
      file_path: "what-if/a.md", mutation_id: "mut-2",
    };
  };
  const result = await hostUpsert(deps, { nodes: [{ content: "new" }, { id: "#d-401", content: "other" }] });
  assert.deepEqual(requested, [["", "d-401"]]);
  assert.deepEqual(result.details.nodeIds, ["w-hyp-03", "w-d-401"]);
  assert.equal(result.details.nodeId, "w-hyp-03");
  assert.equal(result.details.filePath, "what-if/a.md");
  assert.equal(result.details.mutationId, "mut-2");
  assert.deepEqual(result.details.remappedNodeIds, { "d-401": "w-d-401" });
  assert.match(text(result), /Wrote #w-hyp-03, #w-d-401/);
  assert.match(text(result), /#d-401 → #w-d-401/);
  assert.match(result.details.diffCode, /#w-d-401 other/);
  await assert.rejects(hostUpsert(deps, {
    nodes: [{ id: "n", content: "one" }, { id: "#n", content: "two" }],
  }), /Duplicate sandbox/);
  assert.equal(requested.length, 1);
});

test("on a what-if branch upsert writes multi-edge sandbox steps with entities, dates, and sources without touching mainline", async () => {
  const { calls, steps, deps } = fakeHost({ active_branch_id: "what-if/a" });
  const result = await hostUpsert(deps, {
    nodes: [
      {
        id: "w-1",
        kind: "decision",
        maturity: "settled",
        content: "接受占股",
        event_time: "2027-03-01",
        entities: ["张三"],
        sources: ["sources/notes.md#L1-L4"],
        causes: ["d-401"],
        supports: ["f-102"],
      },
    ],
  });
  assert.equal(calls.length, 0);
  assert.deepEqual(steps[0], {
    branch_id: "what-if/a",
    nodes: [{
      id: "w-1",
      kind: "decision",
      maturity: "settled",
      content: "接受占股",
      event_time: "2027-03-01",
      entities: ["张三"],
      sources: ["sources/notes.md#L1-L4"],
      causes: ["d-401"],
      supports: ["f-102"],
    }],
  });
  assert.match(text(result), /sandbox/);
  assert.doesNotMatch(text(result), /were not added/);
});

test("sandbox steps never infer a case from an external edge or forward undeclared metadata", async () => {
  const { deps, steps } = fakeHost({ active_branch_id: "what-if/a" });
  const node = { content: "A local step", causes: ["d-401"] };
  await hostUpsert(deps, { case_id: "cases/local.md", nodes: [node] });
  assert.equal(steps[0].case_id, "local");
  await hostUpsert(deps, { nodes: [node] });
  assert.ok(!("case_id" in steps[1]));
  for (const extra of [{ is_folded: true }, { recorded_at: "2000-10-01" }, { invalidated_at: "2000-10-02" }]) {
    await assert.rejects(hostUpsert(deps, { nodes: [{ ...node, ...extra }] }), /Unsupported node field/);
  }
  assert.equal(steps.length, 2);
});

test("invalidate finds the case of its target and reports the cascade", async () => {
  const { calls, deps } = fakeHost({}, { keystave_invalidate: { stale_downstream_nodes: ["d-401"], mutation_id: "mut-2" } });
  const result = await hostInvalidate(deps, { target_node_id: "#f-102", falsified_by_node_id: "#n-9" });
  assert.deepEqual(calls[0].args, {
    case_id: "w",
    target_node_id: "f-102",
    falsified_by_node_id: "n-9",
    invalidated_at: undefined,
  });
  assert.match(result.details.diffCode, /! #f-102 falsified\n~ #d-401 stale/);
  await assert.rejects(hostInvalidate(deps, { target_node_id: "x-1" }), /not in this project/);
});

test("document reads preserve the entire Markdown including a long UTF-8 tail", async () => {
  const content = "文".repeat(70_001) + "\r\n末尾𠮷\n";
  const { deps } = fakeHost({}, { keystave_read_document: { content, truncated: false } });
  const [read] = buildHostDocumentTools(deps);
  const result = await read.execute("1", { path: "sources/long.md" });
  assert.equal(text(result), `sources/long.md (${Buffer.byteLength(content)} bytes)\n\n${content}`);
});

test("large source lists and project overviews remain complete, parseable JSON", async () => {
  const sources = Array.from({ length: 250 }, (_, index) => ({
    rel_path: `sources/notes/document-${index}.md`, extracted: false, citation_count: 0,
  }));
  const inventory = { total_sources: sources.length, sources };
  const summary = { cases: [], schema_findings: [{ message: "文".repeat(12_001) }] };
  const { calls, deps } = fakeHost({}, { keystave_list_sources: inventory, keystave_overview: summary });
  const [, , overview, list] = buildHostDocumentTools(deps);
  assert.deepEqual(JSON.parse(text(await list.execute("1", { limit: 0 }))), inventory);
  assert.deepEqual(calls[0].args, { limit: 0 });
  assert.deepEqual(JSON.parse(text(await overview.execute("2", { include_findings: true }))), summary);
});

test("document tools read, edit with an undoable diff, list sources, and give an overview", async () => {
  const { calls, deps } = fakeHost({}, {
    keystave_read_document: { content: "---\ntitle: W\n---\n- [fact] #f-102 失约", bytes: 40, truncated: false },
    keystave_edit_document: { mutation_id: "mut-3", replacements: 1 },
    keystave_overview: { cases: [{}, {}] },
    keystave_list_sources: { total_sources: 3, sources: [{ rel_path: "sources/a.md", extracted: false }] },
  });
  const [read, edit, overview, listSources] = buildHostDocumentTools(deps);
  assert.match(text(await read.execute("1", { path: "cases/w.md" })), /^cases\/w\.md \(40 bytes\)\n\n---/);
  const edited = await edit.execute("2", { path: "cases/w.md", old_text: "失约", new_text: "延期" });
  assert.equal(edited.details.mutationId, "mut-3");
  assert.equal(edited.details.diffCode, "- 失约\n+ 延期");
  assert.equal(calls[1].args.old_text, "失约");
  assert.equal((await overview.execute("3", {})).details.traceResult, "2 cases");
  const listed = await listSources.execute("4", { unextracted_only: true });
  assert.equal(listed.details.traceResult, "1 / 3 files");
  assert.equal(calls[3].args.unextracted_only, true);
});

function runtimeOn(adapter: Partial<KeystavePiHostAdapter>) {
  return new KeystavePiAgentRuntime({
    getVaultContext: () => ({
      project_id: "p",
      project_name: "P",
      project_mode: "general",
      active_file_path: "cases/w.md",
      active_branch_id: "main",
      scrubber_timestamp: null,
      highlighted_entity: null,
      focused_node_id: "d-401",
      pinned_node_ids: [],
      nodes: [],
      edges: [],
    }),
    executeUpsert: async () => ({ node_id: "n", kind: "note", file_path: "cases/w.md", markdown_line: "" }),
    ...adapter,
  });
}

const tool = (runtime: KeystavePiAgentRuntime, name: string) =>
  (runtime.agent.state.tools as any[]).find((t) => t.name === name);

test("with a host the agent gets document tools, and invalidate only writes when asked", async () => {
  const calls: string[] = [];
  const runtime = runtimeOn({ callTool: async (name) => (calls.push(name), {}) });
  assert.ok(runtime.getRegisteredToolNames().includes("keystave_edit_document"));
  assert.ok(!runtimeOn({}).getRegisteredToolNames().includes("keystave_edit_document"));

  await tool(runtime, "keystave_invalidate").execute("1", { target_node_id: "d-401" });
  assert.deepEqual(calls, [], "without apply it only audits");
  await assert.rejects(
    tool(runtime, "keystave_invalidate").execute("2", { target_node_id: "d-401", apply: true }),
    /not in this project/,
  );
});

test("a branch switch during a running turn isolates the active branch while the running turn finishes in its own session", async () => {
  let switchedTo = "";
  const runtime = runtimeOn({});
  runtime.setDynamicPluginTools([
    {
      name: "switch_probe",
      description: "probe",
      execute: () => {
        switchedTo = runtime.syncSessionBranch("p", "what-if/x").sessionKey;
        return "ok";
      },
    },
  ]);
  const res = await runtime.runPrompt("run switch_probe now");
  assert.equal(switchedTo, "p::what-if/x::default", "branch switch activates the target session immediately");
  assert.equal(res.sessionBranchKey, "p::main::default", "the running turn stays isolated to its own session");
  assert.equal(runtime.getActiveSessionKey(), "p::what-if/x::default");
  assert.equal((await runtime.restoreSession("p", "what-if/x")).length, 0, "the target branch stays unpolluted");
});

test("hasLlmProvider tells a configured model from the embedded planner", () => {
  const runtime = runtimeOn({});
  assert.equal(runtime.hasLlmProvider(), false);
  runtime.setEndpointConfig({ provider: "openai", baseUrl: "https://llm.example/v1", modelId: "m" });
  assert.equal(runtime.hasLlmProvider(), true);
});

test("hasLlmProvider refuses a retained endpoint while BYOK is disabled", () => {
  const runtime = runtimeOn({});
  runtime.setEndpointConfig({
    enabled: false,
    provider: "openai",
    baseUrl: "https://llm.example/v1",
    modelId: "m",
  });
  assert.equal(runtime.hasLlmProvider(), false);

  runtime.setEndpointConfig({ enabled: true });
  assert.equal(runtime.hasLlmProvider(), true);
});

test("upsert preserves @source citations, normalizes case_id, and generates distinct ids for multiple nodes", async () => {
  const { calls, deps } = fakeHost(
    { active_file_path: "sources/2026-06-17-w-meeting.md" },
    { keystave_upsert: { file_path: "cases/w-supply.md", mutation_id: "mut-9", upserted_node_ids: ["f-103", "d-101"] } },
  );
  const result = await hostUpsert(deps, {
    case_id: "cases/w-supply.md",
    nodes: [
      {
        kind: "fact",
        content: "港口清关延误三天",
        sources: ["@source: sources/2026-06-17-w-meeting.md#L4-L6 \"会议记录\""],
      },
      {
        kind: "decision",
        content: "启用备选空运航线",
        sources: ["sources/2026-06-17-w-meeting.md#L10-L12 \"会议记录\""],
      },
    ],
  });
  const sent = calls[0].args;
  assert.equal(sent.case_id, "w-supply");
  assert.deepEqual(sent.nodes.map((n: { id: string }) => n.id), ["", ""]);
  assert.deepEqual(sent.nodes[0].sources, ['sources/2026-06-17-w-meeting.md#L4-L6 "会议记录"']);
  assert.deepEqual(result.details.nodeIds, ["f-103", "d-101"]);
  assert.match(result.details.diffCode, /\+ {3}- @source: sources\/2026-06-17-w-meeting\.md#L4-L6/);
});

test("buildSourceExtractionAgentPrompt instructs AI to route across cases or create new ones", () => {
  const fullPrompt = buildSourceExtractionAgentPrompt({
    sourcePath: "sources/2026-06-17-w-meeting.md",
    lang: "zh",
  });
  assert.ok(fullPrompt.includes("sources/2026-06-17-w-meeting.md"));
  assert.ok(fullPrompt.includes("多篇不同的 `cases/*.md`"));
  assert.ok(fullPrompt.includes("@source"));

  const excerptPrompt = buildSourceExtractionAgentPrompt({
    sourcePath: "sources/2026-06-17-w-meeting.md",
    rawExcerpt: "发现二道贩子伪造报关单",
    lineRange: "L6-L10",
    lang: "zh",
  });
  assert.ok(excerptPrompt.includes("sources/2026-06-17-w-meeting.md#L6-L10"));
  assert.ok(excerptPrompt.includes("发现二道贩子伪造报关单"));
});

test("source extraction secondary confirmation popover state machine and DOM container", () => {
  const indexHtml = fs.readFileSync(
    path.resolve(import.meta.dirname, "../index.html"),
    "utf8",
  );
  assert.equal(indexHtml.includes('id="source-extract-confirm-popover"'), false);
  const docHeaderIsland = fs.readFileSync(
    path.resolve(import.meta.dirname, "./workbench/ui/DocHeaderPropertiesIsland.tsx"),
    "utf8",
  );
  assert.equal(docHeaderIsland.includes('id="extract-source-to-case-btn"'), false);
  assert.equal(docHeaderIsland.includes('id="source-extract-confirm-popover"'), false);

  const sidebarDocsIsland = fs.readFileSync(
    path.resolve(import.meta.dirname, "./workbench/ui/SidebarDocsIsland.tsx"),
    "utf8",
  );
  assert.ok(sidebarDocsIsland.includes('id="source-extract-confirm-popover"'));
  assert.ok(sidebarDocsIsland.includes('id="sidebar-batch-extract-btn"'));
  assert.ok(sidebarDocsIsland.includes('role="dialog"'));
  assert.ok(sidebarDocsIsland.includes('aria-modal="false"'));
  assert.ok(sidebarDocsIsland.includes('data-confirm-open="true"'));

  let state: SourceExtractConfirmPopoverState = {
    isOpen: false,
    mode: "single",
    sourcePath: null,
    batchPaths: [],
    rawExcerpt: null,
    lineRange: null,
    extractionState: null,
  };

  // First click on single-file extract button opens the confirmation popover
  state = stepSourceExtractConfirmPopoverState(state, {
    type: "toggle",
    sourcePath: "sources/2026-06-17-w-meeting.md",
    rawExcerpt: "关键节点失约",
    lineRange: "L4-L6",
    extractionState: "unextracted",
  });
  assert.deepEqual(state, {
    isOpen: true,
    mode: "single",
    sourcePath: "sources/2026-06-17-w-meeting.md",
    batchPaths: [],
    rawExcerpt: "关键节点失约",
    lineRange: "L4-L6",
    extractionState: "unextracted",
  });

  // Second click on the same trigger toggles it closed
  state = stepSourceExtractConfirmPopoverState(state, {
    type: "toggle",
    sourcePath: "sources/2026-06-17-w-meeting.md",
  });
  assert.equal(state.isOpen, false);

  // Reopen for full document and confirm closes the popover while retaining captured context
  state = stepSourceExtractConfirmPopoverState(state, {
    type: "open",
    sourcePath: "sources/2026-06-17-w-meeting.md",
  });
  assert.equal(state.isOpen, true);
  assert.equal(state.mode, "single");
  assert.equal(state.rawExcerpt, null);
  assert.equal(state.lineRange, null);

  state = stepSourceExtractConfirmPopoverState(state, { type: "confirm" });
  assert.equal(state.isOpen, false);
  assert.equal(state.sourcePath, "sources/2026-06-17-w-meeting.md");

  // Batch extraction toggle opens in batch mode with deduplicated paths and toggles closed cleanly
  state = stepSourceExtractConfirmPopoverState(state, {
    type: "toggle",
    mode: "batch",
    batchPaths: ["sources/a.md", "sources/b.md", "sources/a.md"],
  });
  assert.deepEqual(state, {
    isOpen: true,
    mode: "batch",
    sourcePath: null,
    batchPaths: ["sources/a.md", "sources/b.md"],
    rawExcerpt: null,
    lineRange: null,
    extractionState: null,
  });

  state = stepSourceExtractConfirmPopoverState(state, {
    type: "toggle",
    mode: "batch",
    batchPaths: ["sources/a.md", "sources/b.md"],
  });
  assert.equal(state.isOpen, false);
});

test("hostRecall forwards queries/tags/seed_limit, merges Route-3 plugin external_seeds, and fails open on plugin errors", async () => {
  const { calls, deps } = fakeHost(
    { project_id: "proj-perf" },
    {
      keystave_recall: {
        nodes: [{ id: "f-cold" }],
        matched_principles: [],
        vault_hints: { reason: "no_matching_nodes", cases: [] },
      },
    },
  );
  const capturedCtx: any[] = [];
  deps.collectRecallSeeds = async (ctx) => {
    capturedCtx.push(ctx);
    return [
      { node_id: "f-cold", score: 0.92, provider: "ext.cloud-vector", max_hops: 1 },
      { node_id: "bad-score", score: 0, provider: "ext.cloud-vector" },
    ];
  };

  const res = await hostRecall(deps, {
    query: "startup slow",
    queries: ["cold start", "冷启动", "  "],
    tags: ["perf"],
    seed_limit: 12,
  });
  assert.equal(capturedCtx.length, 1);
  assert.equal(capturedCtx[0].project_id, "proj-perf");
  assert.deepEqual(capturedCtx[0].queries, ["cold start", "冷启动"]);
  assert.deepEqual(capturedCtx[0].tags, ["perf"]);
  assert.equal(capturedCtx[0].limit, 12);

  assert.equal(calls[0].tool, "keystave_recall");
  assert.deepEqual(calls[0].args.queries, ["cold start", "冷启动"]);
  assert.deepEqual(calls[0].args.tags, ["perf"]);
  assert.equal(calls[0].args.seed_limit, 12);
  assert.deepEqual(calls[0].args.external_seeds, [
    { node_id: "f-cold", score: 0.92, provider: "ext.cloud-vector", max_hops: 1 },
  ]);
  assert.equal(res.details.externalSeedCount, 1);
  assert.equal(res.details.hasVaultHints, true);

  // When a semantic plugin rejects, hostRecall fails open and still runs lexical recall
  deps.collectRecallSeeds = async () => {
    throw new Error("cloud vector endpoint unreachable");
  };
  const fallback = await hostRecall(deps, { query: "冷启动" });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].args.external_seeds, undefined);
  assert.equal(fallback.details.externalSeedCount, 0);

  // Invalid negative hop_depth / seed_limit values from LLMs are sanitized cleanly
  await hostRecall(deps, { query: "冷启动", hop_depth: -3, seed_limit: -10 });
  assert.equal(calls[2].args.hop_depth, 0);
  assert.equal(calls[2].args.seed_limit, undefined);
});
