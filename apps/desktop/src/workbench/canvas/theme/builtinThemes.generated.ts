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
      "branch.palette": "auto",
      "canvas.grid": "#151B28",
      "canvas.ground": "#070B17",
      "caption.pillFill": "rgba(15, 19, 32, 0.86)",
      "caption.pillStroke": null,
      "ink.body": "#D4D2CA",
      "ink.faint": "#6C6A64",
      "ink.muted": "#A09D96",
      "ink.primary": "#FAF9F5",
      "material.accentMix": "0.38",
      "motion.transitionSec": "0.44",
      "surface.card": "#0F1320",
      "surface.cardRaised": "#192231",
      "surface.deck": "#10172E",
      "surface.deckPrinciple": "#161B36",
      "surface.plate3d": "#0F1320",
      "surface.wall": "#0F172A",
      "surface.wallPrinciple": "#1E1B4B",
      "tier.principle": "#EDE8D9"
    },
    "modules": {
      "backdrop3d": "starchart",
      "territory3d": "indigo",
      "sculpture3d": "orrery",
      "mesh_family": "plaster",
      "territory_props": "astrolabe",
      "edge": "filament",
      "backdrop2d": "dots",
      "card": "obsidian"
    },
    "module_params": {},
    "fx": {
      "bloom": 0.5,
      "dof": 0.26
    },
    "branch_palette": [
      {
        "accent": "#A7B541",
        "text": "#E2E9C4",
        "surface_tint": "#151807",
        "header_tint": "#1E210D"
      },
      {
        "accent": "#58C481",
        "text": "#CCEFD6",
        "surface_tint": "#0A1A10",
        "header_tint": "#112418"
      },
      {
        "accent": "#00C5C8",
        "text": "#BFF0F0",
        "surface_tint": "#031A1B",
        "header_tint": "#062425"
      },
      {
        "accent": "#90A3FF",
        "text": "#DAE3FF",
        "surface_tint": "#121524",
        "header_tint": "#1A1E30"
      },
      {
        "accent": "#C391EE",
        "text": "#EEDCFF",
        "surface_tint": "#1A1221",
        "header_tint": "#241B2C"
      },
      {
        "accent": "#DC89D5",
        "text": "#F9D9F5",
        "surface_tint": "#1E111D",
        "header_tint": "#291927"
      }
    ]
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
      "branch.palette": "auto",
      "canvas.grid": "#212F42",
      "canvas.ground": "#142036",
      "caption.pillFill": "rgba(27, 40, 66, 0.90)",
      "caption.pillStroke": "rgba(92, 203, 143, 0.24)",
      "ink.body": "#D4D2CA",
      "ink.faint": "#6C6A64",
      "ink.muted": "#A09D96",
      "ink.primary": "#FAF9F5",
      "material.accentMix": "0.38",
      "motion.transitionSec": "0.44",
      "surface.card": "#1B2842",
      "surface.cardRaised": "#25364C",
      "surface.deck": "#22314F",
      "surface.deckPrinciple": "#22314F",
      "surface.plate3d": "#1B2842",
      "surface.wall": "#1B2842",
      "surface.wallPrinciple": "#1B2842",
      "tier.principle": "#EDE8D9"
    },
    "modules": {
      "backdrop3d": "cloudsea",
      "territory3d": "slate",
      "sculpture3d": "cloud",
      "mesh_family": "frosted",
      "territory_props": "bonsai",
      "edge": "ribbon",
      "backdrop2d": "dots",
      "card": "obsidian"
    },
    "module_params": {},
    "fx": {
      "bloom": 0.42,
      "dof": 0.34
    },
    "branch_palette": [
      {
        "accent": "#A7B541",
        "text": "#E2E9C4",
        "surface_tint": "#151807",
        "header_tint": "#1E210D"
      },
      {
        "accent": "#00C1DE",
        "text": "#BFEEF9",
        "surface_tint": "#04191E",
        "header_tint": "#072329"
      },
      {
        "accent": "#41B6F8",
        "text": "#C7EAFF",
        "surface_tint": "#081822",
        "header_tint": "#0E222E"
      },
      {
        "accent": "#81A7FF",
        "text": "#D5E5FF",
        "surface_tint": "#0F1624",
        "header_tint": "#171F30"
      },
      {
        "accent": "#B098FA",
        "text": "#E6DFFF",
        "surface_tint": "#171322",
        "header_tint": "#201C2E"
      },
      {
        "accent": "#D48BDF",
        "text": "#F5DAF9",
        "surface_tint": "#1C111E",
        "header_tint": "#271A29"
      }
    ]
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
      "branch.palette": "auto",
      "canvas.grid": "#1C1629",
      "canvas.ground": "#0D0718",
      "caption.pillFill": "rgba(20, 14, 34, 0.92)",
      "caption.pillStroke": "rgba(143, 124, 255, 0.28)",
      "ink.body": "#D4D2CA",
      "ink.faint": "#6C6A64",
      "ink.muted": "#A09D96",
      "ink.primary": "#FAF9F5",
      "material.accentMix": "0.38",
      "motion.transitionSec": "0.44",
      "surface.card": "#140E22",
      "surface.cardRaised": "#211A34",
      "surface.deck": "#181029",
      "surface.deckPrinciple": "#1F1535",
      "surface.plate3d": "#140E22",
      "surface.wall": "#140E22",
      "surface.wallPrinciple": "#1B1230",
      "tier.principle": "#EDE8D9"
    },
    "modules": {
      "backdrop3d": "motherboard",
      "territory3d": "carbon",
      "sculpture3d": "mainframe",
      "mesh_family": "boardgame",
      "territory_props": "helipad",
      "edge": "packet",
      "backdrop2d": "dots",
      "card": "obsidian"
    },
    "module_params": {},
    "fx": {
      "bloom": 0.7,
      "dof": 0.2
    },
    "branch_palette": [
      {
        "accent": "#99B94E",
        "text": "#DEEBC7",
        "surface_tint": "#131809",
        "header_tint": "#1C220F"
      },
      {
        "accent": "#62C37A",
        "text": "#CEEFD3",
        "surface_tint": "#0C1A0F",
        "header_tint": "#132416"
      },
      {
        "accent": "#00C7AB",
        "text": "#C2F0E4",
        "surface_tint": "#051A16",
        "header_tint": "#09251F"
      },
      {
        "accent": "#00C3D3",
        "text": "#BFEFF5",
        "surface_tint": "#031A1D",
        "header_tint": "#062427"
      },
      {
        "accent": "#2DB9F3",
        "text": "#C4EBFF",
        "surface_tint": "#061821",
        "header_tint": "#0C222D"
      },
      {
        "accent": "#DC89D5",
        "text": "#F9D9F5",
        "surface_tint": "#1E111D",
        "header_tint": "#291927"
      }
    ]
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
      "branch.palette": "auto",
      "canvas.grid": "#172526",
      "canvas.ground": "#09191A",
      "caption.pillFill": "rgba(37, 31, 25, 0.88)",
      "caption.pillStroke": null,
      "ink.body": "#D4D2CA",
      "ink.faint": "#6C6A64",
      "ink.muted": "#A09D96",
      "ink.primary": "#FAF9F5",
      "material.accentMix": "0.38",
      "motion.transitionSec": "0.44",
      "surface.card": "#251F19",
      "surface.cardRaised": "#2C2720",
      "surface.deck": "#2F2922",
      "surface.deckPrinciple": "#362E23",
      "surface.plate3d": "#251F19",
      "surface.wall": "#2D261F",
      "surface.wallPrinciple": "#332B20",
      "tier.principle": "#EDE8D9"
    },
    "modules": {
      "backdrop3d": "basin",
      "territory3d": "sandstone",
      "sculpture3d": "obelisk",
      "mesh_family": "contour",
      "territory_props": "courtyard",
      "edge": "solid",
      "backdrop2d": "dots",
      "card": "obsidian"
    },
    "module_params": {},
    "fx": {
      "bloom": 0.28,
      "dof": 0.18
    },
    "branch_palette": [
      {
        "accent": "#91BB54",
        "text": "#DBECC8",
        "surface_tint": "#121909",
        "header_tint": "#1A2210"
      },
      {
        "accent": "#52C585",
        "text": "#CBEFD7",
        "surface_tint": "#0A1A10",
        "header_tint": "#102418"
      },
      {
        "accent": "#34B8F5",
        "text": "#C5EBFF",
        "surface_tint": "#071822",
        "header_tint": "#0C222D"
      },
      {
        "accent": "#71ACFF",
        "text": "#D0E7FF",
        "surface_tint": "#0D1624",
        "header_tint": "#142030"
      },
      {
        "accent": "#9D9EFF",
        "text": "#DFE1FF",
        "surface_tint": "#141423",
        "header_tint": "#1D1D2F"
      },
      {
        "accent": "#DC89D5",
        "text": "#F9D9F5",
        "surface_tint": "#1E111D",
        "header_tint": "#291927"
      }
    ]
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
      "branch.palette": "auto",
      "canvas.grid": "#1F1F21",
      "canvas.ground": "#0E0E10",
      "caption.pillFill": "rgba(21, 21, 24, 0.90)",
      "caption.pillStroke": "rgba(232, 228, 218, 0.20)",
      "ink.body": "#D4D2CA",
      "ink.faint": "#6C6A64",
      "ink.muted": "#A09D96",
      "ink.primary": "#FAF9F5",
      "material.accentMix": "0.38",
      "motion.transitionSec": "0.44",
      "surface.card": "#151518",
      "surface.cardRaised": "#212124",
      "surface.deck": "#1B1B1E",
      "surface.deckPrinciple": "#22211E",
      "surface.plate3d": "#151518",
      "surface.wall": "#19191C",
      "surface.wallPrinciple": "#1F1E1B",
      "tier.principle": "#EDE8D9"
    },
    "modules": {
      "backdrop3d": "dotgrid",
      "territory3d": "graphite",
      "sculpture3d": "plaster",
      "mesh_family": "plaster",
      "territory_props": "none",
      "edge": "solid",
      "backdrop2d": "dots",
      "card": "obsidian"
    },
    "module_params": {},
    "fx": {
      "bloom": 0.0,
      "dof": 0.0
    },
    "branch_palette": [
      {
        "accent": "#A7B541",
        "text": "#E2E9C4",
        "surface_tint": "#151807",
        "header_tint": "#1E210D"
      },
      {
        "accent": "#67C377",
        "text": "#CFEED2",
        "surface_tint": "#0C1A0E",
        "header_tint": "#132416"
      },
      {
        "accent": "#00C6B8",
        "text": "#C0F0E9",
        "surface_tint": "#041A18",
        "header_tint": "#072522"
      },
      {
        "accent": "#00BCEC",
        "text": "#C2ECFE",
        "surface_tint": "#051920",
        "header_tint": "#0A232C"
      },
      {
        "accent": "#79A9FF",
        "text": "#D2E6FF",
        "surface_tint": "#0E1624",
        "header_tint": "#161F30"
      },
      {
        "accent": "#B995F6",
        "text": "#E9DEFF",
        "surface_tint": "#181322",
        "header_tint": "#221B2D"
      }
    ]
  }
];
