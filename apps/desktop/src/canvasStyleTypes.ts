// Canvas style modules a bundled plugin can add through `canvas.style` (`docs/modules/canvas-themes.md` §5.5):
// an SDF shader module (`sdf/styleTypes.ts`) or a Canvas2D territory props painter.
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

export type CanvasStyleModule = SdfStyleModule | TerritoryPropsModule;
