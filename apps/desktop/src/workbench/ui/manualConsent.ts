import { t } from "../core/i18n.ts";

// The dialog, sidebar and empty canvas authorize the same whole-note queue.
export function manualConsent(permission?: string) {
  if (permission === "read_only") return t("organizer.readOnly");
  return t(permission === "confirm_writes" ? "doc.extractBatchReviewDesc" : "doc.extractBatchConfirmDesc");
}
