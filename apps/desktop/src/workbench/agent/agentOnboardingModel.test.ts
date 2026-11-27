import assert from "node:assert/strict";
import test from "node:test";
import {
  buildColdStartExecutePrompt,
  buildColdStartScanPlanPrompt,
  buildExternalMcpOnboardPrompt,
  buildModeDesignSkillPrompt,
  buildModeKickoffInterviewPrompt,
  pickBestLocalRuntime,
  resolveProjectOnboardingState,
  resolveProjectRuleTargetRelPath,
  stepProjectRulesConfirmPopoverState,
} from "./agentOnboardingModel.ts";

test("resolveProjectOnboardingState classifies imported sources, empty kickoff, and populated projects", () => {
  const imported = resolveProjectOnboardingState({
    active_project_id: "proj-notes",
    projects: [
      {
        project_id: "proj-notes",
        name: "Notes Vault",
        mode: "research_inquiry",
        description: "",
        case_count: 0,
        node_count: 0,
        edge_count: 0,
      },
    ],
    vault_files: [
      { rel_path: "sources/a.md", id: "a", title: "Alpha", kind: "source" },
      { rel_path: "sources/b.md", id: "b", title: "Beta", kind: "source" },
    ],
    overview: {
      total_cases: 0,
      active_nodes: 0,
      falsified_nodes: 0,
      stale_nodes: 0,
      total_edges: 0,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [],
      source_inventory: {
        total_sources: 2,
        extracted_sources: 0,
        unextracted_sources: 2,
        recent_unextracted: [
          { rel_path: "sources/a.md", title: "Alpha", size_bytes: 120, modified_at_ms: 20, extracted: false, citation_count: 0 },
          { rel_path: "sources/b.md", title: "Beta", size_bytes: 80, modified_at_ms: 10, extracted: false, citation_count: 0 },
        ],
      },
    },
    scene: { nodes: [], edges: [] },
  });
  assert.equal(imported.kind, "imported_sources");
  assert.equal(imported.totalSources, 2);
  assert.equal(imported.unextractedSources, 2);
  assert.equal(imported.candidateSources.length, 2);

  const empty = resolveProjectOnboardingState({
    active_project_id: "proj-empty",
    projects: [
      {
        project_id: "proj-empty",
        name: "Empty",
        mode: "adr_architect",
        description: "",
        case_count: 1,
        node_count: 1,
        edge_count: 0,
      },
    ],
    vault_files: [{ rel_path: "cases/01-kickoff.md", id: "01-kickoff", title: "Kickoff", kind: "case" }],
    overview: {
      total_cases: 1,
      active_nodes: 1,
      falsified_nodes: 0,
      stale_nodes: 0,
      total_edges: 0,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [],
    },
    scene: {
      nodes: [
        {
          node_id: "f-001",
          branch_id: "main",
          case_id: "01-kickoff",
          track: "",
          rank: 1,
          kind: "fact",
          class: "evidence",
          status: "active",
          mesh_shape: "sphere",
          event_time: null,
          recorded_at: "2026-11-24",
          invalidated_at: null,
          content: "Kickoff",
          line_number: 1,
          pos_2d: { x: 0, y: 0, z: 0 },
          pos_2_5d: { x: 0, y: 0, z: 0 },
          pos_3d: { x: 0, y: 0, z: 0 },
        },
      ],
      edges: [],
    },
  });
  assert.equal(empty.kind, "empty_kickoff");

  const populated = resolveProjectOnboardingState({
    ...empty,
    active_project_id: "proj-pop",
    projects: [
      {
        project_id: "proj-pop",
        name: "Populated",
        mode: "decision_os",
        description: "",
        case_count: 1,
        node_count: 2,
        edge_count: 1,
      },
    ],
    vault_files: [
      { rel_path: "cases/c1.md", id: "c1", title: "C1", kind: "case" },
      { rel_path: "sources/s1.md", id: "s1", title: "S1", kind: "source" },
    ],
    overview: {
      total_cases: 1,
      active_nodes: 2,
      falsified_nodes: 0,
      stale_nodes: 1,
      total_edges: 1,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [],
    },
    scene: {
      nodes: [
        {
          node_id: "f-1",
          branch_id: "main",
          case_id: "c1",
          track: "",
          rank: 1,
          kind: "fact",
          class: "evidence",
          status: "active",
          mesh_shape: "sphere",
          event_time: null,
          recorded_at: "2026-11-24",
          invalidated_at: null,
          content: "Fact",
          line_number: 1,
          sources: ["sources/s1.md#L1-L3"],
          pos_2d: { x: 0, y: 0, z: 0 },
          pos_2_5d: { x: 0, y: 0, z: 0 },
          pos_3d: { x: 0, y: 0, z: 0 },
        },
        {
          node_id: "d-1",
          branch_id: "main",
          case_id: "c1",
          track: "",
          rank: 4,
          kind: "decision",
          class: "decision",
          status: "stale",
          mesh_shape: "monolith",
          event_time: null,
          recorded_at: "2026-11-24",
          invalidated_at: null,
          content: "Decision",
          line_number: 2,
          pos_2d: { x: 0, y: 0, z: 0 },
          pos_2_5d: { x: 0, y: 0, z: 0 },
          pos_3d: { x: 0, y: 0, z: 0 },
        },
      ],
      edges: [],
    },
  });
  assert.equal(populated.kind, "populated");
  assert.equal(populated.extractedSources, 1);
  assert.equal(populated.unextractedSources, 0);
});

test("two-phase onboarding prompts forbid writes in Phase 1 and require confirmation before Phase 2", () => {
  const planZh = buildColdStartScanPlanPrompt({
    projectName: "架构复盘",
    totalSources: 12,
    lang: "zh",
  });
  assert.ok(planZh.includes("keystave_list_sources"));
  assert.ok(planZh.includes("不要"));
  assert.ok(planZh.includes("keystave_upsert"));

  const planSelectedEn = buildColdStartScanPlanPrompt({
    projectName: "Arch",
    totalSources: 12,
    selectedSources: ["sources/rfc-01.md"],
    lang: "en",
  });
  assert.ok(planSelectedEn.includes("sources/rfc-01.md"));
  assert.ok(planSelectedEn.includes("do NOT call"));

  const execZh = buildColdStartExecutePrompt("zh");
  assert.ok(execZh.includes("已确认"));
  assert.ok(execZh.includes("@source:"));

  const kickoff = buildModeKickoffInterviewPrompt("系统升级", "adr_architect", "zh");
  assert.ok(kickoff.includes("3 个"));
  assert.ok(kickoff.includes("确认"));

  const mcpPrompt = buildExternalMcpOnboardPrompt({
    projectId: "proj-1",
    projectName: "Demo",
    unextractedCount: 5,
    lang: "en",
  });
  assert.ok(mcpPrompt.includes('project_id: "proj-1"'));
  assert.ok(mcpPrompt.includes("keystave_list_sources"));
  assert.ok(mcpPrompt.includes("confirmation"));
});

test("pickBestLocalRuntime picks the first reachable local server with models", () => {
  assert.equal(pickBestLocalRuntime(null), null);
  const picked = pickBestLocalRuntime({
    local_runtimes: [
      { id: "ollama", label: "Ollama", base_url: "http://127.0.0.1:11434/v1", reachable: true, models: [] },
      {
        id: "lmstudio",
        label: "LM Studio",
        base_url: "http://127.0.0.1:1234/v1",
        reachable: true,
        models: ["qwen2.5-14b-instruct"],
      },
    ],
    env_keys: [],
    keystave_cli_installed: true,
    external_clients: [],
    project_rule_files: [],
  });
  assert.deepEqual(picked, {
    runtimeId: "lmstudio",
    runtimeLabel: "LM Studio",
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "qwen2.5-14b-instruct",
    models: ["qwen2.5-14b-instruct"],
  });
});

test("stepProjectRulesConfirmPopoverState gates 1-click project rules and local model activation behind explicit confirmation", () => {
  assert.deepEqual(resolveProjectRuleTargetRelPath("agents_md"), {
    target: "agents_md",
    relPath: "AGENTS.md",
  });
  assert.deepEqual(resolveProjectRuleTargetRelPath("cursor_rule"), {
    target: "cursor_rule",
    relPath: ".cursor/rules/keystave.mdc",
  });
  assert.equal(resolveProjectRuleTargetRelPath("../evil"), null);

  let state = stepProjectRulesConfirmPopoverState(
    { isOpen: false, actionKey: null, payload: null },
    {
      type: "toggle",
      actionKey: "rules:agents_md",
      payload: {
        kind: "write_project_rules",
        target: "agents_md",
        relPath: "AGENTS.md",
        exists: true,
        hasRules: false,
      },
    },
  );
  assert.equal(state.isOpen, true);
  assert.equal(state.actionKey, "rules:agents_md");
  assert.equal(state.payload?.kind, "write_project_rules");

  // Re-clicking the same trigger toggles closed; clicking a different rule switches target in place.
  const toggledClosed = stepProjectRulesConfirmPopoverState(state, {
    type: "toggle",
    actionKey: "rules:agents_md",
    payload: state.payload!,
  });
  assert.equal(toggledClosed.isOpen, false);

  state = stepProjectRulesConfirmPopoverState(state, {
    type: "toggle",
    actionKey: "rules:claude_md",
    payload: {
      kind: "write_project_rules",
      target: "claude_md",
      relPath: "CLAUDE.md",
      exists: false,
      hasRules: false,
    },
  });
  assert.equal(state.isOpen, true);
  assert.equal(state.actionKey, "rules:claude_md");

  state = stepProjectRulesConfirmPopoverState(state, { type: "confirm" });
  assert.equal(state.isOpen, false);
});

test("buildModeDesignSkillPrompt forbids built-in IDs and shows concrete kinds YAML object example", () => {
  for (const lang of ["zh", "en"] as const) {
    const p = buildModeDesignSkillPrompt({
      projectName: "Clinical Trial",
      activeModeId: "research_inquiry",
      lang,
    });
    assert.ok(p.includes("```keystave-mode"), lang);
    assert.ok(p.includes("universal_core"), lang);
    assert.ok(p.includes("adr_architect"), lang);
    assert.ok(p.includes("kinds:"), lang);
    assert.ok(p.includes("{ class: evidence"), lang);
    assert.ok(p.includes("{ class: decision"), lang);
  }
});
