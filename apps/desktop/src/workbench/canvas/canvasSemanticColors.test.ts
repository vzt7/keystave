// Canvas semantic color rules (`docs/standards/frontend-and-canvas.md`): layer, status and relation
// colors mean the same in every theme.
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { BUILTIN_BACKDROP_MODULES } from "../../sdf/backdropModules.ts";
import { BUILTIN_SCULPTURE_MODULES } from "../../sdf/sculptureModules.ts";
import { BUILTIN_TERRITORY_MODULES } from "../../sdf/territoryModules.ts";
import { buildSdfFragmentShaders, deriveVolumetricBackdropAccent } from "../../sdfStudioRenderer.ts";
import {
  resetCausalWaveForTest,
  sampleCausalWaveEdgeEnergy,
  triggerCausalSelectionWave,
} from "./causalWave.ts";
import {
  CANVAS_LEGEND_CLASS_ITEMS,
  CANVAS_LEGEND_EDGE_SPECS,
  CANVAS_LEGEND_STATUS_COLORS,
} from "./canvasLegendModel.ts";
import {
  NODE_CLASS_COLORS,
  SEMANTIC_HUE_FAMILIES,
  resolveNodeClassAccentColor,
  statusAccentColor,
} from "./drawPrimitives.ts";
import {
  applyRestingEdgeColorRestraint,
  EDGE_STATUS_COLOR_HOLD,
  edgeColorMixAt,
  evaluateCanvasEdgeHighlightProfile,
  computeEdgeWeightSalience,
  stepBackgroundProfile3D,
  isAssociativeEdgeRelation,
  packetStreamAlpha,
  resolveEdgeEndpointColors,
  resolveEdgeRelationStyle,
  RESTING_NEUTRAL_EDGE_HEX,
  type CanvasEdgeHighlightProfileInput,
} from "./edgeStyling.ts";
import {
  CAPTION_3D_MAX_DECORATOR_BADGES,
  NO_CAPTION_3D_DECORATIONS,
  placeCaption3DBadges,
  resolveCaption3DDecorations,
} from "./captionDecorations3d.ts";
import { directSelectionNeighbors } from "./nodeRenderModel.ts";
import { hexToOklab } from "./theme/themeColor.ts";
import { listCanvasThemes } from "./theme/themeRegistry.ts";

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

describe("semantic class & hue family colors", () => {
  const chromaticFamilies = ["observe", "reason", "inquire", "act"] as const;
  const classes = [
    "evidence",
    "claim",
    "question",
    "option",
    "decision",
    "outcome",
    "goal",
    "principle",
  ] as const;

  it("are fixed per semantic class and ignore the theme accent", () => {
    for (const cls of classes) {
      assert.equal(resolveNodeClassAccentColor(cls), NODE_CLASS_COLORS[cls]);
      for (const accent of ["#5AB8F5", "#8F7CFF", "#5CCB8F", "#E8E4DA"]) {
        assert.equal(
          statusAccentColor("active", "main", accent, cls),
          NODE_CLASS_COLORS[cls],
          `class ${cls} under accent ${accent}`,
        );
      }
    }
    assert.equal(
      statusAccentColor("active", "main", "#5AB8F5", "unclassified", "#A09D96"),
      "#A09D96",
      "unclassified uses ink.muted, never #52525B",
    );
  });

  it("keep chromatic hue families at least 30° apart and clear of status colors", () => {
    for (let i = 0; i < chromaticFamilies.length; i++) {
      const ca = SEMANTIC_HUE_FAMILIES[chromaticFamilies[i]!];
      for (let j = i + 1; j < chromaticFamilies.length; j++) {
        const cb = SEMANTIC_HUE_FAMILIES[chromaticFamilies[j]!];
        assert.ok(hueGap(ca, cb) >= 30, `${chromaticFamilies[i]} and ${chromaticFamilies[j]}: ${hueGap(ca, cb).toFixed(1)}° apart`);
        assert.ok(deltaE(ca, cb) >= 0.08, `${chromaticFamilies[i]} and ${chromaticFamilies[j]}: ΔE ${deltaE(ca, cb).toFixed(3)}`);
      }
      for (const status of STATUS_COLORS) {
        assert.ok(hueGap(ca, status) >= 30, `${chromaticFamilies[i]} vs ${status}: ${hueGap(ca, status).toFixed(1)}°`);
        assert.ok(deltaE(ca, status) >= 0.15, `${chromaticFamilies[i]} vs ${status}: ΔE ${deltaE(ca, status).toFixed(3)}`);
      }
    }
  });

  it("shares blue only for options and outcomes, ivory for principles and goals", () => {
    assert.deepEqual(classes.map((cls) => NODE_CLASS_COLORS[cls]), [
      "#A29F9B", "#53BFD3", "#BC91EC", "#729ADB", "#C1CFE0", "#729ADB", "#F3E6BD", "#F3E6BD",
    ]);
    assert.ok(chroma(NODE_CLASS_COLORS.evidence) < 0.01);
    assert.ok(deltaE(NODE_CLASS_COLORS.decision, NODE_CLASS_COLORS.option) >= 0.15);
    assert.ok(deltaE(NODE_CLASS_COLORS.principle, STALE) >= 0.15);
    assert.notEqual(CANVAS_LEGEND_CLASS_ITEMS.find((item) => item.cls === "option")?.dotVariant,
      CANVAS_LEGEND_CLASS_ITEMS.find((item) => item.cls === "outcome")?.dotVariant);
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

  it("keeps 2.5D territory plinths shallow and quiet", () => {
    for (const module of BUILTIN_TERRITORY_MODULES) {
      assert.ok(module.style.patternWeight <= 0.3, `${module.id} patternWeight ${module.style.patternWeight}`);
    }
    const shaders = buildSdfFragmentShaders([
      ...BUILTIN_BACKDROP_MODULES,
      ...BUILTIN_TERRITORY_MODULES,
      ...BUILTIN_SCULPTURE_MODULES,
    ]);
    const rendererSource = fs.readFileSync(new URL("../../sdfStudioRenderer.ts", import.meta.url), "utf8");
    assert.match(rendererSource, /float pad = 32\.0;/);
    assert.match(rendererSource, /\(\-4\.0 - pPlane\.z\)/);
    assert.match(rendererSource, /\(\-8\.0 - pPlane\.z\)/);
    assert.match(shaders.slab, /\(0\.045 \+ focusAlpha \* 0\.05\)/);
    assert.match(shaders.slab, /baseDeckOpacity \* 0\.62/);
    assert.match(shaders.slab, /\(0\.44 \+ focusAlpha \* 0\.18\)/);
    assert.match(shaders.slab, /deckLiftTint \* \(0\.16 \+ 0\.22 \* deckKeySheen \+ 0\.12 \* focusAlpha\)/);
    assert.doesNotMatch(rendererSource, /float pad = 54\.0/);
  });
});

describe("calm canvas background", () => {
  const builtins = listCanvasThemes().filter((theme) => theme.source === "builtin");
  const lightness = (hex: string) => hexToOklab(hex)[0];
  const chroma = (hex: string) => {
    const [, a, b] = hexToOklab(hex);
    return Math.hypot(a, b);
  };

  it("keeps every built-in floor and deck still, so motion on the canvas always means the graph", () => {
    for (const theme of builtins) {
      const backdrop = BUILTIN_BACKDROP_MODULES.find((module) => module.id === theme.modules.backdrop3d);
      assert.ok(backdrop, `${theme.id} names a bundled backdrop3d module`);
      assert.ok(!backdrop.chunk.glsl.includes("u_time"), `${theme.id} floor ${backdrop.id} animates`);
    }
    const shaders = buildSdfFragmentShaders([
      ...BUILTIN_BACKDROP_MODULES,
      ...BUILTIN_TERRITORY_MODULES,
      ...BUILTIN_SCULPTURE_MODULES,
    ]);
    assert.equal(shaders.slab.split("u_time").length - 1, 1, "the deck shader only declares u_time");
  });

  it("fades every built-in floor pattern before it crowds into moire", () => {
    for (const theme of builtins) {
      const glsl = BUILTIN_BACKDROP_MODULES.find((module) => module.id === theme.modules.backdrop3d)!.chunk.glsl;
      assert.ok(glsl.includes("ksPatternFade") || glsl.includes("fwidth"), `${theme.id} floor never fades`);
    }
  });

  it("keeps the default dotgrid readable through the horizon after the fine grid fades", () => {
    const dotgrid = BUILTIN_BACKDROP_MODULES.find((module) => module.id === "dotgrid")!;
    assert.match(dotgrid.chunk.glsl, /float fineFade = ksPatternFade\(wPos, pitch\);/);
    assert.match(dotgrid.chunk.glsl, /float coarsePitch = 176\.0;/);
    assert.match(dotgrid.chunk.glsl, /float coarseFade = ksPatternFade\(wPos, coarsePitch\) \* \(1\.0 - fineFade\);/);
    assert.match(dotgrid.chunk.glsl, /horizonCol \+= KS_PAL\(2\) \* coarseDotMask/);
  });

  it("gives every built-in a near-neutral ground at Studio's lightness, with decks a step above it", () => {
    const studio = builtins.find((theme) => theme.id === "studio")!;
    for (const theme of builtins) {
      const ground = theme.tokens["canvas.ground"]!;
      const deck = theme.tokens["surface.deck"]!;
      const card = theme.tokens["surface.card"]!;
      assert.ok(chroma(ground) <= 0.02, `${theme.id} ground ${ground} is too colorful`);
      assert.ok(
        Math.abs(lightness(ground) - lightness(studio.tokens["canvas.ground"]!)) <= 0.02,
        `${theme.id} ground ${ground} strays from Studio's lightness`,
      );
      const deckStep = lightness(deck) - lightness(ground);
      const cardStep = lightness(card) - lightness(ground);
      assert.ok(deckStep >= 0.04 && deckStep <= 0.08, `${theme.id} deck ${deck} step ${deckStep.toFixed(3)}`);
      assert.ok(cardStep >= 0.02 && cardStep <= 0.05, `${theme.id} card ${card} step ${cardStep.toFixed(3)}`);
    }
  });

  it("renders volumetric 3D with a seam-free cyclorama and recessed datum stage (zero equator line or atan seam)", () => {
    const shaders = buildSdfFragmentShaders([
      ...BUILTIN_BACKDROP_MODULES,
      ...BUILTIN_TERRITORY_MODULES,
      ...BUILTIN_SCULPTURE_MODULES,
    ]);
    assert.match(shaders.backdrop, /evalVolumetricStudioSpace/);
    assert.match(shaders.backdrop, /evalCubeFacePinpoints/);
    assert.match(shaders.backdrop, /ksValueNoise3D/);
    assert.match(shaders.backdrop, /uniform vec4 u_volStage;/);
    assert.match(shaders.backdrop, /uniform vec3 u_volAccent;/);
    assert.match(shaders.territoryField, /uniform float u_fieldZ;/);
    assert.match(shaders.territoryField, /uniform float u_volumetricMix;/);
    // Horizon regression: only downward-facing rays may sample the 2.5D floor. An upward ray must
    // stay on the volumetric path instead of receiving a fabricated floor intersection.
    assert.match(shaders.backdrop, /float rayPointsToFloor = step\(0\.0001, -raySlope\.z\);/);
    assert.match(shaders.backdrop, /float floorHorizonMask = 1\.0 - smoothstep\(-0\.24, -0\.04, rd\.z\);/);
    assert.match(shaders.backdrop, /float floorValid = floorHorizonMask \* rayPointsToFloor \* \(1\.0 - volMix\);/);
    assert.doesNotMatch(shaders.backdrop, /smoothstep\(-0\.04, -0\.24, rd\.z\)/);
    assert.doesNotMatch(shaders.backdrop, /safeSlopeZ\s*=\s*min\(raySlope\.z/);
    // Regression guards: never re-introduce equator line, 15-deg spherical wireframe, circular floor rings, or atan(y, x) seam
    assert.doesNotMatch(shaders.backdrop, /\beqLine\b/);
    assert.doesNotMatch(shaders.backdrop, /\blonLine\b|\blatLine\b/);
    assert.doesNotMatch(shaders.backdrop, /\bcompassTicks\b|\bring1\b|\bring2\b|\bring3\b/);
    assert.doesNotMatch(shaders.backdrop, /atan\s*\(\s*rd\.y\s*,\s*rd\.x\s*\)/);
    assert.doesNotMatch(shaders.backdrop, /evalVolumetricSkyDome/);

    // Palette-derived volumetric accent preserves each module's own hue (no cold-blue pollution on warm/neutral themes)
    const byId = new Map(BUILTIN_BACKDROP_MODULES.map((m) => [m.id, (m.palette ?? []).map((p) => p.color)]));
    const oasisAcc = deriveVolumetricBackdropAccent(byId.get("flagstone")!);
    assert.ok(oasisAcc[0] > oasisAcc[1] && oasisAcc[1] > oasisAcc[2], `flagstone stays warm (${oasisAcc.join(",")})`);
    const studioAcc = deriveVolumetricBackdropAccent(byId.get("dotgrid")!);
    assert.ok(
      Math.max(...studioAcc) - Math.min(...studioAcc) < 0.03,
      `dotgrid stays neutral (${studioAcc.join(",")})`,
    );
    const cosmosAcc = deriveVolumetricBackdropAccent(byId.get("starchart")!);
    assert.ok(cosmosAcc[2] > cosmosAcc[0], `starchart stays cool indigo (${cosmosAcc.join(",")})`);
    const skyAcc = deriveVolumetricBackdropAccent(byId.get("topo")!);
    assert.ok(skyAcc[1] > skyAcc[0], `topo stays jade-slate (${skyAcc.join(",")})`);
    const metroAcc = deriveVolumetricBackdropAccent(byId.get("motherboard")!);
    assert.ok(metroAcc[2] > metroAcc[1], `motherboard stays nocturnal violet (${metroAcc.join(",")})`);
  });

  it("keeps volumetric territory projection pads visible but restrained", () => {
    const shaders = buildSdfFragmentShaders([
      ...BUILTIN_BACKDROP_MODULES,
      ...BUILTIN_TERRITORY_MODULES,
      ...BUILTIN_SCULPTURE_MODULES,
    ]);
    const datumStart = shaders.backdrop.indexOf("Recessed world-space architectural datum stage");
    const datumEnd = shaders.backdrop.indexOf("Sparse crystalline 1px distant micro-pinpoints");
    assert.ok(datumStart >= 0 && datumEnd > datumStart, "found volumetric datum projection block");
    const datum = shaders.backdrop.slice(datumStart, datumEnd);

    assert.match(datum, /stageSurface = mix\(floorCol \* 1\.24, accentCol \* 0\.22, 0\.11\);/);
    assert.match(datum, /col = mix\(col, stageSurface, datumVis \* poolGlow \* 0\.44\);/);
    assert.match(datum, /padFill = mix\(floorCol \* 1\.32, accentCol \* 0\.20, 0\.14\);/);
    assert.match(datum, /col = mix\(col, padFill, insidePadMask \* datumVis \* 0\.36\);/);
    assert.match(datum, /padAO = exp\(-dOut \/ 24\.0\) \* 0\.13;/);
    assert.match(datum, /col \+= accentCol \* padRim \* 0\.084 \* datumVis;/);
    assert.match(datum, /gridPadQuiet = mix\(1\.0, 0\.62, insidePadMask\);/);
    assert.match(datum, /bayGrid \* 0\.072 \* bayFade/);
    assert.match(datum, /bayFiducial \* 0\.18 \* bayFade/);
    assert.match(datum, /subDot \* 0\.12 \* subFade/);
  });
});

describe("selection highlights across scene changes", () => {
  it("reuses visible adjacency across selections and rechecks visibility for a new branch", () => {
    let reads = 0;
    const edges = [
      { sClean: "a", tClean: "b", get isBranchVisible() { reads++; return true; } },
      { sClean: "b", tClean: "c", isBranchVisible: false },
      { sClean: "c", tClean: "d", isBranchVisible: true },
    ];
    assert.deepEqual(directSelectionNeighbors(edges, new Set(["a"]), null), new Set(["b"]));
    const visible = directSelectionNeighbors(edges, new Set(["b"]), "c");
    assert.deepEqual(visible, new Set(["a", "d"]));
    assert.equal(directSelectionNeighbors(edges, new Set(["b", "c"]), null), visible);
    assert.equal(reads, 1);
    const next = edges.map((edge) => ({ ...edge, isBranchVisible: edge.tClean !== "b" }));
    assert.deepEqual(directSelectionNeighbors(next, new Set(["b"]), "c"), new Set(["d"]));
  });

  it("reuses ordered wave routes across origins and drops old routes for a replacement scene", () => {
    let reads = 0;
    const edges = [
      { get source_id() { reads++; return "#a"; }, target_id: "#b" },
      { source_id: "b", target_id: "#b" },
      ...Array.from({ length: 12 }, (_, i) => ({ source_id: `u${i}`, target_id: "b" })),
    ];
    try {
      triggerCausalSelectionWave("#a", edges, 10);
      assert.ok(sampleCausalWaveEdgeEnergy("a", "b", 10.14) > 0);
      triggerCausalSelectionWave("b", edges, 11);
      assert.equal(reads, 1);
      assert.ok(sampleCausalWaveEdgeEnergy("a", "b", 11.18) > 0);
      assert.ok(sampleCausalWaveEdgeEnergy("u10", "b", 11.18) > 0);
      assert.equal(sampleCausalWaveEdgeEnergy("u11", "b", 11.18), 0);
      assert.equal(sampleCausalWaveEdgeEnergy("b", "b", 11.18), 0);
      const next = [{ source_id: "c", target_id: "b" }, ...edges.slice(1)];
      triggerCausalSelectionWave("b", next, 12);
      assert.equal(sampleCausalWaveEdgeEnergy("a", "b", 12.18), 0);
      assert.ok(sampleCausalWaveEdgeEnergy("c", "b", 12.18) > 0);
    } finally {
      resetCausalWaveForTest();
    }
  });
});

describe("edge status hue", () => {
  const fact = NODE_CLASS_COLORS.evidence;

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
      targetAccentHex: NODE_CLASS_COLORS.decision,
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
  it("keeps resting positive mainline edges calm silver hairlines and ignites full hues on focus", () => {
    const neutralPair = resolveEdgeEndpointColors({
      mainlineAccentHex: "#5AB8F5",
      sourceAccentHex: NODE_CLASS_COLORS.evidence,
      targetAccentHex: NODE_CLASS_COLORS.decision,
    });
    // Warm grey and pale steel already have very low chroma. Measure distance to the silver wire.
    const quiet = applyRestingEdgeColorRestraint(neutralPair, { smoothHighlight: 0.14 });
    assert.ok(deltaE(quiet.midHex, RESTING_NEUTRAL_EDGE_HEX) < 0.03);
    assert.deepEqual(applyRestingEdgeColorRestraint(neutralPair, { smoothHighlight: 0.85 }), neutralPair);
    const raw = resolveEdgeEndpointColors({
      mainlineAccentHex: "#5AB8F5",
      sourceAccentHex: NODE_CLASS_COLORS.claim,
      targetAccentHex: NODE_CLASS_COLORS.option,
      sourceStatus: "active",
      targetStatus: "active",
    });
    const resting = applyRestingEdgeColorRestraint(raw, {
      smoothHighlight: 0.14,
      neutralWireHex: RESTING_NEUTRAL_EDGE_HEX,
    });
    assert.ok(chroma(resting.midHex) < chroma(raw.midHex) * 0.35, "resting edge chroma is strongly restrained");
    const focused = applyRestingEdgeColorRestraint(raw, {
      smoothHighlight: 0.85,
      neutralWireHex: RESTING_NEUTRAL_EDGE_HEX,
    });
    assert.deepEqual(focused, raw, "focused edge ignites to full semantic endpoint gradient");

    const toStale = resolveEdgeEndpointColors({
      mainlineAccentHex: "#5AB8F5",
      sourceAccentHex: NODE_CLASS_COLORS.evidence,
      targetAccentHex: STALE,
      sourceStatus: "active",
      targetStatus: "stale",
    });
    const restingToStale = applyRestingEdgeColorRestraint(toStale, {
      smoothHighlight: 0.14,
      neutralWireHex: RESTING_NEUTRAL_EDGE_HEX,
      sourceStatus: "active",
      targetStatus: "stale",
    });
    assert.ok(
      chroma(restingToStale.endHex) > chroma(restingToStale.startHex) * 2.0,
      "stale endpoint retains stronger health-alert tint at the joint",
    );

    const negRaw = resolveEdgeEndpointColors({
      mainlineAccentHex: "#5AB8F5",
      isNeg: true,
      relation: "FALSIFIES",
    });
    assert.deepEqual(
      applyRestingEdgeColorRestraint(negRaw, { smoothHighlight: 0.1, isNeg: true }),
      negRaw,
      "negative edges preserve their fixed structural hue",
    );

    const restingCauses = evaluateCanvasEdgeHighlightProfile(
      profileInput({ mode: "3d", edgeIntensity: "focus_reactive", relation: "CAUSES" }),
    );
    assert.equal(restingCauses.targetParticle, 0, "default focus_reactive resting edges emit no idle particles");
    assert.ok(
      restingCauses.fadeProfile.startAlpha >= 0.34,
      `resting edge stays cleanly legible over dark backdrop (got ${restingCauses.fadeProfile.startAlpha})`,
    );
    const compactRestingCauses = evaluateCanvasEdgeHighlightProfile(
      profileInput({ mode: "3d", edgeIntensity: "focus_reactive", relation: "CAUSES", sceneEdgeCount: 24 }),
    );
    const regularRestingCauses = evaluateCanvasEdgeHighlightProfile(
      profileInput({ mode: "3d", edgeIntensity: "focus_reactive", relation: "CAUSES", sceneEdgeCount: 257 }),
    );
    const compactBoundary = evaluateCanvasEdgeHighlightProfile(
      profileInput({ mode: "3d", edgeIntensity: "focus_reactive", relation: "CAUSES", sceneEdgeCount: 256 }),
    );
    assert.ok(
      compactBoundary.peakEdgeAlpha > regularRestingCauses.peakEdgeAlpha,
      "the compact readability lift includes the 256-edge boundary",
    );
    assert.ok(
      compactRestingCauses.peakEdgeAlpha > regularRestingCauses.peakEdgeAlpha,
      "compact scenes keep resting causal edges more legible",
    );
    assert.ok(
      compactRestingCauses.unhighlightedEdgeAlpha > regularRestingCauses.unhighlightedEdgeAlpha,
      "compact scenes keep endpoint fades more legible",
    );
    const restingFalsifies = evaluateCanvasEdgeHighlightProfile(
      profileInput({ mode: "3d", edgeIntensity: "focus_reactive", relation: "FALSIFIES" }),
    );
    assert.ok(
      restingFalsifies.peakEdgeAlpha > restingCauses.peakEdgeAlpha,
      "dashed negative edge compensates alpha for ~50% dash duty cycle",
    );
    const unrelatedWhileSelected = evaluateCanvasEdgeHighlightProfile(
      profileInput({
        mode: "3d",
        edgeIntensity: "focus_reactive",
        relation: "CAUSES",
        hasSelection: true,
        selectedCount: 1,
        hasActiveSpotlight: true,
        sourceSpotMix: 0,
        targetSpotMix: 0,
      }),
    );
    assert.ok(
      unrelatedWhileSelected.fadeProfile.startAlpha < 0.12,
      "unrelated background edges recede sharply when a node is selected",
    );
    const fullCauses = evaluateCanvasEdgeHighlightProfile(
      profileInput({ mode: "3d", edgeIntensity: "full", relation: "CAUSES" }),
    );
    assert.ok(fullCauses.targetParticle > 0.4, "full intensity mode still streams resting particles");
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

it("advances dense background fades exactly like the full 3D evaluator", () => {
  for (const relation of ["LINKS", "SUPPORTS", "CAUSES", "DEPENDS_ON"]) {
    for (const edgeIntensity of ["minimal", "focus_reactive"] as const) {
      const salience = computeEdgeWeightSalience(0.15, 0.93);
      const profile = evaluateCanvasEdgeHighlightProfile(profileInput({ relation }));
      for (const dim of [true, false, true]) {
        for (const mix of [0, 0.21, 0.6, 0.99, 1]) {
          const incident = dim ? 1 - mix : mix;
          const prevHighlight = profile.smoothHighlight;
          const prevParticle = mix === 0 ? 0.3 : profile.smoothParticle;
          const expected = evaluateCanvasEdgeHighlightProfile(profileInput({
            relation, edgeIntensity, hasSelection: dim, hasActiveSpotlight: dim, selectedCount: Number(dim),
            sourceInSpotlight: !dim, targetInSpotlight: !dim,
            sourceNodeWeight: 0.15, targetNodeWeight: 0.93,
            sourceSpotMix: incident * 0.9, targetSpotMix: incident,
            backboneWeight: salience.backboneWeight, idleHighlightBoost: salience.idleHighlightBoost,
            prevHighlight, prevParticle, sceneEdgeCount: 20000,
          }));
          stepBackgroundProfile3D(profile, dim, incident, 0.15, 0.93, salience,
            isAssociativeEdgeRelation(relation), resolveEdgeRelationStyle(relation).widthScale,
            prevHighlight, prevParticle);
          assert.deepEqual(profile, expected);
        }
      }
    }
  }
});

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
  const island = fs.readFileSync(
    new URL("../ui/CanvasHelpPopoverIsland.tsx", import.meta.url),
    "utf8",
  );

  it("shows each semantic class in its canvas color and badge style", () => {
    const classes = [
      "evidence",
      "claim",
      "question",
      "option",
      "decision",
      "outcome",
      "goal",
      "principle",
    ] as const;
    assert.deepEqual(
      CANVAS_LEGEND_CLASS_ITEMS.map((item) => item.cls),
      classes,
    );
    for (const item of CANVAS_LEGEND_CLASS_ITEMS) {
      assert.equal(item.color.toUpperCase(), NODE_CLASS_COLORS[item.cls]);
      assert.equal(item.labelKey, `legend.class.${item.cls}`);
    }
    assert.ok(island.includes("data-legend-class={item.cls}"));
    assert.ok(island.includes("data-i18n={item.labelKey}"));
  });

  it("shows the fixed status colors, a dashed what-if mark and no single 'active' color", () => {
    assert.equal(CANVAS_LEGEND_STATUS_COLORS.stale, STALE);
    assert.equal(CANVAS_LEGEND_STATUS_COLORS.falsified, FALSIFIED);
    assert.ok(island.includes('data-legend-status="stale"'));
    assert.ok(island.includes('data-legend-status="falsified"'));
    assert.ok(island.includes('data-legend-status="what-if"'));
    assert.ok(!island.includes("legend.active"), "active nodes take their layer color");
    assert.ok(!/#10B981|#38BDF8/i.test(island), "no retired single-color 'active' or 'what-if' dot");
  });

  it("explains every relation", () => {
    for (const kind of ["causes", "supports", "depends_on", "links", "falsifies", "supersedes"] as const) {
      assert.ok(island.includes(`data-legend-edge="${kind}"`), `relation ${kind}`);
      assert.equal(CANVAS_LEGEND_EDGE_SPECS[kind].labelKey, `legend.edge.${kind}`);
    }
    assert.deepEqual(
      [CANVAS_LEGEND_EDGE_SPECS.causes.startColor, CANVAS_LEGEND_EDGE_SPECS.causes.endColor],
      [NODE_CLASS_COLORS.evidence, NODE_CLASS_COLORS.decision],
      "causes blends two semantic class colors",
    );
    assert.ok(CANVAS_LEGEND_EDGE_SPECS.depends_on.dashArray.length > 0, "depends_on is dotted");
    assert.equal(CANVAS_LEGEND_EDGE_SPECS.falsifies.stroke, FALSIFIED);
    assert.equal(
      CANVAS_LEGEND_EDGE_SPECS.supersedes.stroke,
      resolveEdgeRelationStyle("SUPERSEDES").fixedHex,
    );
  });

  it("keeps the legend inside the help popover island without legacy corner bars or duplicated HTML", () => {
    assert.equal(html.includes('id="graph-legend-bar"'), false);
    assert.equal(html.includes('id="wgpu-telemetry-bar"'), false);
    assert.ok(html.includes('id="canvas-help-popover"'));
    assert.ok(html.includes('data-react-island="canvas-help-popover"'));
    assert.equal(
      html.includes("data-legend-class="),
      false,
      "PIT-02: legend markup lives only in CanvasHelpPopoverIsland.tsx",
    );
  });
});

describe("relation line grammar", () => {
  const style = resolveEdgeRelationStyle;

  it("gives every relation its own line in every theme", () => {
    assert.equal(style("CAUSES").dash, null);
    assert.equal(style("CAUSES").restingChevron, true, "causal chains read without hovering");
    assert.equal(style("CAUSES").widthScale, 1);
    assert.equal(style("SUPPORTS").dash, null);
    assert.ok(style("SUPPORTS").widthScale < 0.8, "supports is a thinner solid line");
    for (const relation of ["SUPPORTS", "DEPENDS_ON"]) {
      assert.equal(style(relation).restingChevron, true, `${relation} shows its direction at rest`);
    }
    assert.equal(style("LINKS").restingChevron, false, "a quiet link shows its chevron only when highlighted");
    for (const relation of ["FALSIFIES", "SUPERSEDES"]) {
      assert.equal(style(relation).restingChevron, false, `${relation} carries its mark instead`);
    }
    const dotted = style("DEPENDS_ON").dash;
    assert.ok(dotted && dotted.period < 5 && dotted.duty < 0.5, "depends_on is dotted");
    assert.equal(style("LINKS").dash, null);
    for (const relation of ["FALSIFIES", "SUPERSEDES"]) {
      const dashed = style(relation).dash;
      assert.ok(dashed && dashed.period >= 8, `${relation} uses long dashes, distinct from dots`);
    }
    assert.equal(style("falsifies").terminal, "cross");
    assert.equal(style("supersedes").terminal, "bar");
    for (const relation of ["CAUSES", "SUPPORTS", "DEPENDS_ON", "LINKS"]) {
      assert.equal(style(relation).terminal, "none");
      assert.equal(style(relation).fixedHex, null, `${relation} takes its endpoint colors`);
    }
    assert.deepEqual(style("no-such-relation"), style("CAUSES"));
  });

  it("keeps the falsified rose for falsifies and a neutral for supersedes", () => {
    assert.equal(style("FALSIFIES").fixedHex, FALSIFIED);
    const neutral = style("SUPERSEDES").fixedHex!;
    assert.ok(chroma(neutral) <= 0.04, `supersedes ${neutral} is neutral`);
    for (const status of STATUS_COLORS) {
      assert.ok(deltaE(neutral, status) >= 0.15, `supersedes does not read as ${status}`);
    }
    const superseded = resolveEdgeEndpointColors({
      mainlineAccentHex: "#5AB8F5",
      isNeg: true,
      relation: "SUPERSEDES",
    });
    assert.deepEqual([superseded.startHex, superseded.midHex, superseded.endHex], [neutral, neutral, neutral]);
    const falsifying = resolveEdgeEndpointColors({ mainlineAccentHex: "#5AB8F5", isNeg: true, relation: "FALSIFIES" });
    assert.equal(falsifying.midHex, FALSIFIED);
  });

  it("scales the width through the highlight profile", () => {
    const supports = evaluateCanvasEdgeHighlightProfile(profileInput({ relation: "SUPPORTS" }));
    assert.equal(supports.widthScale, style("SUPPORTS").widthScale);
    const selectedLink = evaluateCanvasEdgeHighlightProfile(
      profileInput({ relation: "LINKS", hasSelection: true, selectedCount: 1, isSourceSelected: true }),
    );
    assert.equal(selectedLink.widthScale, 1);
  });
});

describe("3D caption decorators (plugin marks)", () => {
  const measure = (text: string) => text.length * 5;

  it("resolves nothing for a node without decorators", () => {
    assert.equal(resolveCaption3DDecorations([], measure), NO_CAPTION_3D_DECORATIONS);
    assert.equal(NO_CAPTION_3D_DECORATIONS.ringHex, null);
    assert.equal(NO_CAPTION_3D_DECORATIONS.badges.length, 0);
    assert.equal(NO_CAPTION_3D_DECORATIONS.badgesWidth, 0);
  });

  it("takes the first ring's color and never a dash: dashes mean negative relations and what-if", () => {
    const deco = resolveCaption3DDecorations(
      [
        { colorHex: "#A1A1AA", badgeText: "HUB · 9E" },
        { colorHex: "#E4E4E7", ringPulse: true, ring: { colorHex: FALSIFIED, dashed: true } },
        { colorHex: STALE, ring: { colorHex: STALE } },
      ],
      measure,
    );
    assert.equal(deco.ringHex, FALSIFIED);
    assert.deepEqual(Object.keys(deco).sort(), ["badges", "badgesWidth", "ringHex"]);
    const pulseOnly = resolveCaption3DDecorations([{ colorHex: STALE, ringPulse: true }], measure);
    assert.equal(pulseOnly.ringHex, STALE, "ringPulse without a ring object rings in the decorator color");
  });

  it("turns badge texts into at most two badges in their decorator's color", () => {
    const deco = resolveCaption3DDecorations(
      [
        { colorHex: STALE, badgeText: "STALE · 3" },
        { colorHex: "#E4E4E7", ring: {} },
        { colorHex: "#A1A1AA", badge: { text: "HUB · 9E" } },
        { colorHex: FALSIFIED, badgeText: "FALSIFIED · 1" },
      ],
      measure,
    );
    assert.equal(CAPTION_3D_MAX_DECORATOR_BADGES, 2);
    assert.deepEqual(
      deco.badges.map((b) => [b.text, b.accentHex]),
      [
        ["STALE · 3", STALE],
        ["HUB · 9E", "#A1A1AA"],
      ],
    );
    for (const badge of deco.badges) {
      assert.ok(badge.width > measure(badge.text), "a badge pads its text");
    }
    const gaps = deco.badgesWidth - deco.badges.reduce((sum, b) => sum + b.width, 0);
    assert.ok(gaps > 0, "badgesWidth reserves a gap per badge");
  });

  it("caches per decorator array, so a still frame measures no text and allocates nothing", () => {
    let measured = 0;
    const counting = (text: string) => {
      measured += 1;
      return text.length * 5;
    };
    const decorators = [{ colorHex: STALE, badgeText: "STALE · 3", ring: {} }];
    const first = resolveCaption3DDecorations(decorators, counting);
    const second = resolveCaption3DDecorations(decorators, counting);
    assert.equal(second, first);
    assert.equal(measured, 1);
  });

  it("places badges right to left from the right edge without overlapping", () => {
    const deco = resolveCaption3DDecorations(
      [
        { colorHex: STALE, badgeText: "STALE · 3" },
        { colorHex: "#A1A1AA", badgeText: "HUB · 9E" },
      ],
      measure,
    );
    const placed: Array<{ text: string; x: number; w: number }> = [];
    placeCaption3DBadges(deco, 300, (badge, x) => placed.push({ text: badge.text, x, w: badge.width }));
    assert.deepEqual(
      placed.map((p) => p.text).sort(),
      ["HUB · 9E", "STALE · 3"],
    );
    const byX = [...placed].sort((a, b) => a.x - b.x);
    assert.equal(byX[0]!.text, "STALE · 3", "badges keep their decorator order left to right");
    assert.equal(byX[1]!.x + byX[1]!.w, 300, "the last badge ends at the right edge");
    assert.ok(byX[0]!.x + byX[0]!.w < byX[1]!.x, "badges never overlap");
    assert.ok(
      300 - byX[0]!.x <= deco.badgesWidth,
      "the badges fit in the width the pill reserved for them",
    );
  });
});
