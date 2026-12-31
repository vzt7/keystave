// The scheduler owns no durable state. Work is rediscovered from Markdown on
// open and resumed from the host checkpoint, independently of conversations.
import { createStore } from "zustand/vanilla";
import { captureStore, patchCapture } from "./captureStore.ts";
import type { Selection } from "./organizerFolders.ts";
import { classifyToolCall, gateFor, normalizePermission } from "../../piAgentPermissions.ts";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult, getTauriChannelCtor, getTauriInvoke, type WorkbenchIpcPayloadMap } from "../core/ipc.ts";
import { matchesScope, projectScope, type ProjectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { createTauriRelayLlmStream } from "./agentRelay.ts";
import { failureCodes, ORGANIZE, organizerDecoder, organizerFailureCode, organizerRequest, type OrganizerJob } from "./organizerPrompt.ts";

export interface OrganizerProgress {
  phase: "scan" | "extract" | "link" | "idle" | "waiting";
  total: number;
  extracted: number;
  skipped?: number;
  failed?: number;
  retry_at_ms?: number;
  nodes?: number;
  checks: number;
  checked: number;
  links: number;
  vectors?: { indexed: number; total: number } | null;
  // Independent of the queue phase. A download alone needs only the normal
  // idle poll, so it never blocks review or makes an offline project spin.
  model?: "downloading" | "offline" | "missing";
}

// Empty and unreadable files stay in the inventory and review list but cannot advance this meter.
export function extractionTotal(progress: OrganizerProgress) {
  return Math.max(progress.extracted, progress.total - (progress.skipped ?? 0));
}

export type Retrieval = "local" | "plugin" | "off";

type CauseEndpoint = { id: string; content: string; sources: string[] };
export type CauseDecision = "keep" | "withdraw" | "connect" | "reject";

type Activity = { started: number; pairs?: number; lastData?: number; applying?: boolean; awaitingApproval?: boolean };

interface Status {
  retrieval: Retrieval;
  enabled: boolean;
  manual: number;
  reauthorize: boolean;
  checkpoint_pending?: boolean;
  folder: string;
  capture?: string;
  rules?: Record<string, boolean>;
  configured?: boolean;
  pending: number;
  review_total?: number;
  review_page?: number;
  review_pages?: number;
  review: {
    path: string; reason: string; id?: string | null;
    unavailable?: "busy" | "unverified";
    cause?: CauseEndpoint; effect?: CauseEndpoint; via?: CauseEndpoint; evidence?: string;
  }[];
  retryable: boolean;
  last: { path: string; nodes: number; edges: number; topics?: string[] } | null;
  progress?: OrganizerProgress;
}
const empty: Status = { manual: 0, retrieval: "local", enabled: false, folder: "Inbox", capture: undefined, rules: undefined, configured: false, reauthorize: false, checkpoint_pending: false, pending: 0, retryable: false, review: [], review_page: undefined, review_total: undefined, review_pages: undefined, last: null, progress: undefined };
export const organizerStore = createStore(() => ({
  ...empty, project: "", ready: false, manualReady: false, busy: "", error: "", activity: undefined as Activity | undefined,
}));

export function canRunExtraction(state: ReturnType<typeof organizerStore.getState>) {
  return (state.enabled && state.ready) || (state.manual > 0 && (state.ready || state.manualReady));
}

// Keep the approval in memory for exactly one live lease. Never persist proposals.
type Approval = { path: string; proposal: Record<string, unknown>; decide: (allow: boolean) => void };
export const extractionApproval = createStore(() => ({ current: null as Approval | null }));

function confirmProposal(path: string, proposal: Record<string, unknown>, signal: AbortSignal) {
  return new Promise<boolean>(resolve => {
    const abort = () => decide(false);
    function decide(allow: boolean) {
      if (extractionApproval.getState().current?.decide !== decide) return;
      signal.removeEventListener("abort", abort);
      extractionApproval.setState({ current: null });
      resolve(allow);
    }
    extractionApproval.setState({ current: { path, proposal, decide } });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

type Action = WorkbenchIpcPayloadMap["organizer"];
type Session = {
  scope: ProjectScope;
  key: string;
  model: { model: string; provider: string; base_url: string };
  revision: number;
  commands?: Promise<void>;
  manualJob?: boolean;
  files: number;
  checked: number;
  scan: boolean;
  running: boolean;
  timer?: { at: number; handle: ReturnType<typeof setTimeout>; fire: () => void };
  abort: AbortController;
};

let session: Session | undefined;

function clearDeadline(s: Session) {
  clearTimeout(s.timer?.handle);
  s.timer = undefined;
}

// A session has one pending deadline: the next poll, retry, or lease renewal.
// A native tray tick can deliver it when background JS timers are throttled.
// Clear it first so delivery in both places cannot run the same callback twice.
function schedule(s: Session, ms: number, callback: () => void) {
  clearDeadline(s);
  const fire = () => {
    if (s.timer?.fire !== fire) return;
    clearDeadline(s);
    if (active(s)) callback();
  };
  s.timer = { at: Date.now() + ms, handle: setTimeout(fire, ms), fire };
}

export function tickBackgroundExtraction() {
  const timer = session?.timer;
  if (timer && timer.at <= Date.now()) timer.fire();
}

function cancel() {
  const old = session;
  session = undefined;
  old?.abort.abort();
  if (old) clearDeadline(old);
}

export async function saveCapture(raw: string): Promise<string> {
  const scope = projectScope(wb.SNAP);
  if (!scope.project_root || scope.branch_id !== "main" || !raw.trim()) throw new Error(t("organize.notSaved"));
  const { result, error } = await callIpcResult("capture_note", { raw_text: raw }, scope);
  if (error || !result?.mutation_id || result.project_id !== scope.project_id ||
      result.branch_id !== scope.branch_id || !result.file_path?.startsWith("sources/")) {
    throw new Error(error || t("organize.notSaved"));
  }
  if (session && matchesScope(scope, wb.SNAP)) wake(session, 200, true);
  return result.file_path;
}

// Legacy ID-only findings share the current scene index across status polls.
const reviewLabels = new WeakMap<object, Map<string, string>>();
function reasonText({ reason: code }: Status["review"][number]) {
  if (["changed", "missing", "ambiguous", "unreadable", "empty", "overlap", "localIndex", ...failureCodes].includes(code)) return t(`organize.${code}`);
  if (!/^#[\w-]+(?: → #[\w-]+)?$/.test(code)) return code;
  const nodes = wb.SNAP?.scene.nodes;
  if (!nodes) return t("organize.checkNote");
  let labels = reviewLabels.get(nodes);
  if (!labels) {
    labels = new Map();
    for (const n of nodes) if (n.branch_id === "main") labels.set(n.node_id, n.content);
    reviewLabels.set(nodes, labels);
  }
  const parts = code.split(" → ").map(id => labels.get(id.slice(1)));
  return parts.every(Boolean) ? tf("organize.node", { id: parts.join(" → ") }) : t("organize.checkNote");
}

function active(s: Session) {
  return session === s && !s.abort.signal.aborted && matchesScope(s.scope, wb.SNAP);
}
// Enqueue can arrive during a stream. Serialize only the short IPC operations
// so an older status reply cannot overwrite a later enqueue or apply receipt.
function command(s: Session, action: Action) {
  const send = () => dispatch(s, action);
  const next = s.commands ? s.commands.then(send) : send();
  s.commands = next.then(() => {}, () => {});
  return next;
}

async function dispatch(s: Session, action: Action) {
  if (!active(s)) throw new Error(t("doc.saveScopeChanged"));
  // Serialize navigation with background polls and decisions. The host
  // clamps the requested page if another operation removed its final row.
  const page = organizerStore.getState().review_page;
  const { result, error } = await callIpcResult("organizer", { ...s.model, ...(page ? { review_page: page } : {}), ...action }, s.scope);
  if (!active(s)) throw new Error(t("doc.saveScopeChanged"));
  if (error || !result || !Array.isArray(result.review)) throw new Error(error || t("organize.failed"));
  if (action.action === "renew") return;
  const { enabled, manual = 0, reauthorize, checkpoint_pending = false, folder, capture, rules, configured, retrieval, pending, review, review_total, review_page, review_pages, retryable, last, progress, job } = result as unknown as Status & { job?: OrganizerJob };
  const old = organizerStore.getState();
  if (old.capture && capture && old.capture !== capture && old.project === JSON.stringify(s.scope) &&
      wb.SNAP?.overview.recent_mutations.some(m => m.undone && m.source_move?.to === "sources/" + old.capture &&
        m.source_move.from === "sources/" + capture)) {
    remapReceipts(old.project, "sources/" + old.capture, "sources/" + capture);
  }
  organizerStore.setState({ project: JSON.stringify(s.scope), enabled, manual, reauthorize, checkpoint_pending, folder, capture, rules, configured, retrieval: retrieval ?? "local", pending, retryable, last, error: "",
    // An active link batch can run while a failed extraction awaits retry.
    progress: job?.phase && progress ? { ...progress, phase: job.phase } :
      action.action === "enqueue" && old.busy && progress && old.progress
        ? { ...progress, phase: old.progress.phase } : progress,
    review_total, review_page, review_pages,
    review: review.map(r => r.cause ? r : { ...r, reason: reasonText(r) }) });
  // Review decisions can commit outside the background loop.
  if (checkpoint_pending && !s.running) schedule(s, 10_000, () => void run(s, { action: "status" }));
  if (action.action === "enqueue") {
    const counts = result.enqueue as Record<string, number>;
    const summary = ["queued", "reused", "skipped"].filter(k => counts?.[k] > 0)
      .map(k => tf(`organizer.${k}`, { n: counts[k] }));
    if (summary.length) showToast(summary.join(wb.currentLang === "zh" ? "，" : ", "), t("organizer.extraction"));
  }
  return job;
}

async function organize(s: Session, job: OrganizerJob) {
  const invoke = getTauriInvoke();
  const channel = getTauriChannelCtor();
  const gate = () => gateFor(normalizePermission(wb.SNAP?.agent_permission), classifyToolCall(ORGANIZE, {}));
  const authorized = () => active(s) && (job.manual
    ? organizerStore.getState().manual > 0 && gate() !== "block"
    : organizerStore.getState().enabled && gate() === "allow");
  if (!invoke || !channel || !authorized()) throw new Error(t("organize.failed"));
  const controller = new AbortController();
  const abort = () => controller.abort();
  s.abort.signal.addEventListener("abort", abort, { once: true });
  const decoder = organizerDecoder(job);
  let streamError: unknown;
  // Keep the host's crash-recovery lease alive while the provider is answering.
  // Renew through a write confirmation, then stop before applying or declining.
  let renewing: Promise<unknown> | undefined;
  const heartbeat = () => {
    if (!authorized()) return abort();
    renewing ??= command(s, { action: "renew", token: job.token })
      .catch(abort).finally(() => { renewing = undefined; });
    schedule(s, 45_000, heartbeat);
  };
  schedule(s, 45_000, heartbeat);
  const activity = { started: Date.now(), pairs: job.pairs?.length };
  let lastData: number | undefined;
  organizerStore.setState({ busy: job.path, activity });
  try {
    let proposal: Record<string, unknown>;
    let confirmed: boolean | undefined;
    try {
      const response = await createTauriRelayLlmStream(invoke, channel)(
        "openai_chat", organizerRequest(job, s.model.model, wb.currentLang, s.model.provider, s.model.base_url),
        data => {
          try { decoder.data(data); } catch (err) { streamError = err; abort(); }
          // Keep only a timestamp, never provider text. A lease renewal is not model activity.
          const now = Date.now();
          if ((lastData === undefined || now - lastData >= 1000) && !controller.signal.aborted && active(s)) {
            lastData = now;
            organizerStore.setState({ activity: { ...activity, lastData } });
          }
        }, controller.signal, { ...s.scope, base_url: s.model.base_url, config_revision: s.revision, organizer_token: job.token },
      );
      if (!authorized() || controller.signal.aborted) throw new Error(t("organize.failed"));
      proposal = decoder.result(response.status, response.body);
      if (gate() === "confirm") {
        organizerStore.setState({ activity: { ...activity, awaitingApproval: true } });
        confirmed = await confirmProposal(job.path, proposal, controller.signal);
      }
    } catch (err) {
      throw streamError ?? err;
    } finally {
      clearDeadline(s);
      await renewing;
    }
    if (!authorized() || controller.signal.aborted) throw new Error(t("organize.failed"));
    if (confirmed === false) {
      await command(s, { action: "decline", token: job.token });
      return;
    }
    if (gate() !== "allow" && !confirmed) throw new Error(t("organize.failed"));
    organizerStore.setState({ activity: { ...activity, applying: true } });
    await command(s, { action: "apply", token: job.token, proposal, confirmed });
  } finally {
    s.abort.signal.removeEventListener("abort", abort);
    if (active(s)) organizerStore.setState({ busy: "", activity: undefined });
  }
}

function wake(s: Session, ms: number, scan: boolean) {
  if (!active(s)) return;
  s.scan ||= scan;
  const state = organizerStore.getState();
  if (s.running || state.checkpoint_pending || !canRunExtraction(state)) return;
  schedule(s, ms, () => void run(s));
}

async function run(s: Session, action?: Action) {
  if (!active(s) || s.running) return;
  s.running = true;
  const scan = s.scan || Date.now() - s.checked > 12_000;
  if (scan && !action) s.checked = Date.now();
  s.scan = false;
  let failed = false;
  try {
    const job = await command(s, action ?? { action: "poll", scan });
    if (job) {
      s.manualJob = !!job.manual;
      try {
        await organize(s, job);
      } catch (err) {
        if (active(s)) await command(s, { action: "fail", token: job.token, reason: organizerFailureCode(err) });
      }
    }
  } catch (err) {
    if (!active(s)) return;
    failed = true;
    organizerStore.setState({ project: JSON.stringify(s.scope), error: String(err) });
    if (action && action.action !== "status") throw err;
  } finally {
    s.running = false;
    s.manualJob = undefined;
    if (active(s)) {
      // A committed result can still need a local grant sync, even after
      // the final manual job. Never request another inference for it.
      if (failed || organizerStore.getState().checkpoint_pending) {
        schedule(s, 10_000, () => void run(s, { action: "status" }));
      } else {
        const { pending, progress } = organizerStore.getState();
        // The first poll after the extraction batch plans candidate pairs. Do
        // not wait for the periodic file sweep or request a full scan again.
        const plan = progress?.phase === "scan" && progress.total > 0;
        // A slower safety scan also detects changes missed by native watchers.
        wake(s, action || s.scan || plan ? 200 : pending ? 1_100 : 12_000, !!action || (!plan && !pending));
      }
    }
  }
}

export function organizerRequirements(snap: RuntimeSnapshot) {
  const cfg = snap.byok?.effective_config;
  const needsModel = !cfg?.enabled || !cfg.model || !snap.byok?.byok_configured;
  const needsPermission = gateFor(normalizePermission(snap.agent_permission), classifyToolCall(ORGANIZE, {})) !== "allow";
  return { needsModel, needsPermission };
}

export function syncOrganizer(snap: RuntimeSnapshot, force = false) {
  const scope = projectScope(snap);
  const project = JSON.stringify(scope);
  const cfg = snap.byok?.effective_config;
  const model = { model: cfg?.model ?? "", provider: cfg?.provider ?? "", base_url: cfg?.base_url ?? "" };
  const revision = snap.revisions?.config ?? 0;
  const { needsModel, needsPermission } = organizerRequirements(snap);
  const ready = !needsModel && !needsPermission;
  const manualReady = !needsModel && normalizePermission(snap.agent_permission) !== "read_only";
  const key = JSON.stringify([project, revision, model, ready, manualReady]);
  const files = snap.revisions?.files ?? 0;
  if (!scope.project_root || scope.branch_id !== "main" || snap.read_only_newer_format || !getTauriInvoke()) {
    if (session) {
      cancel();
      organizerStore.setState({ ...empty, project: "", ready: false, manualReady: false, busy: "", error: "", activity: undefined });
    }
    return;
  }
  if (!force && session?.key === key) {
    if (session.files !== files) {
      session.files = files;
      const state = organizerStore.getState();
      // Undo also restores the host's saved path when organization is paused.
      if (state.capture && (!state.enabled || !ready) && !session.running &&
          snap.overview.recent_mutations.some(m => m.undone && m.source_move?.to === "sources/" + state.capture)) {
        void run(session, { action: "status" });
      } else {
        wake(session, 450, true);
      }
    }
    return;
  }
  cancel();
  session = { scope, key, model, revision, files, checked: 0, scan: true, running: false, abort: new AbortController() };
  if (!force) {
    organizerStore.setState({ ...empty, project: "", ready, manualReady, busy: "", error: "", activity: undefined });
    const s = session;
    schedule(s, 0, () => void run(s, { action: "status" }));
  } else {
    organizerStore.setState({ busy: "", activity: undefined });
  }
}

export async function enqueueManual(paths: string[]) {
  const snap = wb.SNAP;
  const s = session;
  if (!snap || !s || !active(s)) throw new Error(t("doc.saveScopeChanged"));
  if (organizerRequirements(snap).needsModel) throw new Error(t("doc.extractRequiresAi"));
  if (normalizePermission(snap.agent_permission) === "read_only") throw new Error(t("organizer.readOnly"));
  const sources = [...new Set(paths)];
  const available = new Set(snap.vault_files.map(f => f.rel_path));
  if (!sources.length || sources.some(path => !path.startsWith("sources/") || !available.has(path))) {
    throw new Error(t("organizer.selectionChanged"));
  }
  // Never replace the active session, its stream or its lease heartbeat.
  await command(s, { action: "enqueue", sources });
  wake(s, 0, false);
}

async function change(action: Action) {
  if (!session || !active(session) || !wb.SNAP) throw new Error(t("doc.saveScopeChanged"));
  // Automatic settings cannot revoke an independent one-time claim.
  if (session.running && (session.manualJob || (session.manualJob == null && organizerStore.getState().manual))) {
    const s = session;
    await command(s, action);
    wake(s, 0, true);
    return;
  }
  // Pause and reconfiguration retire the previous automatic stream before awaiting IPC.
  syncOrganizer(wb.SNAP, true);
  await run(session, action);
}

export function configureOrganizer(selection: Selection, retrieval: Retrieval) {
  const paths = (flag: boolean) => selection.entire ? [] : [...selection.rules].filter(([,v]) => v === flag).map(([key]) => key);
  return change({ action: "configure", enabled: true, retrieval, entire: selection.entire, include: paths(true), exclude: paths(false) });
}

export const pauseOrganizer = () => change({ action: "pause" });

export type LinkRow = { from: string; to: string; relation: string; topic: string | null };
export async function readReviewPassages(reason: string, token: string | null | undefined, page: number) {
  const scope = projectScope(wb.SNAP);
  const { result, error } = await callIpcResult("organizer", { action: "review_passages", reason, token: token ?? undefined, review_page: page }, scope);
  if (error || !matchesScope(scope, wb.SNAP) || !result?.passages) throw new Error(error || t("organize.failed"));
  return {
    quotes: result.passages as Record<string, string>,
    changes: result.changes as string[],
    complete: result.complete === true,
  };
}

export async function readOrganizerLinks() {
  const scope = projectScope(wb.SNAP);
  const { result, error } = await callIpcResult("organizer", { action: "preview" }, scope);
  if (error || !matchesScope(scope, wb.SNAP) || !Array.isArray(result?.links)) throw new Error(error || t("organize.failed"));
  return result.links as LinkRow[];
}

export async function setCaptureFolder(previous: string, folder: string, create: boolean) {
  if (!session || !active(session)) throw new Error(t("doc.saveScopeChanged"));
  await command(session, { action: "destination", previous, folder, new_folder: create });
}

export async function renameCaptureFolder(previous: string, folder: string) {
  const scope = projectScope(wb.SNAP);
  const from = "sources/" + previous, to = "sources/" + folder;
  const { error, result } = await callIpcResult("move_source_entry", { from_rel: from, to_rel: to, rename_capture: true }, scope);
  if (error || !result || !matchesScope(scope, wb.SNAP)) throw new Error(error || t("doc.saveScopeChanged"));
  remapReceipts(JSON.stringify(scope), from, to);
  await change({ action: "status" });
}

function remapReceipts(key: string, from: string, to: string) {
  const draft = captureStore.getState().drafts[key];
  if (draft) patchCapture(key, { receipts: draft.receipts.map(r =>
    r.path.startsWith(from + "/") ? { ...r, path: to + r.path.slice(from.length) } : r) });
}

export function retryOrganizer() {
  return change({ action: "retry" });
}

export async function readReviewPage(page: number) {
  if (!session || !active(session)) throw new Error(t("doc.saveScopeChanged"));
  await command(session, { action: "status", review_page: page });
}

export async function acknowledgeReview(token: string) {
  if (!session || !active(session)) throw new Error(t("doc.saveScopeChanged"));
  await command(session, { action: "acknowledge", token });
}

export async function resolveCause(token: string, decision: CauseDecision, confirmed = false) {
  if (!session || !active(session)) throw new Error(t("doc.saveScopeChanged"));
  await command(session, { action: "resolve_cause", token, decision, confirmed });
}
