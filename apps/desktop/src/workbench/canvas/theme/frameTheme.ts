// Per-frame canvas theme: the render passes read colors and module choices from here, never a theme id.
import type { EdgeStyle } from "../../../canvasStyleTypes.ts";
import type { SdfSceneStyles } from "../../../sdfStudioRenderer.ts";
import { wb } from "../../core/state.ts";
import { blendEdgeStyle } from "../edgeStyles.ts";
import { resolveEdgeStyle } from "./styleRegistry.ts";
import { lerpHexColorOklab } from "./themeColor.ts";
import { DEFAULT_CANVAS_THEME_ID, getCanvasTheme } from "./themeRegistry.ts";
import type { BlendableColorToken, CanvasThemeManifest } from "./themeTypes.ts";

export interface FrameTheme {
  /** The active theme. */
  readonly theme: CanvasThemeManifest;
  /** The theme the last switch started from; it stops showing once `mix` reaches 1. */
  readonly previous: CanvasThemeManifest;
  /** Switch progress from `previous` to `theme`, `1` once settled. */
  readonly mix: number;
  /** A color token cross-faded from `previous` to `theme` (smoothstep in OKLab). */
  blend(token: BlendableColorToken): string;
  /** The `edge` module's style, cross-faded from `previous` to `theme`. */
  readonly edgeStyle: EdgeStyle;
}

export function resolveFrameTheme(
  activeId: string | null | undefined,
  previousId: string | null | undefined,
  mix: number,
): FrameTheme {
  const theme = getCanvasTheme(activeId);
  const previous = getCanvasTheme(previousId);
  const blended = new Map<BlendableColorToken, string>();
  return {
    theme,
    previous,
    mix,
    edgeStyle: blendEdgeStyle(resolveEdgeStyle(previous.modules.edge), resolveEdgeStyle(theme.modules.edge), mix),
    blend(token) {
      let value = blended.get(token);
      if (value === undefined) {
        value = lerpHexColorOklab(previous.tokens[token], theme.tokens[token], mix);
        blended.set(token, value);
      }
      return value;
    },
  };
}

/** Whether a module slot is mid cross-dissolve (the previous theme uses a different module there). */
export function isModuleTransitioning(
  frame: FrameTheme,
  slot: keyof CanvasThemeManifest["modules"],
): boolean {
  return frame.mix < 0.999 && frame.previous.modules[slot] !== frame.theme.modules[slot];
}

/** The `styles` field of an `SdfStudioSceneInput` for this frame. */
export function sdfStyleInputs(frame: FrameTheme): { styles: SdfSceneStyles } {
  const { modules } = frame.theme;
  const previous = frame.previous.modules;
  return {
    styles: {
      backdrop3d: modules.backdrop3d,
      territory3d: modules.territory3d,
      sculpture3d: modules.sculpture3d,
      prevBackdrop3d: previous.backdrop3d,
      prevTerritory3d: previous.territory3d,
      prevSculpture3d: previous.sculpture3d,
      mix: frame.mix,
    },
  };
}

let transitionTargetId = DEFAULT_CANVAS_THEME_ID;

/** Advances the theme cross-dissolve towards `targetId` by `dt` seconds and returns this frame's theme. */
export function stepFrameTheme(targetId: string, dt: number): FrameTheme {
  if (targetId !== transitionTargetId) {
    wb.themeTransitionFrom = wb.themeTransitionMix < 0.5 ? wb.themeTransitionFrom : transitionTargetId;
    transitionTargetId = targetId;
    wb.themeTransitionMix = 0.0;
  }
  if (wb.themeTransitionMix < 1.0) {
    const safeDt = Number.isFinite(dt) ? Math.min(0.08, Math.max(0.008, dt)) : 0.016;
    wb.themeTransitionMix = Math.min(1.0, wb.themeTransitionMix + safeDt * 2.25);
  }
  return resolveFrameTheme(transitionTargetId, wb.themeTransitionFrom, wb.themeTransitionMix);
}
