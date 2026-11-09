/**
 * Polyfork 3D Miniature Catalog & Multi-Zone Material/Knob Contract (`polyforkCatalog.ts`).
 *
 * Adapted from the open-source procedural low-poly 3D catalog `lucas-martinic/polyfork-catalog`
 * (https://polyfork.dev, CC BY 4.0 by Polyfork). Keystave embeds deterministic, zero-network
 * multi-zone faceted miniature specifications for all 5 built-in `sculpture3d` modules × 5 node
 * archetypes (25 miniatures total), plus the 6-zone value-stepped shading model and parametric
 * structural knob resolver inspired by Polyfork's `build({ seed, knobs })` + `stage.mjs` pipeline.
 */

import type { NodeMeshArchetypeId } from "./meshes3d.ts";
import type { RgbTriple } from "./sdf/styleTypes.ts";

/** Built-in `sculpture3d` module IDs mapped to Polyfork kits. */
export type BuiltinSculptureModuleId = "orrery" | "cloud" | "mainframe" | "obelisk" | "plaster";

/**
 * Polyfork's 6 semantic material zones (`hitMat` codes `1.0..6.0` in `sdfStudioRenderer.ts` pass 2):
 * - `1` (`body`): Primary architectural shell, drum, or tower wall (clean theme albedo, un-muddied by status)
 * - `2` (`lens`): High-chroma emissive beacon lens, crystal core, or telemetry strip (driven by node status)
 * - `3` (`fittings`): Darkest base pads, foot pads, recessed vents & sockets (`0.42x` body value)
 * - `4` (`frame`): Gunmetal structural tripod legs, truss pylons & understructure (`0.62x` body value)
 * - `5` (`cowl`): Contrasting overhanging roof eave, cowl brim, or masonry tier (`0.74x` body value + accent shift)
 * - `6` (`mount`): Bright metallic collar clamps, gimbal rings, sorin finials & bevel trim (`1.26x` body value)
 */
export type PolyforkMaterialZoneCode = 1 | 2 | 3 | 4 | 5 | 6;

export type PolyforkMaterialZoneId =
  | "body"
  | "lens"
  | "fittings"
  | "frame"
  | "cowl"
  | "mount";

export const POLYFORK_MATERIAL_ZONE_BY_CODE: Readonly<
  Record<PolyforkMaterialZoneCode, PolyforkMaterialZoneId>
> = {
  1: "body",
  2: "lens",
  3: "fittings",
  4: "frame",
  5: "cowl",
  6: "mount",
};

/** Polyfork emissive lens state mapped from Keystave's bi-temporal node status. */
export type PolyforkBeaconState = "on" | "standby" | "off";

/**
 * Parametric structural knobs inspired by Polyfork's `export const knobs = { ... }` contract,
 * derived deterministically from a Keystave node's topological & evidentiary weight.
 */
export interface PolyforkNodeKnobs {
  /** Vertical stature multiplier (`0.85..1.35`), driven by layer & degree. */
  readonly tallness: number;
  /** Tripod / plinth footprint spread (`0.85..1.30`), driven by degree & citations. */
  readonly spread: number;
  /** Structural collar clamp / tier ring count (`1 | 2 | 3`), driven by evidentiary weight. */
  readonly clamps: 1 | 2 | 3;
  /** Roof eave / top cowl flare (`0.85..1.30`). */
  readonly cowlFlare: number;
  /** Emissive lens state (`on` for active, `standby` for stale, `off` for falsified). */
  readonly state: PolyforkBeaconState;
  /** Combined 3D sculpture scale (`0.78..1.52`) uploaded to `a_extra.z` (`sculptureScale`). */
  readonly sculptureScale: number;
}

export interface PolyforkPaletteSwatch {
  readonly zone: PolyforkMaterialZoneId;
  readonly hex: string;
  readonly share: number;
}

export interface PolyforkKitSpec {
  readonly kitId: string;
  readonly title: string;
  readonly sculptureModuleId: BuiltinSculptureModuleId;
  readonly backdropModuleId: "starchart" | "cloudsea" | "motherboard" | "basin" | "dotgrid";
  readonly license: "CC BY 4.0";
  readonly sourceUrl: string;
}

export interface PolyforkMiniatureSpec {
  /** Polyfork catalog asset ID (`<slug>-<6hex>`). */
  readonly assetId: string;
  /** Human-readable Polyfork asset title. */
  readonly title: string;
  /** Localized Chinese/English display label in Keystave. */
  readonly label: { readonly zh: string; readonly en: string };
  /** Polyfork kit ID this miniature belongs to. */
  readonly kitId: string;
  /** Keystave `sculpture3d` module ID (`orrery`, `cloud`, `mainframe`, `obelisk`, `plaster`). */
  readonly sculptureModuleId: BuiltinSculptureModuleId;
  /** Keystave 3D node archetype (`arch` 0..4 in shader). */
  readonly archetype: NodeMeshArchetypeId;
  /** Reference triangle count in Polyfork catalog (<= 1,800 tris budget). */
  readonly referenceTriangles: number;
  /** Reference physical bounding size in meters from Polyfork catalog. */
  readonly sizeMeters: { readonly x: number; readonly y: number; readonly z: number };
  /** 6-zone semantic palette extracted from the Polyfork asset. */
  readonly palette: readonly PolyforkPaletteSwatch[];
  /** Required CC BY 4.0 attribution line from `polyfork.dev/api/assets/{id}`. */
  readonly credit: string;
}

export const POLYFORK_KIT_CATALOG: Readonly<Record<BuiltinSculptureModuleId, PolyforkKitSpec>> = {
  orrery: {
    kitId: "space-base-kit-cf65de",
    title: "Space Base Kit",
    sculptureModuleId: "orrery",
    backdropModuleId: "starchart",
    license: "CC BY 4.0",
    sourceUrl: "https://polyfork.dev/kit/space-base-kit-cf65de",
  },
  cloud: {
    kitId: "emerald-gilded-runes-kit-abfc30",
    title: "Emerald Gilded Runes & Medieval Japan Kits",
    sculptureModuleId: "cloud",
    backdropModuleId: "cloudsea",
    license: "CC BY 4.0",
    sourceUrl: "https://polyfork.dev/kit/emerald-gilded-runes-kit-abfc30",
  },
  mainframe: {
    kitId: "chrome-arcology-transit-kit-87a0e1",
    title: "Chrome Arcology Transit Kit",
    sculptureModuleId: "mainframe",
    backdropModuleId: "motherboard",
    license: "CC BY 4.0",
    sourceUrl: "https://polyfork.dev/kit/chrome-arcology-transit-kit-87a0e1",
  },
  obelisk: {
    kitId: "easter-island-rapa-nui-368e86",
    title: "Easter Island Rapa Nui & Chronos Hearth Kits",
    sculptureModuleId: "obelisk",
    backdropModuleId: "basin",
    license: "CC BY 4.0",
    sourceUrl: "https://polyfork.dev/kit/easter-island-rapa-nui-368e86",
  },
  plaster: {
    kitId: "3d-ui-kit-5635f7",
    title: "3D UI Kit",
    sculptureModuleId: "plaster",
    backdropModuleId: "dotgrid",
    license: "CC BY 4.0",
    sourceUrl: "https://polyfork.dev/kit/3d-ui-kit-5635f7",
  },
};

/**
 * All 25 built-in 3D node miniatures (5 `sculpture3d` modules × 5 `NodeMeshArchetypeId` archetypes),
 * mapped directly to their Polyfork catalog assets, multi-zone palettes, and CC BY 4.0 credits.
 */
export const POLYFORK_NODE_MINIATURES: Readonly<
  Record<BuiltinSculptureModuleId, Readonly<Record<NodeMeshArchetypeId, PolyforkMiniatureSpec>>>
> = {
  orrery: {
    fact_monolith: {
      assetId: "landing-beacon-389372",
      title: "Landing Beacon",
      label: { zh: "三脚星际着陆信标", en: "Tripod Landing Beacon" },
      kitId: "space-base-kit-cf65de",
      sculptureModuleId: "orrery",
      archetype: "fact_monolith",
      referenceTriangles: 608,
      sizeMeters: { x: 0.64, y: 1.2, z: 0.57 },
      palette: [
        { zone: "fittings", hex: "#3d3f47", share: 0.28 },
        { zone: "frame", hex: "#5f6570", share: 0.039 },
        { zone: "body", hex: "#73594d", share: 0.286 },
        { zone: "cowl", hex: "#b2684b", share: 0.263 },
        { zone: "mount", hex: "#989ea7", share: 0.099 },
        { zone: "lens", hex: "#4ec6d2", share: 0.033 },
      ],
      credit: "Landing Beacon by Polyfork (https://polyfork.dev/asset/landing-beacon-389372), CC BY 4.0",
    },
    note_prism_gem: {
      assetId: "comms-dish-7b129a",
      title: "Comms Dish",
      label: { zh: "深空折面通信碟与晶簇", en: "Deep-Space Comms Dish" },
      kitId: "space-base-kit-cf65de",
      sculptureModuleId: "orrery",
      archetype: "note_prism_gem",
      referenceTriangles: 592,
      sizeMeters: { x: 2.32, y: 3.56, z: 2.0 },
      palette: [
        { zone: "fittings", hex: "#3d3f47", share: 0.243 },
        { zone: "frame", hex: "#5f6570", share: 0.074 },
        { zone: "body", hex: "#b4b7bc", share: 0.243 },
        { zone: "cowl", hex: "#b2684b", share: 0.108 },
        { zone: "mount", hex: "#878c94", share: 0.236 },
        { zone: "lens", hex: "#4ec6d2", share: 0.096 },
      ],
      credit: "Comms Dish by Polyfork (https://polyfork.dev/asset/comms-dish-7b129a), CC BY 4.0",
    },
    decision_citadel: {
      assetId: "habitat-dome-8d3499",
      title: "Habitat Dome",
      label: { zh: "测地线生态穹顶与气闸舱", en: "Geodesic Habitat Dome" },
      kitId: "space-base-kit-cf65de",
      sculptureModuleId: "orrery",
      archetype: "decision_citadel",
      referenceTriangles: 538,
      sizeMeters: { x: 8.0, y: 5.0, z: 8.0 },
      palette: [
        { zone: "fittings", hex: "#1d1e26", share: 0.059 },
        { zone: "frame", hex: "#3d3f47", share: 0.327 },
        { zone: "body", hex: "#b4b7bc", share: 0.357 },
        { zone: "cowl", hex: "#b2684b", share: 0.059 },
        { zone: "mount", hex: "#989ea7", share: 0.141 },
        { zone: "lens", hex: "#7aa2f7", share: 0.057 },
      ],
      credit: "Habitat Dome by Polyfork (https://polyfork.dev/asset/habitat-dome-8d3499), CC BY 4.0",
    },
    principle_sanctuary: {
      assetId: "reactor-block-13fe72",
      title: "Reactor Block",
      label: { zh: "四柱聚变反应堆与双环星核", en: "Fusion Reactor & Gyro Sanctuary" },
      kitId: "space-base-kit-cf65de",
      sculptureModuleId: "orrery",
      archetype: "principle_sanctuary",
      referenceTriangles: 1058,
      sizeMeters: { x: 8.0, y: 6.0, z: 8.0 },
      palette: [
        { zone: "fittings", hex: "#1d1e26", share: 0.023 },
        { zone: "frame", hex: "#3d3f47", share: 0.463 },
        { zone: "body", hex: "#dcdee0", share: 0.365 },
        { zone: "cowl", hex: "#b2684b", share: 0.119 },
        { zone: "mount", hex: "#878c94", share: 0.009 },
        { zone: "lens", hex: "#9dd3fa", share: 0.021 },
      ],
      credit: "Reactor Block by Polyfork (https://polyfork.dev/asset/reactor-block-13fe72), CC BY 4.0",
    },
    falsified_relic: {
      assetId: "damaged-time-core-2fbf9b",
      title: "Damaged Time Core",
      label: { zh: "损毁时间核心与断折支架", en: "Damaged Time Core Relic" },
      kitId: "chronos-hearth-kit-4827fd",
      sculptureModuleId: "orrery",
      archetype: "falsified_relic",
      referenceTriangles: 860,
      sizeMeters: { x: 0.34, y: 0.4, z: 0.31 },
      palette: [
        { zone: "fittings", hex: "#384442", share: 0.193 },
        { zone: "frame", hex: "#57625d", share: 0.237 },
        { zone: "body", hex: "#777067", share: 0.279 },
        { zone: "cowl", hex: "#5c4d40", share: 0.019 },
        { zone: "mount", hex: "#e1e0de", share: 0.191 },
        { zone: "lens", hex: "#f43f5e", share: 0.081 },
      ],
      credit: "Damaged Time Core by Polyfork (https://polyfork.dev/asset/damaged-time-core-2fbf9b), CC BY 4.0",
    },
  },

  cloud: {
    fact_monolith: {
      assetId: "andon-floor-lantern-b1b7ea",
      title: "Andon Floor Lantern",
      label: { zh: "浮岛木框行灯与飞檐底座", en: "Floating Andon Timber Lantern" },
      kitId: "medieval-japan-cb01ad",
      sculptureModuleId: "cloud",
      archetype: "fact_monolith",
      referenceTriangles: 404,
      sizeMeters: { x: 0.5, y: 0.87, z: 0.5 },
      palette: [
        { zone: "fittings", hex: "#3b3128", share: 0.163 },
        { zone: "frame", hex: "#6f7069", share: 0.045 },
        { zone: "body", hex: "#6e5a45", share: 0.698 },
        { zone: "cowl", hex: "#4a5560", share: 0.04 },
        { zone: "mount", hex: "#d9c89a", share: 0.02 },
        { zone: "lens", hex: "#d9a441", share: 0.034 },
      ],
      credit: "Andon Floor Lantern by Polyfork (https://polyfork.dev/asset/andon-floor-lantern-b1b7ea), CC BY 4.0",
    },
    note_prism_gem: {
      assetId: "d20-twenty-sided-die-038f10",
      title: "d20 Twenty-Sided Die",
      label: { zh: "鎏金翡翠二十面体符文晶", en: "Emerald Gilded d20 Polyhedron" },
      kitId: "emerald-gilded-runes-kit-abfc30",
      sculptureModuleId: "cloud",
      archetype: "note_prism_gem",
      referenceTriangles: 900,
      sizeMeters: { x: 0.02, y: 0.02, z: 0.02 },
      palette: [
        { zone: "fittings", hex: "#131215", share: 0.08 },
        { zone: "frame", hex: "#3c2b26", share: 0.12 },
        { zone: "body", hex: "#277140", share: 0.391 },
        { zone: "cowl", hex: "#533820", share: 0.1 },
        { zone: "mount", hex: "#d9c56e", share: 0.202 },
        { zone: "lens", hex: "#42bb75", share: 0.107 },
      ],
      credit: "d20 Twenty-Sided Die by Polyfork (https://polyfork.dev/asset/d20-twenty-sided-die-038f10), CC BY 4.0",
    },
    decision_citadel: {
      assetId: "tiered-pagoda-f4ade0",
      title: "Tiered Pagoda",
      label: { zh: "三层飞檐天守木塔与相轮刹顶", en: "Three-Tier Flying-Eave Pagoda" },
      kitId: "medieval-japan-cb01ad",
      sculptureModuleId: "cloud",
      archetype: "decision_citadel",
      referenceTriangles: 1424,
      sizeMeters: { x: 6.0, y: 14.02, z: 6.0 },
      palette: [
        { zone: "fittings", hex: "#8a8a82", share: 0.038 },
        { zone: "frame", hex: "#8c6a2f", share: 0.185 },
        { zone: "body", hex: "#f7f5ef", share: 0.127 },
        { zone: "cowl", hex: "#4a5560", share: 0.27 },
        { zone: "mount", hex: "#c7b899", share: 0.189 },
        { zone: "lens", hex: "#b5433a", share: 0.191 },
      ],
      credit: "Tiered Pagoda by Polyfork (https://polyfork.dev/asset/tiered-pagoda-f4ade0), CC BY 4.0",
    },
    principle_sanctuary: {
      assetId: "natural-20-trophy-plinth-c31c9c",
      title: "Natural 20 Trophy Plinth",
      label: { zh: "鎏金符文圣殿基座与月洞冠冕", en: "Gilded Runic Trophy Sanctuary" },
      kitId: "emerald-gilded-runes-kit-abfc30",
      sculptureModuleId: "cloud",
      archetype: "principle_sanctuary",
      referenceTriangles: 799,
      sizeMeters: { x: 0.05, y: 0.07, z: 0.05 },
      palette: [
        { zone: "fittings", hex: "#131215", share: 0.018 },
        { zone: "frame", hex: "#3c2b26", share: 0.18 },
        { zone: "body", hex: "#533820", share: 0.26 },
        { zone: "cowl", hex: "#277140", share: 0.14 },
        { zone: "mount", hex: "#d9c56e", share: 0.302 },
        { zone: "lens", hex: "#5ccb8f", share: 0.1 },
      ],
      credit:
        "Natural 20 Trophy Plinth by Polyfork (https://polyfork.dev/asset/natural-20-trophy-plinth-c31c9c), CC BY 4.0",
    },
    falsified_relic: {
      assetId: "single-die-vault-40dd5a",
      title: "Single Die Vault",
      label: { zh: "崩裂符文石匣遗迹", en: "Cleaved Runic Reliquary" },
      kitId: "emerald-gilded-runes-kit-abfc30",
      sculptureModuleId: "cloud",
      archetype: "falsified_relic",
      referenceTriangles: 610,
      sizeMeters: { x: 0.05, y: 0.06, z: 0.05 },
      palette: [
        { zone: "fittings", hex: "#131215", share: 0.18 },
        { zone: "frame", hex: "#3c2b26", share: 0.26 },
        { zone: "body", hex: "#533820", share: 0.32 },
        { zone: "cowl", hex: "#4a5560", share: 0.1 },
        { zone: "mount", hex: "#d9c56e", share: 0.08 },
        { zone: "lens", hex: "#f43f5e", share: 0.06 },
      ],
      credit: "Single Die Vault by Polyfork (https://polyfork.dev/asset/single-die-vault-40dd5a), CC BY 4.0",
    },
  },

  mainframe: {
    fact_monolith: {
      assetId: "utility-substation-cabinet-1c903b",
      title: "Utility Substation Cabinet",
      label: { zh: "生态城散热变电机柜与母线槽", en: "Arcology Utility Substation Cabinet" },
      kitId: "chrome-arcology-transit-kit-87a0e1",
      sculptureModuleId: "mainframe",
      archetype: "fact_monolith",
      referenceTriangles: 486,
      sizeMeters: { x: 1.17, y: 2.0, z: 1.0 },
      palette: [
        { zone: "fittings", hex: "#1b212a", share: 0.054 },
        { zone: "frame", hex: "#2a323d", share: 0.103 },
        { zone: "body", hex: "#ffffff", share: 0.727 },
        { zone: "cowl", hex: "#3f4a58", share: 0.054 },
        { zone: "mount", hex: "#5d6b7c", share: 0.058 },
        { zone: "lens", hex: "#ffd9a8", share: 0.004 },
      ],
      credit:
        "Utility Substation Cabinet by Polyfork (https://polyfork.dev/asset/utility-substation-cabinet-1c903b), CC BY 4.0",
    },
    note_prism_gem: {
      assetId: "holo-billboard-frame-96e583",
      title: "Holo Billboard Frame",
      label: { zh: "全息桁架发射器与多面数据魔方", en: "Holo Truss Emitter & Data Matrix" },
      kitId: "chrome-arcology-transit-kit-87a0e1",
      sculptureModuleId: "mainframe",
      archetype: "note_prism_gem",
      referenceTriangles: 524,
      sizeMeters: { x: 2.4, y: 2.2, z: 0.6 },
      palette: [
        { zone: "fittings", hex: "#1b212a", share: 0.14 },
        { zone: "frame", hex: "#2a323d", share: 0.28 },
        { zone: "body", hex: "#3f4a58", share: 0.26 },
        { zone: "cowl", hex: "#5d6b7c", share: 0.14 },
        { zone: "mount", hex: "#f4f7fa", share: 0.1 },
        { zone: "lens", hex: "#a8f0e2", share: 0.08 },
      ],
      credit: "Holo Billboard Frame by Polyfork (https://polyfork.dev/asset/holo-billboard-frame-96e583), CC BY 4.0",
    },
    decision_citadel: {
      assetId: "capsule-residential-tower-80300b",
      title: "Capsule Residential Tower",
      label: { zh: "双子胶囊生态塔楼与高空廊桥", en: "Twin Capsule Arcology & Sky-Bridge" },
      kitId: "chrome-arcology-transit-kit-87a0e1",
      sculptureModuleId: "mainframe",
      archetype: "decision_citadel",
      referenceTriangles: 1198,
      sizeMeters: { x: 8.0, y: 30.57, z: 7.96 },
      palette: [
        { zone: "fittings", hex: "#1b212a", share: 0.078 },
        { zone: "frame", hex: "#2a323d", share: 0.117 },
        { zone: "body", hex: "#f4f7fa", share: 0.571 },
        { zone: "cowl", hex: "#3f4a58", share: 0.175 },
        { zone: "mount", hex: "#5d6b7c", share: 0.03 },
        { zone: "lens", hex: "#a8f0e2", share: 0.029 },
      ],
      credit:
        "Capsule Residential Tower by Polyfork (https://polyfork.dev/asset/capsule-residential-tower-80300b), CC BY 4.0",
    },
    principle_sanctuary: {
      assetId: "time-core-stabilizer-034ed1",
      title: "Time Core Stabilizer",
      label: { zh: "四柱时间核心稳定器与陀螺仪", en: "Four-Pylon Time Core Stabilizer" },
      kitId: "chronos-hearth-kit-4827fd",
      sculptureModuleId: "mainframe",
      archetype: "principle_sanctuary",
      referenceTriangles: 1647,
      sizeMeters: { x: 1.5, y: 1.81, z: 1.49 },
      palette: [
        { zone: "fittings", hex: "#a17041", share: 0.16 },
        { zone: "frame", hex: "#948a7b", share: 0.133 },
        { zone: "body", hex: "#d8b067", share: 0.31 },
        { zone: "cowl", hex: "#c99163", share: 0.214 },
        { zone: "mount", hex: "#e1e0de", share: 0.083 },
        { zone: "lens", hex: "#4cd4ba", share: 0.1 },
      ],
      credit: "Time Core Stabilizer by Polyfork (https://polyfork.dev/asset/time-core-stabilizer-034ed1), CC BY 4.0",
    },
    falsified_relic: {
      assetId: "salvaged-machine-hull-section-e18dc6",
      title: "Salvaged Machine Hull Section",
      label: { zh: "错位断折机壳残骸", en: "Sheared Machine Hull Relic" },
      kitId: "chronos-hearth-kit-4827fd",
      sculptureModuleId: "mainframe",
      archetype: "falsified_relic",
      referenceTriangles: 740,
      sizeMeters: { x: 1.4, y: 1.1, z: 1.2 },
      palette: [
        { zone: "fittings", hex: "#1b212a", share: 0.22 },
        { zone: "frame", hex: "#2a323d", share: 0.28 },
        { zone: "body", hex: "#3f4a58", share: 0.28 },
        { zone: "cowl", hex: "#5d6b7c", share: 0.1 },
        { zone: "mount", hex: "#948a7b", share: 0.06 },
        { zone: "lens", hex: "#f43f5e", share: 0.06 },
      ],
      credit:
        "Salvaged Machine Hull Section by Polyfork (https://polyfork.dev/asset/salvaged-machine-hull-section-e18dc6), CC BY 4.0",
    },
  },

  obelisk: {
    fact_monolith: {
      assetId: "tupa-stone-tower-801c13",
      title: "Tupa Stone Tower",
      label: { zh: "拉帕努伊图帕石砌观星塔", en: "Rapa Nui Tupa Stone Tower" },
      kitId: "easter-island-rapa-nui-368e86",
      sculptureModuleId: "obelisk",
      archetype: "fact_monolith",
      referenceTriangles: 1786,
      sizeMeters: { x: 3.96, y: 3.0, z: 3.96 },
      palette: [
        { zone: "fittings", hex: "#35332f", share: 0.063 },
        { zone: "frame", hex: "#7b725c", share: 0.166 },
        { zone: "body", hex: "#857b62", share: 0.37 },
        { zone: "cowl", hex: "#8e8266", share: 0.19 },
        { zone: "mount", hex: "#948769", share: 0.151 },
        { zone: "lens", hex: "#2cc5b8", share: 0.06 },
      ],
      credit: "Tupa Stone Tower by Polyfork (https://polyfork.dev/asset/tupa-stone-tower-801c13), CC BY 4.0",
    },
    note_prism_gem: {
      assetId: "pipi-horeko-cairn-f5db4b",
      title: "Pipi Horeko Cairn",
      label: { zh: "皮皮霍雷科多色叠石界标", en: "Pipi Horeko Stacked Stone Cairn" },
      kitId: "easter-island-rapa-nui-368e86",
      sculptureModuleId: "obelisk",
      archetype: "note_prism_gem",
      referenceTriangles: 732,
      sizeMeters: { x: 0.99, y: 1.79, z: 1.0 },
      palette: [
        { zone: "fittings", hex: "#494137", share: 0.066 },
        { zone: "frame", hex: "#7b725c", share: 0.067 },
        { zone: "body", hex: "#857a61", share: 0.329 },
        { zone: "cowl", hex: "#8d8266", share: 0.163 },
        { zone: "mount", hex: "#938768", share: 0.272 },
        { zone: "lens", hex: "#f8eac4", share: 0.103 },
      ],
      credit: "Pipi Horeko Cairn by Polyfork (https://polyfork.dev/asset/pipi-horeko-cairn-f5db4b), CC BY 4.0",
    },
    decision_citadel: {
      assetId: "ahu-platform-bay-ffe2b7",
      title: "Ahu Platform Bay",
      label: { zh: "四阶阿胡祭坛金字塔与神道阶梯", en: "Stepped Ahu Ceremonial Ziggurat" },
      kitId: "easter-island-rapa-nui-368e86",
      sculptureModuleId: "obelisk",
      archetype: "decision_citadel",
      referenceTriangles: 920,
      sizeMeters: { x: 6.0, y: 2.6, z: 4.5 },
      palette: [
        { zone: "fittings", hex: "#35332f", share: 0.09 },
        { zone: "frame", hex: "#7b725c", share: 0.18 },
        { zone: "body", hex: "#857b62", share: 0.36 },
        { zone: "cowl", hex: "#948769", share: 0.2 },
        { zone: "mount", hex: "#c0ad7f", share: 0.11 },
        { zone: "lens", hex: "#4cd4ba", share: 0.06 },
      ],
      credit: "Ahu Platform Bay by Polyfork (https://polyfork.dev/asset/ahu-platform-bay-ffe2b7), CC BY 4.0",
    },
    principle_sanctuary: {
      assetId: "standing-moai-caa54f",
      title: "Standing Moai Sanctuary",
      label: { zh: "双柱摩艾圣拱门与普卡奥红冠", en: "Standing Moai Portal & Pukao Crown" },
      kitId: "easter-island-rapa-nui-368e86",
      sculptureModuleId: "obelisk",
      archetype: "principle_sanctuary",
      referenceTriangles: 1120,
      sizeMeters: { x: 2.2, y: 4.2, z: 1.8 },
      palette: [
        { zone: "fittings", hex: "#35332f", share: 0.08 },
        { zone: "frame", hex: "#7b725c", share: 0.16 },
        { zone: "body", hex: "#c0ad7f", share: 0.42 },
        { zone: "cowl", hex: "#a17041", share: 0.16 },
        { zone: "mount", hex: "#f8eac4", share: 0.1 },
        { zone: "lens", hex: "#7fe0d6", share: 0.08 },
      ],
      credit: "Standing Moai by Polyfork (https://polyfork.dev/asset/standing-moai-caa54f), CC BY 4.0",
    },
    falsified_relic: {
      assetId: "fallen-moai-800fbb",
      title: "Fallen Moai",
      label: { zh: "倾覆摩艾石像遗迹", en: "Fallen Moai Monolith Ruin" },
      kitId: "easter-island-rapa-nui-368e86",
      sculptureModuleId: "obelisk",
      archetype: "falsified_relic",
      referenceTriangles: 864,
      sizeMeters: { x: 5.42, y: 1.43, z: 1.78 },
      palette: [
        { zone: "fittings", hex: "#35332f", share: 0.08 },
        { zone: "frame", hex: "#887d63", share: 0.176 },
        { zone: "body", hex: "#c0ad7f", share: 0.562 },
        { zone: "cowl", hex: "#a38e24", share: 0.061 },
        { zone: "mount", hex: "#948769", share: 0.06 },
        { zone: "lens", hex: "#f43f5e", share: 0.061 },
      ],
      credit: "Fallen Moai by Polyfork (https://polyfork.dev/asset/fallen-moai-800fbb), CC BY 4.0",
    },
  },

  plaster: {
    fact_monolith: {
      assetId: "rotary-dial-981a5a",
      title: "Rotary Dial",
      label: { zh: "精密滚花旋钮柱与刻度环", en: "Precision Knurled Rotary Dial" },
      kitId: "3d-ui-kit-5635f7",
      sculptureModuleId: "plaster",
      archetype: "fact_monolith",
      referenceTriangles: 890,
      sizeMeters: { x: 0.07, y: 0.07, z: 0.01 },
      palette: [
        { zone: "fittings", hex: "#55595c", share: 0.445 },
        { zone: "frame", hex: "#787d82", share: 0.1 },
        { zone: "body", hex: "#e9ebef", share: 0.238 },
        { zone: "cowl", hex: "#9ba0a6", share: 0.127 },
        { zone: "mount", hex: "#f5f6f8", share: 0.04 },
        { zone: "lens", hex: "#0a84ff", share: 0.05 },
      ],
      credit: "Rotary Dial by Polyfork (https://polyfork.dev/asset/rotary-dial-981a5a), CC BY 4.0",
    },
    note_prism_gem: {
      assetId: "view-cube-1f8553",
      title: "View Cube",
      label: { zh: "倒角三维视图立方体与基准环", en: "Chamfered 3D Orientation View-Cube" },
      kitId: "3d-ui-kit-5635f7",
      sculptureModuleId: "plaster",
      archetype: "note_prism_gem",
      referenceTriangles: 948,
      sizeMeters: { x: 1.6, y: 1.11, z: 1.6 },
      palette: [
        { zone: "fittings", hex: "#55595c", share: 0.368 },
        { zone: "frame", hex: "#787d82", share: 0.1 },
        { zone: "body", hex: "#dedfe1", share: 0.345 },
        { zone: "cowl", hex: "#9ba0a6", share: 0.06 },
        { zone: "mount", hex: "#f5f6f8", share: 0.06 },
        { zone: "lens", hex: "#0a84ff", share: 0.067 },
      ],
      credit: "View Cube by Polyfork (https://polyfork.dev/asset/view-cube-1f8553), CC BY 4.0",
    },
    decision_citadel: {
      assetId: "tiered-display-riser-4ead78",
      title: "Tiered Display Riser",
      label: { zh: "三阶精密白膜展台与量规塔", en: "Three-Tier Architectural Display Riser" },
      kitId: "3d-ui-kit-5635f7",
      sculptureModuleId: "plaster",
      archetype: "decision_citadel",
      referenceTriangles: 760,
      sizeMeters: { x: 0.24, y: 0.18, z: 0.24 },
      palette: [
        { zone: "fittings", hex: "#55595c", share: 0.22 },
        { zone: "frame", hex: "#787d82", share: 0.14 },
        { zone: "body", hex: "#dedfe1", share: 0.42 },
        { zone: "cowl", hex: "#9ba0a6", share: 0.1 },
        { zone: "mount", hex: "#f5f6f8", share: 0.06 },
        { zone: "lens", hex: "#0a84ff", share: 0.06 },
      ],
      credit:
        "Tiered Display Riser by Polyfork (https://polyfork.dev/asset/tiered-display-riser-4ead78), CC BY 4.0",
    },
    principle_sanctuary: {
      assetId: "axis-triad-187443",
      title: "Axis Triad",
      label: { zh: "正交三轴坐标圣殿与航点信标", en: "Orthogonal Axis-Triad & Waypoint Sanctuary" },
      kitId: "3d-ui-kit-5635f7",
      sculptureModuleId: "plaster",
      archetype: "principle_sanctuary",
      referenceTriangles: 898,
      sizeMeters: { x: 1.23, y: 1.23, z: 1.23 },
      palette: [
        { zone: "fittings", hex: "#55595c", share: 0.16 },
        { zone: "frame", hex: "#c29c9e", share: 0.178 },
        { zone: "body", hex: "#dedfe1", share: 0.281 },
        { zone: "cowl", hex: "#48ae52", share: 0.178 },
        { zone: "mount", hex: "#f5f6f8", share: 0.12 },
        { zone: "lens", hex: "#0a84ff", share: 0.083 },
      ],
      credit: "Axis Triad by Polyfork (https://polyfork.dev/asset/axis-triad-187443), CC BY 4.0",
    },
    falsified_relic: {
      assetId: "bounding-box-cage-57c3d1",
      title: "Bounding Box Cage",
      label: { zh: "剖切包围盒线框遗迹", en: "Cleaved Bounding-Box Cage Relic" },
      kitId: "3d-ui-kit-5635f7",
      sculptureModuleId: "plaster",
      archetype: "falsified_relic",
      referenceTriangles: 640,
      sizeMeters: { x: 1.0, y: 1.0, z: 1.0 },
      palette: [
        { zone: "fittings", hex: "#55595c", share: 0.34 },
        { zone: "frame", hex: "#787d82", share: 0.22 },
        { zone: "body", hex: "#9ba0a6", share: 0.26 },
        { zone: "cowl", hex: "#dedfe1", share: 0.08 },
        { zone: "mount", hex: "#f5f6f8", share: 0.04 },
        { zone: "lens", hex: "#f43f5e", share: 0.06 },
      ],
      credit: "Bounding Box Cage by Polyfork (https://polyfork.dev/asset/bounding-box-cage-57c3d1), CC BY 4.0",
    },
  },
};

/**
 * Resolves the Polyfork miniature specification for `(sculptureModuleId, archetype)`.
 * Unknown plugin module IDs fall back to `orrery` (`Space Base Kit`).
 */
export function resolvePolyforkMiniatureSpec(
  sculptureModuleId: string,
  archetype: NodeMeshArchetypeId,
): PolyforkMiniatureSpec {
  const family =
    POLYFORK_NODE_MINIATURES[sculptureModuleId as BuiltinSculptureModuleId] ??
    POLYFORK_NODE_MINIATURES.orrery;
  return family[archetype] ?? family.fact_monolith;
}

/**
 * Lists all 25 built-in Polyfork miniature specs across all 5 `sculpture3d` modules.
 */
export function listPolyforkMiniatureSpecs(): PolyforkMiniatureSpec[] {
  const specs: PolyforkMiniatureSpec[] = [];
  for (const moduleId of Object.keys(POLYFORK_NODE_MINIATURES) as BuiltinSculptureModuleId[]) {
    const byArch = POLYFORK_NODE_MINIATURES[moduleId];
    for (const arch of Object.keys(byArch) as NodeMeshArchetypeId[]) {
      specs.push(byArch[arch]);
    }
  }
  return specs;
}

/**
 * Computes deterministic Polyfork structural knobs (`tallness`, `spread`, `clamps`, `cowlFlare`,
 * `state`, `sculptureScale`) from a node's graph centrality (degree), source citations, layer,
 * and effective bi-temporal status.
 */
export function resolvePolyforkNodeKnobs(input: {
  readonly degree: number;
  readonly sourceCount: number;
  readonly layer: number;
  readonly effectiveStatus: string;
}): PolyforkNodeKnobs {
  const deg = Math.max(0, input.degree);
  const cites = Math.max(0, input.sourceCount);
  const layer = Math.max(1, Math.min(5, input.layer));

  const state: PolyforkBeaconState =
    input.effectiveStatus === "falsified"
      ? "off"
      : input.effectiveStatus === "stale"
        ? "standby"
        : "on";

  const weightNorm = Math.min(1, (Math.min(deg, 8) * 0.09 + Math.min(cites, 5) * 0.07 + (layer - 1) * 0.06));
  const tallness = Number((0.88 + weightNorm * 0.42).toFixed(3));
  const spread = Number((0.88 + Math.min(1, deg * 0.1 + cites * 0.08) * 0.36).toFixed(3));
  const clamps: 1 | 2 | 3 = weightNorm >= 0.62 ? 3 : weightNorm >= 0.28 ? 2 : 1;
  const cowlFlare = Number((0.9 + (layer >= 4 ? 0.22 : 0.08) + Math.min(0.16, cites * 0.04)).toFixed(3));
  const sculptureScale = Number(
    Math.max(0.78, Math.min(1.52, 0.92 + weightNorm * 0.46 - (state === "off" ? 0.06 : 0))).toFixed(3),
  );

  return {
    tallness,
    spread,
    clamps,
    cowlFlare,
    state,
    sculptureScale,
  };
}

/**
 * Computes the 6-zone linear RGB material colors for a Polyfork sculpture given its base
 * `bodyIdle`/`bodyEmphasis`, `sky`, `ground`, and `statusCol` triples. Mirrors the exact
 * value-step separation in `NODE_FRAGMENT_TEMPLATE` (`sdfStudioRenderer.ts`).
 */
export function resolvePolyforkZoneAlbedos(input: {
  readonly bodyIdle: RgbTriple;
  readonly bodyEmphasis: RgbTriple;
  readonly sky: RgbTriple;
  readonly ground: RgbTriple;
  readonly statusCol: RgbTriple;
  readonly emphasisMix: number;
  readonly accentMix: number;
}): Readonly<Record<PolyforkMaterialZoneId, RgbTriple>> {
  const em = Math.max(0, Math.min(1, input.emphasisMix));
  const mix3 = (a: RgbTriple, b: RgbTriple, t: number): RgbTriple => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
  const scale3 = (a: RgbTriple, s: number): RgbTriple => [
    Math.max(0, Math.min(1, a[0] * s)),
    Math.max(0, Math.min(1, a[1] * s)),
    Math.max(0, Math.min(1, a[2] * s)),
  ];

  const rawShell = mix3(input.bodyIdle, input.bodyEmphasis, em);
  const body = mix3(rawShell, scale3(input.statusCol, 0.72 + 0.18 * em), input.accentMix * 0.14);
  const fittings = mix3(scale3(body, 0.42), input.ground, 0.28);
  const frame = mix3(scale3(body, 0.62), scale3(input.sky, 0.52), 0.26);
  const cowl = mix3(
    mix3(scale3(body, 0.74), mix3(input.ground, input.sky, 0.38), 0.3),
    input.statusCol,
    input.accentMix * 0.22,
  );
  const mount = mix3(scale3(body, 1.26), input.sky, 0.42);
  const lens = mix3(input.statusCol, [1, 1, 1], 0.2);

  return {
    fittings,
    lens,
    frame,
    body,
    cowl,
    mount,
  };
}
