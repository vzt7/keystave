// Per-frame canvas theme: the render passes read colors and module choices from here, never a theme id.
import type { Backdrop2dStyle, CardStyle, EdgeStyle } from "../../../canvasStyleTypes.ts";
import { resolveSdfStyleModule } from "../../../sdf/styleRegistry.ts";
import type { SdfSceneStyles } from "../../../sdfStudioRenderer.ts";
import { wb } from "../../core/state.ts";
import { blendBackdrop2dStyle } from "../backdrop2dStyles.ts";
import { blendCardStyle } from "../cardStyles.ts";
import { blendEdgeStyle } from "../edgeStyles.ts";
import { blendStyle } from "../styleBlend.ts";
import { resolveThemeModuleStyles } from "./moduleParams.ts";
import { lerpHexColorOklab } from "./themeColor.ts";
import { DEFAULT_CANVAS_THEME_ID, getCanvasTheme } from "./themeRegistry.ts";
import type { BlendableColorToken, CanvasThemeManifest } from "./themeTypes.ts";

/** Number tokens (decimal strings in the manifest). */
export type NumberToken = "motion.transitionSec" | "material.accentMix";

const NUMBER_TOKEN_DEFAULTS: Readonly<Record<NumberToken, number>> = {
  "motion.transitionSec": 0.44,
  "material.accentMix": 0.38,
};

/** A number token of `theme`, or its shared default when missing or malformed. */
export function themeNumber(theme: CanvasThemeManifest, token: NumberToken): number {
  const value = Number.parseFloat(theme.tokens[token] ?? "");
  return Number.isFinite(value) ? value : NUMBER_TOKEN_DEFAULTS[token];
}

export interface FrameTheme {
  /** The active theme. */
  readonly theme: CanvasThemeManifest;
  /** The theme the last switch started from; it stops showing once `mix` reaches 1. */
  readonly previous: CanvasThemeManifest;
  /** Switch progress from `previous` to `theme`, `1` once settled. */
  readonly mix: number;
  /** A color token cross-faded from `previous` to `theme` (smoothstep in OKLab). */
  blend(token: BlendableColorToken): string;
  /** A number token cross-faded from `previous` to `theme`. */
  number(token: NumberToken): number;
  /** The `edge` module's style with the theme's params, cross-faded from `previous` to `theme`. */
  readonly edgeStyle: EdgeStyle;
  /** The `backdrop2d` module's style with the theme's params, cross-faded. */
  readonly backdrop2d: Backdrop2dStyle;
  /** The `card` module's style with the theme's params, cross-faded. */
  readonly cardStyle: CardStyle;
}

export function resolveFrameTheme(
  activeId: string | null | undefined,
  previousId: string | null | undefined,
  mix: number,
): FrameTheme {
  const theme = getCanvasTheme(activeId);
  const previous = getCanvasTheme(previousId);
  const styles = resolveThemeModuleStyles(theme);
  const previousStyles = resolveThemeModuleStyles(previous);
  const blended = new Map<BlendableColorToken, string>();
  const t = mix * mix * (3 - 2 * mix);
  return {
    theme,
    previous,
    mix,
    edgeStyle: blendEdgeStyle(previousStyles.edge, styles.edge, mix),
    backdrop2d: blendBackdrop2dStyle(previousStyles.backdrop2d, styles.backdrop2d, mix),
    cardStyle: blendCardStyle(previousStyles.card, styles.card, mix),
    blend(token) {
      let value = blended.get(token);
      if (value === undefined) {
        value = lerpHexColorOklab(previous.tokens[token], theme.tokens[token], mix);
        blended.set(token, value);
      }
      return value;
    },
    number(token) {
      const from = themeNumber(previous, token);
      return from + (themeNumber(theme, token) - from) * t;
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

/**
 * The `styles` field of an `SdfStudioSceneInput` for this frame. Where both themes draw a slot with the
 * same module (for `backdrop3d`, the same chunk), the renderer does not dissolve between them, so their
 * params are blended here and passed on both sides.
 */
export function sdfStyleInputs(frame: FrameTheme): { styles: SdfSceneStyles } {
  const { modules } = frame.theme;
  const previous = frame.previous.modules;
  const cur = resolveThemeModuleStyles(frame.theme);
  const prev = resolveThemeModuleStyles(frame.previous);
  const sameBackdropChunk =
    resolveSdfStyleModule("backdrop3d", modules.backdrop3d).chunk.key ===
    resolveSdfStyleModule("backdrop3d", previous.backdrop3d).chunk.key;
  const pair = <Style extends object>(from: Style, to: Style, same: boolean): [Style, Style] => {
    if (!same) return [to, from];
    const blended = blendStyle(from, to, frame.mix);
    return [blended, blended];
  };
  const [backdropPalette, prevBackdropPalette] = pair(prev.backdropPalette, cur.backdropPalette, sameBackdropChunk);
  const [slab, prevSlab] = pair(prev.slab, cur.slab, previous.territory3d === modules.territory3d);
  const [material, prevMaterial] = pair(prev.material, cur.material, previous.sculpture3d === modules.sculpture3d);
  return {
    styles: {
      backdrop3d: modules.backdrop3d,
      territory3d: modules.territory3d,
      sculpture3d: modules.sculpture3d,
      prevBackdrop3d: previous.backdrop3d,
      prevTerritory3d: previous.territory3d,
      prevSculpture3d: previous.sculpture3d,
      mix: frame.mix,
      backdropPalette,
      prevBackdropPalette,
      slab,
      prevSlab,
      material,
      prevMaterial,
      accentMix: frame.number("material.accentMix"),
    },
  };
}

let transitionTargetId = DEFAULT_CANVAS_THEME_ID;

/**
 * Advances the theme cross-dissolve towards `targetId` by `dt` seconds and returns this frame's theme.
 * A switch lasts the target theme's `motion.transitionSec`.
 */
export function stepFrameTheme(targetId: string, dt: number): FrameTheme {
  if (targetId !== transitionTargetId) {
    wb.themeTransitionFrom = wb.themeTransitionMix < 0.5 ? wb.themeTransitionFrom : transitionTargetId;
    transitionTargetId = targetId;
    wb.themeTransitionMix = 0.0;
  }
  if (wb.themeTransitionMix < 1.0) {
    const safeDt = Number.isFinite(dt) ? Math.min(0.08, Math.max(0.008, dt)) : 0.016;
    const seconds = Math.max(0.1, themeNumber(getCanvasTheme(transitionTargetId), "motion.transitionSec"));
    wb.themeTransitionMix = Math.min(1.0, wb.themeTransitionMix + safeDt / seconds);
  }
  return resolveFrameTheme(transitionTargetId, wb.themeTransitionFrom, wb.themeTransitionMix);
}
