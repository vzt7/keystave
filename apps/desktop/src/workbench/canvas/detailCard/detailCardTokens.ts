// Node detail card visual tokens: type scale, ink ladder and per-theme plate surfaces.
// Text and hairline colours follow the DESIGN.md Editorial Obsidian ladder (`ink`, `body`, `muted`).

const SANS = `"Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
const MONO = `"JetBrains Mono", "SF Mono", "PingFang SC", monospace`;

/** Smallest glyph size on the card, in logical px (before the zoom-compensating card scale). */
export const DETAIL_CARD_MIN_FONT_PX = 11;

export const DETAIL_CARD_FONTS = {
  headerType: `500 12px ${SANS}`,
  headerMeta: `400 12px ${SANS}`,
  headerMono: `400 11px ${MONO}`,
  badge: `500 11px ${SANS}`,
  body: `400 13px ${SANS}`,
  sectionTitle: `500 11px ${SANS}`,
  row: `400 12px ${SANS}`,
  rowRelation: `500 11px ${SANS}`,
  meta: `400 11px ${SANS}`,
  metaMono: `400 11px ${MONO}`,
  button: `500 12px ${SANS}`,
} as const;

export const DETAIL_CARD_COLORS = {
  ink: "#FAF9F5",
  body: "#D4D2CA",
  muted: "#A09D96",
  faint: "#6C6A64",
  danger: "#FB7185",
  warning: "#FBBF24",
  dimmed: "#71717A",
  hairline: "rgba(250, 249, 245, 0.08)",
  rowHover: "rgba(250, 249, 245, 0.06)",
  buttonBorder: "rgba(250, 249, 245, 0.16)",
  buttonBorderHover: "rgba(250, 249, 245, 0.38)",
  buttonHoverFill: "rgba(250, 249, 245, 0.07)",
} as const;

export type DetailCardStatusTone = "default" | "warning" | "danger" | "muted";

export function detailCardToneColor(tone: DetailCardStatusTone): string {
  if (tone === "danger") return DETAIL_CARD_COLORS.danger;
  if (tone === "warning") return DETAIL_CARD_COLORS.warning;
  if (tone === "muted") return DETAIL_CARD_COLORS.faint;
  return DETAIL_CARD_COLORS.muted;
}

/** Opaque 3D inspection plate surface per visual theme (keeps each theme's hue). */
export function detailCardPlateSurface3D(theme: string, alpha: number): string {
  const a = Math.max(0, Math.min(1, alpha)).toFixed(3);
  if (theme === "glass") return `rgba(14, 26, 44, ${a})`;
  if (theme === "tabletop") return `rgba(9, 12, 26, ${a})`;
  if (theme === "terrain") return `rgba(26, 18, 36, ${a})`;
  return `rgba(10, 15, 32, ${a})`;
}
