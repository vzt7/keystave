// Calendar dates on the user's local clock: the HUD's counterpart of `keystave_core::local_today()`.

/**
 * `date` as `YYYY-MM-DD` on the local calendar. `toISOString()` gives the UTC day, which is
 * yesterday or tomorrow for part of every day outside UTC ([PIT-35]).
 */
export function localDateString(date: Date = new Date()): string {
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
