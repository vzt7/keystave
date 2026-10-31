// The four built-in canvas themes, in toolbar and cycle order.
import type { CanvasThemeManifest } from "./themeTypes.ts";

export const BUILTIN_CANVAS_THEMES: readonly CanvasThemeManifest[] = [
  {
    // 宇宙星轨 Deep Cosmos
    id: "maquette",
    i18nKey: "theme.maquette",
    telemetryLabel: "MAQUETTE",
    tokens: {
      "canvas.ground": "#060915",
      "accent.primary": "#38BDF8",
      "accent.core": "#7DD3FC",
      "surface.wall": "#0F172A",
      "surface.wallPrinciple": "#1E1B4B",
      "surface.deck": "#10172E",
      "surface.deckPrinciple": "#161B36",
      "surface.plate3d": "#0A0F20",
      "caption.pillFill": "rgba(10, 15, 32, 0.84)",
      "caption.pillStroke": null,
    },
    modules: { sdfWorld: "cosmos", meshFamily: "plaster", territoryProps: "astrolabe" },
  },
  {
    // 天空浮岛 Celestial Sky
    id: "glass",
    i18nKey: "theme.glass",
    telemetryLabel: "GLASS",
    tokens: {
      "canvas.ground": "#081020",
      "accent.primary": "#10B981",
      "accent.core": "#34D399",
      "surface.wall": "#152338",
      "surface.wallPrinciple": "#152338",
      "surface.deck": "#1B273A",
      "surface.deckPrinciple": "#1B273A",
      "surface.plate3d": "#0E1A2C",
      "caption.pillFill": "rgba(10, 20, 35, 0.90)",
      "caption.pillStroke": "rgba(16, 185, 129, 0.22)",
    },
    modules: { sdfWorld: "sky", meshFamily: "frosted", territoryProps: "bonsai" },
  },
  {
    // 赛博夜城 Cyber Metropolis
    id: "tabletop",
    i18nKey: "theme.tabletop",
    telemetryLabel: "TABLETOP",
    tokens: {
      "canvas.ground": "#050710",
      "accent.primary": "#06B6D4",
      "accent.core": "#22D3EE",
      "surface.wall": "#0F172A",
      "surface.wallPrinciple": "#0F172A",
      "surface.deck": "#0B1120",
      "surface.deckPrinciple": "#0B1120",
      "surface.plate3d": "#090C1A",
      "caption.pillFill": "rgba(7, 10, 22, 0.92)",
      "caption.pillStroke": "rgba(6, 182, 212, 0.26)",
    },
    modules: { sdfWorld: "metropolis", meshFamily: "boardgame", territoryProps: "helipad" },
  },
  {
    // 纪念碑绿洲 Monument Oasis
    id: "terrain",
    i18nKey: "theme.terrain",
    telemetryLabel: "TERRAIN",
    tokens: {
      "canvas.ground": "#06141D",
      "accent.primary": "#14B8A6",
      "accent.core": "#2DD4BF",
      "surface.wall": "#24191E",
      "surface.wallPrinciple": "#24191E",
      "surface.deck": "#2A1F24",
      "surface.deckPrinciple": "#2A1F24",
      "surface.plate3d": "#1A1224",
      "caption.pillFill": "rgba(28, 19, 38, 0.84)",
      "caption.pillStroke": null,
    },
    modules: { sdfWorld: "oasis", meshFamily: "contour", territoryProps: "courtyard" },
  },
];
