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

const toLinear = (channel: number) => {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const toChannel = (linear: number) => {
  const value = Math.min(1, Math.max(0, linear));
  const encoded = value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
  return Math.round(encoded * 255);
};

/** `#RRGGBB` as OKLab `[L, a, b]`. */
export function hexToOklab(hex: string): [number, number, number] {
  const r = toLinear(parseInt(hex.slice(1, 3), 16));
  const g = toLinear(parseInt(hex.slice(3, 5), 16));
  const b = toLinear(parseInt(hex.slice(5, 7), 16));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToHex([lightness, a, b]: [number, number, number]): string {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const channels = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return `#${channels.map((linear) => toChannel(linear).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Smoothstep blend between two `#RRGGBB` colors in OKLab, so a theme switch passes through
 * perceptually even colors instead of the greyer sRGB midpoints (§6.4). Endpoints are returned as given.
 */
export function lerpHexColorOklab(hexA: string, hexB: string, t: number): string {
  if (t >= 0.999 || hexA === hexB) return hexB;
  if (t <= 0.001) return hexA;
  if (!/^#[0-9a-fA-F]{6}$/.test(hexA) || !/^#[0-9a-fA-F]{6}$/.test(hexB)) return hexB;
  const smoothT = t * t * (3 - 2 * t);
  const from = hexToOklab(hexA);
  const to = hexToOklab(hexB);
  return oklabToHex([
    from[0] + (to[0] - from[0]) * smoothT,
    from[1] + (to[1] - from[1]) * smoothT,
    from[2] + (to[2] - from[2]) * smoothT,
  ]);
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
