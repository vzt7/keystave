import { showToast } from "./dom.ts";
import { callIpcResult } from "./ipc.ts";

/** Apply the host snapshot even on conflict, but leave the diff and action card intact. */
export async function undoConfirmedMutation(mutationId?: string): Promise<boolean> {
  try {
    const payload = mutationId === undefined ? {} : { mutation_id: mutationId };
    const { error } = await callIpcResult("undo_last_mutation", payload);
    if (!error) return true;
    showToast(error, "ERROR");
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), "ERROR");
  }
  return false;
}
