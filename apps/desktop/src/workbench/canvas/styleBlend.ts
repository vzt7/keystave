// Cross-dissolve of a style module's data during a theme switch: numbers and RGB triples (alone, in a style
// object or in a list) ease with the switch's smoothstep; anything else (a particle kind, a grid pattern)
// flips halfway.

type StyleValue = number | string | readonly number[];

function blendValue(from: StyleValue, to: StyleValue, t: number, mix: number): StyleValue {
  if (typeof from === "number" && typeof to === "number") return from + (to - from) * t;
  if (Array.isArray(from) && Array.isArray(to) && from.length === to.length) {
    return from.map((value: number, i: number) => value + ((to[i] as number) - value) * t);
  }
  return mix < 0.5 ? from : to;
}

/** `from` blended towards `to` at switch progress `mix` (0–1); `to` itself once settled. */
export function blendStyle<Style extends object>(from: Style, to: Style, mix: number): Style {
  if (mix >= 0.999 || from === to) return to;
  const t = mix * mix * (3 - 2 * mix);
  if (Array.isArray(to)) {
    // A list (a backdrop palette): entries blend pairwise; extra entries come from `to`.
    const list = from as unknown as readonly StyleValue[];
    return to.map((value: StyleValue, i: number) =>
      list[i] === undefined ? value : blendValue(list[i], value, t, mix),
    ) as unknown as Style;
  }
  const blended: Record<string, StyleValue> = {};
  for (const [key, value] of Object.entries(to) as [string, StyleValue][]) {
    const previous = (from as Record<string, StyleValue>)[key];
    blended[key] = previous === undefined ? value : blendValue(previous, value, t, mix);
  }
  return blended as Style;
}
