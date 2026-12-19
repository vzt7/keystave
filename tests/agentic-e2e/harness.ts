// Shared harness for Keystave Agentic E2E tests (`T1` deterministic & `T3` blind-agent eval).
//
// Provides:
// - Temporary dataset vault seeding (`createSeededTempVault`)
// - Headless Rust IPC bridge (`HeadlessWorkbenchHost` driving `agent_ipc_stdio`)
// - File-backed session store & host-side BYOK relay closure (API keys stay out of runtime config)
// - Local OpenAI & Anthropic SSE mock server helpers (for `T1` deterministic tests)
// - On-demand `agent_ipc_stdio` & `keystave` CLI binary discovery
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import manifest from "../datasets/manifest.json" with { type: "json" };

import {
  type KeystavePiHostAdapter,
  type PiConversationSummary,
  type PiLlmApi,
  type PiLlmStreamOutcome,
  type PiRuntimeVaultContext,
  type PiSessionStore,
} from "../../apps/desktop/src/piAgentRuntime.ts";
import { projectScope, type ProjectScope } from "../../apps/desktop/src/workbench/core/projectScope.ts";
import { captureExecution } from "../../apps/desktop/src/workbench/agent/agentWriteModel.ts";
import { createSseParser } from "../../apps/desktop/src/piLlmStream.ts";
import type { NavigateAction } from "../../apps/desktop/src/piUserActions.ts";

type SessionMessages = Awaited<ReturnType<PiSessionStore["load"]>>;

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(THIS_DIR, "../..");
export const DATASETS_DIR = path.join(REPO_ROOT, "tests", "datasets");
export const DESKTOP_DIR = path.join(REPO_ROOT, "apps", "desktop");

// ── Binary Discovery & On-Demand Build ──

let cachedBridgeBin: string | null = null;
let cachedCliBin: string | null = null;

export function resolveKeystaveCliBin(): string {
  if (cachedCliBin && fs.existsSync(cachedCliBin)) {
    return cachedCliBin;
  }
  const exeName = process.platform === "win32" ? "keystave.exe" : "keystave";
  const debugBin = path.join(REPO_ROOT, "target", "debug", exeName);
  const releaseBin = path.join(REPO_ROOT, "target", "release", exeName);
  if (fs.existsSync(debugBin)) {
    cachedCliBin = debugBin;
    return debugBin;
  }
  if (fs.existsSync(releaseBin)) {
    cachedCliBin = releaseBin;
    return releaseBin;
  }
  execFileSync("cargo", ["build", "-p", "ks", "--bin", "keystave"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
  assert.ok(fs.existsSync(debugBin), `expected compiled keystave CLI binary at ${debugBin}`);
  cachedCliBin = debugBin;
  return debugBin;
}

export function resolveAgentIpcBin(): string {
  if (cachedBridgeBin && fs.existsSync(cachedBridgeBin)) {
    return cachedBridgeBin;
  }
  const envBin = process.env.KEYSTAVE_AGENT_IPC_BIN?.trim();
  if (envBin && fs.existsSync(envBin)) {
    cachedBridgeBin = path.resolve(envBin);
    return cachedBridgeBin;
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

// T1 and both T3 surfaces must see the same metadata and mode on the first sync.
// Switching modes after opening a vault can mask a broken fixture and affect undo history.
export function seedDatasetVault(datasetId: string, tempRoot: string) {
  const meta = manifest.datasets.find((d) => d.id === datasetId);
  assert.ok(meta, `unknown dataset '${datasetId}' in manifest.json`);
  const dsRoot = path.join(DATASETS_DIR, datasetId);
  const metadata = fs.readFileSync(path.join(dsRoot, "project.json"));
  const project = JSON.parse(metadata.toString("utf8"));
  assert.equal(project.project_id, datasetId, `${datasetId}: mismatched project_id`);
  assert.ok(meta.mode, `${datasetId}: missing manifest mode`);
  assert.equal(project.mode, meta.mode, `${datasetId}: project and manifest modes differ`);

  const vaultDir = path.join(tempRoot, "vault");
  const ksDir = path.join(vaultDir, ".keystave");
  const ksHome = path.join(tempRoot, "ks-home");
  fs.mkdirSync(ksHome, { recursive: true });
  fs.mkdirSync(vaultDir);
  fs.mkdirSync(ksDir);
  fs.writeFileSync(path.join(ksDir, "project.json"), metadata);
  for (const sub of ["cases", "principles", "modes"]) {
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
  return { vaultDir, ksHome, mode: meta.mode };
}

export function createSeededTempVault(opts: SeedOptions) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ks-agentic-e2e-"));
  const cleanup = () => fs.rmSync(tempRoot, { recursive: true, force: true });
  try {
    const seed = seedDatasetVault(opts.datasetId, tempRoot);
    return { tempRoot, ...seed, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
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

    const failPending = (error: Error) => {
      for (const waiter of this.pending.values()) waiter.reject(error);
      this.pending.clear();
    };
    child.on("error", failPending);
    child.stdin.on("error", failPending);
    child.on("exit", (code) => {
      const detail = stderrBuf.trim() ? `: ${stderrBuf.trim()}` : "";
      failPending(new Error(`agent_ipc_stdio exited unexpectedly with code ${code}${detail}`));
    });
  }

  public static async start(
    vaultDir: string | null,
    tempRoot: string,
  ): Promise<HeadlessWorkbenchHost> {
    const bin = resolveAgentIpcBin();
    tempRoot = path.resolve(tempRoot);
    const home = path.join(tempRoot, "ks-home");
    const child = spawn(bin, vaultDir === null ? ["--home", home] : ["--vault", path.resolve(vaultDir)], {
      // Empty workspaces must never discover a developer's ./demo-vault or KEYSTAVE_VAULT.
      cwd: tempRoot,
      env: {
        ...process.env,
        KEYSTAVE_VAULT: "",
        KEYSTAVE_HOME: home,
        KEYSTAVE_WORKSPACE_POINTER_FILE: path.join(tempRoot, "workspace_path"),
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const host = new HeadlessWorkbenchHost(child, path.join(tempRoot, "agent-sessions"));
    try {
      await host.ipc("snapshot_state", {});
      return host;
    } catch (error) {
      await host.close();
      throw error;
    }
  }

  public setRelayCredentials(baseUrl: string, apiKey: string): void {
    this.creds = { baseUrl, apiKey };
  }

  // Forward the desktop's actual payload and revisions. In particular a browser test
  // must fail if a write omitted or mis-bound its own _origin.
  public async dispatch(command: string, payload: Record<string, unknown>, knownRevisions?: unknown): Promise<any> {
    assert.ok(this.child.stdin.writable, "agent_ipc_stdio is no longer running");
    const id = this.nextId++;
    return new Promise<any>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(`${JSON.stringify({ id, command, payload, knownRevisions })}\n`);
    });
  }

  public async ipc(
    command: string, payload: Record<string, unknown> = {}, origin: ProjectScope = projectScope(this.snap),
  ): Promise<any> {
    const raw = await this.dispatch(command, { ...payload, _origin: origin });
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
      callTool: async (tool, args, origin) => {
        const raw = await this.ipc("agent_tool_call", {
          tool, arguments: args, project_id: origin.project_id, project_root: origin.project_root,
        }, origin);
        return raw?.result ?? raw;
      },
      runCommand: async (command, payload, origin) => {
        return (await this.ipc(command, payload, origin))?.result;
      },
      upsertWhatIfNodes: async (batch, origin) => {
        const raw = await this.ipc("upsert_what_if_nodes", { ...batch }, origin);
        return raw?.result;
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
          project_root: snap.active_project_root,
          config_revision: snap.revisions?.config,
          project_name: activeProj?.name ?? "Keystave Vault",
          project_mode: activeProj?.mode ?? "decision_os",
          active_file_path: snap.active_file_path ?? "cases/index.md",
          active_branch_id: snap.active_branch_id ?? "main",
          what_if_generations: Object.fromEntries((snap.overview?.what_if_details ?? []).map(
            (branch: { branch_id: string; generation_id: string }) => [branch.branch_id, branch.generation_id],
          )),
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
      executeUpsert: async (rawText, caseId, origin) => {
        const { upsert } = await this.ipc("submit_cmd_k_dump", {
          raw_text: rawText.trim(),
          ...(caseId?.trim() ? { case_id: caseId.trim() } : {}),
        }, origin);
        return captureExecution(upsert, rawText);
      },
      executeWhatIfBranch: async (params, origin) => {
        const cleanSlug = params.branch_slug.replace(/^what-if\//i, "");
        const { result } = await this.ipc("create_what_if_branch", {
          ...params, branch_slug: cleanSlug, title: params.title || cleanSlug,
        }, origin);
        return { ...params, ...result };
      },
      executeDistillPrinciple: async (params, origin) => {
        const { result } = await this.ipc("distill_principle", {
          title: params.title,
          content: params.content,
          linked_nodes: params.derived_from,
        }, origin);
        return { ...params, ...result };
      },
    };
  }

  public async close(): Promise<void> {
    if (!this.child.pid || this.child.exitCode !== null || this.child.signalCode !== null) return;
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
