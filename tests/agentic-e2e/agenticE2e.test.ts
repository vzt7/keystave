// Full-stack Agentic E2E suite for Keystave (`KeystavePiAgentRuntime` <-> `agent_ipc_stdio` <-> `Vault`).
//
// Mode A (`KEYSTAVE_E2E_MODE=deterministic`, or default):
//   Always runs in CI across Linux, macOS, and Windows against a local SSE mock server speaking
//   both OpenAI `/v1/chat/completions` and Anthropic `/v1/messages`, exercising real Rust IPC,
//   Markdown AST weaving, SQLite FTS5/graph sync, permission gates, what-if sandbox isolation,
//   session persistence, and byte-exact `keystave_undo`.
//
// Mode B (`KEYSTAVE_E2E_MODE=live`, or auto-enabled when live env vars are present):
//   Connects `KeystavePiAgentRuntime` to a user-configured live LLM endpoint via environment
//   variables (`KEYSTAVE_E2E_PROVIDER`, `KEYSTAVE_E2E_MODEL`, `KEYSTAVE_E2E_BASE_URL`,
//   `KEYSTAVE_E2E_API_KEY`, with `OPENCODE_*` / `OPENAI_*` / `ANTHROPIC_*` fallbacks) and grades
//   multi-turn natural-language tool trajectories against deterministic graph invariants.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  KeystavePiAgentRuntime,
  type KeystavePiHostAdapter,
  type PiConversationSummary,
  type PiLlmApi,
  type PiLlmStreamOutcome,
  type PiProviderKind,
  type PiRuntimeVaultContext,
  type PiSessionStore,
  type PiToolConfirmation,
} from "../../apps/desktop/src/piAgentRuntime.ts";
import { createSseParser } from "../../apps/desktop/src/piLlmStream.ts";
import type { NavigateAction } from "../../apps/desktop/src/piUserActions.ts";

type SessionMessages = Awaited<ReturnType<PiSessionStore["load"]>>;

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../..");
const DATASETS_DIR = path.join(REPO_ROOT, "tests", "datasets");
const DESKTOP_DIR = path.join(REPO_ROOT, "apps", "desktop");

// ── Repository `.env` Loader (non-overriding) ──

function applyDotEnvContent(
  raw: string,
  targetEnv: Record<string, string | undefined>,
): void {
  const normalized = raw.replace(/^\uFEFF/, "");
  for (const rawLine of normalized.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const withoutExport = trimmed.startsWith("export ") ? trimmed.slice(7).trimStart() : trimmed;
    const eqIndex = withoutExport.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = withoutExport.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let value = withoutExport.slice(eqIndex + 1).trim();
    if (value.startsWith('"')) {
      const match = /^"((?:[^"\\]|\\.)*)"(?:\s*(?:#.*)?)?$/.exec(value);
      value = match
        ? match[1]
            .replace(/\\n/g, "\n")
            .replace(/\\r/g, "\r")
            .replace(/\\t/g, "\t")
            .replace(/\\"/g, '"')
            .replace(/\\\\/g, "\\")
        : value.replace(/\s+#.*$/, "").trim();
    } else if (value.startsWith("'")) {
      const match = /^'([^']*)'(?:\s*(?:#.*)?)?$/.exec(value);
      value = match ? match[1] : value.replace(/\s+#.*$/, "").trim();
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }

    if (targetEnv[key] === undefined) {
      targetEnv[key] = value;
    }
  }
}

function loadRepoDotEnv(dotEnvPath = path.join(REPO_ROOT, ".env")): void {
  if (!fs.existsSync(dotEnvPath)) return;
  applyDotEnvContent(fs.readFileSync(dotEnvPath, "utf8"), process.env);
}

loadRepoDotEnv();

// ── Binary Discovery & On-Demand Build ──

let cachedBridgeBin: string | null = null;

function resolveAgentIpcBin(): string {
  if (cachedBridgeBin && fs.existsSync(cachedBridgeBin)) {
    return cachedBridgeBin;
  }
  const envBin = process.env.KEYSTAVE_AGENT_IPC_BIN?.trim();
  if (envBin && fs.existsSync(envBin)) {
    cachedBridgeBin = envBin;
    return envBin;
  }

  const exeName = process.platform === "win32" ? "agent_ipc_stdio.exe" : "agent_ipc_stdio";
  const debugBin = path.join(REPO_ROOT, "target", "debug", "examples", exeName);
  const releaseBin = path.join(REPO_ROOT, "target", "release", "examples", exeName);
  if (fs.existsSync(debugBin)) {
    cachedBridgeBin = debugBin;
    return debugBin;
  }
  if (fs.existsSync(releaseBin)) {
    cachedBridgeBin = releaseBin;
    return releaseBin;
  }

  // Ensure `apps/desktop/dist/index.html` exists before compiling `keystave-desktop-tauri` (`PIT-01`).
  const distIndex = path.join(DESKTOP_DIR, "dist", "index.html");
  if (!fs.existsSync(distIndex)) {
    const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
    execFileSync(pnpmCmd, ["--filter", "@keystave/desktop", "run", "build"], {
      cwd: REPO_ROOT,
      stdio: "inherit",
    });
  }

  const buildEnv: NodeJS.ProcessEnv = { ...process.env };
  if (process.platform === "darwin" && !buildEnv.SDKROOT) {
    try {
      buildEnv.SDKROOT = execFileSync("xcrun", ["--sdk", "macosx", "--show-sdk-path"], {
        encoding: "utf8",
      }).trim();
    } catch {
      // Default toolchain SDK applies when xcrun is unavailable.
    }
  }

  execFileSync("cargo", ["build", "-p", "keystave-desktop-tauri", "--example", "agent_ipc_stdio"], {
    cwd: REPO_ROOT,
    env: buildEnv,
    stdio: "inherit",
  });
  assert.ok(fs.existsSync(debugBin), `expected compiled bridge binary at ${debugBin}`);
  cachedBridgeBin = debugBin;
  return debugBin;
}

// ── Dataset Seeding Helper ──

interface SeedOptions {
  datasetId: string;
  vaultName?: string;
  mode?: string;
}

function copyDirRecursive(src: string, dst: string): void {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(from, to);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

function resolvePhysicalVaultPath(vaultDir: string, relPath: string): string {
  const normalized = relPath.replace(/\\/g, "/");
  if (normalized.startsWith("cases/") || normalized.startsWith("principles/")) {
    return path.join(vaultDir, ".keystave", ...normalized.split("/"));
  }
  if (normalized.startsWith("sources/")) {
    return path.join(vaultDir, ...normalized.slice("sources/".length).split("/"));
  }
  return path.join(vaultDir, ...normalized.split("/"));
}

function createSeededTempVault(opts: SeedOptions): {
  tempRoot: string;
  vaultDir: string;
  mode: string;
  customModesDir: string | null;
  cleanup: () => void;
} {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(DATASETS_DIR, "manifest.json"), "utf8"),
  ) as {
    datasets: Array<{ id: string; name: string; primary_mode: string }>;
  };
  const meta = manifest.datasets.find((d) => d.id === opts.datasetId);
  assert.ok(meta, `unknown dataset '${opts.datasetId}' in manifest.json`);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `ks-agentic-e2e-${opts.datasetId}-`));
  const vaultDir = path.join(tempRoot, "vault");
  const ksDir = path.join(vaultDir, ".keystave");
  fs.mkdirSync(ksDir, { recursive: true });

  const dsRoot = path.join(DATASETS_DIR, opts.datasetId);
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
  const dsModes = path.join(dsRoot, "modes");

  return {
    tempRoot,
    vaultDir,
    mode: opts.mode ?? meta.primary_mode,
    customModesDir: fs.existsSync(dsModes) ? dsModes : null,
    cleanup: () => {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    },
  };
}

// ── File-Backed Session Store (mirrors `agent_sessions.rs`) ──

function createFileSessionStore(sessionsRoot: string): PiSessionStore {
  const fileFor = (projectId: string, branchId: string, conversationId: string) => {
    const safeProj = encodeURIComponent(projectId || "default");
    const safeBranch = encodeURIComponent(branchId || "main");
    const safeConv = conversationId.replace(/[^A-Za-z0-9_-]/g, "_");
    return path.join(sessionsRoot, safeProj, safeBranch, `${safeConv}.json`);
  };

  return {
    async load(projectId, branchId, conversationId): Promise<SessionMessages> {
      const target = fileFor(projectId, branchId, conversationId);
      if (!fs.existsSync(target)) return [];
      const parsed = JSON.parse(fs.readFileSync(target, "utf8")) as { messages?: SessionMessages };
      return Array.isArray(parsed.messages) ? parsed.messages : [];
    },
    async save(projectId, branchId, conversationId, messages, title): Promise<void> {
      const target = fileFor(projectId, branchId, conversationId);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      let existingTitle = "";
      if (fs.existsSync(target)) {
        try {
          existingTitle = String(JSON.parse(fs.readFileSync(target, "utf8")).title ?? "");
        } catch {
          existingTitle = "";
        }
      }
      fs.writeFileSync(
        target,
        JSON.stringify(
          {
            id: conversationId,
            title: title ?? existingTitle,
            updatedAtMs: Date.now(),
            messages,
          },
          null,
          2,
        ),
        "utf8",
      );
    },
    async list(projectId, branchId): Promise<PiConversationSummary[]> {
      const dir = path.dirname(fileFor(projectId, branchId, "default"));
      if (!fs.existsSync(dir)) return [];
      const out: PiConversationSummary[] = [];
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith(".json")) continue;
        const raw = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as {
          id?: string;
          title?: string;
          updatedAtMs?: number;
        };
        out.push({
          id: raw.id ?? name.slice(0, -5),
          title: raw.title ?? "",
          updatedAtMs: raw.updatedAtMs ?? 0,
        });
      }
      return out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    },
    async remove(projectId, branchId, conversationId): Promise<void> {
      const target = fileFor(projectId, branchId, conversationId);
      fs.rmSync(target, { force: true });
    },
  };
}

// ── Host-Side BYOK Relay (mirrors `byok_proxy.rs`: API key stays in host closure, never in runtime config) ──

interface HostRelayCredentials {
  baseUrl: string;
  apiKey: string;
}

function buildProviderEndpointUrl(api: PiLlmApi, baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (api === "openai_chat") {
    return `${base}/chat/completions`;
  }
  if (base.endsWith("/messages")) return base;
  if (base.endsWith("/v1")) return `${base}/messages`;
  return `${base}/v1/messages`;
}

function createHostRelay(getCreds: () => HostRelayCredentials) {
  return async (
    api: PiLlmApi,
    body: unknown,
    onData: (data: string) => void,
    signal?: AbortSignal,
  ): Promise<PiLlmStreamOutcome> => {
    const { baseUrl, apiKey } = getCreds();
    const url = buildProviderEndpointUrl(api, baseUrl);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    };
    if (api === "anthropic_messages") {
      if (apiKey) headers["x-api-key"] = apiKey;
      headers["anthropic-version"] = "2023-06-01";
    } else if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const resp = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
    const contentType = resp.headers.get("content-type") ?? "";
    if (!resp.ok || !contentType.includes("text/event-stream") || !resp.body) {
      const rawText = await resp.text();
      let parsed: unknown = rawText;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        // Keep plain text body when non-JSON.
      }
      return { status: resp.status, body: parsed };
    }

    const parser = createSseParser(onData);
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.end();
    return { status: resp.status, body: null };
  };
}

// ── Headless Workbench Host Bridge (`agent_ipc_stdio` subprocess) ──

class HeadlessWorkbenchHost {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<
    number,
    { resolve: (data: any) => void; reject: (err: Error) => void }
  >();
  private nextId = 1;
  public snap: any = null;
  public focusedNodeId: string | null = null;
  public pinnedNodeIds: string[] = [];
  public readonly sessionStore: PiSessionStore;
  private creds: HostRelayCredentials = { baseUrl: "http://127.0.0.1:11434/v1", apiKey: "" };

  private constructor(child: ChildProcessWithoutNullStreams, sessionsRoot: string) {
    this.child = child;
    this.sessionStore = createFileSessionStore(sessionsRoot);

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: { id: number; ok: boolean; data?: any; error?: string };
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      if (msg.ok) {
        waiter.resolve(msg.data);
      } else {
        waiter.reject(new Error(msg.error ?? "IPC command failed"));
      }
    });

    let stderrBuf = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
    });

    child.on("exit", (code) => {
      for (const [, waiter] of this.pending) {
        const detail = stderrBuf.trim() ? `: ${stderrBuf.trim()}` : "";
        waiter.reject(new Error(`agent_ipc_stdio exited unexpectedly with code ${code}${detail}`));
      }
      this.pending.clear();
    });
  }

  public static async start(
    vaultDir: string,
    tempRoot: string,
    initOpts?: { mode?: string; customModesDir?: string | null },
  ): Promise<HeadlessWorkbenchHost> {
    const bin = resolveAgentIpcBin();
    const child = spawn(bin, ["--vault", vaultDir], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        KEYSTAVE_HOME: path.join(tempRoot, "ks-home"),
        KEYSTAVE_WORKSPACE_POINTER_FILE: path.join(tempRoot, "workspace_path"),
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const host = new HeadlessWorkbenchHost(child, path.join(tempRoot, "agent-sessions"));
    await host.ipc("snapshot_state", {});
    if (initOpts?.customModesDir) {
      copyDirRecursive(initOpts.customModesDir, path.join(vaultDir, ".keystave", "modes"));
      await host.ipc("rebuild_active_vault_index", {});
    }
    if (initOpts?.mode) {
      await host.ipc("set_active_project_mode", { mode: initOpts.mode });
    }
    return host;
  }

  public setRelayCredentials(baseUrl: string, apiKey: string): void {
    this.creds = { baseUrl, apiKey };
  }

  public async ipc(command: string, payload: Record<string, unknown> = {}): Promise<any> {
    const id = this.nextId++;
    const raw = await new Promise<any>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(`${JSON.stringify({ id, command, payload })}\n`);
    });
    if (raw && typeof raw === "object" && "snapshot" in raw && raw.snapshot) {
      this.snap = raw.snapshot;
    } else if (raw && typeof raw === "object" && "active_project_id" in raw) {
      this.snap = raw;
    }
    if (raw && typeof raw === "object" && typeof raw.error === "string" && raw.error.length > 0) {
      throw new Error(raw.error);
    }
    return raw;
  }

  public createAdapter(): KeystavePiHostAdapter {
    const cleanId = (id: string) => id.replace(/^#/, "");
    return {
      relayLlmStream: createHostRelay(() => this.creds),
      sessionStore: this.sessionStore,
      callTool: async (tool, args) => {
        const raw = await this.ipc("agent_tool_call", { tool, arguments: args });
        return raw?.result ?? raw;
      },
      runCommand: async (command, payload) => {
        await this.ipc(command, payload);
      },
      upsertWhatIfNode: async (step) => {
        await this.ipc("upsert_what_if_node", { ...step });
      },
      navigate: async (action: NavigateAction, value: string) => {
        switch (action) {
          case "open_document":
            await this.ipc("open_markdown_file", { rel_path: value });
            break;
          case "focus_node":
            this.focusedNodeId = cleanId(value);
            break;
          case "set_time_slice":
            await this.ipc("set_scrubber_timestamp", {
              timestamp: value.toUpperCase() === "LIVE" ? null : value,
            });
            break;
          case "highlight_entity":
            await this.ipc("highlight_entity_thread", {
              entity: value.toUpperCase() === "NONE" ? null : value.replace(/^@/, ""),
            });
            break;
          case "switch_branch":
            await this.ipc("set_active_branch", {
              branch_id: value,
              show_what_if_overlay: true,
            });
            break;
          case "set_view":
            await this.ipc("set_viewport_dimension", { dimension: value });
            break;
        }
      },
      getVaultContext: (): PiRuntimeVaultContext => {
        const snap = this.snap ?? {};
        const projects: any[] = snap.projects ?? [];
        const activeProj =
          projects.find((p) => p.project_id === snap.active_project_id) ?? projects[0];
        const entityNames: string[] = snap.entity_names ?? [];
        return {
          project_id: snap.active_project_id ?? "default",
          project_name: activeProj?.name ?? "Keystave Vault",
          project_mode: activeProj?.mode ?? "decision_os",
          active_file_path: snap.active_file_path ?? "cases/index.md",
          active_branch_id: snap.active_branch_id ?? "main",
          scrubber_timestamp: snap.scrubber_timestamp ?? null,
          highlighted_entity: snap.highlighted_entity ?? null,
          focused_node_id: this.focusedNodeId,
          pinned_node_ids: this.pinnedNodeIds.slice(),
          nodes: (snap.scene?.nodes ?? []).map((n: any) => ({
            node_id: n.node_id,
            branch_id: n.branch_id,
            case_id: n.case_id,
            tier: n.tier,
            kind: n.kind,
            class: n.class,
            maturity: n.maturity,
            rank: n.rank,
            status: n.status,
            event_time: n.event_time ?? null,
            recorded_at: n.recorded_at ?? "",
            invalidated_at: n.invalidated_at ?? null,
            content: n.content ?? "",
            entities: entityNames.filter((e) => String(n.content ?? "").includes(e)),
            sources: n.sources ?? [],
            line_number: n.line_number ?? 0,
          })),
          edges: (snap.scene?.edges ?? []).map((e: any) => ({
            source_id: e.source_id,
            target_id: e.target_id,
            branch_id: e.branch_id,
            polarity: e.polarity,
            relation: e.relation,
          })),
        };
      },
      executeUpsert: async (rawText, caseId) => {
        const beforeIds = new Set(
          (this.snap?.scene?.nodes ?? []).map((n: any) => String(n.node_id).replace(/^#/, "")),
        );
        const snap = await this.ipc("submit_cmd_k_dump", {
          raw_text: rawText.trim(),
          ...(caseId?.trim() ? { case_id: caseId.trim() } : {}),
        });
        const added = (snap.scene?.nodes ?? [])
          .map((n: any) => ({
            id: String(n.node_id).replace(/^#/, ""),
            kind: String(n.kind ?? "fact"),
          }))
          .filter((n: { id: string }) => !beforeIds.has(n.id));
        const newest = added.at(-1);
        const latestMut = snap.overview?.recent_mutations?.[0];
        return {
          node_id: newest?.id ?? null,
          kind: newest?.kind ?? null,
          file_path: snap.active_file_path,
          markdown_line: `+ ${rawText.trim()}`,
          mutation_id: latestMut?.mutation_id,
        };
      },
      executeWhatIfBranch: async (params) => {
        const cleanSlug = params.branch_slug.replace(/^what-if\//i, "");
        await this.ipc("create_what_if_branch", {
          branch_slug: cleanSlug,
          pivot_node_id: params.pivot_node_id,
          title: params.title || cleanSlug,
          hypothesis: params.hypothesis,
          decision_content: params.decision_content,
        });
        return {
          branch_id: `what-if/${cleanSlug}`,
          pivot_node_id: params.pivot_node_id,
          title: params.title,
          hypothesis: params.hypothesis,
          decision_content: params.decision_content,
        };
      },
      executeDistillPrinciple: async (params) => {
        const snap = await this.ipc("distill_principle", {
          title: params.title,
          content: params.content,
          linked_nodes: params.derived_from,
        });
        const latestMut = snap.overview?.recent_mutations?.[0];
        const m = String(latestMut?.summary ?? "").match(/#(p-[A-Za-z0-9_-]+)/);
        return {
          principle_id: m?.[1] ?? null,
          title: params.title,
          content: params.content,
          derived_from: params.derived_from,
        };
      },
    };
  }

  public async close(): Promise<void> {
    if (this.child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      this.child.once("exit", () => resolve());
      this.child.stdin.end();
      setTimeout(() => {
        if (this.child.exitCode === null) this.child.kill();
      }, 1500).unref();
    });
  }
}

// ── Mock OpenAI & Anthropic SSE Server Helpers (Mode A) ──

interface RecordedLlmRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}

type MockSseResponder = (req: RecordedLlmRequest, callIndex: number) => string[];

function openAiSseChunks(opts: {
  reasoning?: string;
  text?: string;
  toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
}): string[] {
  const events: string[] = [];
  if (opts.reasoning) {
    const mid = Math.max(1, Math.floor(opts.reasoning.length / 2));
    for (const part of [opts.reasoning.slice(0, mid), opts.reasoning.slice(mid)]) {
      if (!part) continue;
      events.push(
        `data: ${JSON.stringify({
          id: "chatcmpl-mock",
          choices: [{ index: 0, delta: { reasoning_content: part }, finish_reason: null }],
        })}\n\n`,
      );
    }
  }
  if (opts.toolCalls && opts.toolCalls.length > 0) {
    opts.toolCalls.forEach((tc, idx) => {
      const serialized = JSON.stringify(tc.args);
      const splitAt = Math.max(1, Math.floor(serialized.length / 2));
      events.push(
        `data: ${JSON.stringify({
          id: "chatcmpl-mock",
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: idx,
                    id: tc.id,
                    type: "function",
                    function: { name: tc.name, arguments: serialized.slice(0, splitAt) },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        })}\n\n`,
      );
      if (serialized.slice(splitAt)) {
        events.push(
          `data: ${JSON.stringify({
            id: "chatcmpl-mock",
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [{ index: idx, function: { arguments: serialized.slice(splitAt) } }],
                },
                finish_reason: null,
              },
            ],
          })}\n\n`,
        );
      }
    });
    events.push(
      `data: ${JSON.stringify({
        id: "chatcmpl-mock",
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        usage: { prompt_tokens: 120, completion_tokens: 48 },
      })}\n\n`,
    );
  } else {
    const text = opts.text ?? "";
    const mid = Math.max(1, Math.floor(text.length / 2));
    for (const part of [text.slice(0, mid), text.slice(mid)]) {
      if (!part) continue;
      events.push(
        `data: ${JSON.stringify({
          id: "chatcmpl-mock",
          choices: [{ index: 0, delta: { content: part }, finish_reason: null }],
        })}\n\n`,
      );
    }
    events.push(
      `data: ${JSON.stringify({
        id: "chatcmpl-mock",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 140, completion_tokens: 36 },
      })}\n\n`,
    );
  }
  events.push("data: [DONE]\n\n");
  return events;
}

function anthropicSseChunks(opts: {
  thinking?: string;
  text?: string;
  toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
}): string[] {
  const events: string[] = [];
  events.push(
    `event: message_start\ndata: ${JSON.stringify({
      type: "message_start",
      message: { id: "msg_mock", role: "assistant", usage: { input_tokens: 110, output_tokens: 1 } },
    })}\n\n`,
  );
  let blockIdx = 0;
  if (opts.thinking) {
    events.push(
      `event: content_block_start\ndata: ${JSON.stringify({
        type: "content_block_start",
        index: blockIdx,
        content_block: { type: "thinking", thinking: "" },
      })}\n\n`,
    );
    events.push(
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: "content_block_delta",
        index: blockIdx,
        delta: { type: "thinking_delta", thinking: opts.thinking },
      })}\n\n`,
    );
    events.push(
      `event: content_block_stop\ndata: ${JSON.stringify({
        type: "content_block_stop",
        index: blockIdx,
      })}\n\n`,
    );
    blockIdx += 1;
  }
  if (opts.text) {
    events.push(
      `event: content_block_start\ndata: ${JSON.stringify({
        type: "content_block_start",
        index: blockIdx,
        content_block: { type: "text", text: "" },
      })}\n\n`,
    );
    events.push(
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: "content_block_delta",
        index: blockIdx,
        delta: { type: "text_delta", text: opts.text },
      })}\n\n`,
    );
    events.push(
      `event: content_block_stop\ndata: ${JSON.stringify({
        type: "content_block_stop",
        index: blockIdx,
      })}\n\n`,
    );
    blockIdx += 1;
  }
  if (opts.toolCalls && opts.toolCalls.length > 0) {
    for (const tc of opts.toolCalls) {
      const rawJson = JSON.stringify(tc.args);
      const half = Math.max(1, Math.floor(rawJson.length / 2));
      events.push(
        `event: content_block_start\ndata: ${JSON.stringify({
          type: "content_block_start",
          index: blockIdx,
          content_block: { type: "tool_use", id: tc.id, name: tc.name, input: {} },
        })}\n\n`,
      );
      for (const slice of [rawJson.slice(0, half), rawJson.slice(half)]) {
        if (!slice) continue;
        events.push(
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: "content_block_delta",
            index: blockIdx,
            delta: { type: "input_json_delta", partial_json: slice },
          })}\n\n`,
        );
      }
      events.push(
        `event: content_block_stop\ndata: ${JSON.stringify({
          type: "content_block_stop",
          index: blockIdx,
        })}\n\n`,
      );
      blockIdx += 1;
    }
  }
  const stopReason = opts.toolCalls && opts.toolCalls.length > 0 ? "tool_use" : "end_turn";
  events.push(
    `event: message_delta\ndata: ${JSON.stringify({
      type: "message_delta",
      delta: { stop_reason: stopReason },
      usage: { output_tokens: 52 },
    })}\n\n`,
  );
  events.push(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
  return events;
}

async function startMockSseServer(responder: MockSseResponder): Promise<{
  baseUrl: string;
  requests: RecordedLlmRequest[];
  close: () => Promise<void>;
}> {
  const requests: RecordedLlmRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const parsed = raw ? JSON.parse(raw) : {};
      const record: RecordedLlmRequest = {
        method: req.method ?? "POST",
        url: req.url ?? "/",
        headers: req.headers,
        body: parsed,
      };
      const idx = requests.length;
      requests.push(record);
      try {
        const sseEvents = responder(record, idx);
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        for (const ev of sseEvents) {
          res.write(ev);
        }
        res.end();
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: err instanceof Error ? err.message : String(err) } }));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("applyDotEnvContent loads .env entries without overriding explicit env vars", () => {
  const env: Record<string, string | undefined> = {
    KEYSTAVE_E2E_MODE: "deterministic",
    KEYSTAVE_E2E_API_KEY: "",
  };
  applyDotEnvContent(
    [
      "\uFEFF# leading comment",
      "export KEYSTAVE_E2E_MODE=live",
      "KEYSTAVE_E2E_PROVIDER='anthropic'",
      'KEYSTAVE_E2E_MODEL="claude-sonnet-4-5" # inline comment',
      "KEYSTAVE_E2E_BASE_URL=https://api.anthropic.com  # trailing comment",
      "KEYSTAVE_E2E_API_KEY=should-not-override-empty-explicit",
      "OPENAI_API_KEY=sk-from-dotenv",
    ].join("\n"),
    env,
  );
  assert.equal(env.KEYSTAVE_E2E_MODE, "deterministic");
  assert.equal(env.KEYSTAVE_E2E_API_KEY, "");
  assert.equal(env.KEYSTAVE_E2E_PROVIDER, "anthropic");
  assert.equal(env.KEYSTAVE_E2E_MODEL, "claude-sonnet-4-5");
  assert.equal(env.KEYSTAVE_E2E_BASE_URL, "https://api.anthropic.com");
  assert.equal(env.OPENAI_API_KEY, "sk-from-dotenv");
});

// ── Mode Selection & Live Env Config Resolution ──

const E2E_MODE = (process.env.KEYSTAVE_E2E_MODE ?? "auto").trim().toLowerCase();
const RUN_DETERMINISTIC = E2E_MODE !== "live";
const ALLOW_LIVE = E2E_MODE !== "deterministic";

interface LiveLlmConfig {
  provider: PiProviderKind;
  model: string;
  baseUrl: string;
  apiKey: string;
}

function normalizeOpenCodeModelId(raw: string): string {
  return raw.trim().replace(/^opencode\//i, "");
}

function resolveLiveLlmConfig(
  env: Record<string, string | undefined> = process.env,
): LiveLlmConfig | null {
  const explicitProvider = env.KEYSTAVE_E2E_PROVIDER?.trim().toLowerCase();
  const explicitModel = env.KEYSTAVE_E2E_MODEL?.trim();
  const explicitBaseUrl = env.KEYSTAVE_E2E_BASE_URL?.trim();
  const explicitApiKey = env.KEYSTAVE_E2E_API_KEY?.trim();
  const openCodeKey = env.OPENCODE_API_KEY?.trim() || "";
  const openCodeBase = env.OPENCODE_BASE_URL?.trim() || "";
  const openCodeModel = env.OPENCODE_MODEL?.trim() || "";

  if (
    explicitProvider === "opencode" ||
    (!explicitProvider && !explicitApiKey && Boolean(openCodeKey))
  ) {
    const apiKey = explicitApiKey || openCodeKey;
    if (!apiKey) return null;
    const model = normalizeOpenCodeModelId(explicitModel || openCodeModel || "big-pickle");
    const baseUrl = explicitBaseUrl || openCodeBase || "https://opencode.ai/zen/v1";
    const provider: PiProviderKind = /^claude-/i.test(model) ? "anthropic" : "openai-compatible";
    return { provider, model, baseUrl, apiKey };
  }

  if (explicitProvider === "anthropic" || (!explicitProvider && env.ANTHROPIC_API_KEY?.trim())) {
    const anthropicKey = env.ANTHROPIC_API_KEY?.trim() || "";
    const useOpenCodeFallback =
      explicitProvider === "anthropic" && !explicitApiKey && !anthropicKey && Boolean(openCodeKey);
    const apiKey = explicitApiKey || anthropicKey || (useOpenCodeFallback ? openCodeKey : "");
    if (!apiKey) return null;
    const rawModel =
      explicitModel ||
      env.ANTHROPIC_MODEL?.trim() ||
      (useOpenCodeFallback ? openCodeModel : "") ||
      "claude-sonnet-4-5";
    return {
      provider: "anthropic",
      model: useOpenCodeFallback ? normalizeOpenCodeModelId(rawModel) : rawModel,
      baseUrl:
        explicitBaseUrl ||
        env.ANTHROPIC_BASE_URL?.trim() ||
        (useOpenCodeFallback ? openCodeBase || "https://opencode.ai/zen/v1" : "https://api.anthropic.com"),
      apiKey,
    };
  }

  const openAiDirectKey = env.OPENAI_API_KEY?.trim() || "";
  const useOpenCodeCompatFallback =
    Boolean(explicitProvider) && !explicitApiKey && !openAiDirectKey && Boolean(openCodeKey);
  const openAiKey =
    explicitApiKey || openAiDirectKey || (useOpenCodeCompatFallback ? openCodeKey : "");
  const openAiBase =
    explicitBaseUrl ||
    env.OPENAI_BASE_URL?.trim() ||
    (useOpenCodeCompatFallback ? openCodeBase || "https://opencode.ai/zen/v1" : "");
  const openAiRawModel =
    explicitModel ||
    env.OPENAI_MODEL?.trim() ||
    (useOpenCodeCompatFallback ? openCodeModel || "big-pickle" : "");
  const openAiModel = useOpenCodeCompatFallback
    ? normalizeOpenCodeModelId(openAiRawModel)
    : openAiRawModel;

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

test("resolveLiveLlmConfig supports OpenCode Zen/Go, opencode/ prefix stripping, and Claude routing", () => {
  // Default OpenCode Zen `/chat/completions` resolution
  assert.deepEqual(resolveLiveLlmConfig({ OPENCODE_API_KEY: "oc-tok-1" }), {
    provider: "openai-compatible",
    model: "big-pickle",
    baseUrl: "https://opencode.ai/zen/v1",
    apiKey: "oc-tok-1",
  });

  // `opencode/<model>` prefix stripped + OpenCode Go custom base URL
  assert.deepEqual(
    resolveLiveLlmConfig({
      OPENCODE_API_KEY: "oc-tok-2",
      OPENCODE_MODEL: "opencode/kimi-k2.5",
      OPENCODE_BASE_URL: "https://opencode.ai/zen/go/v1",
    }),
    {
      provider: "openai-compatible",
      model: "kimi-k2.5",
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiKey: "oc-tok-2",
    },
  );

  // Claude models on OpenCode Zen automatically route to Anthropic `/messages` (`x-api-key`)
  assert.deepEqual(
    resolveLiveLlmConfig({
      OPENCODE_API_KEY: "oc-tok-3",
      OPENCODE_MODEL: "opencode/claude-sonnet-4-5",
    }),
    {
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      baseUrl: "https://opencode.ai/zen/v1",
      apiKey: "oc-tok-3",
    },
  );

  // Explicit `KEYSTAVE_E2E_PROVIDER=openai-compatible` overrides auto-anthropic routing when desired
  assert.deepEqual(
    resolveLiveLlmConfig({
      KEYSTAVE_E2E_PROVIDER: "openai-compatible",
      OPENCODE_API_KEY: "oc-tok-4",
      OPENCODE_MODEL: "claude-sonnet-4-5",
    }),
    {
      provider: "openai-compatible",
      model: "claude-sonnet-4-5",
      baseUrl: "https://opencode.ai/zen/v1",
      apiKey: "oc-tok-4",
    },
  );
});

// ══════════════════════════════════════════════════════════════════════════════
// MODE A: Deterministic Full-Stack Agentic E2E Tests (Zero External API Needed)
// ══════════════════════════════════════════════════════════════════════════════

test(
  "Mode A.1: OpenAI SSE multi-step source extraction, causal invalidation & confirmed byte-exact undo",
  { skip: !RUN_DETERMINISTIC },
  async () => {
    const { tempRoot, vaultDir, mode: dsMode, customModesDir, cleanup } = createSeededTempVault({
      datasetId: "ds-adr-incident",
    });
    const host = await HeadlessWorkbenchHost.start(vaultDir, tempRoot, {
      mode: dsMode,
      customModesDir,
    });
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
            reasoning: "Weave #f-108 citing the transcript, then falsify #h-202 so #d-403 turns stale while revalidated #d-401 stays active.",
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
                      content: "Idle pooled connections leaked unfinalized prepared statements (missing sqlite3_reset), pinning WAL snapshots",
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
        "Read sources/2026-09-11-oncall-transcript.md, add #f-108, and falsify #d-402.",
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

      // Turn 2: Undo the 2 mutations (`invalidate` then `upsert`) gated by `confirm_risky` (`destructive`)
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
      await host.close();
      cleanup();
    }
  },
);

test(
  "Mode A.2: Permission gate refuses declined writes under confirm_writes and blocks writes under read_only",
  { skip: !RUN_DETERMINISTIC },
  async () => {
    const { tempRoot, vaultDir, cleanup } = createSeededTempVault({
      datasetId: "ds-adr-incident",
    });
    const host = await HeadlessWorkbenchHost.start(vaultDir, tempRoot);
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
      await host.close();
      cleanup();
    }
  },
);

test(
  "Mode A.3: Anthropic SSE + bi-temporal slice + what-if SQLite sandbox isolation + session persistence",
  { skip: !RUN_DETERMINISTIC },
  async () => {
    const { tempRoot, vaultDir, cleanup } = createSeededTempVault({
      datasetId: "ds-venture-bitemporal",
    });
    const host = await HeadlessWorkbenchHost.start(vaultDir, tempRoot);
    const caseRelPath = "cases/2026-cobalt-supplier-hedge.md";
    const caseAbsPath = resolvePhysicalVaultPath(vaultDir, caseRelPath);
    const mainlineBefore = fs.readFileSync(caseAbsPath);

    await host.ipc("open_markdown_file", { rel_path: caseRelPath });

    const mockAnthropic = await startMockSseServer((req, idx) => {
      assert.equal(req.url, "/v1/messages");
      assert.equal(req.headers["x-api-key"], "sk-ant-e2e-secret");
      assert.equal(req.headers["anthropic-version"], "2023-06-01");

      if (idx === 0) {
        return anthropicSseChunks({
          thinking: "Check March 2026 bi-temporal visibility first, then fork a what-if branch from #v-401.",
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
      // then add a sandbox node via `keystave_upsert`.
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
      const runtime = new KeystavePiAgentRuntime(host.createAdapter());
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
      assert.equal("apiKey" in (runtime.getEndpointConfig() as unknown as Record<string, unknown>), false);

      const turn1 = await runtime.runPrompt(
        "Audit the hedge as of 2026-03-15 and open what-if/escrow-tranche from #v-401.",
        { lang: "en" },
      );
      assert.equal(turn1.errorMessage, undefined);
      assert.equal(host.snap.active_branch_id, "what-if/escrow-tranche");
      assert.deepEqual(fs.readFileSync(caseAbsPath), mainlineBefore);

      // Sync session to `what-if/escrow-tranche` and verify conversation forked from `main`
      const syncInfo = runtime.syncSessionBranch(host.snap.active_project_id, "what-if/escrow-tranche");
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
      const wiNodeIds = (host.snap.scene.nodes as any[]).map((n) => String(n.node_id).replace(/^#/, ""));
      assert.ok(wiNodeIds.includes("wi-step-202"), `expected wi-step-202 in scene: ${wiNodeIds.join(",")}`);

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
      await host.close();
      cleanup();
    }
  },
);

// ══════════════════════════════════════════════════════════════════════════════
// MODE B: Live Env-Configured LLM Agentic Evaluation (Skips Cleanly Without Env)
// ══════════════════════════════════════════════════════════════════════════════

interface LiveEvalRow {
  scenario: string;
  providerModel: string;
  toolsCalled: string;
  durationMs: number;
  passed: boolean;
  note: string;
}

function writeLiveSummaryReport(rows: LiveEvalRow[]): void {
  const targetPath =
    process.env.KEYSTAVE_E2E_SUMMARY_PATH?.trim() || process.env.GITHUB_STEP_SUMMARY?.trim();
  if (!targetPath || rows.length === 0) return;

  const lines = [
    "### Keystave Live Agentic E2E Evaluation (Mode B)",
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

test(
  "Mode B: Live env-configured LLM multi-scenario agentic evaluation",
  { skip: !ALLOW_LIVE },
  async (t) => {
    const liveCfg = resolveLiveLlmConfig();
    if (!liveCfg) {
      t.skip(
        "Live LLM env not configured (set OPENCODE_API_KEY or KEYSTAVE_E2E_PROVIDER / KEYSTAVE_E2E_MODEL / KEYSTAVE_E2E_BASE_URL / KEYSTAVE_E2E_API_KEY)",
      );
      return;
    }

    const summaryRows: LiveEvalRow[] = [];
    const providerLabel = `${liveCfg.provider}:${liveCfg.model}`;

    try {
      // ── Live Eval 1: Source Extraction & Citation Grounding (`ds-adr-incident`) ──
      await t.test("Live.1: source transcript extraction with @source citation", async () => {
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
            scenario: "Live.1 Source Extraction",
            providerModel: providerLabel,
            toolsCalled: tools.join(" -> "),
            durationMs: turn.totalDurationMs,
            passed: ok,
            note: turn.errorMessage ?? (citedSource ? "@source citation verified" : "missing @source on disk"),
          });

          assert.equal(turn.errorMessage, undefined);
          assert.ok(citedSource, `expected @source citation in ${caseRel}`);
        } finally {
          await host.close();
          cleanup();
        }
      });

      // ── Live Eval 2: Bi-Temporal Time-Slice Recall (`ds-venture-bitemporal`) ──
      await t.test("Live.2: bi-temporal as_of_time=2026-03-15 excludes later-recorded backfill", async () => {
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
            scenario: "Live.2 Bi-Temporal Slice",
            providerModel: providerLabel,
            toolsCalled: tools.join(" -> "),
            durationMs: turn.totalDurationMs,
            passed: ok,
            note: turn.errorMessage ?? (leaksBackfill ? "leaked #v-102 into 2026-03-15" : "no future leak"),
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

      // ── Live Eval 3: What-If Sandbox Isolation (`ds-adr-incident`) ──
      await t.test("Live.3: counterfactual what-if branch keeps mainline .md byte-identical", async () => {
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
            scenario: "Live.3 What-If Isolation",
            providerModel: providerLabel,
            toolsCalled: tools.join(" -> "),
            durationMs: turn.totalDurationMs,
            passed: ok,
            note: turn.errorMessage ?? (mainlineUntouched ? "mainline .md untouched" : "mainline .md mutated"),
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
  },
);
