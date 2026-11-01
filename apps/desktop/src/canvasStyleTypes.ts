// Canvas style modules a bundled plugin can add through `canvas.style` (`docs/modules/canvas-themes.md` §5.5):
// an SDF shader module (`sdf/styleTypes.ts`), a Canvas2D territory props painter, or an edge style.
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

export type CanvasStyleModule = SdfStyleModule | TerritoryPropsModule | EdgeStyleModule;
