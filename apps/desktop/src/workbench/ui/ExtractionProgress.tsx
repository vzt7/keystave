import { useEffect, useState } from "react";
import { extractionTotal, type organizerStore } from "../agent/organizer.ts";
import { t, tf } from "../core/i18n.ts";
import { fmt } from "./OrganizerFolders.tsx";

type State = ReturnType<typeof organizerStore.getState>;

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
  return <small>{remaining > 0
    ? tf("organizer.retryIn", { time: duration(Math.ceil(remaining / 1000) * 1000) })
    : t("organizer.retrySoon")}</small>;
}

function RequestActivity({ activity }: { activity: NonNullable<State["activity"]> }) {
  const now = useClock();
  const elapsed = duration(now - activity.started);
  const stage = activity.applying ? t("organizer.saving") :
    activity.lastData === undefined ? t("organizer.waitForModel") :
    now - activity.lastData < 10_000 ? t("organizer.receiving") :
    tf("organizer.lastData", { elapsed: duration(now - activity.lastData) });
  return <small>{stage} · {tf("organizer.elapsed", { elapsed })}</small>;
}

function ProgressRow({ label, current, total }: { label: string; current: number; total: number }) {
  return (
    <div className="ks-organizer-count">
      <span>{label}</span>
      {total > 0 ? <progress aria-label={label} max={total} value={current} /> : <span />}
      <span>{total ? `${fmt(current)} / ${fmt(total)}` : "0"}</span>
    </div>
  );
}

export function ExtractionProgress({ state }: { state: State }) {
  const { progress: p, activity, last, busy } = state;
  if (!p) return null;
  const local = state.retrieval === "local";
  // Extraction invalidates the previous plan. Wait for the new count before
  // reporting zero links or showing a 0/0 candidate progress bar.
  const planned = p.phase !== "scan" && (p.phase !== "extract" || p.checks > 0 || p.links > 0);
  return (
    <>
      {p.phase !== "idle" && <>
        <ProgressRow label={t("organizer.extractedNotes")} current={p.extracted} total={extractionTotal(p)} />
        {planned && p.checks > 0 && <ProgressRow label={t("organizer.checkedPairs")} current={p.checked} total={p.checks} />}
      </>}
      <div className="ks-extraction-counts">
        {p.nodes !== undefined && <strong>{tf("organizer.nodes", { n: fmt(p.nodes) })}</strong>}
        {planned && <span>{tf("organizer.links", { n: fmt(p.links) })}</span>}
        {!!p.skipped && <span>{tf("organizer.skipped", { n: fmt(p.skipped), total: fmt(p.total) })}</span>}
        {!!p.failed && <span className="ks-org-warning">{tf("organizer.failed", { n: fmt(p.failed) })}</span>}
      </div>
      {!busy && !!p.retry_at_ms && <RetryCountdown at={p.retry_at_ms} />}
      {busy && <div className="ks-extraction-note" data-slot="extraction-active">
        {p.phase !== "link"
          ? <span title={busy}>{busy}</span>
          : activity?.pairs && <span>{tf("organizer.batchPairs", { n: activity.pairs })}</span>}
        {activity && <RequestActivity key={activity.started} activity={activity} />}
      </div>}
      {last && <div className="ks-extraction-note" data-slot="extraction-last">
        <span title={last.path}>{t("organizer.done")} · {last.path}</span>
        <small>{tf("organizer.summary", { nodes: last.nodes, edges: last.edges })}</small>
        {!!last.topics?.length && <small>{tf("organizer.destinations", { topics: last.topics.join(" · ") })}</small>}
      </div>}
      {local && p.model ? (
        <p role="status">{t(p.model === "downloading" ? "organizer.modelDownloading" :
          p.model === "missing" ? "organizer.modelMissing" : "organizer.modelOffline")}</p>
      ) : p.vectors && (!local || p.vectors.indexed < p.vectors.total) && (
        <ProgressRow label={t(local ? "organizer.localIndex" : "organizer.vectorIndex")} current={p.vectors.indexed} total={p.vectors.total} />
      )}
      {!local && p.phase === "idle" && p.vectors && p.vectors.indexed < p.vectors.total && <p>{t("organizer.partialIndex")}</p>}
    </>
  );
}
