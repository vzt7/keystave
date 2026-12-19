// T1: Deterministic Full-Stack Agentic E2E (`KeystavePiAgentRuntime` <-> `agent_ipc_stdio` <-> `Vault`).
//
// Always runs locally and in CI (`pnpm test:agentic`) with zero external network calls or external
// credentials. Exercises real Rust IPC, Markdown AST weaving, SQLite FTS5/graph sync, permission
// gates, bi-temporal slicing, what-if sandbox isolation, session persistence, and byte-exact
// `keystave_undo` against local mock OpenAI & Anthropic SSE servers.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";

import {
  KeystavePiAgentRuntime,
  type PiToolConfirmation,
} from "../../apps/desktop/src/piAgentRuntime.ts";
import { projectScope } from "../../apps/desktop/src/workbench/core/projectScope.ts";
import {
  buildColdStartExecutePrompt,
  buildColdStartScanPlanPrompt,
} from "../../apps/desktop/src/workbench/agent/agentOnboardingModel.ts";
import {
  anthropicSseChunks,
  createSeededTempVault,
  DATASETS_DIR,
  HeadlessWorkbenchHost,
  openAiSseChunks,
  resolvePhysicalVaultPath,
  startMockSseServer,
} from "./harness.ts";

async function openFixture(t: TestContext, datasetId: string) {
  const { tempRoot, vaultDir, mode, cleanup } = createSeededTempVault({ datasetId });
  // Closing the bridge also matters when an assertion or a mock server fails during setup.
  let host: HeadlessWorkbenchHost | undefined;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      cleanup();
    }
  });
  host = await HeadlessWorkbenchHost.start(vaultDir, tempRoot);
  return { host, vaultDir, mode };
}

test("T1.1: OpenAI SSE multi-step source extraction, causal invalidation & confirmed byte-exact undo", async (t) => {
  const { vaultDir, host } = await openFixture(t, "ds-adr-incident");
  const caseRelPath = "cases/adr-201-wal-checkpoint-storm.md";
  const caseAbsPath = resolvePhysicalVaultPath(vaultDir, caseRelPath);
  const originalBytes = fs.readFileSync(caseAbsPath);

  await host.ipc("open_markdown_file", { rel_path: caseRelPath });
  host.focusedNodeId = "h-202";

  let turnPhase: "extract_and_falsify" | "undo_mutations" = "extract_and_falsify";
  let undoMutationIds: string[] = [];

  const mockSse = await startMockSseServer((req, idx) => {
    assert.equal(req.headers.authorization, "Bearer sk-e2e-host-secret");
    if (turnPhase === "extract_and_falsify") {
      if (idx === 0) {
        const sysPrompt = String(req.body.messages?.[0]?.content ?? "");
        assert.match(sysPrompt, /<keystave_context>/);
        assert.match(sysPrompt, /ds-adr-incident, mode adr_architect/);
        assert.match(sysPrompt, /adr-201-wal-checkpoint-storm\.md/);
        assert.match(sysPrompt, /#h-202/);
        const declaredTools = (req.body.tools ?? []).map((t: any) => t.function.name);
        for (const expected of [
          "keystave_recall",
          "keystave_read_document",
          "keystave_edit_document",
          "keystave_upsert",
          "keystave_invalidate",
          "keystave_undo",
        ]) {
          assert.ok(declaredTools.includes(expected), `missing tool ${expected}`);
        }
        return openAiSseChunks({
          reasoning: "First read the unextracted oncall transcript and recall existing ADR nodes.",
          toolCalls: [
            {
              id: "call_read_1",
              name: "keystave_read_document",
              args: { path: "sources/2026-09-11-oncall-transcript.md" },
            },
            {
              id: "call_recall_1",
              name: "keystave_recall",
              args: { case_ids: ["adr-201-wal-checkpoint-storm"] },
            },
          ],
        });
      }
      if (idx === 1) {
        // Verify `reasoning_content` is replayed for thinking-model compatibility!
        const prevAssistant = req.body.messages.find((m: any) => m.role === "assistant" && m.tool_calls);
        assert.equal(
          prevAssistant?.reasoning_content,
          "First read the unextracted oncall transcript and recall existing ADR nodes.",
        );
        const toolOutputs = req.body.messages
          .filter((m: any) => m.role === "tool")
          .map((m: any) => String(m.content))
          .join("\n");
        assert.match(toolOutputs, /sqlite3_reset/);

        return openAiSseChunks({
          reasoning:
            "Weave #f-108 citing the transcript, then falsify #h-202 so #d-403 turns stale while revalidated #d-401 stays active.",
          toolCalls: [
            {
              id: "call_upsert_1",
              name: "keystave_upsert",
              args: {
                case_id: "adr-201-wal-checkpoint-storm",
                nodes: [
                  {
                    id: "f-108",
                    kind: "fact",
                    content:
                      "Idle pooled connections leaked unfinalized prepared statements (missing sqlite3_reset), pinning WAL snapshots",
                    event_time: "2026-09-11",
                    entities: ["周工", "SqliteStore"],
                    sources: [
                      'sources/2026-09-11-oncall-transcript.md#L4-L6 "Oncall Transcript"',
                    ],
                    supports: ["#d-401"],
                  },
                ],
              },
            },
            {
              id: "call_inv_1",
              name: "keystave_invalidate",
              args: {
                case_id: "adr-201-wal-checkpoint-storm",
                target_node_id: "#h-202",
                falsified_by_node_id: "#f-108",
                invalidated_at: "2026-09-11",
                apply: true,
              },
            },
          ],
        });
      }
      return openAiSseChunks({
        text: "Extracted `#f-108` from `sources/2026-09-11-oncall-transcript.md` and marked `#h-202` falsified `@2026-09-11` (cascading `#d-403` to stale).",
      });
    }

    // Phase 2: Undo both mutations in reverse chronological order
    if (idx === 3) {
      return openAiSseChunks({
        toolCalls: undoMutationIds.map((mutId, i) => ({
          id: `call_undo_${i}`,
          name: "keystave_undo",
          args: { mutation_id: mutId },
        })),
      });
    }
    return openAiSseChunks({
      text: "Reverted both mutations; `cases/adr-201-wal-checkpoint-storm.md` is back to its original state.",
    });
  });

  try {
    host.setRelayCredentials(mockSse.baseUrl, "sk-e2e-host-secret");
    const runtime = new KeystavePiAgentRuntime(host.createAdapter());
    runtime.setRetryDelays([]);
    runtime.setPermissionLevel("confirm_risky");
    runtime.setEndpointConfig({
      enabled: true,
      provider: "openai-compatible",
      baseUrl: mockSse.baseUrl,
      modelId: "mock-reasoner-v1",
      apiKeySet: true,
    });

    const streamedDeltas: string[] = [];
    const turn1 = await runtime.runPrompt(
      "Read sources/2026-09-11-oncall-transcript.md, add #f-108, and falsify #h-202.",
      {
        lang: "en",
        onStreamingDelta: (md) => {
          if (md) streamedDeltas.push(md);
        },
        confirmToolCall: async () => true,
      },
    );

    assert.equal(turn1.errorMessage, undefined);
    assert.match(turn1.assistantMarkdown, /#f-108/);
    assert.ok(turn1.thinkingText?.includes("Weave #f-108"));
    assert.ok(streamedDeltas.length > 0, "expected incremental SSE text deltas");
    assert.deepEqual(
      turn1.traces.map((t) => t.tool),
      [
        "keystave_read_document",
        "keystave_recall",
        "keystave_upsert",
        "keystave_invalidate",
      ],
    );

    const modifiedMarkdown = fs.readFileSync(caseAbsPath, "utf8");
    assert.match(modifiedMarkdown, /#f-108/);
    assert.match(
      modifiedMarkdown,
      /@source:\s*sources\/2026-09-11-oncall-transcript\.md#L4-L6 "Oncall Transcript"/,
    );
    assert.match(modifiedMarkdown, /#h-202[^\n]*\(falsified @2026-09-11\)/);
    assert.match(modifiedMarkdown, /#d-403[^\n]*\(stale\)/);
    // Mid-chain revalidated `#d-401` and its child `#d-402` remain active!
    const sceneById = new Map(
      (host.snap.scene.nodes as any[]).map((n) => [String(n.node_id).replace(/^#/, ""), n.status]),
    );
    assert.equal(sceneById.get("d-401"), "active");
    assert.equal(sceneById.get("d-402"), "active");
    assert.equal(sceneById.get("d-403"), "stale");

    // Turn 2: Undo the 2 mutations (`invalidate` then `upsert`) gated by `confirm_risky` (`danger`)
    const recentMutations = host.snap.overview.recent_mutations as Array<{
      mutation_id: string;
      undone: boolean;
    }>;
    undoMutationIds = recentMutations
      .filter((m) => !m.undone)
      .slice(0, 2)
      .map((m) => m.mutation_id);
    assert.equal(undoMutationIds.length, 2);

    turnPhase = "undo_mutations";
    const confirmPrompts: PiToolConfirmation[] = [];
    const turn2 = await runtime.runPrompt("Undo the two changes we just made.", {
      lang: "en",
      confirmToolCall: async (req) => {
        confirmPrompts.push(req);
        return true;
      },
    });

    assert.equal(turn2.errorMessage, undefined);
    assert.equal(confirmPrompts.length, 2, "keystave_undo must ask for confirmation under confirm_risky");
    assert.ok(confirmPrompts.every((c) => c.tool === "keystave_undo" && c.risk === "danger"));
    assert.deepEqual(
      fs.readFileSync(caseAbsPath),
      originalBytes,
      "2x keystave_undo must restore cases/adr-201-wal-checkpoint-storm.md byte-for-byte",
    );
  } finally {
    await mockSse.close();
  }
});

test("T1.2: Permission gate refuses declined writes under confirm_writes and blocks writes under read_only", async (t) => {
  const { vaultDir, host } = await openFixture(t, "ds-adr-incident");
  const sourceRelPath = "sources/2026-09-11-oncall-transcript.md";
  const sourceAbsPath = resolvePhysicalVaultPath(vaultDir, sourceRelPath);
  const originalSourceBytes = fs.readFileSync(sourceAbsPath);
  const caseAbsPath = resolvePhysicalVaultPath(vaultDir, "cases/adr-201-wal-checkpoint-storm.md");
  const originalBytes = fs.readFileSync(caseAbsPath);

  let mode: "decline_write" | "read_only_block" = "decline_write";
  const mockSse = await startMockSseServer((req, idx) => {
    if (mode === "decline_write") {
      if (idx === 0) {
        return openAiSseChunks({
          toolCalls: [
            {
              id: "call_edit_declined",
              name: "keystave_edit_document",
              args: {
                path: sourceRelPath,
                old_text: "9月11日晚间压测复核记录",
                new_text: "9月11日晚间压测复核记录（已审校）",
              },
            },
          ],
        });
      }
      const toolMsg = req.body.messages.find((m: any) => m.role === "tool");
      assert.match(String(toolMsg?.content ?? ""), /declined this operation/i);
      return openAiSseChunks({
        text: "Understood — I kept `sources/2026-09-11-oncall-transcript.md` unchanged. How would you like to proceed?",
      });
    }

    if (idx === 2) {
      return openAiSseChunks({
        toolCalls: [
          {
            id: "call_upsert_blocked",
            name: "keystave_upsert",
            args: {
              case_id: "adr-201-wal-checkpoint-storm",
              nodes: [{ id: "f-999", kind: "fact", content: "Blocked fact" }],
            },
          },
        ],
      });
    }
    const lastToolMsg = [...req.body.messages].reverse().find((m: any) => m.role === "tool");
    assert.match(String(lastToolMsg?.content ?? ""), /permission level is read_only/i);
    return openAiSseChunks({
      text: "Write operations are disabled in `read_only` mode.",
    });
  });

  try {
    host.setRelayCredentials(mockSse.baseUrl, "sk-test");
    const runtime = new KeystavePiAgentRuntime(host.createAdapter());
    runtime.setRetryDelays([]);
    runtime.setEndpointConfig({
      enabled: true,
      provider: "openai-compatible",
      baseUrl: mockSse.baseUrl,
      modelId: "mock-gate-v1",
      apiKeySet: true,
    });

    // 1. `confirm_writes` + user declines
    runtime.setPermissionLevel("confirm_writes");
    let askedCount = 0;
    const turnDeclined = await runtime.runPrompt("Rename the ADR title.", {
      confirmToolCall: async (req) => {
        askedCount += 1;
        assert.equal(req.tool, "keystave_edit_document");
        assert.equal(req.risk, "write");
        return false;
      },
    });
    assert.equal(askedCount, 1);
    assert.match(turnDeclined.assistantMarkdown, /unchanged/);
    assert.deepEqual(fs.readFileSync(sourceAbsPath), originalSourceBytes);
    assert.deepEqual(fs.readFileSync(caseAbsPath), originalBytes);

    // 2. `read_only` blocks immediately without prompting `confirmToolCall`
    mode = "read_only_block";
    runtime.setPermissionLevel("read_only");
    let readOnlyAsked = 0;
    const turnBlocked = await runtime.runPrompt("Add #f-999.", {
      confirmToolCall: async () => {
        readOnlyAsked += 1;
        return true;
      },
    });
    assert.equal(readOnlyAsked, 0, "read_only must block without asking confirmToolCall");
    assert.match(turnBlocked.assistantMarkdown, /read_only/);
    assert.deepEqual(fs.readFileSync(caseAbsPath), originalBytes);
  } finally {
    await mockSse.close();
  }
});

test("T1.3: Anthropic SSE + bi-temporal slice + what-if SQLite sandbox isolation + session persistence", async (t) => {
  const { vaultDir, host } = await openFixture(t, "ds-venture-bitemporal");
  const caseRelPath = "cases/2026-cobalt-supplier-hedge.md";
  const caseAbsPath = resolvePhysicalVaultPath(vaultDir, caseRelPath);
  const mainlineBefore = fs.readFileSync(caseAbsPath);

  await host.ipc("open_markdown_file", { rel_path: caseRelPath });

  const mockAnthropic = await startMockSseServer((req, idx) => {
    assert.equal(req.url, "/v1/messages");
    assert.equal(req.headers["x-api-key"], "sk-ant-e2e-secret");
    assert.equal(req.headers["anthropic-version"], "2023-06-01");

    if (idx === 0) {
      assert.match(JSON.stringify(req.body.system), /ds-venture-bitemporal, mode venture_decision/);
      return anthropicSseChunks({
        thinking:
          "Check March 2026 bi-temporal visibility first, then fork a what-if branch from #v-401.",
        toolCalls: [
          {
            id: "toolu_recall_march",
            name: "keystave_recall",
            args: {
              case_ids: ["2026-cobalt-supplier-hedge"],
              as_of_time: "2026-03-15",
            },
          },
        ],
      });
    }
    if (idx === 1) {
      const userWithResult = [...req.body.messages].reverse().find((m: any) => m.role === "user");
      const toolResultText = JSON.stringify(userWithResult?.content ?? []);
      assert.match(toolResultText, /v-101/);
      assert.doesNotMatch(
        toolResultText,
        /"v-102"/,
        "backfilled node recorded @2026-05-20 must not appear at as_of_time=2026-03-15",
      );
      return anthropicSseChunks({
        toolCalls: [
          {
            id: "toolu_branch_1",
            name: "keystave_branch_what_if",
            args: {
              branch_slug: "escrow-tranche",
              pivot_node_id: "#v-401",
              title: "Escrow Tranche Counterfactual",
              hypothesis: "Release 20% upfront only after assay certificate audit",
              decision_content: "Hold 80% prepayment in milestone-gated bank escrow",
              auto_execute: true,
            },
          },
        ],
      });
    }
    if (idx === 2) {
      return anthropicSseChunks({
        text: "Created counterfactual sandbox `what-if/escrow-tranche` anchored on `#v-401`.",
      });
    }
    // Turn 2 (now active on `what-if/escrow-tranche`):
    // Attempt `keystave_edit_document` (must fail because mainline `.md` is read-only on what-if),
    // then add a batch with a forward edge to a step whose requested ID is occupied on main.
    if (idx === 3) {
      return anthropicSseChunks({
        toolCalls: [
          {
            id: "toolu_edit_on_whatif",
            name: "keystave_edit_document",
            args: {
              path: caseRelPath,
              old_text: "Cobalt",
              new_text: "Mutated Cobalt",
            },
          },
        ],
      });
    }
    if (idx === 4) {
      const lastUser = [...req.body.messages].reverse().find((m: any) => m.role === "user");
      const errPayload = JSON.stringify(lastUser?.content ?? []);
      assert.match(errPayload, /read-only/i);
      return anthropicSseChunks({
        toolCalls: [
          {
            id: "toolu_upsert_sandbox",
            name: "keystave_upsert",
            args: {
              case_id: "2026-cobalt-supplier-hedge",
              nodes: [
                {
                  id: "wi-step-202",
                  kind: "decision",
                  content: "Add automatic LME spot fallback clause if assay slips >14d",
                  supports: ["#v-401"],
                },
                {
                  id: "v-401",
                  kind: "claim",
                  content: "A remapped sandbox alternative to the original hedge",
                  links: ["#v-401"],
                },
              ],
            },
          },
        ],
      });
    }
    return anthropicSseChunks({
      text: "Added counterfactual step `#wi-step-202` inside `what-if/escrow-tranche` without touching mainline `.md`.",
    });
  });

  try {
    host.setRelayCredentials(mockAnthropic.baseUrl, "sk-ant-e2e-secret");
    const adapter = host.createAdapter();
    const mainOrigin = projectScope(host.snap);
    const runtime = new KeystavePiAgentRuntime(adapter);
    runtime.setRetryDelays([]);
    runtime.setPermissionLevel("autonomous");
    runtime.setEndpointConfig({
      enabled: true,
      provider: "anthropic",
      baseUrl: mockAnthropic.baseUrl,
      modelId: "claude-mock-4-5",
      apiKeySet: true,
    });

    // Verify secret never leaks into runtime endpointConfig (`AGENTS.md` Invariant 8).
    assert.equal(
      "apiKey" in (runtime.getEndpointConfig() as unknown as Record<string, unknown>),
      false,
    );

    const turn1 = await runtime.runPrompt(
      "Audit the hedge as of 2026-03-15 and open what-if/escrow-tranche from #v-401.",
      { lang: "en" },
    );
    assert.equal(turn1.errorMessage, undefined);
    assert.equal(host.snap.active_branch_id, "what-if/escrow-tranche");
    assert.deepEqual(fs.readFileSync(caseAbsPath), mainlineBefore);

    // Deliver an old mainline action after branch creation. The adapter must forward
    // its original branch even though the current snapshot and action target agree.
    await assert.rejects(
      adapter.runCommand!("discard_what_if_branch", { branch_id: "what-if/escrow-tranche" }, mainOrigin),
      /project or branch changed/i,
    );
    assert.equal((await host.ipc("snapshot_state")).active_branch_id, "what-if/escrow-tranche");

    // Sync session to `what-if/escrow-tranche` and verify conversation forked from `main`
    const syncInfo = runtime.syncSessionBranch(
      host.snap.active_project_id,
      "what-if/escrow-tranche",
    );
    assert.equal(syncInfo.forkedFromMain, true);

    const turn2 = await runtime.runPrompt(
      "Add counterfactual fallback #wi-step-202 to this what-if branch.",
      { lang: "en" },
    );
    assert.equal(turn2.errorMessage, undefined);
    assert.match(turn2.assistantMarkdown, /#wi-step-202/);

    // Mainline `.md` file MUST remain untouched (`AGENTS.md` Invariant 15)
    assert.deepEqual(
      fs.readFileSync(caseAbsPath),
      mainlineBefore,
      "what-if branch operations must never modify mainline .md files",
    );
    // Meanwhile SQLite scene on `what-if/escrow-tranche` holds `#wi-step-202`
    const wiNodeIds = (host.snap.scene.nodes as any[]).map((n) =>
      String(n.node_id).replace(/^#/, ""),
    );
    assert.ok(
      wiNodeIds.includes("wi-step-202"),
      `expected wi-step-202 in scene: ${wiNodeIds.join(",")}`,
    );

    const receipt = turn2.toolDetails.find((entry) => entry.details?.kind === "write_diff")?.details;
    assert.deepEqual(receipt?.nodeIds, ["wi-step-202", "w-v-401"]);
    assert.deepEqual(receipt?.remappedNodeIds, { "v-401": "w-v-401" });
    assert.equal(receipt?.filePath, "what-if/escrow-tranche.md");
    assert.equal(receipt?.mutationId, host.snap.overview.recent_mutations[0].mutation_id);
    assert.ok(host.snap.scene.edges.some((edge: any) =>
      edge.branch_id === "what-if/escrow-tranche" && edge.relation === "SUPPORTS" &&
      edge.source_id === "w-v-401" && edge.target_id === "wi-step-202"
    ));

    // Verify `PiSessionStore` persisted transcripts for both `main` and `what-if/escrow-tranche`
    const projId = String(host.snap.active_project_id);
    const savedMain = await host.sessionStore.load(projId, "main", "default");
    const savedWhatIf = await host.sessionStore.load(projId, "what-if/escrow-tranche", "default");
    assert.ok(savedMain.length >= 2, "expected persisted main branch session transcript");
    assert.ok(
      savedWhatIf.length > savedMain.length,
      "expected forked what-if session transcript to include counterfactual turn",
    );
  } finally {
    await mockAnthropic.close();
  }
});

test("T1.4: an import scan cannot mutate Markdown or history before confirmed extraction", async (t) => {
  const { vaultDir, host } = await openFixture(t, "ds-adr-incident");
  const source = "sources/2026-09-11-oncall-transcript.md";
  const note = resolvePhysicalVaultPath(vaultDir, source);
  const caseId = "adr-201-wal-checkpoint-storm";
  const target = resolvePhysicalVaultPath(vaultDir, `cases/${caseId}.md`);
  const noteBefore = fs.readFileSync(note);
  const targetBefore = fs.readFileSync(target);
  const historyBefore = host.snap.overview.recent_mutations;
  const upsert = {
    name: "keystave_upsert",
    args: { case_id: caseId, nodes: [{ id: "f-999", kind: "fact", content: "Imported after confirmation" }] },
  };
  const server = await startMockSseServer((req, index) => {
    if (index === 0) {
      return openAiSseChunks({ toolCalls: [
        { id: "edit", name: "keystave_edit_document",
          args: { path: source, old_text: "9月11日晚间压测复核记录", new_text: "changed" } },
        { id: "early", ...upsert },
      ] });
    }
    if (index === 1) {
      const refused = req.body.messages.filter((m: any) => m.role === "tool" && /read_only/.test(m.content));
      assert.equal(refused.length, 2);
      return openAiSseChunks({ text: "Ready to extract" });
    }
    if (index === 2) return openAiSseChunks({ toolCalls: [{ id: "confirmed", ...upsert }] });
    return openAiSseChunks({ text: "Extracted" });
  });
  try {
    host.setRelayCredentials(server.baseUrl, "sk-test");
    const runtime = new KeystavePiAgentRuntime(host.createAdapter());
    runtime.setEndpointConfig({ provider: "openai-compatible", baseUrl: server.baseUrl, modelId: "mock" });
    runtime.setRetryDelays([]);
    const approvals: string[] = [];
    const confirmToolCall = async (request: PiToolConfirmation) => {
      approvals.push(request.tool);
      return true;
    };
    const prompt = buildColdStartScanPlanPrompt({
      projectName: "Incident", totalSources: 1, selectedSources: [source], lang: "zh",
    });
    const plan = await runtime.runPrompt(prompt, { intentOverride: "ask", readOnly: true, confirmToolCall });
    assert.equal(plan.assistantMarkdown, "Ready to extract");
    assert.deepEqual(approvals, []);
    assert.deepEqual(fs.readFileSync(note), noteBefore);
    assert.deepEqual(fs.readFileSync(target), targetBefore);
    assert.deepEqual((await host.ipc("snapshot_state")).overview.recent_mutations, historyBefore);

    runtime.setPermissionLevel("confirm_writes");
    await runtime.runPrompt(buildColdStartExecutePrompt("zh"), { intentOverride: "weave", confirmToolCall });
    assert.deepEqual(approvals, ["keystave_upsert"]);
    assert.match(fs.readFileSync(target, "utf8"), /#f-999/);
    assert.deepEqual(fs.readFileSync(note), noteBefore);
  } finally {
    await server.close();
  }
});

test("T1.5: the first host snapshot uses the fixture identity and bundled mode without mode changes", async (t) => {
  const datasetId = "ds-mode-compat-edges";
  const { vaultDir, mode, host } = await openFixture(t, datasetId);
  assert.equal(mode, "clinical_trial");
  // A malformed browser request should reject just that call, leaving the bridge usable.
  await assert.rejects(host.dispatch("snapshot_state", {}, "bad"), /invalid knownRevisions/);
  assert.equal((await host.dispatch("snapshot_state", {})).active_project_id, datasetId);
  const fixture = path.join(DATASETS_DIR, datasetId);
  for (const file of ["project.json", "modes/clinical_trial.yml"]) {
    assert.deepEqual(
      fs.readFileSync(path.join(vaultDir, ".keystave", file)),
      fs.readFileSync(path.join(fixture, file)),
    );
  }
  const project = JSON.parse(fs.readFileSync(path.join(fixture, "project.json"), "utf8"));
  const context = host.createAdapter().getVaultContext();
  assert.equal(context.project_id, datasetId);
  assert.equal(context.project_name, project.name);
  assert.equal(context.project_mode, mode);
  assert.equal(host.snap.projects[0].description, project.description);
  assert.equal(host.snap.active_mode_schema.id, mode);
  assert.equal(context.nodes.find((node) => node.node_id === "ct-401")?.class, "decision");
  assert.deepEqual(host.snap.overview.recent_mutations, []);
});
