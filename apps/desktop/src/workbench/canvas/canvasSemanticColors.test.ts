// Canvas semantic color rules (`docs/modules/canvas-themes.md` §2.4, §2.5): layer, status and relation
// colors mean the same in every theme.
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { BUILTIN_TERRITORY_MODULES } from "../../sdf/territoryModules.ts";
import {
  COGNITIVE_LAYER_COLORS,
  resolveCognitiveLayerAccentColor,
  statusAccentColor,
} from "./drawPrimitives.ts";
import {
  EDGE_STATUS_COLOR_HOLD,
  edgeColorMixAt,
  evaluateCanvasEdgeHighlightProfile,
  isAssociativeEdgeRelation,
  packetStreamAlpha,
  resolveEdgeEndpointColors,
  type CanvasEdgeHighlightProfileInput,
} from "./edgeStyling.ts";
import { hexToOklab } from "./theme/themeColor.ts";

const STALE = "#F59E0B";
const FALSIFIED = "#F43F5E";
const STATUS_COLORS = [STALE, FALSIFIED];

const deltaE = (a: string, b: string): number => {
  const [l1, a1, b1] = hexToOklab(a);
  const [l2, a2, b2] = hexToOklab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
};
const chroma = (hex: string): number => {
  const [, a, b] = hexToOklab(hex);
  return Math.hypot(a, b);
};
const hue = (hex: string): number => {
  const [, a, b] = hexToOklab(hex);
  return ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
};
/** OKLCH hue distance, or `Infinity` when either color is near-grey (the §6.2 convention). */
const hueGap = (a: string, b: string): number => {
  if (chroma(a) <= 0.04 || chroma(b) <= 0.04) return Number.POSITIVE_INFINITY;
  const d = Math.abs(hue(a) - hue(b)) % 360;
  return Math.min(d, 360 - d);
};
/** A shader slab color (linear RGB before tone mapping) as an sRGB `#RRGGBB`. */
const linearTripleToHex = (rgb: readonly number[]): string =>
  `#${rgb
    .map((channel) => {
      const c = Math.min(1, Math.max(0, channel));
      const encoded = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
      return Math.round(encoded * 255)
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;

describe("cognitive layer colors", () => {
  const layers = [1, 2, 3, 4, 5] as const;

  it("are fixed per layer and ignore the theme accent", () => {
    for (const layer of layers) {
      assert.equal(resolveCognitiveLayerAccentColor(layer), COGNITIVE_LAYER_COLORS[layer]);
      for (const accent of ["#5AB8F5", "#8F7CFF", "#5CCB8F", "#E8E4DA"]) {
        assert.equal(
          statusAccentColor("active", "main", accent, layer),
          COGNITIVE_LAYER_COLORS[layer],
          `layer ${layer} under accent ${accent}`,
        );
      }
    }
  });

  it("stay at least 30° of hue apart and clear of the status colors", () => {
    for (const a of layers) {
      for (const b of layers) {
        if (a >= b) continue;
        const ca = COGNITIVE_LAYER_COLORS[a];
        const cb = COGNITIVE_LAYER_COLORS[b];
        assert.ok(hueGap(ca, cb) >= 30, `layers ${a} and ${b}: ${hueGap(ca, cb).toFixed(1)}° apart`);
        assert.ok(deltaE(ca, cb) >= 0.08, `layers ${a} and ${b}: ΔE ${deltaE(ca, cb).toFixed(3)}`);
      }
      for (const status of STATUS_COLORS) {
        const color = COGNITIVE_LAYER_COLORS[a];
        assert.ok(hueGap(color, status) >= 30, `layer ${a} vs ${status}: ${hueGap(color, status).toFixed(1)}°`);
        assert.ok(deltaE(color, status) >= 0.15, `layer ${a} vs ${status}: ΔE ${deltaE(color, status).toFixed(3)}`);
      }
    }
  });

  it("draws principles in ivory, not in a gold that reads as stale", () => {
    assert.ok(chroma(COGNITIVE_LAYER_COLORS[5]) <= 0.04, "Layer 5 is near-achromatic");
  });

  it("keeps principle territory trim clear of the stale amber in every slab module", () => {
    for (const module of BUILTIN_TERRITORY_MODULES) {
      const rim = linearTripleToHex(module.style.rimPrinciple);
      assert.ok(
        hueGap(rim, STALE) >= 30 && deltaE(rim, STALE) >= 0.15,
        `${module.id} rimPrinciple ${rim} reads as stale`,
      );
    }
  });
});

describe("territory decks", () => {
  it("are opaque enough for an island to read against the floor", () => {
    for (const module of BUILTIN_TERRITORY_MODULES) {
      assert.ok(module.style.deckOpacity >= 0.4, `${module.id} deckOpacity ${module.style.deckOpacity}`);
    }
  });
});

describe("edge status hue", () => {
  const fact = COGNITIVE_LAYER_COLORS[1];

  it("holds a status color near its own endpoint only", () => {
    const toStale = resolveEdgeEndpointColors({
      mainlineAccentHex: "#5AB8F5",
      sourceAccentHex: fact,
      targetAccentHex: STALE,
      sourceStatus: "active",
      targetStatus: "stale",
    });
    assert.equal(toStale.startHex, fact);
    assert.equal(toStale.endHex, STALE);
    assert.equal(toStale.midHex, fact, "the middle of the wire keeps the healthy end's color");
    assert.equal(toStale.colorHold, -EDGE_STATUS_COLOR_HOLD);

    const fromFalsified = resolveEdgeEndpointColors({
      mainlineAccentHex: "#5AB8F5",
      sourceAccentHex: FALSIFIED,
      targetAccentHex: fact,
      sourceStatus: "falsified",
      targetStatus: "active",
    });
    assert.equal(fromFalsified.midHex, fact);
    assert.equal(fromFalsified.colorHold, EDGE_STATUS_COLOR_HOLD);
  });

  it("blends evenly when both or neither endpoint carries a status", () => {
    const both = resolveEdgeEndpointColors({
      mainlineAccentHex: "#5AB8F5",
      sourceAccentHex: FALSIFIED,
      targetAccentHex: STALE,
      sourceStatus: "falsified",
      targetStatus: "stale",
    });
    assert.equal(both.colorHold ?? 0, 0);
    const neither = resolveEdgeEndpointColors({
      mainlineAccentHex: "#5AB8F5",
      sourceAccentHex: fact,
      targetAccentHex: COGNITIVE_LAYER_COLORS[4],
      sourceStatus: "active",
      targetStatus: "active",
    });
    assert.equal(neither.colorHold ?? 0, 0);
    const negative = resolveEdgeEndpointColors({
      mainlineAccentHex: "#5AB8F5",
      isNeg: true,
      sourceStatus: "active",
      targetStatus: "falsified",
    });
    assert.deepEqual([negative.startHex, negative.midHex, negative.endHex], [FALSIFIED, FALSIFIED, FALSIFIED]);
    assert.equal(negative.colorHold ?? 0, 0);
  });

  it("maps a position on the wire to its start-to-end color mix", () => {
    assert.ok(EDGE_STATUS_COLOR_HOLD > 0 && EDGE_STATUS_COLOR_HOLD <= 0.35);
    assert.equal(edgeColorMixAt(0.5, 0), 0.5);
    assert.equal(edgeColorMixAt(0, 0.3), 0);
    assert.equal(edgeColorMixAt(0.3, 0.3), 1);
    assert.equal(edgeColorMixAt(0.5, 0.3), 1);
    assert.equal(edgeColorMixAt(0.5, -0.3), 0);
    assert.equal(edgeColorMixAt(0.7, -0.3), 0);
    assert.equal(edgeColorMixAt(1, -0.3), 1);
  });
});

function profileInput(
  overrides: Partial<CanvasEdgeHighlightProfileInput> = {},
): CanvasEdgeHighlightProfileInput {
  return {
    mode: "3d",
    isDimmedOtherDoc: false,
    hasSelection: false,
    selectedCount: 0,
    isSourceSelected: false,
    isTargetSelected: false,
    isSourceHovered: false,
    isTargetHovered: false,
    hasActiveSpotlight: false,
    sourceInSpotlight: false,
    targetInSpotlight: false,
    sourceSpotMix: 1,
    targetSpotMix: 1,
    sourceEmphMix: 0,
    targetEmphMix: 0,
    sourceTemporalPresence: 1,
    targetTemporalPresence: 1,
    sourceTemporalPulse: 0,
    targetTemporalPulse: 0,
    edgeBranchAlpha: 1,
    backboneWeight: 0.2,
    idleHighlightBoost: 0.05,
    isWhatIf: false,
    edgeIntensity: "focus_reactive",
    ...overrides,
  };
}

describe("associative links", () => {
  it("are recognized by relation name", () => {
    assert.equal(isAssociativeEdgeRelation("LINKS"), true);
    assert.equal(isAssociativeEdgeRelation("links"), true);
    assert.equal(isAssociativeEdgeRelation("CAUSES"), false);
    assert.equal(isAssociativeEdgeRelation("SUPPORTS"), false);
    assert.equal(isAssociativeEdgeRelation(undefined), false);
  });

  it("rest as quiet hairlines without particles", () => {
    for (const mode of ["2d", "3d"] as const) {
      for (const edgeIntensity of ["focus_reactive", "minimal"] as const) {
        const causes = evaluateCanvasEdgeHighlightProfile(profileInput({ mode, edgeIntensity, relation: "CAUSES" }));
        const links = evaluateCanvasEdgeHighlightProfile(profileInput({ mode, edgeIntensity, relation: "LINKS" }));
        assert.equal(links.targetParticle, 0, `${mode}/${edgeIntensity}: no idle particles`);
        assert.ok(links.targetHighlight < causes.targetHighlight, `${mode}/${edgeIntensity}: dimmer than causes`);
        assert.ok(links.peakEdgeAlpha < causes.peakEdgeAlpha, `${mode}/${edgeIntensity}: fainter wire`);
        assert.ok(links.widthScale <= 0.6, `${mode}/${edgeIntensity}: widthScale ${links.widthScale}`);
        assert.equal(causes.widthScale, 1);
      }
    }
  });

  it("draw like any edge once an endpoint is in focus or intensity is full", () => {
    const selected = evaluateCanvasEdgeHighlightProfile(
      profileInput({ relation: "LINKS", hasSelection: true, selectedCount: 1, isSourceSelected: true }),
    );
    assert.equal(selected.targetHighlight, 1);
    assert.equal(selected.widthScale, 1);
    const full = evaluateCanvasEdgeHighlightProfile(profileInput({ relation: "LINKS", edgeIntensity: "full" }));
    const fullCauses = evaluateCanvasEdgeHighlightProfile(profileInput({ relation: "CAUSES", edgeIntensity: "full" }));
    assert.equal(full.targetHighlight, fullCauses.targetHighlight);
    assert.equal(full.targetParticle, fullCauses.targetParticle);
    assert.equal(full.widthScale, 1);
  });
});

describe("packet edge style", () => {
  it("shows its marching packets only on highlighted edges", () => {
    assert.equal(packetStreamAlpha(0.4, 0.45, 1), 0, "an idle edge stays a plain wire");
    assert.equal(packetStreamAlpha(0.4, 0.54, 1), 0, "even with the strongest idle boost");
    assert.ok(packetStreamAlpha(1, 1, 1) > 0.9, "a selected edge carries packets");
    assert.equal(packetStreamAlpha(1, 1, 0), 0, "an edge outside the time slice carries none");
  });
});

describe("canvas legend (#canvas-help-popover)", () => {
  const html = fs.readFileSync(new URL("../../../index.html", import.meta.url), "utf8");
  const legend = html.slice(
    html.indexOf('id="canvas-help-popover"'),
    html.indexOf('data-i18n="help.controlsTitle"'),
  );

  it("shows each cognitive layer in its canvas color", () => {
    for (const layer of [1, 2, 3, 4, 5] as const) {
      const match = legend.match(new RegExp(`data-legend-layer="${layer}" style="background:(#[0-9A-Fa-f]{6})"`));
      assert.ok(match, `layer ${layer} has a legend dot`);
      assert.equal(match[1].toUpperCase(), COGNITIVE_LAYER_COLORS[layer]);
      assert.ok(legend.includes(`"legend.layer${layer}"`), `layer ${layer} is labelled`);
    }
  });

  it("shows the fixed status colors, a dashed what-if mark and no single 'active' color", () => {
    assert.match(legend, new RegExp(`data-legend-status="stale" style="background:${STALE}"`));
    assert.match(legend, new RegExp(`data-legend-status="falsified" style="background:${FALSIFIED}"`));
    assert.ok(legend.includes('data-legend-status="what-if"'));
    assert.ok(!legend.includes("legend.active"), "active nodes take their layer color");
    assert.ok(!/#10B981|#38BDF8/i.test(legend), "no retired single-color 'active' or 'what-if' dot");
  });

  it("explains the edge kinds", () => {
    for (const kind of ["causal", "link", "negative"]) {
      assert.ok(legend.includes(`data-legend-edge="${kind}"`), `edge kind ${kind}`);
    }
    const causal = legend.match(/data-legend-edge="causal" style="background:linear-gradient\(90deg, (#[0-9A-F]{6}), (#[0-9A-F]{6})\)"/);
    assert.ok(causal, "the causal swatch blends two layer colors, as positive edges do");
    assert.deepEqual([causal[1], causal[2]], [COGNITIVE_LAYER_COLORS[1], COGNITIVE_LAYER_COLORS[4]]);
    assert.match(legend, new RegExp(`data-legend-edge="negative" style="border-top-color:${FALSIFIED}"`));
  });

  it("lives in one place: the hidden legacy bar keeps only the mode hint", () => {
    const bar = html.slice(html.indexOf('id="graph-legend-bar"'), html.indexOf('id="canvas-zoom-hud"'));
    assert.ok(bar.includes('data-i18n="legend.hint"'));
    assert.ok(!bar.includes("legend-dot"));
  });
});
