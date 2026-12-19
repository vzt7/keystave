// Only dirty buffers survive navigation. The baseline belongs to the edited document,
// never to the snapshot returned by a later command (which may contain an error).
import { Compartment, EditorState, Prec, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { splitMarkdownFrontmatterAndBody } from "../../frontmatterParser.ts";
import { dialogStore, type DraftRecovery } from "../core/dialogStore.ts";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult, type WorkbenchIpcCommand, type WorkbenchIpcPayloadMap } from "../core/ipc.ts";
import { matchesScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";

type Target = Omit<WorkbenchIpcPayloadMap["save_markdown_file"], "expected_content" | "content">;
interface Buffer {
  key: string;
  target: Target;
  baseline: string;
  draft: string | null;
  saving: Promise<boolean> | null;
  conflicted?: boolean;
  recovery?: DraftRecovery;
  copying?: boolean;
  reconcile?: (snapshot: RuntimeSnapshot) => void;
}

let active: Buffer | null = null;
let boundView = wb.editorView;
const unsaved = new Map<string, Buffer>();

// Once a move, trash or undo has reached the host, accepting new edits would
// attach them to a path that might no longer exist. Also freeze the tiny gap
// between acknowledging a close request and native destruction of the view.
const editGate = new Compartment();
const blocked = [
  Prec.highest(EditorState.readOnly.of(true)),
  EditorView.editable.of(false),
  EditorState.transactionFilter.of(tr => tr.docChanged ? [] : tr),
];
let locks = 0;

export function editorInputBlocked() {
  return locks > 0;
}

/** Reinstall the guard if a snapshot replaced the CodeMirror state during the operation. */
export function syncEditorInputGate() {
  const view = wb.editorView;
  if (!view) return;
  const current = editGate.get(view.state);
  if (locks > 0 && current !== blocked) {
    view.dispatch({ effects: current ? editGate.reconfigure(blocked) : StateEffect.appendConfig.of(editGate.of(blocked)) });
  } else if (locks === 0 && current === blocked) {
    view.dispatch({ effects: editGate.reconfigure([]) });
  }
}

function holdEditor() {
  locks++;
  syncEditorInputGate();
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    locks--;
    syncEditorInputGate();
  };
}

function targetOf(snap: RuntimeSnapshot): Target {
  return {
    project_id: snap.active_project_id,
    project_root: snap.active_project_root ?? "",
    branch_id: snap.active_branch_id,
    rel_path: snap.active_file_path,
  };
}

function cancelDebounce() {
  if (wb.saveDebounceTimer !== null) clearTimeout(wb.saveDebounceTimer);
  wb.saveDebounceTimer = null;
}

/** A null result leaves the editor, selection and user undo history untouched. */
export function bindEditorDocument(snap: RuntimeSnapshot, reconcile?: (latest: RuntimeSnapshot) => void) {
  const target = targetOf(snap);
  const key = JSON.stringify(target);
  const baseline = snap.active_file_content ?? "";
  if (active && active.key === key && boundView === wb.editorView) {
    if (active.draft !== null || active.baseline === baseline) return null;
    active.baseline = baseline;
    wb.lastLoadedFullContent = baseline;
    return { switched: false, markdown: baseline };
  }

  cancelDebounce();
  if (!active || active.target.project_id !== target.project_id || active.target.project_root !== target.project_root) {
    wb.fileContentByRelPathCache.clear();
  }
  active = unsaved.get(key) ?? { key, target, baseline, draft: null, saving: null };
  active.reconcile = reconcile;
  boundView = wb.editorView;
  wb.lastLoadedFullContent = active.baseline;
  return { switched: true, markdown: active.draft ?? active.baseline };
}

function stage(path: string, content: string) {
  const snap = wb.SNAP;
  if (editorInputBlocked() || !snap || snap.active_file_path !== path || !path.startsWith("sources/") || snap.read_only_newer_format) {
    return null;
  }
  // Plugins can also edit a note when no CodeMirror view is mounted.
  if (!active || !wb.editorView || boundView !== wb.editorView) bindEditorDocument(snap);
  if (!active || active.key !== JSON.stringify(targetOf(snap))) return null;
  cancelDebounce();
  dismissRecovery(active);
  active.draft = content;
  unsaved.set(active.key, active);
  return active;
}

function matchesDiskAfterConflict(doc: Buffer, content: string, disk: string) {
  if (!doc.conflicted) return false;
  if (content === disk) return true;
  // CodeMirror exposes only the body and normalizes line breaks. The user
  // cannot type a changed read-only header or CRLFs back into the editor.
  const { rawFrontmatterBlock } = splitMarkdownFrontmatterAndBody(doc.baseline);
  return content === rawFrontmatterBlock + splitMarkdownFrontmatterAndBody(disk).bodyMarkdown;
}

async function write(doc: Buffer, content: string): Promise<boolean> {
  try {
    const submittedAt = wb.SNAP;
    // A user can type the disk version back after a conflict. Ask the host to
    // compare those exact bytes before clearing the draft. Matching bytes are
    // a no-op and a newer external edit must still fail the comparison.
    const disk = submittedAt?.active_file_content;
    const restore = typeof disk === "string" && matchesDiskAfterConflict(doc, content, disk)
      ? disk : undefined;
    const { error } = await callIpcResult("save_markdown_file", {
      ...doc.target, expected_content: restore ?? doc.baseline, content: restore ?? content,
    }, doc.target);
    if (error) {
      doc.conflicted = true;
      throw new Error(error);
    }
    // A newer edit still carries the old header. It must keep its original
    // baseline until the host and editor agree on the whole document.
    if (restore !== undefined && restore !== content && doc.draft !== content) return true;
    doc.conflicted = false;
    doc.baseline = content;
    if (doc === active) wb.lastLoadedFullContent = content;
    if (doc.draft === content) {
      dismissRecovery(doc);
      doc.draft = null;
      unsaved.delete(doc.key);
      // A newer host snapshot may already have been published while this draft
      // was protected. Its revision will never trigger another refresh.
      const latest = wb.SNAP;
      if (doc === active && latest && (latest !== submittedAt || restore !== undefined) && JSON.stringify(targetOf(latest)) === doc.key &&
          latest.active_file_content !== content) {
        doc.reconcile?.(latest);
      }
    }
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    showToast(tf("doc.saveFailedToast", { path: doc.target.rel_path, message }), "ERROR", {
      id: "ks-save-markdown-error",
    });
    return false;
  }
}

async function persist(doc: Buffer): Promise<boolean> {
  // Serialize successive edits against the last *acknowledged* bytes. Concurrent
  // flushes join the current write instead of submitting the same draft twice.
  while (doc.saving) {
    if (!await doc.saving) return false;
  }
  if (doc.draft === null) return true;
  if (doc.copying) return false;
  if (active !== doc || !wb.SNAP || JSON.stringify(targetOf(wb.SNAP)) !== doc.key) return false;
  doc.saving = write(doc, doc.draft).finally(() => { doc.saving = null; });
  return doc.saving;
}

export function scheduleEditorSave(path: string, content: string) {
  const doc = stage(path, content);
  if (!doc) return;
  wb.saveDebounceTimer = setTimeout(() => {
    wb.saveDebounceTimer = null;
    void persist(doc);
  }, 380);
}

export function saveMarkdownNow(path: string, content: string): Promise<boolean> {
  const doc = stage(path, content);
  return doc ? persist(doc) : Promise.resolve(false);
}

async function flush(doc: Buffer): Promise<boolean> {
  // Input can arrive while awaiting the first write. Drain it before moving
  // this file, without touching a newly opened document's timer.
  while (doc.draft !== null) {
    if (active !== doc || (!wb.saveDebounceTimer && !doc.saving)) return false;
    cancelDebounce();
    if (!(await persist(doc))) return false;
  }
  return true;
}

/** Keep the editor locked until the host either destroys the window or cancels. */
export async function prepareEditorRelease(signal?: AbortSignal): Promise<(() => void) | null> {
  const release = holdEditor();
  signal?.addEventListener("abort", release, { once: true });
  try {
    if (active?.draft != null) {
      cancelDebounce();
      await persist(active);
    }
    if (signal?.aborted) return null;
    const dirty = unsaved.values().next().value;
    if (!dirty) return release;
    release();
    offerRecovery(dirty);
    return null;
  } catch (err) {
    release();
    throw err;
  }
}

export function resetDocumentSessionForTest() {
  cancelDebounce();
  dialogStore.setState({ draftRecovery: null });
  unsaved.clear();
  active = null;
  boundView = null;
  locks = 0;
}

const navigationCommands = new Set<string>([
  "open_markdown_file", "switch_project", "open_or_init_project_directory",
  "relocate_project_directory", "remove_project_from_registry", "set_active_branch",
  "create_what_if_branch", "clone_what_if_branch", "discard_what_if_branch",
  "promote_what_if_branch", "move_source_entry", "trash_vault_entry", "submit_cmd_k_dump", "undo_last_mutation",
  "create_source_file", "create_markdown_file", "extract_from_source_to_case", "distill_principle",
  "import_external_paths_to_source_dir", "upsert_structured_node", "promote_node_to_principle",
] satisfies WorkbenchIpcCommand[]);

function draftLocation({ target }: Buffer) {
  return `${target.project_root}/${target.rel_path.slice("sources/".length)} (${target.branch_id})`;
}

function dismissRecovery(doc: Buffer) {
  if (doc.recovery && dialogStore.getState().draftRecovery === doc.recovery) {
    dialogStore.setState({ draftRecovery: null });
  }
  doc.recovery = undefined;
}

// The original path or even its branch can disappear while a draft is parked.
// Never retarget a draft automatically or overwrite a file to resolve a conflict.
function offerRecovery(doc: Buffer) {
  const markdown = doc.draft;
  if (markdown === null || doc.saving || doc.copying) return;
  const { project_id, project_root } = doc.target;
  const scope = { project_id, project_root, branch_id: "main" };
  const copyPath = markdown.trim() && matchesScope(scope, wb.SNAP) && !wb.SNAP?.read_only_newer_format
    ? `sources/recovered-${Date.now()}.md` : null;
  const current = () => unsaved.get(doc.key) === doc && doc.recovery === recovery &&
    dialogStore.getState().draftRecovery === recovery && !doc.saving && !doc.copying;
  function discard() {
    if (!current()) return;
    dismissRecovery(doc);
    unsaved.delete(doc.key);
    doc.draft = null;
    if (active === doc) {
      cancelDebounce();
      active = null;
      if (wb.SNAP) doc.reconcile?.(wb.SNAP);
    }
  }
  const recovery: DraftRecovery = {
    markdown, location: draftLocation(doc), copyPath, discard,
    async saveCopy() {
      if (!current() || !copyPath || !matchesScope(scope, wb.SNAP)) {
        throw new Error(t("doc.saveScopeChanged"));
      }
      doc.copying = true;
      try {
        const { error, result } = await callIpcResult("create_source_file", {
          ...scope, source_id: copyPath, content: markdown,
        }, scope);
        if (error) throw new Error(error);
        if (result?.file_path !== copyPath || result.project_id !== project_id ||
            result.branch_id !== "main" || !result.mutation_id?.trim()) {
          throw new Error(t("doc.saveUnconfirmed"));
        }
      } finally {
        doc.copying = false;
      }
      discard();
    },
  };
  doc.recovery = recovery;
  dialogStore.setState({ draftRecovery: recovery });
}

function normalizedPath(path: string) {
  return path.trim().replaceAll("\\", "/").replace(/^(\.\/)+/, "").replace(/^\/+|\/+$/g, "");
}

// Removing a project or retiring a branch can make a parked draft unreachable,
// even if the command originated from a different project or from main.
function retiringBinding(origin: RuntimeSnapshot, command: string, payload: Record<string, unknown>) {
  if (command === "remove_project_from_registry" || command === "relocate_project_directory") {
    const project = String(payload.project_id ?? "").trim();
    return ({ target }: Buffer) => target.project_id === project;
  }
  const trashPath = command === "trash_vault_entry" ? normalizedPath(String(payload.rel_path)) : "";
  if (command === "promote_what_if_branch" || command === "discard_what_if_branch" ||
      trashPath.startsWith("what-if/")) {
    const raw = trashPath || String(payload.branch_id ?? payload.branch_slug ?? "");
    // The host accepts both a qualified ID and a legacy bare slug.
    const branch = raw.startsWith("what-if/")
      ? raw.trim().replace(/(\.md)+$/, "").replace(/^what-if\/+/, "what-if/").replace(/\/+$/, "")
      : `what-if/${raw.replace(/[^A-Za-z0-9_]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "agent-plan"}`;
    return ({ target }: Buffer) => target.project_id === origin.active_project_id &&
      target.project_root === (origin.active_project_root ?? "") && target.branch_id === branch;
  }
}

function affectedDraft(scope: RuntimeSnapshot, paths?: string[]) {
  const targets = paths?.map(normalizedPath);
  return Array.from(unsaved.values()).find(({ target }) =>
    target.project_id === scope.active_project_id && target.project_root === (scope.active_project_root ?? "") &&
    (!targets || targets.some(from => target.rel_path === from || target.rel_path.startsWith(from + "/") ||
      (from.startsWith("what-if/") && target.branch_id === from.replace(/\.md$/, "")) ||
      (!from.startsWith("sources/") && target.rel_path.startsWith("sources/" + from + "/")))));
}

// A failed save leaves a recoverable draft under its original key. Navigation
// can continue, but a move, trash or undo must not orphan that draft.
export function prepareEditorNavigation(command: string, payload: Record<string, unknown>) {
  if (!wb.SNAP || !navigationCommands.has(command)) return;
  const retires = retiringBinding(wb.SNAP, command, payload);
  if (!unsaved.size && !retires && command !== "move_source_entry" && command !== "trash_vault_entry" &&
      command !== "undo_last_mutation") return;
  return prepareNavigation(wb.SNAP, command, payload, retires);
}

async function prepareNavigation(
  origin: RuntimeSnapshot, command: string, payload: Record<string, unknown>,
  retires?: (doc: Buffer) => boolean,
) {
  const hadDraft = unsaved.size > 0;
  if (active?.draft != null) await flush(active);
  if (wb.SNAP?.active_project_id !== origin.active_project_id ||
      wb.SNAP?.active_project_root !== origin.active_project_root ||
      wb.SNAP?.active_branch_id !== origin.active_branch_id) {
    return { error: t("doc.saveScopeChanged") };
  }
  if (retires) {
    for (const draft of unsaved.values()) {
      if (retires(draft)) {
        offerRecovery(draft);
        return { error: tf("doc.saveBeforeUnbind", { path: draftLocation(draft) }) };
      }
    }
    if (command !== "trash_vault_entry") return { payload, release: holdEditor() };
  }
  if (command === "undo_last_mutation") {
    if (!hadDraft) return { payload, release: holdEditor() };
    // Flushing can itself create a history entry. Preserve the pre-flush selection.
    const before = origin.overview?.recent_mutations.find((m) =>
      payload.mutation_id === undefined ? !m.undone : m.mutation_id === payload.mutation_id);
    const target = payload.mutation_id ?? before?.mutation_id;
    // Older entries may have fallen out of the recent history. Without a known
    // target, resolving this project's parked drafts must precede the undo.
    const paths = before ? [before.file_path] : undefined;
    if (before?.source_move) paths?.push(before.source_move.from, before.source_move.to);
    const draft = affectedDraft(origin, paths);
    if (!target || draft) {
      if (draft) offerRecovery(draft);
      return { error: t("doc.saveBeforeUndo") };
    }
    return { payload: { ...payload, mutation_id: target }, release: holdEditor() };
  }
  if (command === "move_source_entry" || command === "trash_vault_entry") {
    const from = String(payload.from_rel ?? payload.from_rel_path ?? payload.rel_path ?? "");
    const draft = affectedDraft(origin, [from]);
    if (draft) {
      offerRecovery(draft);
      return { error: t("doc.saveBeforeMove") };
    }
    return { payload, release: holdEditor() };
  }
  return { payload };
}
