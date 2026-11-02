// The single container every Base UI popup portals into (docs/engineering/hud-react-migration.md D4).
export const HUD_PORTAL_ID = "ks-react-portal";

/** `#ks-react-portal`, or `undefined` (Base UI then falls back to `document.body`) when it is absent. */
export function hudPortalContainer(): HTMLElement | undefined {
  if (typeof document === "undefined") return undefined;
  return document.getElementById(HUD_PORTAL_ID) ?? undefined;
}
