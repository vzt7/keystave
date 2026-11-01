// Generated from crates/keystave-core/assets/canvas-themes/*.yml; do not edit.
// Regenerate: KEYSTAVE_WRITE_GENERATED=1 cargo test -p keystave-core canvas_theme
import type { CanvasThemeManifest } from "./themeTypes.ts";

export const BUILTIN_CANVAS_THEMES: readonly CanvasThemeManifest[] = [
  {
    "id": "cosmos",
    "name": {
      "zh": "深空星图",
      "en": "Deep Cosmos"
    },
    "i18n_key": "theme.cosmos",
    "aliases": [
      "maquette"
    ],
    "source": "builtin",
    "tokens": {
      "accent.core": "#9DD3FA",
      "accent.primary": "#5AB8F5",
      "canvas.grid": "#151B28",
      "canvas.ground": "#070B17",
      "caption.pillFill": "rgba(15, 19, 32, 0.86)",
      "caption.pillStroke": null,
      "surface.card": "#0F1320",
      "surface.cardRaised": "#192231",
      "surface.deck": "#10172E",
      "surface.deckPrinciple": "#161B36",
      "surface.plate3d": "#0F1320",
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
      "bloom": 0.5,
      "dof": 0.26
    }
  },
  {
    "id": "sky",
    "name": {
      "zh": "天空浮岛",
      "en": "Celestial Sky"
    },
    "i18n_key": "theme.sky",
    "aliases": [
      "glass"
    ],
    "source": "builtin",
    "tokens": {
      "accent.core": "#9FE3BE",
      "accent.primary": "#5CCB8F",
      "canvas.grid": "#212F42",
      "canvas.ground": "#142036",
      "caption.pillFill": "rgba(27, 40, 66, 0.90)",
      "caption.pillStroke": "rgba(92, 203, 143, 0.24)",
      "surface.card": "#1B2842",
      "surface.cardRaised": "#25364C",
      "surface.deck": "#22314F",
      "surface.deckPrinciple": "#22314F",
      "surface.plate3d": "#1B2842",
      "surface.wall": "#1B2842",
      "surface.wallPrinciple": "#1B2842"
    },
    "modules": {
      "backdrop3d": "cloudsea",
      "territory3d": "slate",
      "sculpture3d": "cloud",
      "mesh_family": "frosted",
      "territory_props": "bonsai"
    },
    "fx": {
      "bloom": 0.42,
      "dof": 0.34
    }
  },
  {
    "id": "metropolis",
    "name": {
      "zh": "赛博夜城",
      "en": "Cyber Metropolis"
    },
    "i18n_key": "theme.metropolis",
    "aliases": [
      "tabletop"
    ],
    "source": "builtin",
    "tokens": {
      "accent.core": "#C0B4FF",
      "accent.primary": "#8F7CFF",
      "canvas.grid": "#1C1629",
      "canvas.ground": "#0D0718",
      "caption.pillFill": "rgba(20, 14, 34, 0.92)",
      "caption.pillStroke": "rgba(143, 124, 255, 0.28)",
      "surface.card": "#140E22",
      "surface.cardRaised": "#211A34",
      "surface.deck": "#181029",
      "surface.deckPrinciple": "#1F1535",
      "surface.plate3d": "#140E22",
      "surface.wall": "#140E22",
      "surface.wallPrinciple": "#1B1230"
    },
    "modules": {
      "backdrop3d": "motherboard",
      "territory3d": "carbon",
      "sculpture3d": "mainframe",
      "mesh_family": "boardgame",
      "territory_props": "helipad"
    },
    "fx": {
      "bloom": 0.7,
      "dof": 0.2
    }
  },
  {
    "id": "oasis",
    "name": {
      "zh": "纪念碑绿洲",
      "en": "Monument Oasis"
    },
    "i18n_key": "theme.oasis",
    "aliases": [
      "terrain"
    ],
    "source": "builtin",
    "tokens": {
      "accent.core": "#7FE0D6",
      "accent.primary": "#2CC5B8",
      "canvas.grid": "#26231F",
      "canvas.ground": "#1A130F",
      "caption.pillFill": "rgba(35, 26, 21, 0.88)",
      "caption.pillStroke": null,
      "surface.card": "#231A15",
      "surface.cardRaised": "#2E231C",
      "surface.deck": "#2E221B",
      "surface.deckPrinciple": "#382A20",
      "surface.plate3d": "#231A15",
      "surface.wall": "#2A1F18",
      "surface.wallPrinciple": "#33251C"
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
  },
  {
    "id": "studio",
    "name": {
      "zh": "石墨工作台",
      "en": "Graphite Studio"
    },
    "i18n_key": "theme.studio",
    "aliases": [],
    "source": "builtin",
    "tokens": {
      "accent.core": "#F6F3EC",
      "accent.primary": "#E8E4DA",
      "canvas.grid": "#1F1F21",
      "canvas.ground": "#0E0E10",
      "caption.pillFill": "rgba(21, 21, 24, 0.90)",
      "caption.pillStroke": "rgba(232, 228, 218, 0.20)",
      "surface.card": "#151518",
      "surface.cardRaised": "#212124",
      "surface.deck": "#1B1B1E",
      "surface.deckPrinciple": "#22211E",
      "surface.plate3d": "#151518",
      "surface.wall": "#19191C",
      "surface.wallPrinciple": "#1F1E1B"
    },
    "modules": {
      "backdrop3d": "dotgrid",
      "territory3d": "graphite",
      "sculpture3d": "plaster",
      "mesh_family": "plaster",
      "territory_props": "none"
    },
    "fx": {
      "bloom": 0.0,
      "dof": 0.0
    }
  }
];
