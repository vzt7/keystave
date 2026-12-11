// Shared harness for Keystave Agentic E2E tests (`T1` deterministic & `T3` live eval).
//
// Provides:
// - Temporary dataset vault seeding (`createSeededTempVault`)
// - Headless Rust IPC bridge (`HeadlessWorkbenchHost` driving `agent_ipc_stdio`)
// - File-backed session store & host-side BYOK relay closure (API keys stay out of runtime config)
// - Local OpenAI & Anthropic SSE mock server helpers (for `T1` deterministic tests)
// - Non-overriding `.env` loader (called explicitly by `T3` live eval only — never on module import)
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import {
  type KeystavePiHostAdapter,
  type PiConversationSummary,
  type PiLlmApi,
  type PiLlmStreamOutcome,
  type PiRuntimeVaultContext,
  type PiSessionStore,
} from "../../apps/desktop/src/piAgentRuntime.ts";
import { createSseParser } from "../../apps/desktop/src/piLlmStream.ts";
import type { NavigateAction } from "../../apps/desktop/src/piUserActions.ts";

type SessionMessages = Awaited<ReturnType<PiSessionStore["load"]>>;

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(THIS_DIR, "../..");
export const DATASETS_DIR = path.join(REPO_ROOT, "tests", "datasets");
export const DESKTOP_DIR = path.join(REPO_ROOT, "apps", "desktop");

// ── Repository `.env` Loader (non-overriding, opt-in for T3 live eval) ──

export function applyDotEnvContent(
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

export function loadRepoDotEnv(dotEnvPath = path.join(REPO_ROOT, ".env")): void {
  if (!fs.existsSync(dotEnvPath)) return;
  applyDotEnvContent(fs.readFileSync(dotEnvPath, "utf8"), process.env);
}

// ── Binary Discovery & On-Demand Build ──

let cachedBridgeBin: string | null = null;

export function resolveAgentIpcBin(): string {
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

export interface SeedOptions {
  datasetId: string;
  vaultName?: string;
  mode?: string;
}

export function copyDirRecursive(src: string, dst: string): void {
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

export function resolvePhysicalVaultPath(vaultDir: string, relPath: string): string {
  const normalized = relPath.replace(/\\/g, "/");
  if (normalized.startsWith("cases/") || normalized.startsWith("principles/")) {
    return path.join(vaultDir, ".keystave", ...normalized.split("/"));
  }
  if (normalized.startsWith("sources/")) {
    return path.join(vaultDir, ...normalized.slice("sources/".length).split("/"));
  }
  return path.join(vaultDir, ...normalized.split("/"));
}

export function createSeededTempVault(opts: SeedOptions): {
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

export function createFileSessionStore(sessionsRoot: string): PiSessionStore {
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

export interface HostRelayCredentials {
  baseUrl: string;
  apiKey: string;
}

export function buildProviderEndpointUrl(api: PiLlmApi, baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (api === "openai_chat") {
    return `${base}/chat/completions`;
  }
  if (base.endsWith("/messages")) return base;
  if (base.endsWith("/v1")) return `${base}/messages`;
  return `${base}/v1/messages`;
}

export function createHostRelay(getCreds: () => HostRelayCredentials) {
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

export class HeadlessWorkbenchHost {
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

// ── Mock OpenAI & Anthropic SSE Server Helpers (T1 Deterministic) ──

export interface RecordedLlmRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}

export type MockSseResponder = (req: RecordedLlmRequest, callIndex: number) => string[];

export function openAiSseChunks(opts: {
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

export function anthropicSseChunks(opts: {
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

export async function startMockSseServer(responder: MockSseResponder): Promise<{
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
        res.end(
          JSON.stringify({
            error: { message: err instanceof Error ? err.message : String(err) },
          }),
        );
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
