import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { Button } from "#components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "#components/ui/tabs";
import { captureScope, captureStore, emptyCapture, modelIdentity, patchCapture, showChat } from "../agent/captureStore.ts";
import { agentStore } from "../agent/agentStore.ts";
import { organizerStore } from "../agent/organizer.ts";
import { destinationOf, includes, selectionOf } from "../agent/organizerFolders.ts";
import { openSavedNote, saveNote } from "../agent/saveNote.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { getAgentComposerInput, showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { isImeKey } from "../core/keyboard.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { setStageMode } from "../drawer/rightDrawer.ts";
import { activeProjectDisplayLabel } from "../editor/createDocModel.ts";
import { OrganizerDialog } from "./OrganizerDialog.tsx";
import { organizerBadge, OrganizerRibbonButton, organizerStatus } from "./OrganizerStatus.tsx";
import { useHudStore } from "./useHudStore.ts";

function ApprovalJump() {
  const pending = useStore(agentStore, s => s.pendingApproval);
  const [visible, setVisible] = useState(true);
  useLayoutEffect(() => {
    const feed = document.getElementById("agent-chat-feed");
    if (!pending || !feed) return;
    // Preserve the bottom only if the user was already there. Reflowing a long file
    // name can otherwise put the buttons just outside the resized viewport.
    const nearBottom = () => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 2;
    let pinned = nearBottom();
    const update = () => {
      const box = feed.getBoundingClientRect();
      const actions = pending.actions.getBoundingClientRect();
      setVisible(actions.top >= box.top - 1 && actions.bottom <= box.bottom + 1);
    };
    const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(
      update, { root: feed, threshold: [0, 0.99, 1] },
    );
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      if (pinned && feed.clientHeight) feed.scrollTop = feed.scrollHeight;
      update();
    });
    const scroll = () => {
      pinned = nearBottom();
      if (!observer) update();
    };
    update();
    observer?.observe(pending.actions);
    resize?.observe(feed);
    feed.addEventListener("scroll", scroll, { passive: true });
    return () => {
      observer?.disconnect();
      resize?.disconnect();
      feed.removeEventListener("scroll", scroll);
    };
  }, [pending]);
  if (!pending || visible) return null;
  return (
    <div className="ks-approval-jump" role="status">
      <button type="button" onClick={() => {
        pending.actions.scrollIntoView({ block: "center" });
        pending.actions.querySelector<HTMLButtonElement>('[data-confirm-action="deny"]')?.focus({ preventScroll: true });
      }}>
        <Icon name="eye" />{tf("agent.approvalJump", { n: pending.count })}
      </button>
    </div>
  );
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
  const badge = organizerBadge(state);
  const status = organizerStatus(badge);
  const statusHost = document.getElementById("organizer-status-host");
  const folder = state ? destinationOf(state) : "…";
  const selection = state && selectionOf(state);
  const excluded = state?.enabled && selection && !selection.entire && !includes(selection.rules, folder);
  const destination = activeProjectDisplayLabel(snapshot) + "/" + folder + "/";
  const latest = draft.receipts[0];
  const last = state?.last;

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
        <OrganizerRibbonButton badge={badge} reviews={state?.review_total ?? state?.review.length ?? 0}
          locked={!!locked} disabled={!state} onClick={edit} />, statusHost,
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
                    onClick={() => void openSavedNote(scope, path)}>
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
                <Icon name="alertTriangle" />{tf("organizer.review", { n: state.review_total ?? state.review.length })}　{state.review[0].cause && state.review[0].effect
                  ? state.review[0].cause.content + " → " + state.review[0].effect.content : state.review[0].reason}
              </button>
            )}
          </section>
        </div>
      )}
      {!active && <ApprovalJump />}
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
        <button type="button" className="ks-status-chip" data-tone={badge.tone} id="organizer-settings"
          aria-haspopup="dialog" disabled={locked || !state} title={locked ? t("capture.locked") : t("organizer.extraction")}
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
        <OrganizerDialog view={dialog.view} initialPaths={dialog.selected} state={state} snapshot={snapshot} badge={badge}
          close={() => { if (dialogStore.getState().organizer === dialog) dialogStore.setState({ organizer: null }); }}
          openSource={path => void openSavedNote(scope, path)} />
      )}
    </div>
  );
}
