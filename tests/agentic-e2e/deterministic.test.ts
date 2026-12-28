// T1: Deterministic Full-Stack Agentic E2E (`KeystavePiAgentRuntime` <-> `agent_ipc_stdio` <-> `Vault`).
//
// Always runs locally and in CI (`pnpm test:agentic`) with zero external network calls or external
// credentials. Exercises real Rust IPC, Markdown AST weaving, SQLite FTS5/graph sync, permission
// gates, bi-temporal slicing, what-if sandbox isolation, session persistence, and byte-exact
// `keystave_undo` against a local mock OpenAI-compatible SSE server.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";

import {
  KeystavePiAgentRuntime,
  type PiToolConfirmation,
} from "../../apps/desktop/src/piAgentRuntime.ts";
import { projectScope } from "../../apps/desktop/src/workbench/core/projectScope.ts";
import { ORGANIZE, organizerDecoder, organizerRequest, type OrganizerJob } from "../../apps/desktop/src/workbench/agent/organizerPrompt.ts";
import {
  buildColdStartExecutePrompt,
  buildColdStartScanPlanPrompt,
} from "../../apps/desktop/src/workbench/agent/agentOnboardingModel.ts";
import {
  createHostRelay,
  createSeededTempVault,
  DATASETS_DIR,
  HeadlessWorkbenchHost,
  openAiSseChunks,
  resolvePhysicalVaultPath,
  startMockSseServer,
} from "./harness.ts";
import { modelDirectory, modelFiles, modelId, modelPackage, packageName, seedOrganizerModel, startModelMirror } from "./organizerModel.ts";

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

test("T1.3: reject unsolicited chat capture, then save one verbatim note despite rewrite and duplicate attempts", async (t) => {
  const { vaultDir, host } = await openFixture(t, "ds-adr-incident");
  const inbox = resolvePhysicalVaultPath(vaultDir, "sources/Inbox");
  const question = "周五想办一场读书会，你觉得先讨论什么？";
  const original = "  周五读书会改到河畔书店。  \n\n- @小林 带两本书\n- 19:30 开始";
  const capture = (id: string, raw_text: string) => openAiSseChunks({
    toolCalls: [{ id, name: "keystave_capture_note", args: { raw_text } }],
  });
  const server = await startMockSseServer((_req, i) => {
    if (i === 0) return capture("unsolicited", question);
    if (i === 1) return openAiSseChunks({ text: "可以先讨论场地和时间。" });
    if (i === 2) return capture("rewrite", original.replace("19:30", "20:00"));
    if (i === 3) return capture("verbatim", original);
    if (i === 4) return capture("duplicate", original);
    return openAiSseChunks({ text: "已保存一条记录。" });
  });
  try {
    host.setRelayCredentials(server.baseUrl, "sk-test");
    const runtime = new KeystavePiAgentRuntime(host.createAdapter());
    runtime.setEndpointConfig({ provider: "openai-compatible", baseUrl: server.baseUrl, modelId: "mock" });
    runtime.setRetryDelays([]);
    runtime.setPermissionLevel("confirm_risky");

    const chat = await runtime.runPrompt(question);
    assert.equal(chat.errorMessage, undefined);
    const refusal = server.requests[1].body.messages.at(-1);
    assert.equal(refusal.tool_call_id, "unsolicited");
    assert.match(refusal.content, /confirmation/i);
    assert.deepEqual((await host.ipc("snapshot_state")).overview.recent_mutations, []);
    assert.equal(fs.existsSync(inbox), false);

    const turn = await runtime.runPrompt(`帮我记一下：\n${original}`);
    assert.equal(turn.errorMessage, undefined);
    assert.deepEqual(turn.traces.map(call => call.toolCallId), ["rewrite", "verbatim", "duplicate"]);
    const [rewrite, saved, duplicate] = turn.traces;
    assert.match(rewrite.result, /one exact passage/);
    assert.equal(saved.result, "saved");
    assert.match(duplicate.result, /one exact passage/);
    assert.match(saved.detail, /^sources\/Inbox\/[^/]+\.md$/);
    assert.deepEqual(fs.readdirSync(inbox), [path.basename(saved.detail)]);
    assert.deepEqual(fs.readFileSync(resolvePhysicalVaultPath(vaultDir, saved.detail)), Buffer.from(original));
    assert.equal((await host.ipc("snapshot_state")).overview.recent_mutations.length, 1);
  } finally {
    await server.close();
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

test("T1.6: optional semantic candidates supplement the organizer and never gate a normal save", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "ks-optional-")));
  const home = path.join(root, "ks-home");
  const project = path.join(root, "project");
  const ks = path.join(project, ".keystave");
  fs.mkdirSync(home);
  fs.mkdirSync(project);
  const calls: string[] = [];
  let offline = false;
  const server = createServer(async (req, res) => {
    let body = "";
    req.setEncoding("utf8");
    for await (const data of req) body += data;
    const { input } = JSON.parse(body);
    calls.push(...input);
    // Fixed vectors test host plumbing here, independent of a particular model.
    if (offline) return res.writeHead(503).end("unavailable");
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ embeddings: input.map((s: string) => s.includes("园艺") ? [0, 1] : [1, 0]) }));
  });
  let host: HeadlessWorkbenchHost | undefined;
  t.after(async () => {
    await host?.close();
    server.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const id = "ext.semantic-recall";
  const app = host = await HeadlessWorkbenchHost.start(null, root);
  await app.ipc("open_or_init_project_directory", { path: project });
  // Consent is keyed by the host's canonical root, including the Windows path prefix.
  const consentRoot = app.snap.active_project_root;
  assert.ok(consentRoot);
  const settings = (enabled: boolean, consent: boolean) => {
    fs.writeFileSync(path.join(home, "plugins.json"), JSON.stringify({
      version: 1, enabled_map: { [id]: enabled },
      settings: { [id]: {
        provider: "ollama", baseUrl: `http://127.0.0.1:${addr.port}`, model: "test-vector",
        autoIndex: false, indexSourcesConsent: { [consentRoot]: consent },
      } },
    }));
  };
  settings(false, true);
  const model = { provider: "ollama", base_url: "http://127.0.0.1:11434/v1", model: "test-chat" };
  await app.ipc("configure_byok_provider", model);
  fs.writeFileSync(path.join(ks, "plugin-state.json"), JSON.stringify({ settings: { [id]: { indexSources: true } } }));
  const manual = path.join(ks, "cases", "archive.md");
  const original = "---\ncase_id: archive\ntitle: 备忘\n---\n- [fact] #prior 支付接口按流水号保证幂等\n- [fact] #other 园艺课周日开班\n";
  fs.writeFileSync(manual, original);
  const org = async (action: string, data = {}) => (await app.ipc("organizer", { action, ...model, ...data })).result;
  await org("configure", { enabled: true, folder: "Inbox", retrieval: "plugin" });
  const capture = async (content: string, target: string | null) => {
    const { file_path } = (await app.ipc("capture_note", { raw_text: content })).result;
    await org("poll", { scan: true });
    await delay(1100);
    const { job } = await org("poll", { scan: true });
    assert.equal(job.content, content);
    assert.equal(job.context.some((node: any) => node.id === "prior"), !!target);
    assert.ok(!job.context.some((node: any) => node.id === "other"));
    const save = (id: string | null) => org("apply", {
      token: job.token, proposal: { nodes: [{
        key: "n1", kind: "fact", content, line_start: 1, line_end: 1,
        edges: id ? [{ relation: "links", target: id }] : [],
      }], review: "" },
    });
    if (target) await assert.rejects(save("other"));
    const result = await save(target);
    assert.equal(result.last.edges, 0, "semantic nominations never create cross-note edges during extraction");
    if (target) {
      const { job: review } = await org("poll");
      assert.equal(review.phase, "link");
      const decisions = review.pairs.map(([from, to]: string[]) =>
        ({ from, target: to, relation: to === target ? "links" : "none" }));
      assert.ok(decisions.some((d: { relation: string }) => d.relation === "links"));
      await org("apply", { token: review.token, proposal: { decisions } });
    }
    assert.equal(fs.readFileSync(resolvePhysicalVaultPath(project, file_path), "utf8"), content);
    assert.equal(fs.readFileSync(manual, "utf8"), original);
  };

  await capture("新桌子到了", null);
  settings(true, false);
  await capture("窗帘量好了", null);
  assert.deepEqual(calls, []);
  settings(true, true);
  // Manual index mode. An optional query may read this index but must not update it.
  await app.ipc("semantic_recall_sync", { wait: true });
  calls.length = 0;
  offline = true;
  await capture("小区换了门锁", null);
  offline = false;
  await capture("我连点两回付款按钮，账单只出现一条消费记录", "prior");
  assert.deepEqual(calls, ["小区换了门锁", "我连点两回付款按钮，账单只出现一条消费记录"]);
  assert.match(fs.readFileSync(path.join(ks, "cases", "organized-notes.md"), "utf8"), /-> links: #prior/);
});

test("T1.7: cold import links distant paraphrases offline and remembers declined pairs after restart", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "ks-pairs-")));
  const project = path.join(root, "project");
  const archive = path.join(project, "archive");
  fs.mkdirSync(archive, { recursive: true });
  const pay = "支付接口按流水号保证幂等。";
  const bill = "连按了两回结账按钮，银行只划走一份钱。";
  const texts = [pay, "每周抽签选值日生。", ...Array.from({ length: 17 }, (_, i) => `小区图书馆新书上架 ${i} 本。`),
    "今天的幸运号码由观众抽取。", bill];
  const names = texts.map((_, i) => path.join(archive, String(i).padStart(2, "0") + ".md"));
  texts.forEach((s, i) => fs.writeFileSync(names[i], s));
  const model = { provider: "ollama", base_url: "http://127.0.0.1:11434/v1", model: "test-chat" };
  const start = async () => {
    const app = await HeadlessWorkbenchHost.start(null, root);
    await app.ipc("open_or_init_project_directory", { path: project });
    await app.ipc("configure_byok_provider", model);
    return app;
  };
  let app = await start();
  t.after(async () => {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const org = async (action: string, data = {}) => (await app.ipc("organizer", { action, ...model, ...data })).result;
  const poll = () => org("poll", { scan: true });
  await org("configure", { enabled: true, folder: "archive", retrieval: "off" });
  assert.equal((await poll()).progress.total, texts.length);
  await delay(1100);
  for (const content of texts) {
    const { job } = await org("poll");
    assert.equal(job.phase, "extract");
    assert.equal(job.content, content);
    const concepts = content === pay || content === bill ? ["重复扣款"] : content.includes("抽") ? ["抽签活动"] : [];
    const topic = content === pay ? "支付接口" : content === bill ? "账单" : "社区活动";
    const { last } = await org("apply", { token: job.token, proposal: {
      nodes: [{ key: "n", kind: "fact", content, topic, line_start: 1, line_end: 1, edges: [], concepts }], review: "",
    } });
    assert.deepEqual(last.topics, [topic]);
  }
  const { job, progress } = await poll();
  assert.equal(progress.nodes, texts.length);
  assert.equal(progress.extracted, texts.length);
  assert.equal(progress.phase, "link");
  assert.equal(progress.vectors, undefined);
  assert.equal(job.content, "");
  assert.equal(job.pairs.length, 2);
  const decide = (from: string, target: string) => ({
    from, target, relation: job.context.some((n: any) => n.content === pay && [from, target].includes(n.id)) ? "links" : "none",
  });
  const decisions = job.pairs.map(([a, b]: string[]) => decide(a, b));
  const submit = (ds: unknown[]) => org("apply", { token: job.token, proposal: { decisions: ds } });
  await assert.rejects(submit([]));
  await assert.rejects(submit([decisions[0], decisions[0]]));
  await assert.rejects(submit([{ ...decisions[0], target: decisions[1].target }, decisions[1]]));
  assert.equal((await poll()).job, undefined, "one active link lease");
  const { progress: after } = await submit(decisions);
  assert.equal(after.links, 1);
  assert.equal(after.checked, 2);
  await assert.rejects(submit(decisions));
  const cases = path.join(project, ".keystave", "cases");
  const files = fs.readdirSync(cases).filter(f => f.endsWith(".md")).sort();
  assert.equal(files.length, 3);
  assert.ok(!files.includes("organized-notes.md"));
  const readCases = () => files.map(file => fs.readFileSync(path.join(cases, file), "utf8")).join("\n");
  const saved = readCases();
  assert.equal(saved.match(/-> links:/g)?.length, 1);
  assert.ok(!saved.includes("抽签活动"), "retrieval hints are not claims");
  assert.ok(!fs.existsSync(path.join(project, ".keystave", "vectors.sqlite")));
  await app.close();
  app = await start();
  await org("retry");
  assert.equal((await poll()).pending, 0);
  assert.equal((await poll()).job, undefined);
  assert.equal(readCases(), saved);
  assert.deepEqual(names.map(f => fs.readFileSync(f, "utf8")), texts);

  // An external editor atomically replaces one previously unrelated endpoint.
  // The previous negative decision must expire for this pair alone.
  const edited = names.at(-2)!;
  const replacement = "本周抽到小林，他负责把教室打扫干净。";
  fs.writeFileSync(edited + ".tmp", replacement);
  fs.renameSync(edited + ".tmp", edited);
  assert.equal((await poll()).pending, 1);
  await delay(1100);
  const revision = (await poll()).job;
  assert.equal(revision.content, replacement);
  const old = revision.context.find((n: any) => n.owned);
  await org("apply", { token: revision.token, proposal: { review: "", nodes: [{
    key: old.id, kind: "fact", topic: "社区活动", content: replacement, line_start: 1, line_end: 1,
    edges: [], concepts: ["抽签活动"],
  }] } });
  const next = (await poll()).job;
  assert.equal(next.phase, "link");
  assert.equal(next.pairs.length, 1);
  assert.deepEqual(next.context.map((n: any) => n.content).sort(), [texts[1], replacement].sort());
  const [[from, target]] = next.pairs;
  const accept = { token: next.token, proposal: { decisions: [{ from, target, relation: "links" }] } };
  // Another edit during a review must invalidate the lease before any write.
  fs.writeFileSync(edited, replacement + "\n");
  await assert.rejects(org("apply", accept));
  fs.writeFileSync(edited, replacement);
  const result = await org("apply", accept);
  assert.equal(result.progress.links, 2);
  assert.equal(result.progress.checked, 2);
  assert.equal((await poll()).job, undefined);
  assert.equal(readCases().match(/-> links:/g)?.length, 2);

  // Even a pair that no longer matches retrieval must receive a fresh
  // judgment. The extractor cannot withdraw, confirm or replace it alone.
  const unrelated = "预算已经全部用于修理窗户。";
  fs.writeFileSync(edited, unrelated);
  await poll();
  await delay(1100);
  const correction = (await poll()).job;
  assert.equal(correction.content, unrelated);
  await org("apply", { token: correction.token, proposal: { review: "", nodes: [{
    key: old.id, kind: "fact", topic: "社区活动", content: unrelated, line_start: 1, line_end: 1,
    edges: [], concepts: [],
  }] } });
  assert.equal(readCases().match(/-> links:/g)?.length, 2);
  const check = (await poll()).job;
  assert.equal(check.phase, "link");
  assert.deepEqual(check.pairs, [[from, target]]);
  const withdraw = { token: check.token, proposal: { decisions: [{ from, target, relation: "none" }] } };
  const changed = await org("apply", withdraw);
  assert.equal(changed.progress.links, 1);
  assert.equal(readCases().match(/-> links:/g)?.length, 1);
  assert.equal(fs.readFileSync(edited, "utf8"), unrelated);
  assert.equal((await poll()).job, undefined);
});

test("T1.8: a late vector index adds a new pair without replaying extraction or declined pairs", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "ks-lag-")));
  const home = path.join(root, "ks-home"), project = path.join(root, "project");
  fs.mkdirSync(home);
  fs.mkdirSync(project);
  const tail = "宝宝能否听见周围的声音要尽早确认";
  const list = ["新生儿须接受听力筛查", "母婴用品展会即将开幕", "甲".repeat(2200) + tail];
  list.forEach((s, i) => fs.writeFileSync(path.join(project, i + ".md"), s));
  let release!: () => void;
  const latch = new Promise<void>(resolve => { release = resolve; });
  let count = 0;
  const server = createServer(async (req, res) => {
    let body = "";
    req.setEncoding("utf8");
    for await (const data of req) body += data;
    count++;
    await latch;
    const embeddings = JSON.parse(body).input.map((text: string) =>
      text.includes("展会") ? [0, 1, 0] : text.includes("甲") && !text.includes(tail) ? [0, 0, 1] : [1, 0, 0]);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ embeddings }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const app = await HeadlessWorkbenchHost.start(null, root);
  t.after(async () => {
    release();
    await app.close();
    server.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const model = { provider: "ollama", base_url: "http://127.0.0.1:11434/v1", model: "test-chat" };
  await app.ipc("open_or_init_project_directory", { path: project });
  await app.ipc("configure_byok_provider", model);
  const org = async (action: string, data = {}) => (await app.ipc("organizer", { action, ...model, ...data })).result;
  const poll = () => org("poll", { scan: true });
  await org("configure", { enabled: true, folder: "", retrieval: "plugin" });
  await poll();
  await delay(1100);
  for (const content of list) {
    const { job } = await poll();
    assert.equal(job.content, content);
    await org("apply", { token: job.token, proposal: { review: "", nodes: [{
      key: "n", kind: "fact", content, line_start: 1, line_end: 1, edges: [],
      concepts: content === list[2] ? [] : ["母婴健康"],
    }] } });
  }
  const plugin = "ext.semantic-recall";
  fs.writeFileSync(path.join(home, "plugins.json"), JSON.stringify({
    version: 1, enabled_map: { [plugin]: true }, settings: { [plugin]: {
      provider: "ollama", baseUrl: `http://127.0.0.1:${address.port}`, model: "mock",
      autoIndex: true, indexSourcesConsent: { [app.snap.active_project_root]: true },
    } },
  }));
  fs.writeFileSync(path.join(project, ".keystave/plugin-state.json"), JSON.stringify({ settings: { [plugin]: { indexSources: true } } }));
  await app.ipc("semantic_recall_sync", { wait: false });
  for (let i = 0; i < 100 && !count; i++) await delay(20);
  assert.equal(count, 1);
  const check = async (indices: number[], relation: string) => {
    const { job } = await poll();
    assert.equal(job.phase, "link");
    const request = organizerRequest(job, model.model, "zh");
    const { points } = JSON.parse(request.messages[1].content);
    assert.deepEqual(points.map((n: any) => n.sources[0]).sort(), indices.map(i => `sources/${i}.md#L1`));
    for (const point of points) {
      assert.ok([...point.content].length <= 800);
      if (point.sources[0] === "sources/2.md#L1") assert.ok(point.content.endsWith(tail));
      else assert.ok(list.includes(point.content));
    }
    const [[from, target]] = job.pairs;
    return org("apply", { token: job.token, proposal: { decisions: [{ from, target, relation }] } });
  };
  const first = await check([0, 1], "none");
  assert.equal(first.progress.vectors.indexed, 0);
  assert.equal((await poll()).job, undefined);
  release();
  for (let i = 0; i < 200; i++) {
    const status = (await app.ipc("semantic_recall_status")).result;
    if (!status.indexing_in_progress && status.indexed_nodes === 3) break;
    await delay(25);
  }
  const second = await check([0, 2], "links");
  assert.equal(second.progress.links, 1);
  assert.equal(second.progress.vectors.indexed, 3);
  assert.equal((await poll()).job, undefined);
  await app.ipc("semantic_recall_sync", { wait: true, force_rebuild: true });
  const rebuilt = await poll();
  assert.equal(rebuilt.job, undefined);
  assert.equal(rebuilt.progress.checked, 2);
  assert.equal(rebuilt.progress.links, 1);
});

test("T1.9: default offline embeddings discover a cross-language pair, fail open and never replay decisions", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "ks-local-vectors-")));
  seedOrganizerModel(root);
  const project = path.join(root, "notes"), cache = path.join(project, ".keystave", "organizer-vectors.sqlite");
  fs.mkdirSync(project);
  const model = { provider: "ollama", base_url: "http://127.0.0.1:11434/v1", model: "test-chat" };
  const start = async () => {
    const app = await HeadlessWorkbenchHost.start(null, root);
    await app.ipc("open_or_init_project_directory", { path: project });
    await app.ipc("configure_byok_provider", model);
    return app;
  };
  let app = await start();
  t.after(async () => {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const org = async (action: string, data = {}) => (await app.ipc("organizer", { action, ...model, ...data })).result;
  const configure = (retrieval?: string) => org("configure", { enabled: true, entire: true, retrieval });
  const poll = () => org("poll", { scan: true });
  async function settled() {
    for (let i = 0; i < 400; i++) {
      const state = await poll();
      if (state.progress.phase !== "scan") return state;
      await delay(25);
    }
    assert.fail("Local indexing never settled");
  }
  async function extract(prefix: string, texts: string[]) {
    texts.forEach((text, i) => fs.writeFileSync(path.join(project, prefix + i + ".md"), text));
    await poll();
    await delay(1100);
    for (const content of texts) {
      const { job } = await poll();
      assert.equal(job.content, content);
      await org("apply", { token: job.token, proposal: { review: "", nodes: [{
        key: "n", kind: "fact", content, line_start: 1, line_end: 1, edges: [], concepts: [],
      }] } });
    }
  }
  const decide = (job: any) => {
    assert.equal(job.phase, "link");
    assert.equal(job.pairs.length, 1);
    const [[from, target]] = job.pairs;
    return org("apply", { token: job.token, proposal: { decisions: [{ from, target, relation: "links" }] } });
  };

  // No shared terms, hints, extraction nominations or plugin setup.
  assert.equal((await configure()).retrieval, "local");
  const rail = "轻轨每晚十一点后停止运行。";
  const long = "次日补货 stock level low. ".repeat(120) + rail.repeat(42);
  await extract("rail", [long, "Light rail service ends at eleven every night."]);
  const waiting = await poll();
  assert.equal(waiting.job, undefined);
  assert.equal(waiting.progress.phase, "scan");
  assert.deepEqual(waiting.progress.vectors, { indexed: 0, total: 2 });
  const ready = await settled();
  assert.deepEqual(ready.progress.vectors, { indexed: 2, total: 2 });
  const request = organizerRequest(ready.job, model.model, "zh");
  const { points } = JSON.parse(request.messages[1].content);
  const point = points.find((n: any) => n.sources[0] === "sources/rail0.md#L1");
  assert.ok(point.content.includes(rail), "winning tail window must reach link review");
  assert.ok([...point.content].length <= 800);
  assert.ok(!request.messages[1].content.includes(long));
  await org("fail", { token: ready.job.token, reason: "invalid" });
  await app.close();
  app = await start();
  await org("retry");
  const retry = await settled();
  assert.deepEqual(organizerRequest(retry.job, model.model, "zh"), request);
  assert.equal((await decide(retry.job)).progress.links, 1);
  assert.equal((await settled()).job, undefined);
  assert.ok(fs.statSync(cache).isFile());
  assert.ok(!fs.existsSync(path.join(project, ".keystave", "vectors.sqlite")));
  assert.equal((await configure("off")).retrieval, "off");
  const off = await poll();
  assert.equal(off.job, undefined);
  assert.equal(off.progress.vectors, undefined);

  // Keep keyword discovery working when SQLite cannot open the local cache.
  fs.renameSync(cache, cache + ".backup");
  fs.mkdirSync(cache);
  await configure("local");
  await extract("gate", ["Playground access requires a badge.", "Playground gates close before dusk."]);
  const lexical = await settled();
  assert.ok(lexical.job.context.every((n: any) => n.content.startsWith("Playground")));
  await decide(lexical.job);
  const idle = await settled();
  assert.equal(idle.progress.phase, "idle");
  assert.equal(idle.progress.links, 2);
  assert.equal(idle.progress.checked, 2);
  assert.equal(idle.job, undefined);
});

async function organizerWithMirror(t: TestContext, baseUrl = "http://127.0.0.1:11434/v1") {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "ks-model-")));
  const mirror = await startModelMirror("hold");
  const start = (archive?: string) =>
    HeadlessWorkbenchHost.start(null, root, { modelOrigin: mirror.origin, modelPackage: archive });
  let app: HeadlessWorkbenchHost;
  t.after(async () => {
    await mirror.close();
    await app?.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  app = await start();
  const model = { provider: "ollama", base_url: baseUrl, model: "test-chat" };
  const org = async (action: string, data = {}) => (await app.ipc("organizer", { action, ...model, ...data })).result;
  const poll = () => org("poll", { scan: true });
  async function open(name: string) {
    const project = path.join(root, name);
    fs.mkdirSync(project);
    await app.ipc("open_or_init_project_directory", { path: project });
    await app.ipc("configure_byok_provider", model);
    return project;
  }
  async function restart(archive?: string) {
    await app.close();
    app = await start(archive);
  }
  async function extract(project: string, texts: string[], hints: string[][] = []) {
    texts.forEach((s, i) => fs.writeFileSync(path.join(project, i + ".md"), s));
    assert.equal((await poll()).job, undefined);
    await delay(1100);
    for (const [i, content] of texts.entries()) {
      const { job } = await poll();
      assert.equal(job.phase, "extract");
      assert.equal(job.content, content);
      await org("apply", { token: job.token, proposal: { review: "", nodes: [{
        key: "n", kind: "fact", content, line_start: 1, line_end: 1, edges: [], concepts: hints[i] ?? [],
      }] } });
    }
  }
  // Never silently discard a lease while waiting for an asynchronous change.
  async function until(done: (state: any) => boolean) {
    for (let i = 0; i < 500; i++) {
      const state = await poll();
      if (done(state)) return state;
      assert.equal(state.job, undefined, "unexpected organizer request");
      await delay(25);
    }
    assert.fail("Organizer did not reach expected state");
  }
  return { root, mirror, open, restart, org, poll, extract, until, get app() { return app; } };
}

test("T1.10: download failure leaves keyword review live and recovery backfills only unseen pairs", async (t) => {
  const { root, mirror, open, restart, org, poll, extract, until } = await organizerWithMirror(t);
  const project = await open("first");
  // A prior explicit grant allows the independent organizer to retry, even with the plugin off.
  fs.writeFileSync(path.join(root, "ks-home", "model-download-consent"), modelId);
  const configure = () => org("configure", { enabled: true, entire: true });
  assert.equal((await configure()).retrieval, "local");
  const inbox = path.join(project, "Inbox");
  fs.mkdirSync(inbox);
  const texts = [
    "轻轨每晚十一点后停止运行。", "Light rail service ends at eleven every night.",
    "地铁末班车时间关系到夜班工人回家。", "夜班护士抽签选出本周值日生。",
  ];
  await extract(inbox, texts, [["末班车时刻"], [], ["末班车时刻", "夜班安排"], ["夜班安排"]]);
  const seen = new Set<string>();
  const review = async (job: any) => {
    assert.equal(job.phase, "link");
    const decisions = job.pairs.map(([from, target]: string[]) => {
      const key = [from, target].map(id => texts.indexOf(job.context.find((n: any) => n.id === id).content)).sort().join("-");
      assert.ok(!seen.has(key), "duplicate review " + key);
      seen.add(key);
      return { from, target, relation: ["0-1", "0-2"].includes(key) ? "links" : "none" };
    });
    await org("apply", { token: job.token, proposal: { decisions } });
  };
  // The server has not sent a single byte. Both lexical decisions must
  // complete without waiting for the model or a request timeout.
  const first = await until(state => !!state.job);
  await review(first.job);
  assert.deepEqual(seen, new Set(["0-2", "2-3"]));
  await until(state => state.progress.model === "downloading" && mirror.requests.length === 1);
  // Narrowing the scope keeps the same model. Neither the transfer nor
  // the decisions for the retained files should restart.
  const narrowed = await org("configure", { enabled: true, folder: "Inbox" });
  assert.equal(narrowed.retrieval, "local");
  assert.equal(narrowed.progress.model, "downloading");
  mirror.setMode("offline");
  const offline = await until(state => state.progress.model === "offline");
  assert.deepEqual(mirror.requests, [packageName]);
  assert.equal(offline.progress.phase, "idle");
  assert.equal(offline.progress.links, 1);
  assert.equal(offline.retryable, false);
  assert.deepEqual(offline.review, []);
  for (let i = 0; i < 4; i++) assert.equal((await poll()).job, undefined);
  assert.equal(mirror.requests.length, 1, "idle polls should respect download backoff");

  mirror.setMode("hold");
  await org("retry");
  await until(state => state.progress.model === "downloading" && mirror.requests.length === 2);
  mirror.setMode("ready");
  // After the transfer only ordinary polls and real host writes run.
  const backfill = await until(state => !!state.job);
  await review(backfill.job);
  assert.ok(seen.has("0-1"), "missed cross-language pair after model download");
  const final = await until(state => state.progress.phase === "idle" && !state.progress.model);
  assert.equal(final.progress.links, 2);
  assert.equal(final.progress.checked, seen.size);
  assert.deepEqual(final.progress.vectors, { indexed: texts.length, total: texts.length });
  assert.deepEqual(mirror.requests.slice(1), [packageName]);
  for (const name of modelFiles) assert.ok(fs.statSync(path.join(modelDirectory(root), name)).isFile());
  const derived = path.join(project, ".keystave", "cases", "organized-notes.md");
  const saved = fs.readFileSync(derived, "utf8");
  assert.equal(saved.match(/-> links:/g)?.length, 2);
  texts.forEach((s, i) => assert.equal(fs.readFileSync(path.join(inbox, i + ".md"), "utf8"), s));

  // Stand up a new process with the service down, then index a different
  // project. Only the model can be reused across these two vaults.
  mirror.setMode("offline");
  await restart();
  assert.equal((await poll()).job, undefined);
  assert.equal((await org("preview")).links.length, 2);
  assert.equal(fs.readFileSync(derived, "utf8"), saved);
  const other = await open("second");
  await configure();
  await extract(other, texts.slice(0, 2));
  const cached = await until(state => !!state.job);
  assert.deepEqual(cached.progress.vectors, { indexed: 2, total: 2 });
  assert.equal(cached.job.pairs.length, 1);
  assert.equal(mirror.requests.length, 2);
});

test("T1.11: a configured plugin or a keyword-only grant skips model downloads", async t => {
  const { root, mirror, open, org, poll, extract } = await organizerWithMirror(t);
  const plugin = "ext.semantic-recall";
  fs.mkdirSync(path.join(root, "ks-home"), { recursive: true });
  fs.writeFileSync(path.join(root, "ks-home", "plugins.json"), JSON.stringify({
    version: 1, enabled_map: { [plugin]: true }, settings: { [plugin]: {
      provider: "ollama", baseUrl: mirror.origin, model: "mock", autoIndex: false,
    } },
  }));
  for (const mode of ["plugin", "off"]) {
    const project = await open(mode);
    assert.equal((await org("status")).retrieval, "plugin");
    const retrieval = mode === "off" ? "off" : undefined;
    const configured = await org("configure", { enabled: true, entire: true, retrieval });
    assert.equal(configured.retrieval, mode);
    await extract(project, ["今日有雨。", "A clear sky."]);
    const state = await poll();
    assert.equal(state.job, undefined);
    assert.equal(state.progress.phase, "idle");
    assert.equal(state.progress.model, undefined);
    assert.equal((await org("status")).retrieval, mode);
    assert.ok(!fs.existsSync(path.join(project, ".keystave", "organizer-vectors.sqlite")));
  }
  assert.deepEqual(mirror.requests, []);
  assert.ok(!fs.existsSync(modelDirectory(root)));
});

test("T1.12: cold built-in plugin keeps keyword recall live and shares recovered E5 assets with Auto-extract", { timeout: 60_000 }, async t => {
  const host = await organizerWithMirror(t);
  const { root, mirror, app, open, restart, org, extract, until } = host;
  const project = await open("plugin");
  const rail = "轻轨每晚十一点后停止运行。";
  const query = "Light rail service ends at eleven every night.";
  fs.writeFileSync(path.join(project, ".keystave/cases/notes.md"),
    `---\ncase_id: notes\ntitle: 记录\n---\n- [fact] #n-002 ${rail}\n`);
  await app.ipc("rebuild_active_vault_index");
  const enable = (enabled: boolean) => fs.writeFileSync(path.join(root, "ks-home", "plugins.json"),
    JSON.stringify({ version: 1, enabled_map: { "ext.semantic-recall": enabled } }));
  const status = async () => (await host.app.ipc("semantic_recall_status")).result;
  const seeds = async () => (await app.ipc("semantic_recall_seeds", { query })).result.seeds;
  async function waitForModel(state: string) {
    for (let i = 0; i < 500; i++) {
      const s = await status();
      if (s.model_state === state && (state === "downloading" ? mirror.requests.length > 0 : !s.indexing_in_progress)) return;
      await delay(25);
    }
    assert.fail("Model did not reach " + state);
  }
  enable(true);
  const cold = await status();
  assert.equal(cold.provider, "builtin");
  assert.equal(cold.model_state, "missing");
  assert.deepEqual(mirror.requests, []);
  assert.ok(!fs.existsSync(modelDirectory(root)));

  // An upgraded user can have an enabled plugin without a grant for this model.
  assert.deepEqual(await seeds(), []);
  assert.equal((await app.ipc("semantic_recall_test")).result.ok, false);
  assert.equal((await status()).model_state, "missing");
  assert.deepEqual(mirror.requests, []);
  fs.writeFileSync(path.join(root, "ks-home", "model-download-consent"), modelId);
  // Leave the first response suspended through both the seed lookup and the actual Chat tool.
  assert.deepEqual(await seeds(), []);
  await waitForModel("downloading");
  const { project_id, project_root } = projectScope(app.snap);
  const recall = await app.ipc("agent_tool_call", {
    project_id, project_root, tool: "keystave_recall", arguments: { query: "轻轨每晚" },
  });
  assert.equal(recall.result.nodes[0].id, "n-002");
  mirror.setMode("offline");
  await waitForModel("offline");
  assert.deepEqual(mirror.requests, [packageName]);
  mirror.setMode("ready");
  const probe = (await app.ipc("semantic_recall_test")).result;
  assert.ok(probe.ok, probe.message);
  assert.equal(probe.dims, 384);
  await app.ipc("semantic_recall_sync", { wait: true });
  assert.equal((await seeds())[0].node_id, "n-002");

  const other = await open("independent");
  assert.equal((await org("configure", { enabled: true, entire: true })).retrieval, "local");
  enable(false);
  mirror.setMode("offline");
  await restart();
  assert.equal((await status()).enabled, false);
  await extract(other, [rail, query]);
  const review = await until(state => !!state.job);
  assert.equal(review.job.pairs.length, 1);
  assert.deepEqual(review.progress.vectors, { indexed: 2, total: 2 });
  assert.ok(fs.existsSync(path.join(other, ".keystave/organizer-vectors.sqlite")));
  assert.deepEqual(mirror.requests.slice(1), [packageName]);
});

test("T1.13: first-run download and offline import install the same model without enabling a service", { timeout: 60_000 }, async (t) => {
  const mirror = await startModelMirror("ready");
  t.after(() => mirror.close());
  for (const source of ["import", "download"] as const) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "ks-setup-")));
    const start = () => HeadlessWorkbenchHost.start(null, root, {
      modelOrigin: mirror.origin, modelPackage: modelPackage(),
    });
    let app = await start();
    try {
      const setup = (action: string) => app.dispatch("embedding_model", { action });
      assert.equal(app.snap.has_active_project, false);
      assert.deepEqual(await setup("status"), { model: "missing", allowed: false });
      assert.equal((await app.ipc("semantic_recall_test")).result.ok, false);
      assert.deepEqual(mirror.requests, []);
      const allowed = source === "download";
      assert.deepEqual(await setup(source), { model: "ready", allowed });
      assert.deepEqual(mirror.requests, allowed ? [packageName] : []);
      assert.equal((await app.ipc("semantic_recall_status")).result.enabled, false);
      assert.equal((await app.ipc("semantic_recall_test")).result.dims, 384);
      await app.close();
      app = await start();
      assert.deepEqual(await setup("status"), { model: "ready", allowed });
      assert.deepEqual(await setup("revoke"), { model: "ready", allowed: false });
      assert.equal((await app.ipc("semantic_recall_test")).result.dims, 384);
      assert.deepEqual(mirror.requests, allowed ? [packageName] : []);
    } finally {
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test("T1.14: a legacy organizer grant never authorizes a new download and recovers from an offline ZIP", { timeout: 45_000 }, async (t) => {
  const setup = await organizerWithMirror(t);
  const { app, org, poll, open, mirror, root, extract } = setup;
  const project = await open("legacy");
  const old = path.join(root, "ks-home/models/minilm-l12-v2-w4a8-mean-v1");
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, "minilm.ort"), "old");
  const granted = await org("configure", { enabled: true, entire: true, retrieval: "local" });
  assert.equal(granted.progress.model, "missing");
  await extract(project, ["轻轨每晚十一点后停止运行。", "Light rail service ends at eleven every night."]);
  const idle = await setup.until(s => s.progress.phase === "idle");
  assert.equal(idle.progress.model, "missing");
  assert.deepEqual(mirror.requests, []);
  assert.equal(await app.dispatch("embedding_model", { action: "import" }), null);
  assert.equal((await poll()).job, undefined);
  await setup.restart(modelPackage());
  const restored = await setup.until(s => s.progress.phase === "idle");
  assert.equal(restored.retrieval, "local");
  assert.equal(restored.progress.model, "missing");
  assert.deepEqual(mirror.requests, []);
  assert.deepEqual(await setup.app.dispatch("embedding_model", { action: "import" }), { model: "ready", allowed: false });
  assert.equal((await setup.app.ipc("semantic_recall_status")).result.enabled, false);
  const { job } = await setup.until(s => !!s.job);
  assert.equal(job.phase, "link");
  assert.equal(job.pairs.length, 1);
  assert.deepEqual(mirror.requests, []);
  assert.equal(fs.readFileSync(path.join(old, "minilm.ort"), "utf8"), "old");
});

test("T1.15: one-shot extraction shares the active lease, promotes a pending note and skips unchanged sources", async t => {
  const server = await startMockSseServer(({ body }) => {
    const { source } = JSON.parse(body.messages[1].content);
    const node = { key: "n", kind: "fact", topic: "记录", content: source[0][1], line_start: 1, line_end: 1, edges: [], concepts: [] };
    return openAiSseChunks({ toolCalls: [{ id: "extract", name: ORGANIZE, args: { nodes: [node], review: "" } }] });
  });
  t.after(() => server.close());
  const relay = createHostRelay(() => ({ baseUrl: server.baseUrl, apiKey: "" }));
  const { open, org, poll, until } = await organizerWithMirror(t, server.baseUrl);
  const project = await open("queue");
  const enqueue = (...sources: string[]) => org("enqueue", { sources });
  const next = async () => (await until(s => !!s.job)).job as OrganizerJob;
  async function apply(job: OrganizerJob) {
    assert.equal(job.phase, "extract");
    const decoder = organizerDecoder(job);
    const reply = await relay("openai_chat", organizerRequest(job, "test-chat", "zh"), decoder.data);
    return org("apply", { token: job.token, proposal: decoder.result(reply.status, reply.body), confirmed: job.manual });
  }

  const once = "sources/once.md";
  fs.writeFileSync(path.join(project, "once.md"), "春季适合播种。");
  const initial = await enqueue(once);
  assert.equal(initial.enabled, false);
  assert.equal(initial.manual, 1);
  const single = await next();
  assert.equal(single.manual, true);
  assert.equal((await apply(single)).manual, 0);
  assert.equal((await enqueue(once)).enqueue.skipped, 1);
  fs.writeFileSync(path.join(project, "once.md"), "此后修改不在授权内。");

  fs.mkdirSync(path.join(project, "Inbox"));
  const [a, b, c] = ["轻轨延长运营。", "展览暂停开放。", "预算已经批复。"].map((text, index) => {
    fs.writeFileSync(path.join(project, "Inbox", index + ".md"), text);
    return `sources/Inbox/${index}.md`;
  });
  await org("configure", { enabled: true, folder: "Inbox", retrieval: "off" });
  const active = await next();
  assert.equal(active.path, a);
  const promoted = await enqueue(a, c);
  assert.deepEqual(promoted.enqueue, { queued: 1, reused: 1, skipped: 0 });
  assert.equal(promoted.progress.total - promoted.progress.extracted, 3);
  assert.equal((await poll()).job, undefined, "the current request keeps its lease");
  await apply(active);
  const priority = await next();
  assert.equal(priority.path, c);
  assert.equal(priority.manual, true);
  await apply(priority);
  const resumed = await next();
  assert.equal(resumed.path, b);
  assert.ok(!resumed.manual);
  assert.equal((await apply(resumed)).progress.extracted, promoted.progress.extracted + 3);
  assert.equal((await enqueue(a, b, c)).enqueue.skipped, 3);
  assert.equal((await poll()).job, undefined);
  assert.deepEqual(server.requests.map(req => JSON.parse(req.body.messages[1].content).path), [once, a, c, b]);
});
