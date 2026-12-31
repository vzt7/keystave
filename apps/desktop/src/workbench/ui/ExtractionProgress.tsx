import { useEffect, useState } from "react";
import { canRunExtraction, type organizerStore } from "../agent/organizer.ts";
import { t, tf } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import type { organizerBadge } from "./OrganizerStatus.tsx";
import { fmt } from "./OrganizerFolders.tsx";

type State = ReturnType<typeof organizerStore.getState>;
type Props = { state: State; badge: ReturnType<typeof organizerBadge> };

function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
}

// The clock is local to this line and only ticks while the details are on screen.
function useClock() {
  const [now, update] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => update(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function RetryCountdown({ at }: { at: number }) {
  const remaining = at - useClock();
  return remaining > 0
    ? tf("organizer.retryIn", { time: duration(Math.ceil(remaining / 1000) * 1000) })
    : t("organizer.retrySoon");
}

function RequestActivity({ activity }: { activity: NonNullable<State["activity"]> }) {
  const now = useClock();
  const elapsed = duration(now - activity.started);
  const stage = activity.awaitingApproval ? t("organizer.awaitingApproval") :
    activity.applying ? t("organizer.saving") :
    activity.lastData === undefined ? t("organizer.waitForModel") :
    now - activity.lastData < 10_000 ? t("organizer.receiving") :
    tf("organizer.lastData", { elapsed: duration(now - activity.lastData) });
  return <small>{stage} <span className="ml-1 whitespace-nowrap">{tf("organizer.elapsed", { elapsed })}</span></small>;
}

// The ribbon calls attention to reviews. The dialog already has a review
// action, so its heading can show the queue's own status.
function progressHeading({ state, badge }: Props) {
  if (state.error || state.checkpoint_pending || (state.reauthorize && !state.manual)) return badge.label;
  const p = state.progress;
  if (!canRunExtraction(state) && (state.enabled || state.manual)) return t("organizer.wait");
  if (!state.busy && p?.retry_at_ms) return <RetryCountdown at={p.retry_at_ms} />;
  if (p?.phase === "idle") {
    if (p.total) return tf("organizer.finished", { n: fmt(p.extracted) });
    return t(state.enabled ? "organizer.empty" : "organizer.progress");
  }
  return p?.phase === "waiting" ? t("organizer.waiting") : badge.label;
}

export function ExtractionProgress({ state, badge }: Props) {
  const { activity, last, busy } = state;
  const p = canRunExtraction(state) || state.progress?.phase === "idle" ? state.progress : undefined;
  const meter = badge.progress === "indeterminate" ? undefined : badge.progress;
  const idle = p?.phase === "idle";
  const local = state.retrieval === "local";
  const topics = last?.topics?.join(wb.currentLang === "zh" ? "、" : ", ");

  return (
    <section id="organizer-progress" aria-label={t("organizer.progress")} data-phase={p?.phase}>
      <div className="ks-org-status" data-tone={badge.tone}>
        <h3>{progressHeading({ state, badge })}</h3>
        {state.manual > 0 && <span>{tf("organizer.priority", { n: fmt(state.manual) })}</span>}
        {!!p?.nodes && <span>{tf("organizer.nodes", { n: fmt(p.nodes) })}</span>}
        {!!p?.links && !idle && p.phase !== "scan" && <span>{tf("organizer.links", { n: fmt(p.links) })}</span>}
        {!!p?.skipped && <span>{tf("organizer.skipped", { n: fmt(p.skipped) })}</span>}
        {!!p?.failed && <span className="ks-org-warning">{tf("organizer.failed", { n: fmt(p.failed) })}</span>}
        {meter && <strong className="ml-auto">{fmt(meter.current)} / {fmt(meter.total)}</strong>}
      </div>
      {meter && <progress aria-label={badge.label} max={meter.total} value={meter.current} />}
      {p && busy && <div className="ks-extraction-note" data-slot="extraction-active">
        {activity?.pairs
          ? <span>{tf("organizer.batchPairs", { n: activity.pairs })}</span>
          : p.phase !== "link" && <span className="truncate" title={busy}>{busy.split("/").at(-1)}</span>}
        {activity && <RequestActivity key={activity.started} activity={activity} />}
      </div>}
      {p && last && topics && <div className="truncate" data-slot="extraction-last"
        title={`${last.path}\n${tf("organizer.summary", { nodes: last.nodes, edges: last.edges })}\n${topics}`}>
        {tf("organizer.destinations", { topics })}
      </div>}
      {local && p?.model && (p.model !== "missing" || idle) && (
        <span role="status">{t(p.model === "downloading" ? "organizer.modelDownloading" :
          p.model === "missing" ? "organizer.modelMissing" : "organizer.modelOffline")}</span>
      )}
      {!local && p?.vectors && p.vectors.indexed < p.vectors.total && (
        <span>{t("organizer.vectorIndex")} {fmt(p.vectors.indexed)} / {fmt(p.vectors.total)}
          {idle && <span className="ml-2">{t("organizer.partialIndex")}</span>}</span>
      )}
    </section>
  );
}
