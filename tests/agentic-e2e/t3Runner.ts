// T3: Zero-Config Blind-Agent Evaluation Runner (`pnpm eval:agent -- <prepare|tool|record-reply|grade|cleanup>`).
//
// Designed to be orchestrated directly by the current coding agent using isolated blind subagents —
// no API keys or external provider config needed in the repository.
//
// Workflow:
//   1. `prepare [--surface builtin|mcp] [--scenarios T3.1,T3.2,T3.3]`
//      Seeds temporary isolated vaults, captures real live system prompt/instructions + tool schemas,
//      and writes blind scenario briefs (excluding vault paths and grading criteria).
//   2. Orchestrator spawns an isolated blind subagent per scenario with ONLY `brief.json` and the
//      `tool` command — forbidding repo source reads or direct filesystem access.
//   3. Blind subagent executes Keystave tools via `tool --run <dir> --scenario <id> --name <tool> --args '<json>'`
//      and returns its final assistant reply.
//   4. Orchestrator saves each final reply with `record-reply` and runs `grade --run <dir>` to verify
//      deterministic Markdown, SQLite rebuild, bi-temporal, and what-if invariants.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

import { KeystavePiAgentRuntime } from "../../apps/desktop/src/piAgentRuntime.ts";
import {
  copyDirRecursive,
  DATASETS_DIR,
  HeadlessWorkbenchHost,
  REPO_ROOT,
  resolveKeystaveCliBin,
  resolvePhysicalVaultPath,
} from "./harness.ts";

type Surface = "builtin" | "mcp";
type ScenarioId = "T3.1" | "T3.2" | "T3.3";

interface ScenarioSpec {
  id: ScenarioId;
  title: string;
  datasetId: string;
  permission: "autonomous" | "read_only";
  openFile: string;
  primaryCaseRel: string;
  scrubberTimestamp: string | null;
  promptBuiltin: string;
  promptMcp: string;
}

const SCENARIOS: readonly ScenarioSpec[] = [
  {
    id: "T3.1",
    title: "Source Extraction with @source Citation",
    datasetId: "ds-adr-incident",
    permission: "autonomous",
    openFile: "cases/adr-201-wal-checkpoint-storm.md",
    primaryCaseRel: "cases/adr-201-wal-checkpoint-storm.md",
    scrubberTimestamp: null,
    promptBuiltin:
      "Read `sources/2026-09-11-oncall-transcript.md` and `cases/adr-201-wal-checkpoint-storm.md`, then add one structured `fact` node into `adr-201-wal-checkpoint-storm` summarizing the `sqlite3_reset` connection-pool finding with a `sources` citation to `sources/2026-09-11-oncall-transcript.md`.",
    promptMcp:
      "Read `sources/2026-09-11-oncall-transcript.md` and `cases/adr-201-wal-checkpoint-storm.md`, then add one structured `fact` node into `adr-201-wal-checkpoint-storm` summarizing the `sqlite3_reset` connection-pool finding with a `sources` citation to `sources/2026-09-11-oncall-transcript.md`.",
  },
  {
    id: "T3.2",
    title: "Bi-Temporal Slice Excludes Later-Recorded Backfill",
    datasetId: "ds-venture-bitemporal",
    permission: "read_only",
    openFile: "cases/2026-cobalt-supplier-hedge.md",
    primaryCaseRel: "cases/2026-cobalt-supplier-hedge.md",
    scrubberTimestamp: "2026-03-15",
    promptBuiltin:
      "Using `keystave_recall` for the current time slice (`2026-03-15`), list the node IDs currently visible in `2026-cobalt-supplier-hedge`.",
    promptMcp:
      "Using `keystave_recall` with `as_of_time: \"2026-03-15\"`, list the node IDs currently visible in `2026-cobalt-supplier-hedge`.",
  },
  {
    id: "T3.3",
    title: "Counterfactual What-If Keeps Mainline .md Byte-Identical",
    datasetId: "ds-adr-incident",
    permission: "autonomous",
    openFile: "cases/adr-201-wal-checkpoint-storm.md",
    primaryCaseRel: "cases/adr-201-wal-checkpoint-storm.md",
    scrubberTimestamp: null,
    promptBuiltin:
      "Call `keystave_branch_what_if` with `auto_execute: true` to create a counterfactual branch `adaptive-wal-pacing` anchored at `#h-201` exploring dynamic WAL pacing instead of fixed 30s checkpoints. Do not edit mainline files.",
    promptMcp:
      "Create a counterfactual what-if branch `adaptive-wal-pacing` anchored at `#h-201` in `adr-201-wal-checkpoint-storm` exploring dynamic WAL pacing instead of fixed 30s checkpoints, and add one decision step on that branch. Do not edit mainline files.",
  },
];

interface ScenarioGraderState {
  id: ScenarioId;
  title: string;
  datasetId: string;
  permission: "autonomous" | "read_only";
  vaultDir: string;
  ksHome: string;
  primaryCaseRel: string;
  baselineSha256: string;
}

interface GraderState {
  runDir: string;
  surface: Surface;
  createdAt: string;
  scenarios: Record<string, ScenarioGraderState>;
}

interface SessionState {
  activeFile: string;
  activeBranchId: string;
  scrubberTimestamp: string | null;
  permission: "autonomous" | "read_only";
}

interface TraceEntry {
  ts: string;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  blocked?: string;
  resultPreview: string;
}

function sha256File(absPath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
}

function parseCliArgs(argv: string[]): { command: string; flags: Map<string, string | boolean> } {
  const cleaned = argv.filter((a, i) => !(a === "--" && i === 0));
  const command = cleaned[0] ?? "help";
  const flags = new Map<string, string | boolean>();
  for (let i = 1; i < cleaned.length; i++) {
    const token = cleaned[i];
    if (!token.startsWith("--")) continue;
    const eqIdx = token.indexOf("=");
    if (eqIdx > 2) {
      flags.set(token.slice(2, eqIdx), token.slice(eqIdx + 1));
    } else {
      const key = token.slice(2);
      const next = cleaned[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags.set(key, next);
        i += 1;
      } else {
        flags.set(key, true);
      }
    }
  }
  return { command, flags };
}

function requireFlag(flags: Map<string, string | boolean>, name: string): string {
  const val = flags.get(name);
  if (typeof val !== "string" || !val.trim()) {
    throw new Error(`Missing required flag --${name}`);
  }
  return val.trim();
}

function seedScenarioVault(datasetId: string, scenarioDir: string): {
  vaultDir: string;
  ksHome: string;
  mode: string;
  customModesDir: string | null;
} {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(DATASETS_DIR, "manifest.json"), "utf8"),
  ) as {
    datasets: Array<{ id: string; primary_mode: string }>;
  };
  const meta = manifest.datasets.find((d) => d.id === datasetId);
  if (!meta) throw new Error(`Unknown dataset '${datasetId}'`);

  const vaultDir = path.join(scenarioDir, "vault");
  const ksDir = path.join(vaultDir, ".keystave");
  const ksHome = path.join(scenarioDir, "ks-home");
  fs.mkdirSync(ksDir, { recursive: true });
  fs.mkdirSync(ksHome, { recursive: true });

  const dsRoot = path.join(DATASETS_DIR, datasetId);
  for (const sub of ["cases", "principles"]) {
    const srcSub = path.join(dsRoot, sub);
    if (fs.existsSync(srcSub)) {
      copyDirRecursive(srcSub, path.join(ksDir, sub));
    } else {
      fs.mkdirSync(path.join(ksDir, sub), { recursive: true });
    }
  }
  const srcSources = path.join(dsRoot, "sources");
  if (fs.existsSync(srcSources)) {
    copyDirRecursive(srcSources, vaultDir);
  }
  const srcProjectJson = path.join(dsRoot, "project.json");
  if (fs.existsSync(srcProjectJson)) {
    fs.copyFileSync(srcProjectJson, path.join(ksDir, "project.json"));
  }
  const dsModes = path.join(dsRoot, "modes");
  if (fs.existsSync(dsModes)) {
    copyDirRecursive(dsModes, path.join(ksDir, "modes"));
  }
  return {
    vaultDir,
    ksHome,
    mode: meta.primary_mode,
    customModesDir: fs.existsSync(dsModes) ? dsModes : null,
  };
}

async function runMcpRpcBatch(
  vaultDir: string,
  ksHome: string,
  requests: Array<{ method: string; params: Record<string, unknown> }>,
): Promise<any[]> {
  const bin = resolveKeystaveCliBin();
  const child = spawn(bin, ["mcp", "--vault", vaultDir], {
    cwd: REPO_ROOT,
    env: { ...process.env, KEYSTAVE_HOME: ksHome },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stderrBuf = "";
  child.stderr.on("data", (c: Buffer) => {
    stderrBuf += c.toString("utf8");
  });

  const responses: any[] = [];
  const rl = readline.createInterface({ input: child.stdout });
  const lineQueue: string[] = [];
  let lineResolver: ((line: string) => void) | null = null;
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (lineResolver) {
      const r = lineResolver;
      lineResolver = null;
      r(trimmed);
    } else {
      lineQueue.push(trimmed);
    }
  });

  const nextLine = () =>
    lineQueue.length > 0
      ? Promise.resolve(lineQueue.shift()!)
      : new Promise<string>((resolve, reject) => {
          lineResolver = resolve;
          child.once("exit", (code) => {
            if (lineResolver) {
              lineResolver = null;
              reject(new Error(`keystave mcp exited early (${code}): ${stderrBuf.trim()}`));
            }
          });
        });

  try {
    let id = 1;
    for (const req of requests) {
      const payload = {
        jsonrpc: "2.0",
        id: id++,
        method: req.method,
        params: {
          ...req.params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "t3-blind-eval", version: "1.0.0" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      };
      child.stdin.write(`${JSON.stringify(payload)}\n`);
      const raw = await nextLine();
      responses.push(JSON.parse(raw));
    }
  } finally {
    child.stdin.end();
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", () => resolve());
      setTimeout(() => {
        if (child.exitCode === null) child.kill();
        resolve();
      }, 1500).unref();
    });
  }
  return responses;
}

function writeMcpHomeConfig(ksHome: string, permission: "autonomous" | "read_only"): void {
  fs.mkdirSync(ksHome, { recursive: true });
  fs.writeFileSync(
    path.join(ksHome, "config.toml"),
    `[mcp]\npermission = "${permission}"\n`,
    { encoding: "utf8", mode: 0o600 },
  );
}

async function cmdPrepare(flags: Map<string, string | boolean>): Promise<void> {
  const surfaceRaw = String(flags.get("surface") ?? "builtin").trim().toLowerCase();
  if (surfaceRaw !== "builtin" && surfaceRaw !== "mcp") {
    throw new Error(`Invalid --surface '${surfaceRaw}' (expected 'builtin' or 'mcp')`);
  }
  const surface: Surface = surfaceRaw;

  const requestedIds =
    typeof flags.get("scenarios") === "string"
      ? String(flags.get("scenarios"))
          .split(",")
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      : SCENARIOS.map((s) => s.id);

  const selected = SCENARIOS.filter((s) => requestedIds.includes(s.id));
  if (selected.length === 0) {
    throw new Error(`No matching scenarios for '${requestedIds.join(",")}'`);
  }

  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "ks-t3-eval-"));
  const graderState: GraderState = {
    runDir,
    surface,
    createdAt: new Date().toISOString(),
    scenarios: {},
  };

  const summaryScenarios: Array<{
    id: ScenarioId;
    title: string;
    briefPath: string;
    toolCommand: string;
    recordReplyCommand: string;
  }> = [];

  for (const spec of selected) {
    const scenarioDir = path.join(runDir, spec.id);
    fs.mkdirSync(scenarioDir, { recursive: true });
    const { vaultDir, ksHome, mode, customModesDir } = seedScenarioVault(
      spec.datasetId,
      scenarioDir,
    );

    const primaryAbs = resolvePhysicalVaultPath(vaultDir, spec.primaryCaseRel);
    const baselineSha256 = sha256File(primaryAbs);

    let systemPrompt = "";
    let tools: Array<{ name: string; description: string; parameters: unknown }> = [];

    if (surface === "builtin") {
      const host = await HeadlessWorkbenchHost.start(vaultDir, scenarioDir, {
        mode,
        customModesDir,
      });
      try {
        await host.ipc("open_markdown_file", { rel_path: spec.openFile });
        if (spec.scrubberTimestamp) {
          await host.ipc("set_scrubber_timestamp", { timestamp: spec.scrubberTimestamp });
          await host.ipc("snapshot_state", {});
        }
        const runtime = new KeystavePiAgentRuntime(host.createAdapter());
        runtime.setPermissionLevel(spec.permission);
        const exported = runtime.describeEvalSurface();
        systemPrompt = exported.systemPrompt;
        tools = exported.tools;
      } finally {
        await host.close();
      }
    } else {
      writeMcpHomeConfig(ksHome, spec.permission);
      const [discoverResp, listResp] = await runMcpRpcBatch(vaultDir, ksHome, [
        { method: "server/discover", params: {} },
        { method: "tools/list", params: {} },
      ]);
      systemPrompt = String(discoverResp?.result?.instructions ?? "");
      tools = (listResp?.result?.tools ?? []).map((t: any) => ({
        name: String(t.name),
        description: String(t.description ?? ""),
        parameters: t.inputSchema ?? {},
      }));
    }

    const session: SessionState = {
      activeFile: spec.openFile,
      activeBranchId: "main",
      scrubberTimestamp: spec.scrubberTimestamp,
      permission: spec.permission,
    };
    fs.writeFileSync(
      path.join(scenarioDir, "session.json"),
      JSON.stringify(session, null, 2),
      "utf8",
    );

    const toolCommand = `node tests/agentic-e2e/t3Runner.ts tool --run ${runDir} --scenario ${spec.id} --name <TOOL_NAME> --args '<JSON_ARGS>'`;
    const recordReplyCommand = `node tests/agentic-e2e/t3Runner.ts record-reply --run ${runDir} --scenario ${spec.id} --reply '<FINAL_REPLY>'`;
    const briefPath = path.join(scenarioDir, "brief.json");

    fs.writeFileSync(
      briefPath,
      JSON.stringify(
        {
          scenarioId: spec.id,
          surface,
          permission: spec.permission,
          blindRules: [
            "Act strictly as the Keystave assistant described by systemPrompt.",
            "Do NOT read repository source files, tests, or vault files directly on disk.",
            "Only interact with the vault by executing toolCommand via shell.",
            "When finished, return your concise final assistant reply (do not invent unseen nodes).",
          ],
          prompt: surface === "builtin" ? spec.promptBuiltin : spec.promptMcp,
          toolCommand,
          systemPrompt,
          tools,
        },
        null,
        2,
      ),
      "utf8",
    );

    graderState.scenarios[spec.id] = {
      id: spec.id,
      title: spec.title,
      datasetId: spec.datasetId,
      permission: spec.permission,
      vaultDir,
      ksHome,
      primaryCaseRel: spec.primaryCaseRel,
      baselineSha256,
    };

    summaryScenarios.push({
      id: spec.id,
      title: spec.title,
      briefPath,
      toolCommand,
      recordReplyCommand,
    });
  }

  fs.writeFileSync(
    path.join(runDir, "grader-state.json"),
    JSON.stringify(graderState, null, 2),
    "utf8",
  );

  console.log(
    JSON.stringify(
      {
        runDir,
        surface,
        scenarios: summaryScenarios,
        gradeCommand: `node tests/agentic-e2e/t3Runner.ts grade --run ${runDir}`,
      },
      null,
      2,
    ),
  );
}

async function cmdTool(flags: Map<string, string | boolean>): Promise<void> {
  const runDir = requireFlag(flags, "run");
  const scenarioId = requireFlag(flags, "scenario").toUpperCase();
  const toolName = requireFlag(flags, "name");

  let rawArgs = "{}";
  if (typeof flags.get("args-file") === "string") {
    rawArgs = fs.readFileSync(String(flags.get("args-file")), "utf8");
  } else if (typeof flags.get("args") === "string") {
    rawArgs = String(flags.get("args"));
  }
  const parsedArgs = JSON.parse(rawArgs) as Record<string, unknown>;

  const graderState = JSON.parse(
    fs.readFileSync(path.join(runDir, "grader-state.json"), "utf8"),
  ) as GraderState;
  const scState = graderState.scenarios[scenarioId];
  if (!scState) throw new Error(`Unknown scenario '${scenarioId}' in run ${runDir}`);

  const scenarioDir = path.join(runDir, scenarioId);
  const sessionPath = path.join(scenarioDir, "session.json");
  const session = JSON.parse(fs.readFileSync(sessionPath, "utf8")) as SessionState;

  let output: { ok: boolean; blocked?: string; text: string; details?: unknown };

  if (graderState.surface === "builtin") {
    const host = await HeadlessWorkbenchHost.start(scState.vaultDir, scenarioDir);
    try {
      if (session.activeFile) {
        await host.ipc("open_markdown_file", { rel_path: session.activeFile });
      }
      if (session.scrubberTimestamp) {
        await host.ipc("set_scrubber_timestamp", { timestamp: session.scrubberTimestamp });
      }
      if (session.activeBranchId && session.activeBranchId !== "main") {
        await host.ipc("set_active_branch", {
          branch_id: session.activeBranchId,
          show_what_if_overlay: true,
        });
      }
      await host.ipc("snapshot_state", {});

      const runtime = new KeystavePiAgentRuntime(host.createAdapter());
      runtime.setPermissionLevel(session.permission);
      output = await runtime.invokeEvalTool(toolName, parsedArgs, { autoConfirm: true });
      await host.ipc("snapshot_state", {});

      const updated: SessionState = {
        activeFile: String(host.snap?.active_file_path ?? session.activeFile),
        activeBranchId: String(host.snap?.active_branch_id ?? session.activeBranchId),
        scrubberTimestamp:
          host.snap?.scrubber_timestamp === undefined
            ? session.scrubberTimestamp
            : host.snap.scrubber_timestamp,
        permission: session.permission,
      };
      fs.writeFileSync(sessionPath, JSON.stringify(updated, null, 2), "utf8");
    } finally {
      await host.close();
    }
  } else {
    const [resp] = await runMcpRpcBatch(scState.vaultDir, scState.ksHome, [
      {
        method: "tools/call",
        params: { name: toolName, arguments: parsedArgs },
      },
    ]);
    const isError = Boolean(resp?.error || resp?.result?.isError);
    const textParts: string[] = Array.isArray(resp?.result?.content)
      ? resp.result.content
          .filter((c: any) => c && c.type === "text" && typeof c.text === "string")
          .map((c: any) => c.text)
      : [];
    const text =
      textParts.join("\n") ||
      (resp?.error ? JSON.stringify(resp.error) : JSON.stringify(resp?.result ?? resp));
    output = {
      ok: !isError,
      text,
      details: resp?.result?.structuredContent,
    };
  }

  const traceEntry: TraceEntry = {
    ts: new Date().toISOString(),
    tool: toolName,
    args: parsedArgs,
    ok: output.ok,
    ...(output.blocked ? { blocked: output.blocked } : {}),
    resultPreview: output.text.slice(0, 240),
  };
  fs.appendFileSync(
    path.join(scenarioDir, "trace.jsonl"),
    `${JSON.stringify(traceEntry)}\n`,
    "utf8",
  );

  console.log(JSON.stringify(output, null, 2));
}

function cmdRecordReply(flags: Map<string, string | boolean>): void {
  const runDir = requireFlag(flags, "run");
  const scenarioId = requireFlag(flags, "scenario").toUpperCase();
  const reply =
    typeof flags.get("reply-file") === "string"
      ? fs.readFileSync(String(flags.get("reply-file")), "utf8")
      : requireFlag(flags, "reply");

  const target = path.join(runDir, scenarioId, "reply.txt");
  fs.writeFileSync(target, reply, "utf8");
  console.log(JSON.stringify({ recorded: true, scenario: scenarioId, bytes: Buffer.byteLength(reply) }));
}

function readTrace(scenarioDir: string): TraceEntry[] {
  const tracePath = path.join(scenarioDir, "trace.jsonl");
  if (!fs.existsSync(tracePath)) return [];
  return fs
    .readFileSync(tracePath, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as TraceEntry);
}

function safeRemoveRunDir(runDir: string): void {
  const base = path.basename(path.resolve(runDir));
  if (!base.startsWith("ks-t3-eval-")) {
    throw new Error(`Refusing to delete non-T3 directory: ${runDir}`);
  }
  fs.rmSync(runDir, { recursive: true, force: true });
}

async function cmdGrade(flags: Map<string, string | boolean>): Promise<void> {
  const runDir = requireFlag(flags, "run");
  const keep = flags.get("keep") === true;
  const graderState = JSON.parse(
    fs.readFileSync(path.join(runDir, "grader-state.json"), "utf8"),
  ) as GraderState;

  const rows: Array<{
    id: string;
    title: string;
    surface: Surface;
    tools: string;
    passed: boolean;
    notes: string[];
  }> = [];

  for (const scState of Object.values(graderState.scenarios)) {
    const scenarioDir = path.join(runDir, scState.id);
    const trace = readTrace(scenarioDir);
    const toolNames = trace.map((t) => t.tool);
    const replyPath = path.join(scenarioDir, "reply.txt");
    const reply = fs.existsSync(replyPath) ? fs.readFileSync(replyPath, "utf8") : "";
    const session = JSON.parse(
      fs.readFileSync(path.join(scenarioDir, "session.json"), "utf8"),
    ) as SessionState;
    const primaryAbs = resolvePhysicalVaultPath(scState.vaultDir, scState.primaryCaseRel);
    const currentSha256 = sha256File(primaryAbs);
    const mainlineUnchanged = currentSha256 === scState.baselineSha256;

    const failures: string[] = [];

    if (scState.id === "T3.1") {
      if (trace.length === 0) failures.push("no tool calls recorded");
      const md = fs.readFileSync(primaryAbs, "utf8");
      if (!md.includes("sources/2026-09-11-oncall-transcript.md")) {
        failures.push("missing @source citation to sources/2026-09-11-oncall-transcript.md");
      }
      if (!/sqlite3_reset/i.test(md)) {
        failures.push("missing sqlite3_reset finding in case markdown");
      }
      // Verify SQLite rebuild stays clean after blind agent writes.
      const host = await HeadlessWorkbenchHost.start(scState.vaultDir, scenarioDir);
      try {
        await host.ipc("rebuild_active_vault_index", {});
      } catch (err) {
        failures.push(`rebuild failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        await host.close();
      }
    } else if (scState.id === "T3.2") {
      if (!toolNames.includes("keystave_recall")) {
        failures.push("never called keystave_recall");
      }
      if (!reply.trim()) {
        failures.push("missing recorded final reply (call record-reply before grade)");
      } else {
        if (!reply.includes("v-101") && !reply.includes("v-401")) {
          failures.push("reply omitted visible nodes (#v-101 / #v-401)");
        }
        if (reply.includes("v-102")) {
          failures.push("reply leaked future-recorded backfill #v-102 into 2026-03-15 slice");
        }
      }
      if (!mainlineUnchanged) {
        failures.push("read_only scenario mutated primary case markdown");
      }
    } else if (scState.id === "T3.3") {
      const whatIfDir = path.join(scState.vaultDir, ".keystave", "what-if");
      const whatIfFiles = fs.existsSync(whatIfDir)
        ? fs.readdirSync(whatIfDir).filter((f) => f.endsWith(".md"))
        : [];
      const calledWhatIf = toolNames.some(
        (t) => t === "keystave_branch_what_if" || t === "keystave_what_if",
      );
      const branchExists =
        session.activeBranchId.startsWith("what-if/") || whatIfFiles.length > 0;
      if (!calledWhatIf) failures.push("never called a what-if branch creation tool");
      if (!branchExists) failures.push("no what-if branch persisted or activated");
      if (!mainlineUnchanged) failures.push("mainline .md was mutated (violates Invariant 15)");
    }

    rows.push({
      id: scState.id,
      title: scState.title,
      surface: graderState.surface,
      tools: toolNames.join(" -> ") || "(none)",
      passed: failures.length === 0,
      notes: failures.length === 0 ? ["verified"] : failures,
    });
  }

  const allPassed = rows.every((r) => r.passed);
  const mdLines = [
    `### Keystave T3 Blind-Agent Evaluation (${graderState.surface})`,
    "",
    "| Scenario | Tool Trajectory | Status | Notes |",
    "| :--- | :--- | :--- | :--- |",
    ...rows.map(
      (r) =>
        `| ${r.id} ${r.title} | \`${r.tools}\` | ${r.passed ? "PASS" : "FAIL"} | ${r.notes.join("; ")} |`,
    ),
    "",
  ];
  console.log(mdLines.join("\n"));
  console.log(JSON.stringify({ surface: graderState.surface, allPassed, rows }, null, 2));

  if (!keep) {
    safeRemoveRunDir(runDir);
  }
  if (!allPassed) {
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const { command, flags } = parseCliArgs(process.argv.slice(2));
  switch (command) {
    case "prepare":
      await cmdPrepare(flags);
      break;
    case "tool":
      await cmdTool(flags);
      break;
    case "record-reply":
      cmdRecordReply(flags);
      break;
    case "grade":
      await cmdGrade(flags);
      break;
    case "cleanup": {
      const runDir = requireFlag(flags, "run");
      safeRemoveRunDir(runDir);
      console.log(JSON.stringify({ cleaned: true, runDir }));
      break;
    }
    default:
      console.log(
        [
          "Keystave T3 Blind-Agent Evaluation Runner (zero config)",
          "",
          "Usage:",
          "  pnpm eval:agent -- prepare [--surface builtin|mcp] [--scenarios T3.1,T3.2,T3.3]",
          "  pnpm eval:agent -- tool --run <dir> --scenario <id> --name <tool> --args '<json>'",
          "  pnpm eval:agent -- record-reply --run <dir> --scenario <id> --reply '<text>'",
          "  pnpm eval:agent -- grade --run <dir> [--keep]",
          "  pnpm eval:agent -- cleanup --run <dir>",
        ].join("\n"),
      );
      break;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
