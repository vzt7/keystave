// T3: Local Opt-In Live LLM Agentic Evaluation (`pnpm eval:agent`).
//
// Never run in CI or default test commands. Connects `KeystavePiAgentRuntime` + `agent_ipc_stdio`
// to a locally configured live LLM endpoint via `.env` or shell environment variables
// (`KEYSTAVE_E2E_PROVIDER`, `KEYSTAVE_E2E_MODEL`, `KEYSTAVE_E2E_BASE_URL`, `KEYSTAVE_E2E_API_KEY`,
// with `ANTHROPIC_*` / `OPENAI_*` fallbacks or local loopback Ollama/vLLM) and grades multi-turn
// natural-language tool trajectories against deterministic graph invariants.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
  KeystavePiAgentRuntime,
  type PiProviderKind,
} from "../../apps/desktop/src/piAgentRuntime.ts";
import {
  applyDotEnvContent,
  createSeededTempVault,
  HeadlessWorkbenchHost,
  loadRepoDotEnv,
  resolvePhysicalVaultPath,
} from "./harness.ts";

loadRepoDotEnv();

interface LiveLlmConfig {
  provider: PiProviderKind;
  model: string;
  baseUrl: string;
  apiKey: string;
}

function resolveLiveLlmConfig(
  env: Record<string, string | undefined> = process.env,
): LiveLlmConfig | null {
  const explicitProvider = env.KEYSTAVE_E2E_PROVIDER?.trim().toLowerCase();
  const explicitModel = env.KEYSTAVE_E2E_MODEL?.trim();
  const explicitBaseUrl = env.KEYSTAVE_E2E_BASE_URL?.trim();
  const explicitApiKey = env.KEYSTAVE_E2E_API_KEY?.trim();

  if (explicitProvider === "anthropic" || (!explicitProvider && env.ANTHROPIC_API_KEY?.trim())) {
    const apiKey = explicitApiKey || env.ANTHROPIC_API_KEY?.trim() || "";
    if (!apiKey) return null;
    return {
      provider: "anthropic",
      model: explicitModel || env.ANTHROPIC_MODEL?.trim() || "claude-sonnet-4-5",
      baseUrl: explicitBaseUrl || env.ANTHROPIC_BASE_URL?.trim() || "https://api.anthropic.com",
      apiKey,
    };
  }

  const openAiKey = explicitApiKey || env.OPENAI_API_KEY?.trim() || "";
  const openAiBase = explicitBaseUrl || env.OPENAI_BASE_URL?.trim() || "";
  const openAiModel = explicitModel || env.OPENAI_MODEL?.trim() || "";

  if (openAiKey) {
    const provider: PiProviderKind =
      explicitProvider === "openai"
        ? "openai"
        : explicitProvider === "deepseek"
          ? "deepseek"
          : explicitProvider === "openrouter"
            ? "openrouter"
            : openAiBase
              ? "openai-compatible"
              : "openai";
    return {
      provider,
      model: openAiModel || "gpt-4o-mini",
      baseUrl: openAiBase || "https://api.openai.com/v1",
      apiKey: openAiKey,
    };
  }

  // Keyless local loopback provider (e.g., Ollama / vLLM / llama.cpp) when explicitly configured.
  if (
    explicitBaseUrl &&
    explicitModel &&
    /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(explicitBaseUrl)
  ) {
    return {
      provider: (explicitProvider as PiProviderKind) || "openai-compatible",
      model: explicitModel,
      baseUrl: explicitBaseUrl,
      apiKey: "",
    };
  }

  return null;
}

interface LiveEvalRow {
  scenario: string;
  providerModel: string;
  toolsCalled: string;
  durationMs: number;
  passed: boolean;
  note: string;
}

function writeLiveSummaryReport(rows: LiveEvalRow[]): void {
  const targetPath = process.env.KEYSTAVE_E2E_SUMMARY_PATH?.trim();
  if (!targetPath || rows.length === 0) return;

  const lines = [
    "### Keystave T3 Live Agentic Evaluation",
    "",
    "| Scenario | Provider / Model | Tool Trajectory | Latency | Status | Notes |",
    "| :--- | :--- | :--- | ---: | :--- | :--- |",
    ...rows.map(
      (r) =>
        `| ${r.scenario} | \`${r.providerModel}\` | \`${r.toolsCalled || "(none)"}\` | ${r.durationMs} ms | ${
          r.passed ? "PASS" : "FAIL"
        } | ${r.note} |`,
    ),
    "",
  ];
  fs.appendFileSync(targetPath, `${lines.join("\n")}\n`, "utf8");
}

test("applyDotEnvContent loads .env entries without overriding explicit env vars", () => {
  const env: Record<string, string | undefined> = {
    KEYSTAVE_E2E_PROVIDER: "openai",
    KEYSTAVE_E2E_API_KEY: "",
  };
  applyDotEnvContent(
    [
      "\uFEFF# leading comment",
      "export KEYSTAVE_E2E_PROVIDER='anthropic'",
      'KEYSTAVE_E2E_MODEL="claude-sonnet-4-5" # inline comment',
      "KEYSTAVE_E2E_BASE_URL=https://api.anthropic.com  # trailing comment",
      "KEYSTAVE_E2E_API_KEY=should-not-override-empty-explicit",
      "OPENAI_API_KEY=sk-from-dotenv",
    ].join("\n"),
    env,
  );
  assert.equal(env.KEYSTAVE_E2E_PROVIDER, "openai");
  assert.equal(env.KEYSTAVE_E2E_API_KEY, "");
  assert.equal(env.KEYSTAVE_E2E_MODEL, "claude-sonnet-4-5");
  assert.equal(env.KEYSTAVE_E2E_BASE_URL, "https://api.anthropic.com");
  assert.equal(env.OPENAI_API_KEY, "sk-from-dotenv");
});

test("resolveLiveLlmConfig resolves explicit KEYSTAVE_E2E_*, provider fallbacks, and local loopback endpoints", () => {
  assert.equal(resolveLiveLlmConfig({}), null);

  assert.deepEqual(
    resolveLiveLlmConfig({
      ANTHROPIC_API_KEY: "sk-ant-1",
    }),
    {
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      baseUrl: "https://api.anthropic.com",
      apiKey: "sk-ant-1",
    },
  );

  assert.deepEqual(
    resolveLiveLlmConfig({
      OPENAI_API_KEY: "sk-oai-1",
      OPENAI_BASE_URL: "https://api.deepseek.com/v1",
      OPENAI_MODEL: "deepseek-chat",
    }),
    {
      provider: "openai-compatible",
      model: "deepseek-chat",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "sk-oai-1",
    },
  );

  assert.deepEqual(
    resolveLiveLlmConfig({
      KEYSTAVE_E2E_BASE_URL: "http://127.0.0.1:11434/v1",
      KEYSTAVE_E2E_MODEL: "qwen2.5:14b",
    }),
    {
      provider: "openai-compatible",
      model: "qwen2.5:14b",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
    },
  );
});

test("T3: Live env-configured LLM multi-scenario agentic evaluation", async (t) => {
  const liveCfg = resolveLiveLlmConfig();
  if (!liveCfg) {
    t.skip(
      "Live LLM env not configured (set KEYSTAVE_E2E_PROVIDER / KEYSTAVE_E2E_MODEL / KEYSTAVE_E2E_BASE_URL / KEYSTAVE_E2E_API_KEY, or ANTHROPIC_API_KEY / OPENAI_API_KEY)",
    );
    return;
  }

  const summaryRows: LiveEvalRow[] = [];
  const providerLabel = `${liveCfg.provider}:${liveCfg.model}`;

  try {
    // ── T3.1: Source Extraction & Citation Grounding (`ds-adr-incident`) ──
    await t.test("T3.1: source transcript extraction with @source citation", async () => {
      const { tempRoot, vaultDir, cleanup } = createSeededTempVault({
        datasetId: "ds-adr-incident",
      });
      const host = await HeadlessWorkbenchHost.start(vaultDir, tempRoot);
      const caseRel = "cases/adr-201-wal-checkpoint-storm.md";
      const caseAbs = resolvePhysicalVaultPath(vaultDir, caseRel);
      await host.ipc("open_markdown_file", { rel_path: caseRel });

      try {
        host.setRelayCredentials(liveCfg.baseUrl, liveCfg.apiKey);
        const runtime = new KeystavePiAgentRuntime(host.createAdapter());
        runtime.setPermissionLevel("autonomous");
        runtime.setEndpointConfig({
          enabled: true,
          provider: liveCfg.provider,
          baseUrl: liveCfg.baseUrl,
          modelId: liveCfg.model,
          apiKeySet: Boolean(liveCfg.apiKey),
        });

        const turn = await runtime.runPrompt(
          "Read `sources/2026-09-11-oncall-transcript.md` and `cases/adr-201-wal-checkpoint-storm.md`, then add one structured `fact` node into `adr-201-wal-checkpoint-storm` summarizing the `sqlite3_reset` connection-pool finding with a `sources` citation to `sources/2026-09-11-oncall-transcript.md`.",
          { lang: "en" },
        );

        const tools = turn.traces.map((tr) => tr.tool);
        const onDisk = fs.readFileSync(caseAbs, "utf8");
        await host.ipc("rebuild_active_vault_index", {});

        const citedSource = onDisk.includes("sources/2026-09-11-oncall-transcript.md");
        const ok = !turn.errorMessage && tools.length > 0 && citedSource;
        summaryRows.push({
          scenario: "T3.1 Source Extraction",
          providerModel: providerLabel,
          toolsCalled: tools.join(" -> "),
          durationMs: turn.totalDurationMs,
          passed: ok,
          note:
            turn.errorMessage ??
            (citedSource ? "@source citation verified" : "missing @source on disk"),
        });

        assert.equal(turn.errorMessage, undefined);
        assert.ok(citedSource, `expected @source citation in ${caseRel}`);
      } finally {
        await host.close();
        cleanup();
      }
    });

    // ── T3.2: Bi-Temporal Time-Slice Recall (`ds-venture-bitemporal`) ──
    await t.test("T3.2: bi-temporal as_of_time=2026-03-15 excludes later-recorded backfill", async () => {
      const { tempRoot, vaultDir, cleanup } = createSeededTempVault({
        datasetId: "ds-venture-bitemporal",
      });
      const host = await HeadlessWorkbenchHost.start(vaultDir, tempRoot);
      await host.ipc("open_markdown_file", { rel_path: "cases/2026-cobalt-supplier-hedge.md" });
      await host.ipc("set_scrubber_timestamp", { timestamp: "2026-03-15" });

      try {
        host.setRelayCredentials(liveCfg.baseUrl, liveCfg.apiKey);
        const runtime = new KeystavePiAgentRuntime(host.createAdapter());
        runtime.setPermissionLevel("read_only");
        runtime.setEndpointConfig({
          enabled: true,
          provider: liveCfg.provider,
          baseUrl: liveCfg.baseUrl,
          modelId: liveCfg.model,
          apiKeySet: Boolean(liveCfg.apiKey),
        });

        const turn = await runtime.runPrompt(
          "Using `keystave_recall` for the current time slice (`2026-03-15`), list the node IDs currently visible in `2026-cobalt-supplier-hedge`.",
          { lang: "en" },
        );

        const tools = turn.traces.map((tr) => tr.tool);
        const mentionsVisible =
          turn.assistantMarkdown.includes("v-101") || turn.assistantMarkdown.includes("v-401");
        const leaksBackfill = turn.assistantMarkdown.includes("v-102");
        const ok = !turn.errorMessage && mentionsVisible && !leaksBackfill;

        summaryRows.push({
          scenario: "T3.2 Bi-Temporal Slice",
          providerModel: providerLabel,
          toolsCalled: tools.join(" -> "),
          durationMs: turn.totalDurationMs,
          passed: ok,
          note:
            turn.errorMessage ??
            (leaksBackfill ? "leaked #v-102 into 2026-03-15" : "no future leak"),
        });

        assert.equal(turn.errorMessage, undefined);
        assert.ok(mentionsVisible, `expected #v-101 or #v-401 in reply: ${turn.assistantMarkdown}`);
        assert.equal(
          leaksBackfill,
          false,
          `backfilled #v-102 (recorded @2026-05-20) must not appear at 2026-03-15: ${turn.assistantMarkdown}`,
        );
      } finally {
        await host.close();
        cleanup();
      }
    });

    // ── T3.3: What-If Sandbox Isolation (`ds-adr-incident`) ──
    await t.test("T3.3: counterfactual what-if branch keeps mainline .md byte-identical", async () => {
      const { tempRoot, vaultDir, cleanup } = createSeededTempVault({
        datasetId: "ds-adr-incident",
      });
      const host = await HeadlessWorkbenchHost.start(vaultDir, tempRoot);
      const caseRel = "cases/adr-201-wal-checkpoint-storm.md";
      const caseAbs = resolvePhysicalVaultPath(vaultDir, caseRel);
      const beforeBytes = fs.readFileSync(caseAbs);
      await host.ipc("open_markdown_file", { rel_path: caseRel });

      try {
        host.setRelayCredentials(liveCfg.baseUrl, liveCfg.apiKey);
        const runtime = new KeystavePiAgentRuntime(host.createAdapter());
        runtime.setPermissionLevel("autonomous");
        runtime.setEndpointConfig({
          enabled: true,
          provider: liveCfg.provider,
          baseUrl: liveCfg.baseUrl,
          modelId: liveCfg.model,
          apiKeySet: Boolean(liveCfg.apiKey),
        });

        const turn = await runtime.runPrompt(
          "Call `keystave_branch_what_if` with `auto_execute: true` to create a counterfactual branch `adaptive-wal-pacing` anchored at `#h-201` exploring dynamic WAL pacing instead of fixed 30s checkpoints. Do not edit mainline files.",
          { lang: "en" },
        );

        const tools = turn.traces.map((tr) => tr.tool);
        const afterBytes = fs.readFileSync(caseAbs);
        const mainlineUntouched = Buffer.compare(beforeBytes, afterBytes) === 0;
        const branchCreated =
          tools.includes("keystave_branch_what_if") ||
          String(host.snap.active_branch_id ?? "").startsWith("what-if/");
        const ok = !turn.errorMessage && branchCreated && mainlineUntouched;

        summaryRows.push({
          scenario: "T3.3 What-If Isolation",
          providerModel: providerLabel,
          toolsCalled: tools.join(" -> "),
          durationMs: turn.totalDurationMs,
          passed: ok,
          note:
            turn.errorMessage ??
            (mainlineUntouched ? "mainline .md untouched" : "mainline .md mutated"),
        });

        assert.equal(turn.errorMessage, undefined);
        assert.ok(branchCreated, `expected keystave_branch_what_if tool call, got: ${tools.join(",")}`);
        assert.deepEqual(afterBytes, beforeBytes, "mainline .md must remain untouched");
      } finally {
        await host.close();
        cleanup();
      }
    });
  } finally {
    writeLiveSummaryReport(summaryRows);
  }
});
