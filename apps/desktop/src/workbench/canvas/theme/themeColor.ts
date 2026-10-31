// Color helpers shared by the canvas theme runtime and the render passes.

/** Smoothstep blend between two `#RRGGBB` colors; anything else returns `hexB` unchanged. */
export function lerpHexColor(hexA: string, hexB: string, t: number): string {
  if (t >= 0.999 || hexA === hexB) return hexB;
  if (t <= 0.001) return hexA;
  const smoothT = t * t * (3 - 2 * t);
  const a = hexA.replace("#", "").trim();
  const b = hexB.replace("#", "").trim();
  if (a.length !== 6 || b.length !== 6) return hexB;
  const rA = parseInt(a.slice(0, 2), 16);
  const gA = parseInt(a.slice(2, 4), 16);
  const bA = parseInt(a.slice(4, 6), 16);
  const rB = parseInt(b.slice(0, 2), 16);
  const gB = parseInt(b.slice(2, 4), 16);
  const bB = parseInt(b.slice(4, 6), 16);
  const r = Math.round(rA + (rB - rA) * smoothT);
  const g = Math.round(gA + (gB - gA) * smoothT);
  const bl = Math.round(bA + (bB - bA) * smoothT);
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${bl.toString(16).padStart(2, "0")}`;
}

/** `#RRGGBB` as `rgba(r, g, b, alpha)` with the alpha clamped and fixed to 3 decimals. */
export function hexToRgbaString(hex: string, alpha: number): string {
  const clean = hex.replace("#", "").trim();
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const a = Math.max(0, Math.min(1, alpha)).toFixed(3);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}
