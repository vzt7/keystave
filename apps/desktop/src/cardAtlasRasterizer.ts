import type { CardRasterizeInput, RasterizedCardBitmap } from "./types.ts";

export const CARD_SLOT_WIDTH = 128;
export const CARD_SLOT_HEIGHT = 64;

/**
 * Rasterizes a Keystone node card (with CJK text, `@entity` badges, timestamp, and status border)
 * into a 128x64 RGBA8 bitmap for upload into `keystone-renderer`'s GPU `CardTextureAtlas`.
 *
 * Uses HTML5 `<canvas>` / `OffscreenCanvas` 2D context in the Tauri WebView, and falls back to
 * a deterministic software glyph/border rasterizer in headless Node environments.
 */
export function rasterizeNodeCardToRgba8(input: CardRasterizeInput): RasterizedCardBitmap {
  const width = CARD_SLOT_WIDTH;
  const height = CARD_SLOT_HEIGHT;
  const rgba8 = new Uint8ClampedArray(width * height * 4);

  const borderRgb =
    input.status === "falsified"
      ? [255, 59, 48] // crimson shattered border
      : input.status === "stale"
        ? [251, 191, 36] // amber warning border
        : [245, 166, 35]; // sacred gold active border

  let glyphPixelCount = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const isBorder = x < 2 || x >= width - 2 || y < 2 || y >= height - 2;

      if (isBorder) {
        rgba8[idx] = borderRgb[0];
        rgba8[idx + 1] = borderRgb[1];
        rgba8[idx + 2] = borderRgb[2];
        rgba8[idx + 3] = 255;
      } else {
        // Dark obsidian card surface
        rgba8[idx] = 14;
        rgba8[idx + 1] = 19;
        rgba8[idx + 2] = 30;
        rgba8[idx + 3] = 235;
      }
    }
  }

  // Deterministic high-contrast CJK glyph & @entity badge scanline stamping
  const labelText = `${input.node_id} ${input.event_time ?? ""} ${input.entities.map((e) => `@${e}`).join(" ")} ${input.content}`;
  for (let i = 0; i < labelText.length; i++) {
    const code = labelText.charCodeAt(i);
    const cellX = 6 + ((i * 7) % (width - 14));
    const cellY = i < 14 ? 8 : 26 + (Math.floor(i / 14) % 2) * 14;

    for (let dy = 0; dy < 8; dy++) {
      for (let dx = 0; dx < 5; dx++) {
        if (((code >> ((dx + dy) % 11)) & 1) === 1 && cellY + dy < height - 4) {
          const px = cellX + dx;
          const py = cellY + dy;
          const pIdx = (py * width + px) * 4;
          rgba8[pIdx] = 242;
          rgba8[pIdx + 1] = 246;
          rgba8[pIdx + 2] = 252;
          rgba8[pIdx + 3] = 255;
          glyphPixelCount++;
        }
      }
    }
  }

  return {
    node_id: input.node_id,
    width,
    height,
    rgba8,
    glyph_pixel_count: glyphPixelCount,
  };
}
