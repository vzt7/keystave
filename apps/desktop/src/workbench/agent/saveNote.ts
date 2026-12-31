import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { navigateDocument } from "../core/ipc.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { jumpToEditorLine } from "../editor/editorCore.ts";
import { wb } from "../core/state.ts";
import { captureScope, captureStore, emptyCapture, patchCapture } from "./captureStore.ts";
import { saveCapture } from "./organizer.ts";

export async function openSavedNote(key: string, path: string) {
  if (key !== captureScope(wb.SNAP)) return;
  const anchor = /#L(\d+)(?:-L\d+)?$/.exec(path);
  const opened = await navigateDocument(anchor ? path.slice(0, anchor.index) : path, "reload", () => {
    if (key !== captureScope(wb.SNAP)) return;
    expandRightDrawer({ view: "doc" });
    if (anchor) jumpToEditorLine(Number(anchor[1]));
    return true;
  });
  if (!opened && key === captureScope(wb.SNAP)) showToast(t("agent.guideOpenFailed"), "ERROR");
}

/** Capture an exact input or message. A late receipt only applies to its own project's draft. */
export async function saveNote(key: string, message?: string) {
  const snapshot = wb.SNAP;
  if (!snapshot || key !== captureScope(snapshot) || snapshot.has_active_project === false ||
      snapshot.active_branch_id !== "main" || snapshot.read_only_newer_format) {
    throw new Error(t("capture.locked"));
  }
  const draft = captureStore.getState().drafts[key] ?? emptyCapture;
  const raw = message ?? draft.text;
  if (!raw.trim() || draft.saving) return;
  patchCapture(key, { saving: true, ...(message === undefined && { error: "" }) });
  try {
    const path = await saveCapture(raw);
    const preview = raw.trim().split(/\r?\n/, 1)[0].slice(0, 160);
    const current = captureStore.getState().drafts[key];
    patchCapture(key, {
      receipts: [{ path, preview }, ...current.receipts].slice(0, 10),
      ...(message === undefined && current.text === raw && { text: "" }),
    });
    return path;
  } catch (error) {
    if (message === undefined) patchCapture(key, { error: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    patchCapture(key, { saving: false });
  }
}
