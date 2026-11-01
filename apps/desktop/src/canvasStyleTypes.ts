// Canvas style modules a bundled plugin can add through `canvas.style` (`docs/modules/canvas-themes.md` §5.5):
// an SDF shader module (`sdf/styleTypes.ts`), a Canvas2D territory props painter, or an edge, 2D grid or
// 2D card style preset.
import type { KeystaveCameraRig3D } from "./cameraRig3d.ts";
import type { SdfStyleModule } from "./sdf/styleTypes.ts";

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
