// Generated from crates/keystave-core/assets/canvas-themes/*.yml; do not edit.
// Regenerate: KEYSTAVE_WRITE_GENERATED=1 cargo test -p keystave-core canvas_theme
import type { CanvasThemeManifest } from "./themeTypes.ts";

export const BUILTIN_CANVAS_THEMES: readonly CanvasThemeManifest[] = [
  {
    "id": "maquette",
    "name": {
      "zh": "宇宙星轨",
      "en": "Deep Cosmos"
    },
    "i18n_key": "theme.maquette",
    "source": "builtin",
    "tokens": {
      "accent.core": "#7DD3FC",
      "accent.primary": "#38BDF8",
      "canvas.ground": "#060915",
      "caption.pillFill": "rgba(10, 15, 32, 0.84)",
      "caption.pillStroke": null,
      "surface.deck": "#10172E",
      "surface.deckPrinciple": "#161B36",
      "surface.plate3d": "#0A0F20",
      "surface.wall": "#0F172A",
      "surface.wallPrinciple": "#1E1B4B"
    },
    "modules": {
      "backdrop3d": "starchart",
      "territory3d": "indigo",
      "sculpture3d": "orrery",
      "mesh_family": "plaster",
      "territory_props": "astrolabe"
    },
    "fx": {
      "bloom": 0.52,
      "dof": 0.26
    }
  },
  {
    "id": "glass",
    "name": {
      "zh": "天空浮岛",
      "en": "Celestial Sky"
    },
    "i18n_key": "theme.glass",
    "source": "builtin",
    "tokens": {
      "accent.core": "#34D399",
      "accent.primary": "#10B981",
      "canvas.ground": "#081020",
      "caption.pillFill": "rgba(10, 20, 35, 0.90)",
      "caption.pillStroke": "rgba(16, 185, 129, 0.22)",
      "surface.deck": "#1B273A",
      "surface.deckPrinciple": "#1B273A",
      "surface.plate3d": "#0E1A2C",
      "surface.wall": "#152338",
      "surface.wallPrinciple": "#152338"
    },
    "modules": {
      "backdrop3d": "cloudsea",
      "territory3d": "slate",
      "sculpture3d": "cloud",
      "mesh_family": "frosted",
      "territory_props": "bonsai"
    },
    "fx": {
      "bloom": 0.48,
      "dof": 0.3
    }
  },
  {
    "id": "tabletop",
    "name": {
      "zh": "赛博夜城",
      "en": "Cyber Metropolis"
    },
    "i18n_key": "theme.tabletop",
    "source": "builtin",
    "tokens": {
      "accent.core": "#22D3EE",
      "accent.primary": "#06B6D4",
      "canvas.ground": "#050710",
      "caption.pillFill": "rgba(7, 10, 22, 0.92)",
      "caption.pillStroke": "rgba(6, 182, 212, 0.26)",
      "surface.deck": "#0B1120",
      "surface.deckPrinciple": "#0B1120",
      "surface.plate3d": "#090C1A",
      "surface.wall": "#0F172A",
      "surface.wallPrinciple": "#0F172A"
    },
    "modules": {
      "backdrop3d": "motherboard",
      "territory3d": "carbon",
      "sculpture3d": "mainframe",
      "mesh_family": "boardgame",
      "territory_props": "helipad"
    },
    "fx": {
      "bloom": 0.65,
      "dof": 0.25
    }
  },
  {
    "id": "terrain",
    "name": {
      "zh": "纪念碑绿洲",
      "en": "Monument Oasis"
    },
    "i18n_key": "theme.terrain",
    "source": "builtin",
    "tokens": {
      "accent.core": "#2DD4BF",
      "accent.primary": "#14B8A6",
      "canvas.ground": "#06141D",
      "caption.pillFill": "rgba(28, 19, 38, 0.84)",
      "caption.pillStroke": null,
      "surface.deck": "#2A1F24",
      "surface.deckPrinciple": "#2A1F24",
      "surface.plate3d": "#1A1224",
      "surface.wall": "#24191E",
      "surface.wallPrinciple": "#24191E"
    },
    "modules": {
      "backdrop3d": "basin",
      "territory3d": "sandstone",
      "sculpture3d": "obelisk",
      "mesh_family": "contour",
      "territory_props": "courtyard"
    },
    "fx": {
      "bloom": 0.28,
      "dof": 0.18
    }
  }
];
