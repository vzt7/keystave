// Canvas style modules a bundled plugin can add through `canvas.style` (`docs/modules/canvas-engine.md` §5.5):
// an SDF shader module (`sdf/styleTypes.ts`), a Canvas2D territory props painter, or an edge, 2D grid or
// 2D card style preset.
import type { KeystaveCameraRig3D } from "./cameraRig3d.ts";
import type { SdfStyleModule } from "./sdf/styleTypes.ts";

/** Color tokens for a canvas theme (`ResolvedCanvasTheme` in Rust). */
export interface CanvasThemeTokens {
  /** Ground of the 2D canvas, and the 3D ground behind the SDF world floor (its fill without WebGL2). */
  readonly "canvas.ground": string;
  /** Dots of the 2D canvas grid (drawn opaque on `canvas.ground`). */
  readonly "canvas.grid": string;
  /** Active mainline nodes, positive edges and territory dots. */
  readonly "accent.primary": string;
  /** Inner glow / crown highlight of the Canvas2D fallback node meshes. */
  readonly "accent.core": string;
  /** Side walls of the Canvas2D fallback territory slab. */
  readonly "surface.wall": string;
  readonly "surface.wallPrinciple": string;
  /** Top deck of the Canvas2D fallback territory slab. */
  readonly "surface.deck": string;
  readonly "surface.deckPrinciple": string;
  /** Plate behind the expanded 3D node detail card (alpha applied at use). */
  readonly "surface.plate3d": string;
  /** 2D node card body; 2D territory fills use it with alpha. */
  readonly "surface.card": string;
  /** 2D node card header band and emphasized card body; 2D territory headers use it with alpha. */
  readonly "surface.cardRaised": string;
  /** Resting 3D node caption pill fill. */
  readonly "caption.pillFill": string;
  /** Resting 3D node caption pill outline; `null` uses the weight-scaled white hairline. */
  readonly "caption.pillStroke": string | null;
  /** Principle-tier marks: territory label, tint and 3D caption dot. */
  readonly "tier.principle": string;
  /** 2D card and territory text, from strongest to faintest (contrast-checked on `surface.card`). */
  readonly "ink.primary": string;
  readonly "ink.body": string;
  readonly "ink.muted": string;
  readonly "ink.faint": string;
  /** `auto` or 6 hex colors; the host resolves it into `branch_palette`. */
  readonly "branch.palette": string;
  /** Seconds a switch to this theme takes, as a decimal string from 0.1 to 2 (`stepFrameTheme`). */
  readonly "motion.transitionSec": string;
  /** How strongly a node's status color tints its WebGL sculpture body, as a decimal string from 0 to 1. */
  readonly "material.accentMix": string;
}

/** One what-if branch color set (`CanvasThemeBranchSwatch` in `canvas_theme.rs`). */
export interface CanvasThemeBranchSwatch {
  readonly accent: string;
  readonly text: string;
  readonly surface_tint: string;
  readonly header_tint: string;
}

/** What a territory props painter gets: `ctx` already carries the props alpha, the corners are world points. */
export interface TerritoryPropsPaintArgs {
  readonly ctx: CanvasRenderingContext2D;
  readonly rig: KeystaveCameraRig3D;
  readonly animTick: number;
  readonly focusAlpha: number;
  readonly isDimmed: boolean;
  /** North-east, south-west and south-east corner anchors on the slab deck (world units, Z = 0). */
  readonly ne: { readonly x: number; readonly y: number };
  readonly sw: { readonly x: number; readonly y: number };
  readonly se: { readonly x: number; readonly y: number };
}

export interface TerritoryPropsModule {
  readonly id: string;
  readonly slot: "territory_props";
  draw(args: TerritoryPropsPaintArgs): void;
}

/** How graph edges look (`workbench/canvas/edgeStyles.ts`); the 2D and 3D edge passes read it. */
export interface EdgeStyle {
  /** Width (px) of a translucent band drawn under positive mainline edges; `0` draws none. */
  readonly ribbonWidth: number;
  /** Opacity of that band, before the edge's endpoint fade. */
  readonly ribbonAlpha: number;
  /** Multiplier on the core wire width. */
  readonly coreWidth: number;
  /** What travels along an active edge: a comet dot, square packets, or nothing. */
  readonly particle: "comet" | "packet" | "none";
}

export interface EdgeStyleModule {
  readonly id: string;
  readonly slot: "edge";
  readonly style: EdgeStyle;
}

/** The 2D canvas grid (`workbench/canvas/backdrop2dStyles.ts`), drawn in `canvas.grid` on `canvas.ground`. */
export interface Backdrop2dStyle {
  /** Dots at the grid points, lines along them, or a plain ground. */
  readonly pattern: "dots" | "lines" | "none";
  /** Grid pitch in world px at 100% zoom; it doubles below 70% and again below 35% zoom. */
  readonly spacing: number;
  /** Dot size or line width in screen px. */
  readonly size: number;
}

export interface Backdrop2dStyleModule {
  readonly id: string;
  readonly slot: "backdrop2d";
  readonly style: Backdrop2dStyle;
}

/** The 2D node card frame (`workbench/canvas/cardStyles.ts`); colors come from `surface.card*`. */
export interface CardStyle {
  /** Corner radius in card px. */
  readonly radius: number;
  /** Opacity of the card body; below 1 the ground shows through. */
  readonly bodyAlpha: number;
  /** Opacity of the resting white hairline border (it grows with the node's weight). */
  readonly borderAlpha: number;
  /** How far the category band moves from `surface.card` to `surface.cardRaised` (0 hides it). */
  readonly headerBand: number;
}

export interface CardStyleModule {
  readonly id: string;
  readonly slot: "card";
  readonly style: CardStyle;
}

export type CanvasStyleModule =
  | SdfStyleModule
  | TerritoryPropsModule
  | EdgeStyleModule
  | Backdrop2dStyleModule
  | CardStyleModule;
