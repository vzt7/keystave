import { Tooltip } from "@base-ui/react/tooltip";
import { Icon } from "#components/icon";
import { hudPortalContainer } from "#lib/portal";
import { canRunExtraction, extractionTotal, type organizerStore } from "../agent/organizer.ts";
import { t, tf } from "../core/i18n.ts";
import { wb } from "../core/state.ts";

type OrganizerState = ReturnType<typeof organizerStore.getState>;
type Badge = {
  tone: "" | "active" | "info" | "warning" | "danger";
  label: string;
  progress?: "indeterminate" | { current: number; total: number };
};

// Only the current phase has a meaningful denominator. A scan can change the
// number of link checks, and a model download doesn't report a byte count.
export function organizerBadge(state: OrganizerState | null): Badge {
  if (!state) return { tone: "", label: t("organizer.title") };
  if (state.reauthorize && !state.manual) return { tone: "warning", label: t("organizer.reauthorize") };
  if (state.error) return { tone: "danger", label: t("organizer.error") };
  if (state.checkpoint_pending) return { tone: "warning", label: t("organizer.checkpointPending") };
  const working = (label: string, current = 0, total = 0): Badge => ({
    tone: state.review.length ? "warning" : "info", label,
    progress: total > 0 ? { current, total } : "indeterminate",
  });
  const p = state.progress;
  if (canRunExtraction(state) && p) {
    if (p.retry_at_ms && !state.busy) return { tone: "warning", label: t("organizer.retryWaiting") };
    if (p.phase === "scan" && state.retrieval === "local" && p.vectors && p.vectors.indexed < p.vectors.total)
      return working(t("organizer.localIndex"), p.vectors.indexed, p.vectors.total);
    if (p.phase === "scan") return working(t("organizer.scan"));
    if (p.phase === "extract") return working(t("organizer.extract"), p.extracted, extractionTotal(p));
    if (p.phase === "link") return working(t("organizer.link"), p.checked, p.checks);
    if (p.phase === "waiting" && !state.review.length) return { tone: "info", label: t("organizer.waiting") };
  }
  if (state.review.length) return { tone: "warning", label: tf("organizer.review", { n: state.review_total ?? state.review.length }) };
  if (!state.enabled && !state.manual) return { tone: "", label: t("organizer.off") };
  if (!canRunExtraction(state)) return { tone: "warning", label: t("organizer.wait") };
  if (state.busy) return working(t("organizer.busy"));
  if (state.pending) return { tone: "info", label: tf("organizer.pending", { n: state.pending }) };
  if (state.retrieval === "local" && p?.model === "downloading") return working(t("organizer.downloading"));
  if (state.retrieval === "local" && (p?.model === "offline" || p?.model === "missing"))
    return { tone: "active", label: t("organizer.keywordFallback") };
  return { tone: "active", label: t(p?.total ? "organizer.ready" : "organizer.on") };
}

export function organizerStatus({ label, progress }: Badge) {
  return progress && progress !== "indeterminate" ? `${label} ${progress.current}/${progress.total}` : label;
}

export function OrganizerRibbonButton({ badge, reviews, locked, disabled, onClick }: {
  badge: Badge; reviews: number; locked: boolean; disabled: boolean; onClick: () => void;
}) {
  const { tone, label, progress } = badge;
  const status = organizerStatus(badge);
  const title = t("organizer.progress");
  const review = reviews ? tf("organizer.review", { n: reviews }) : "";
  const description = (locked ? [t("organizer.extraction"), t("capture.locked")] : [
    status.startsWith(t("organizer.title")) ? t("organizer.manual") : title, status, review === status ? "" : review,
  ]).filter(Boolean).join(wb.currentLang === "zh" ? "，" : ", ");
  const meter = progress === "indeterminate" ? undefined : progress;
  const percent = meter && Math.min(100, 100 * meter.current / meter.total);
  return (
    <Tooltip.Root>
      <Tooltip.Trigger delay={180} id="top-organizer-status" className="ribbon-icon ks-status-chip"
        data-tone={tone} data-progress={progress ? (meter ? "known" : "indeterminate") : undefined}
        aria-haspopup="dialog" aria-label={description} onClick={onClick}
        render={<button type="button" disabled={locked || disabled} />}>
        <Icon name="inboxSparkles" />
        {progress && (
          <svg className="ks-organizer-ring" aria-hidden="true" viewBox="0 0 28 28" fill="none" strokeWidth="1.6">
            <circle cx="14" cy="14" r="12" stroke="var(--status-info)" opacity=".24" />
            <circle cx="14" cy="14" r="12" stroke="var(--status-info)" transform="rotate(-90 14 14)"
              pathLength="100" strokeDasharray="100" strokeDashoffset={100 - (percent ?? 28)} />
          </svg>
        )}
        <span className="ks-sr-only">{status}</span>
      </Tooltip.Trigger>
      <Tooltip.Portal container={hudPortalContainer()}>
        <Tooltip.Positioner positionMethod="fixed" side="right" align="end" sideOffset={10}>
          <Tooltip.Popup role="tooltip" className="ks-organizer-tip">
            {meter && percent !== undefined && !locked ? (
              <>
                <div><strong>{title}</strong><span>{Math.floor(percent)}%</span></div>
                <progress aria-label={label} max={meter.total} value={meter.current} />
                <div><span>{label}</span><span>{meter.current} / {meter.total}</span></div>
                {review && <span className="ks-organizer-review">{review}</span>}
              </>
            ) : description}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
