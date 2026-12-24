import assert from "node:assert/strict";
import test from "node:test";
import {
  buildColdStartExecutePrompt,
  buildColdStartScanPlanPrompt,
  buildExternalMcpOnboardPrompt,
  buildModeDesignSkillPrompt,
  buildModeKickoffInterviewPrompt,
  buildQuickSkillPrompt,
  buildSuggestPrefillDraft,
  pickBestLocalRuntime,
  resolveProjectOnboardingState,
  stepAgentQuickConfirmPopoverState,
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
  assert.ok(planSelectedEn.includes("keystave_overview"));
  assert.ok(planSelectedEn.includes("keystave_read_document"));
  assert.ok(planSelectedEn.includes("do NOT call"));

  const batchPaths = Array.from({ length: 17 }, (_, i) => `sources/note-${String(i + 1).padStart(2, "0")}.md`);
  const planBatchZh = buildColdStartScanPlanPrompt({
    projectName: "架构复盘",
    totalSources: 20,
    selectedSources: batchPaths,
    scopeKind: "pending_batch",
    lang: "zh",
  });
  assert.ok(planBatchZh.includes("17 篇待提炼或已更新文档"));
  assert.equal(planBatchZh.includes("已勾选"), false, "pending_batch prompt must not claim user manually selected notes");
  assert.ok(planBatchZh.includes("`sources/note-01.md`"));
  assert.ok(planBatchZh.includes("`sources/note-17.md`"));
  assert.ok(planBatchZh.includes("keystave_overview"));
  assert.ok(planBatchZh.includes("已有 `cases/*.md`"));
  assert.ok(planBatchZh.includes("不要调用 `keystave_upsert`"));

  const largeBatchEn = Array.from({ length: 30 }, (_, i) => `sources/doc-${i + 1}.md`);
  const planBatchEn = buildColdStartScanPlanPrompt({
    projectName: "Arch",
    totalSources: 30,
    selectedSources: largeBatchEn,
    scopeKind: "pending_batch",
    lang: "en",
  });
  assert.ok(planBatchEn.includes("30 pending or updated source document(s)"));
  assert.equal(planBatchEn.includes("selected source document"), false);
  assert.ok(planBatchEn.includes("`sources/doc-30.md`"));
  assert.ok(!planBatchEn.includes("keystave_list_sources"));
  assert.ok(planBatchEn.includes("existing `cases/*.md`"));

  const execZh = buildColdStartExecutePrompt("zh");
  assert.ok(execZh.includes("已确认"));
  assert.ok(execZh.includes("只读取已确认计划中的原始文档"));
  assert.ok(buildColdStartExecutePrompt("en").includes("Read only the source notes in the confirmed plan"));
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

  const mcpBatchZh = buildExternalMcpOnboardPrompt({
    projectId: "proj-1",
    projectName: "Demo",
    unextractedCount: 3,
    selectedSources: ["sources/a.md", "sources/b.md"],
    scopeKind: "pending_batch",
    lang: "zh",
  });
  assert.ok(mcpBatchZh.includes("2 篇待提炼或已更新文档"));
  assert.ok(mcpBatchZh.includes("已有 cases/*.md"));
});

test("built-in and MCP scan prompts preserve exactly the checked paths even beyond 24 notes", () => {
  const paths = Array.from({ length: 32 }, (_, i) => `sources/笔记/doc-${i + 1}.md`);
  const selectedSources = paths.filter((_, i) => i !== 0 && i !== 24);
  for (const lang of ["zh", "en"] as const) {
    for (const scopeKind of ["selected", "pending_batch"] as const) {
      const input = { lang, scopeKind, projectName: "Arch", selectedSources };
      // A caller can know the full inventory or just the number of checked rows.
      for (const count of [paths.length, selectedSources.length]) {
        for (const prompt of [
          buildColdStartScanPlanPrompt({ ...input, totalSources: count }),
          buildExternalMcpOnboardPrompt({ ...input, projectId: "arch", unextractedCount: count }),
        ]) {
          assert.deepEqual(prompt.match(/sources\/笔记\/doc-\d+\.md/g), selectedSources);
          assert.doesNotMatch(prompt, /keystave_list_sources/);
          assert.match(prompt, lang === "zh" ? /只读取/ : /read only/i);
        }
      }
    }
  }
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
  });
  assert.deepEqual(picked, {
    runtimeId: "lmstudio",
    runtimeLabel: "LM Studio",
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "qwen2.5-14b-instruct",
    models: ["qwen2.5-14b-instruct"],
  });
});

test("stepAgentQuickConfirmPopoverState gates 1-click local model activation behind explicit confirmation", () => {
  let state = stepAgentQuickConfirmPopoverState(
    { isOpen: false, actionKey: null, payload: null },
    {
      type: "toggle",
      actionKey: "local:http://127.0.0.1:11434/v1::qwen2.5:14b",
      payload: {
        kind: "enable_local_model",
        runtimeLabel: "Ollama",
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "qwen2.5:14b",
      },
    },
  );
  assert.equal(state.isOpen, true);
  assert.equal(state.actionKey, "local:http://127.0.0.1:11434/v1::qwen2.5:14b");
  assert.equal(state.payload?.kind, "enable_local_model");

  // Re-clicking the same trigger toggles closed; clicking a different runtime switches target in place.
  const toggledClosed = stepAgentQuickConfirmPopoverState(state, {
    type: "toggle",
    actionKey: "local:http://127.0.0.1:11434/v1::qwen2.5:14b",
    payload: state.payload!,
  });
  assert.equal(toggledClosed.isOpen, false);

  state = stepAgentQuickConfirmPopoverState(state, {
    type: "toggle",
    actionKey: "local:http://127.0.0.1:1234/v1::qwen2.5-14b-instruct",
    payload: {
      kind: "enable_local_model",
      runtimeLabel: "LM Studio",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "qwen2.5-14b-instruct",
    },
  });
  assert.equal(state.isOpen, true);
  assert.equal(state.actionKey, "local:http://127.0.0.1:1234/v1::qwen2.5-14b-instruct");

  state = stepAgentQuickConfirmPopoverState(state, { type: "confirm" });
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

test("buildQuickSkillPrompt builds structured grounded prompts with optional arguments", () => {
  for (const lang of ["zh", "en"] as const) {
    const whatIfArg = buildQuickSkillPrompt("propose_what_if", lang, "改为分期托管");
    assert.ok(whatIfArg.includes("keystave_branch_what_if") && whatIfArg.includes("改为分期托管"), lang);
    const whatIfBlank = buildQuickSkillPrompt("propose_what_if", lang);
    assert.ok(whatIfBlank.includes("keystave_recall") && whatIfBlank.includes("keystave_branch_what_if"), lang);

    const distillArg = buildQuickSkillPrompt("distill_principle", lang, "资金共管");
    assert.ok(distillArg.includes("keystave_distill_principle") && distillArg.includes("资金共管"), lang);
    const distillBlank = buildQuickSkillPrompt("distill_principle", lang);
    assert.ok(distillBlank.includes("keystave_distill_principle"), lang);

    const audit = buildQuickSkillPrompt("audit_project", lang);
    assert.ok(audit.includes("keystave_overview") && audit.includes("keystave_recall"), lang);

    const stale = buildQuickSkillPrompt("inspect_stale", lang);
    assert.ok(stale.includes("keystave_invalidate"), lang);

    const entity = buildQuickSkillPrompt("trace_entities", lang, "@Alice");
    assert.ok(entity.includes("@Alice") && !entity.includes("@@Alice"), lang);
  }
});

test("buildSuggestPrefillDraft prefills all 7 empty-state skills without triggering turns", () => {
  assert.equal(buildSuggestPrefillDraft("mode_design", "zh"), "/mode ");
  assert.equal(buildSuggestPrefillDraft("onboard_project", "en"), "/onboard ");
  assert.equal(buildSuggestPrefillDraft("propose_what_if", "zh", { arg: "#d-1" }), "/whatif #d-1 ");
  assert.equal(buildSuggestPrefillDraft("propose_what_if", "en"), "/whatif ");
  assert.equal(buildSuggestPrefillDraft("distill_principle", "zh"), "/distill ");
  assert.ok(buildSuggestPrefillDraft("inspect_stale", "zh").includes("stale"));
  assert.ok(buildSuggestPrefillDraft("inspect_stale", "en").includes("Diagnose stale"));
  assert.ok(buildSuggestPrefillDraft("audit_project", "zh").includes("核心决策脉络"));
  assert.ok(buildSuggestPrefillDraft("audit_project", "en").includes("core decision storyline"));
  assert.ok(buildSuggestPrefillDraft("trace_entities", "zh", { arg: "@Alice" }).includes("@Alice"));
  assert.ok(!buildSuggestPrefillDraft("trace_entities", "zh", { arg: "@Alice" }).includes("@@Alice"));
  assert.ok(buildSuggestPrefillDraft("trace_entities", "en").includes("@entities"));
  assert.equal(buildSuggestPrefillDraft("unknown_skill", "zh", { label: "Fallback" }), "Fallback");
});

test("stepAgentQuickConfirmPopoverState handles confirm_agent_turn payloads", () => {
  const opened = stepAgentQuickConfirmPopoverState(
    { isOpen: false, actionKey: null, payload: null },
    {
      type: "toggle",
      actionKey: "onboard:scan_plan",
      payload: {
        kind: "confirm_agent_turn",
        title: "确认生成只读梳理计划？",
        badge: "只读对话",
        targetCode: "全部待梳理文档（3 篇）",
        description: "desc",
        submitLabel: "确认发送",
        tone: "default",
      },
    },
  );
  assert.equal(opened.isOpen, true);
  assert.equal(opened.payload?.kind, "confirm_agent_turn");
  const closed = stepAgentQuickConfirmPopoverState(opened, { type: "cancel" });
  assert.equal(closed.isOpen, false);
});
