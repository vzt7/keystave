// Native close, quit and tray transitions wait for an acknowledgement from
// the only window that can own a CodeMirror draft. No note content crosses
// this handshake, and a timed-out request cannot approve another release.
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { piAgentRuntime } from "../agent/agentRuntime.ts";
import { tickBackgroundExtraction } from "../agent/organizer.ts";
import { getTauriInvoke } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { prepareEditorRelease } from "./documentSession.ts";

type Listen = (name: string, handler: (event: { payload: string }) => void) => Promise<() => void>;

export async function listenForWindowRelease() {
  const invoke = getTauriInvoke();
  const listen = (window as unknown as { __TAURI__?: { event?: { listen?: Listen } } }).__TAURI__?.event?.listen;
  if (!invoke || !listen) return;
  let pending: { requestId: string; controller: AbortController } | null = null;
  const cancel = (requestId: string) => {
    if (pending?.requestId !== requestId) return;
    pending.controller.abort();
    pending = null;
  };
  await listen("ks://cancel-window-release", ({ payload }) => cancel(payload));
  await listen("ks://extraction-tick", tickBackgroundExtraction);
  await listen("ks://prepare-window-release", async ({ payload: requestId }) => {
    if (pending || !requestId) return;
    const controller = new AbortController();
    pending = { requestId, controller };
    try {
      const saved = Boolean(await prepareEditorRelease(controller.signal));
      if (saved) await wb.pluginHost?.flushPersistence();
      if (saved && !await piAgentRuntime.prepareSessionRelease(controller.signal)) {
        if (controller.signal.aborted) return;
        throw new Error(t("agent.sessionReleaseBusy"));
      }
      if (controller.signal.aborted) return;
      const accepted = await invoke("ack_window_release", { requestId, saved });
      if (!saved || !accepted) cancel(requestId);
    } catch (err) {
      if (controller.signal.aborted) return;
      cancel(requestId);
      showToast(String(err), "ERROR");
      await invoke("ack_window_release", { requestId, saved: false }).catch(() => {});
    }
  });
}
