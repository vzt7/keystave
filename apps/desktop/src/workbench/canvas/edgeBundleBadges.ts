// Count badges on cross-document edge bundles (`docs/standards/frontend-and-canvas.md` §3.4), drawn by the
// 2D and 3D edge passes in their own coordinates: through the instanced box and glyph passes, or the
// Canvas2D context when WebGL2 is unavailable.
import { drawRoundedRect } from "./drawPrimitives.ts";
import type { EdgeBundleBadge } from "./edgeBundling.ts";
import { sharedCanvasCardPass2D } from "./gl/cardPass.ts";
import { sharedCanvasGlyphPass } from "./gl/glyphPass.ts";
import { sharedCanvasTextAtlas } from "./gl/textAtlas.ts";

const BADGE_FONT_PX = 9;
const BADGE_FONT = `600 ${BADGE_FONT_PX}px "JetBrains Mono", "SF Mono", monospace`;
const BADGE_H = 14;
const BADGE_MIN_W = 18;
const BADGE_PAD_X = 10;
/** A bundle can mix relations, so its badge is neutral rather than any relation's or node's color. */
const BADGE_FILL = "#0D0D12";
const BADGE_BORDER = "#A1A1AA";
const BADGE_TEXT = "#E4E4E7";

function badgeWidth(ctx: CanvasRenderingContext2D, label: string): number {
  ctx.font = BADGE_FONT;
  return Math.max(BADGE_MIN_W, ctx.measureText(label).width + BADGE_PAD_X);
}

/** Queues the badges on the box and glyph passes, which the edge pass flushes after its wires. */
export function enqueueEdgeBundleBadgesGl(
  gl: WebGL2RenderingContext,
  ctx: CanvasRenderingContext2D,
  badges: ReadonlyArray<EdgeBundleBadge>,
  zoomBucket: number,
): void {
  for (const badge of badges) {
    const label = String(badge.count);
    const w = badgeWidth(ctx, label);
    sharedCanvasCardPass2D.enqueueBox({
      wx: badge.x - w * 0.5,
      wy: badge.y - BADGE_H * 0.5,
      ww: w,
      wh: BADGE_H,
      radius: BADGE_H * 0.5,
      fillColor: BADGE_FILL,
      borderColor: BADGE_BORDER,
      borderWidth: 1,
      alpha: badge.alpha,
    });
    const lookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, ctx, {
      text: label,
      font: BADGE_FONT,
      fontSizePx: BADGE_FONT_PX,
      maxWidth: w,
      maxLines: 1,
      bucket: zoomBucket,
    });
    sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
      x: badge.x - lookup.logicalW * 0.5,
      y: badge.y - lookup.logicalH * 0.5,
      w: lookup.logicalW,
      h: lookup.logicalH,
      lookup,
      primaryColor: BADGE_TEXT,
      primaryAlpha: badge.alpha,
    });
  }
}

/** Draws the badges on a Canvas2D context already in the edge pass's transform. */
export function drawEdgeBundleBadgesCpu(
  ctx: CanvasRenderingContext2D,
  badges: ReadonlyArray<EdgeBundleBadge>,
): void {
  for (const badge of badges) {
    const label = String(badge.count);
    const w = badgeWidth(ctx, label);
    ctx.save();
    ctx.globalAlpha = badge.alpha;
    ctx.fillStyle = BADGE_FILL;
    ctx.strokeStyle = BADGE_BORDER;
    ctx.lineWidth = 1;
    drawRoundedRect(ctx, badge.x - w * 0.5, badge.y - BADGE_H * 0.5, w, BADGE_H, BADGE_H * 0.5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = BADGE_TEXT;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, badge.x, badge.y + 0.5);
    ctx.restore();
  }
}
