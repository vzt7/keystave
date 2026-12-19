// Only dirty buffers survive navigation. The baseline belongs to the edited document,
// never to the snapshot returned by a later command (which may contain an error).
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult, type WorkbenchIpcCommand, type WorkbenchIpcPayloadMap } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";

type Target = Omit<WorkbenchIpcPayloadMap["save_markdown_file"], "expected_content" | "content">;
interface Buffer {
  key: string;
  target: Target;
  baseline: string;
  draft: string | null;
  saving: Promise<boolean> | null;
}

let active: Buffer | null = null;
let boundView = wb.editorView;
const unsaved = new Map<string, Buffer>();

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
export function bindEditorDocument(snap: RuntimeSnapshot) {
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
  boundView = wb.editorView;
  wb.lastLoadedFullContent = active.baseline;
  return { switched: true, markdown: active.draft ?? active.baseline };
}

function stage(path: string, content: string) {
  const snap = wb.SNAP;
  if (!snap || snap.active_file_path !== path || !path.startsWith("sources/") || snap.read_only_newer_format) {
    return null;
  }
  // Plugins can also edit a note when no CodeMirror view is mounted.
  if (!active || !wb.editorView || boundView !== wb.editorView) bindEditorDocument(snap);
  if (!active || active.key !== JSON.stringify(targetOf(snap))) return null;
  cancelDebounce();
  active.draft = content;
  unsaved.set(active.key, active);
  return active;
}

async function write(doc: Buffer, content: string): Promise<boolean> {
  try {
    const { error } = await callIpcResult("save_markdown_file", {
      ...doc.target, expected_content: doc.baseline, content,
    }, doc.target);
    if (error) throw new Error(error);
    doc.baseline = content;
    if (doc === active) wb.lastLoadedFullContent = content;
    if (doc.draft === content) {
      doc.draft = null;
      unsaved.delete(doc.key);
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

const navigationCommands = new Set<string>([
  "open_markdown_file", "switch_project", "open_or_init_project_directory",
  "relocate_project_directory", "remove_project_from_registry", "set_active_branch",
  "create_what_if_branch", "clone_what_if_branch", "discard_what_if_branch",
  "promote_what_if_branch", "move_source_entry", "trash_vault_entry", "submit_cmd_k_dump", "undo_last_mutation",
  "create_source_file", "create_markdown_file", "extract_from_source_to_case", "distill_principle",
  "import_external_paths_to_source_dir", "upsert_structured_node", "promote_node_to_principle",
] satisfies WorkbenchIpcCommand[]);

function hasDraftUnder(scope: RuntimeSnapshot, path: string) {
  const from = path.replace(/\/+$/, "");
  for (const { target } of unsaved.values()) {
    if (target.project_id !== scope.active_project_id || target.project_root !== scope.active_project_root) continue;
    if (target.rel_path === from || target.rel_path.startsWith(from + "/")) return true;
  }
  return false;
}

// A failed save leaves a recoverable draft under its original key. Navigation
// can continue, but a move, trash or undo must not orphan that draft.
export function prepareEditorNavigation(command: string, payload: Record<string, unknown>) {
  if (!unsaved.size || !wb.SNAP || !navigationCommands.has(command)) return;
  return prepareNavigation(wb.SNAP, command, payload);
}

async function prepareNavigation(
  origin: RuntimeSnapshot, command: string, payload: Record<string, unknown>,
) {
  const saved = !active || await flush(active);
  if (wb.SNAP?.active_project_id !== origin.active_project_id ||
      wb.SNAP?.active_project_root !== origin.active_project_root ||
      wb.SNAP?.active_branch_id !== origin.active_branch_id) {
    return { error: t("doc.saveScopeChanged") };
  }
  if (command === "undo_last_mutation") {
    // Flushing can itself create a history entry. Preserve the pre-flush selection.
    const before = origin.overview?.recent_mutations.find((m) =>
      payload.mutation_id === undefined ? !m.undone : m.mutation_id === payload.mutation_id);
    const target = payload.mutation_id ?? before?.mutation_id;
    if (!target || (before ? hasDraftUnder(origin, before.file_path) : !saved)) {
      return { error: t("doc.saveBeforeUndo") };
    }
    return { payload: { ...payload, mutation_id: target } };
  }
  if (command === "move_source_entry" || command === "trash_vault_entry") {
    const from = String(payload.from_rel ?? payload.from_rel_path ?? payload.rel_path ?? "");
    if (hasDraftUnder(origin, from)) return { error: t("doc.saveBeforeMove") };
  }
  return { payload };
}
