// Calendar dates and mutation timestamps on the user's local clock: the HUD's counterpart of `keystave_core::local_today()`.

/**
 * `date` as `YYYY-MM-DD` on the local calendar. `toISOString()` gives the UTC day, which is
 * yesterday or tomorrow for part of every day outside UTC ([PIT-35]).
 */
export function localDateString(date: Date = new Date()): string {
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Formats a `mutation_log.created_at` timestamp (`YYYY-MM-DD HH:MM:SS` UTC from SQLite
 * `CURRENT_TIMESTAMP`, ISO-8601, or a bare `YYYY-MM-DD`) as `YYYY-MM-DD HH:MM:SS` on the local clock.
 */
export function formatMutationDateTime(createdAt: string | null | undefined): string {
  const raw = (createdAt ?? "").trim();
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return raw;
  }
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw)
    ? `${raw.replace(" ", "T")}Z`
    : raw;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    return raw;
  }
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${localDateString(parsed)} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}:${pad(parsed.getSeconds())}`;
}
