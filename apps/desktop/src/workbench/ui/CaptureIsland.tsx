import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { Button } from "#components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "#components/ui/tabs";
import { captureScope, captureStore, emptyCapture, patchCapture, showChat } from "../agent/captureStore.ts";
import { organizerStore } from "../agent/organizer.ts";
import { destinationOf, includes, selectionOf } from "../agent/organizerFolders.ts";
import { saveNote } from "../agent/saveNote.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { getAgentComposerInput, showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { navigateDocument } from "../core/ipc.ts";
import { isImeKey } from "../core/keyboard.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { expandRightDrawer, setStageMode } from "../drawer/rightDrawer.ts";
import { activeProjectDisplayLabel } from "../editor/createDocModel.ts";
import { modelIdentity, OrganizerDialog } from "./OrganizerDialog.tsx";
import { useHudStore } from "./useHudStore.ts";

type OrganizerState = ReturnType<typeof organizerStore.getState>;

function organizerBadge(state: OrganizerState | null) {
  if (!state) return ["", t("organizer.title")];
  if (state.reauthorize) return ["warning", t("organizer.reauthorize")];
  if (state.error) return ["danger", t("organizer.error")];
  const p = state.progress;
  if (state.enabled && state.ready && p) {
    const tone = state.review.length ? "warning" : "info";
    if (p.phase === "scan" && state.retrieval === "local" && p.vectors && p.vectors.indexed < p.vectors.total)
      return [tone, t("organizer.localIndex"), `${p.vectors.indexed}/${p.vectors.total}`];
    if (p.phase === "scan") return [tone, t("organizer.scan")];
    if (p.phase === "extract") return [tone, t("organizer.extract"), `${p.extracted}/${p.total}`];
    if (p.phase === "link") return [tone, t("organizer.link"), `${p.checked}/${p.checks}`];
    if (p.phase === "waiting" && !state.review.length) return [tone, t("organizer.waiting")];
  }
  if (state.review.length) return ["warning", tf("organizer.review", { n: state.review.length })];
  if (!state.enabled) return ["", t("organizer.off")];
  if (!state.ready) return ["warning", t("organizer.wait")];
  if (state.busy) return ["info", t("organizer.busy")];
  if (state.pending) return ["info", tf("organizer.pending", { n: state.pending })];
  if (state.retrieval === "local" && p?.model === "downloading") return ["info", t("organizer.downloading")];
  if (state.retrieval === "local" && (p?.model === "offline" || p?.model === "missing")) return ["active", t("organizer.keywordFallback")];
  return ["active", t(p?.total ? "organizer.ready" : "organizer.on")];
}

async function openSource(key: string, path: string) {
  if (key !== captureScope(wb.SNAP)) return;
  const opened = await navigateDocument(path, "reload", () => {
    if (key !== captureScope(wb.SNAP)) return;
    expandRightDrawer({ view: "doc" });
    return true;
  });
  if (!opened && key === captureScope(wb.SNAP)) showToast(t("agent.guideOpenFailed"), "ERROR");
}

export function CaptureIsland() {
  const snapshot = useHudStore(s => s.snapshot);
  useHudStore(s => s.lang);
  const dialog = useStore(dialogStore, s => s.organizer);
  const scope = captureScope(snapshot);
  const model = modelIdentity(snapshot);
  useLayoutEffect(() => {
    if (dialog && (dialog.scope !== scope || dialog.model !== model || snapshot?.read_only_newer_format)) {
      dialogStore.setState({ organizer: null });
    }
  }, [dialog, scope, model, snapshot?.read_only_newer_format]);
  const host = typeof document === "undefined" ? null : document.getElementById("capture-host");
  if (!host || !snapshot?.active_project_id || snapshot.has_active_project === false) return null;
  return createPortal(<CapturePanel key={scope} scope={scope} snapshot={snapshot} />, host);
}

function CapturePanel({ scope, snapshot }: { scope: string; snapshot: RuntimeSnapshot }) {
  const active = useStore(captureStore, s => s.scope === scope);
  const draft = useStore(captureStore, s => s.drafts[scope] ?? emptyCapture);
  const state = useStore(organizerStore, s => s.project === scope ? s : null);
  const dialog = useStore(dialogStore, s => s.organizer);
  const open = (view?: "destination" | "include" | "review") =>
    dialogStore.setState({ organizer: { scope, model: modelIdentity(snapshot), view } });
  const edit = () => open();
  const field = useRef<HTMLTextAreaElement>(null);
  const previous = useRef(false);
  const locked = snapshot.active_branch_id !== "main" || snapshot.read_only_newer_format;
  const [tone, label, count] = organizerBadge(state);
  const status = count ? `${label} ${count}` : label;
  const statusHost = document.getElementById("organizer-status-host");
  const title = t("organizer.title");
  const statusTitle = locked ? `${title} · ${t("capture.locked")}` : [...new Set([
    status.startsWith(title) ? "" : title, status, state?.review.length ? tf("organizer.review", { n: state.review.length }) : "",
  ])].filter(Boolean).join(" · ");
  const folder = state ? destinationOf(state) : "…";
  const selection = state && selectionOf(state);
  const excluded = state?.enabled && selection && !selection.entire && !includes(selection.rules, folder);
  const destination = activeProjectDisplayLabel(snapshot) + "/" + folder + "/";
  const latest = draft.receipts[0];
  const last = state?.last;

  // Each side fits independently so organizer progress never hides the open-target label.
  useLayoutEffect(() => {
    const left = statusHost?.closest<HTMLElement>(".topbar-left");
    const right = document.querySelector<HTMLElement>(".topbar-right");
    if (!left || !right || !statusHost || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      const leftEdge = left.getBoundingClientRect().right;
      for (const density of ["full", "phase", "icons", "tight"]) {
        left.dataset.topbarDensity = density;
        if (statusHost.getBoundingClientRect().right <= leftEdge + 0.5) break;
      }
      const first = right.querySelector("#agent-guide-controls:not(:empty), #top-open-target-split");
      if (!first) return;
      const rightEdge = right.getBoundingClientRect().left;
      for (const density of ["full", "compact", "short"]) {
        right.dataset.topbarDensity = density;
        if (first.getBoundingClientRect().left >= rightEdge - 0.5) break;
      }
    };
    const resize = new ResizeObserver(fit);
    const mutations = new MutationObserver(fit);
    for (const track of [left, right]) {
      resize.observe(track);
      mutations.observe(track, { subtree: true, childList: true, characterData: true });
    }
    document.fonts?.addEventListener("loadingdone", fit);
    fit();
    return () => {
      resize.disconnect();
      mutations.disconnect();
      document.fonts?.removeEventListener("loadingdone", fit);
      delete left.dataset.topbarDensity;
      delete right.dataset.topbarDensity;
    };
  }, [statusHost]);

  useLayoutEffect(() => {
    if (active) field.current?.focus({ preventScroll: true });
    else if (previous.current) getAgentComposerInput()?.focus({ preventScroll: true });
    previous.current = active;
  }, [active]);

  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
  }, [draft.text, active]);

  function save() {
    if (locked || !draft.text.trim() || draft.saving) return;
    field.current?.focus({ preventScroll: true });
    // The draft owns both success and error feedback, even across a project switch.
    void saveNote(scope).catch(() => {});
  }

  return (
    <div className="ks-capture" data-mode={active ? "note" : "chat"}>
      {statusHost && createPortal(
        <button type="button" id="top-organizer-status" className="ks-btn ks-status-chip" data-tone={tone}
          aria-haspopup="dialog" disabled={locked || !state}
          aria-label={statusTitle} title={statusTitle} onClick={edit}>
          <Icon name="extractNodes" />
          <span className="ks-organizer-label">{label}{count && <span> {count}</span>}</span>
        </button>, statusHost,
      )}
      {active && (
        <div className="ks-capture-log">
          <section className="ks-capture-page">
            <h2>{t("capture.title")}</h2>
            <p>{t("capture.local")}</p>
            {!state?.enabled && <p>{t("capture.off")}</p>}
            {latest && (
              <>
                <h3>{t("capture.recent")}</h3>
                {draft.receipts.map(({ path, preview }, index) => (
                  <button type="button" key={index} title={path} className="ks-capture-entry"
                    onClick={() => void openSource(scope, path)}>
                    <Icon name="sourceNote" /><span>{preview}</span><Icon name="arrowRight" />
                  </button>
                ))}
              </>
            )}
            {last && (
              <div className="ks-capture-result">
                <span title={last.path}>{t("organizer.done")} {tf("organizer.summary", { nodes: last.nodes, edges: last.edges })}</span>
                <Button variant="ghost" size="sm" onClick={() => setStageMode("canvas")}>
                  <Icon name="networkHub" />{t("capture.openCanvas")}
                </Button>
              </div>
            )}
            {!!state?.review.length && (
              <button type="button" className="ks-capture-review" onClick={() => open("review")}>
                <Icon name="alertTriangle" />{tf("organizer.review", { n: state.review.length })}　{state.review[0].reason}
              </button>
            )}
          </section>
        </div>
      )}
      <div className="ks-capture-controls">
        <Tabs value={active ? "note" : "chat"} onValueChange={value => {
          if (value === "chat") showChat();
          else if (!locked && scope === captureScope(wb.SNAP)) captureStore.setState({ scope });
        }}>
          <TabsList aria-label={t("capture.mode")} className="gap-0 p-0.5">
            <TabsTrigger id="capture-mode-note" value="note" disabled={locked}
              title={t(locked ? "capture.locked" : "capture.shortcut")}>
              <Icon name="fileEdit" />{t("capture.note")}
            </TabsTrigger>
            <TabsTrigger id="capture-mode-chat" value="chat"><Icon name="chat" />{t("capture.chat")}</TabsTrigger>
          </TabsList>
        </Tabs>
        <button type="button" className="ks-status-chip" data-tone={tone} id="organizer-settings"
          aria-haspopup="dialog" disabled={locked || !state} title={locked ? t("capture.locked") : t("organizer.title")}
          onClick={edit}>
          <span aria-live="polite">{status}</span><Icon name="sliders" />
        </button>
      </div>
      {active && (
        <>
          <div className="ks-capture-box">
            <textarea id="capture-input" ref={field} value={draft.text} rows={2}
              placeholder={t("capture.placeholder")} aria-label={t("capture.note")}
              readOnly={locked || draft.saving}
              onChange={e => patchCapture(scope, { text: e.currentTarget.value, error: "" })}
              onKeyDown={e => {
                if (e.key !== "Enter" || e.shiftKey || isImeKey(e.nativeEvent)) return;
                e.preventDefault();
                if (!e.repeat) save();
              }}
            />
            <div className="ks-capture-actions">
              <button type="button" id="capture-destination" className="ks-org-row" aria-haspopup="dialog"
                onClick={() => open("destination")} disabled={locked || !state || draft.saving}
                title={destination} aria-label={tf("capture.choose", { path: destination })}>
                <Icon name="folder" /><span className="truncate">{destination}</span><Icon name="chevronDown" />
              </button>
              <Button size="sm" id="capture-save" disabled={locked || draft.saving || !draft.text.trim()} onClick={save}>
                {t(draft.saving ? "capture.saving" : "capture.save")}
              </Button>
            </div>
          </div>
          <div className="ks-capture-feedback" role="status">
            {excluded && !locked && <div>{t("organizer.excluded")}{" "}
              <button type="button" id="capture-include" className="underline cursor-pointer"
                onClick={() => open("include")}>{t("organizer.include")}</button></div>}
            {locked ? t("capture.locked") : draft.error ? (
              <span role="alert">{tf("capture.failed", { error: draft.error })}</span>
            ) : latest && !draft.text ? tf("capture.saved", { path: latest.path.replace(/^sources\//, "") }) : t("capture.keyHint")}
          </div>
        </>
      )}
      {dialog?.scope === scope && dialog.model === modelIdentity(snapshot) && !locked && state && (
        <OrganizerDialog view={dialog.view} state={state} snapshot={snapshot} tone={tone} label={label}
          close={() => { if (dialogStore.getState().organizer === dialog) dialogStore.setState({ organizer: null }); }}
          openSource={path => void openSource(scope, path)} />
      )}
    </div>
  );
}
