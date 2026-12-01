import { Avatar, Style } from "@dicebear/core";
import gazeDefinition from "@dicebear/styles/gaze.json" with { type: "json" };

let cachedGazeStyle: Style<typeof gazeDefinition> | null = null;
const avatarSvgCache = new Map<string, string>();
const avatarDataUriCache = new Map<string, string>();
const MAX_AVATAR_CACHE_ENTRIES = 256;

function getGazeStyle(): Style<typeof gazeDefinition> {
  if (!cachedGazeStyle) {
    cachedGazeStyle = new Style(gazeDefinition);
  }
  return cachedGazeStyle;
}

function escapeAttr(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Generates a deterministic, offline DiceBear Gaze SVG avatar for a `@entity` name.
 */
export function renderEntityGazeAvatarSvg(entityName: string, size = 20): string {
  const cleanSeed = entityName.replace(/^@+/, "").trim() || "entity";
  const cacheKey = `${cleanSeed}::${size}`;
  const hit = avatarSvgCache.get(cacheKey);
  if (hit) return hit;

  const avatar = new Avatar(getGazeStyle(), {
    seed: cleanSeed,
    size,
    scale: 1.15,
    idRandomization: false,
  });

  const rawSvg = avatar
    .toString()
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<metadata[\s\S]*?<\/metadata>/g, "");

  const escapedSeed = escapeAttr(cleanSeed);
  const decoratedSvg = rawSvg.replace(
    /^<svg\b/,
    `<svg class="ks-entity-avatar-svg" data-avatar-style="dicebear-gaze" data-entity-seed="${escapedSeed}" width="${size}" height="${size}"`,
  );

  if (avatarSvgCache.size >= MAX_AVATAR_CACHE_ENTRIES) {
    const oldestKey = avatarSvgCache.keys().next().value;
    if (oldestKey !== undefined) {
      avatarSvgCache.delete(oldestKey);
    }
  }
  avatarSvgCache.set(cacheKey, decoratedSvg);
  return decoratedSvg;
}

/**
 * Encodes the deterministic DiceBear Gaze SVG into an inline `data:image/svg+xml` URI
 * for CSP-compliant React `<img />` rendering without `dangerouslySetInnerHTML`.
 */
export function renderEntityGazeAvatarDataUri(entityName: string, size = 20): string {
  const cleanSeed = entityName.replace(/^@+/, "").trim() || "entity";
  const cacheKey = `${cleanSeed}::${size}`;
  const hit = avatarDataUriCache.get(cacheKey);
  if (hit) return hit;

  const svg = renderEntityGazeAvatarSvg(cleanSeed, size);
  const dataUri = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  if (avatarDataUriCache.size >= MAX_AVATAR_CACHE_ENTRIES) {
    const oldestKey = avatarDataUriCache.keys().next().value;
    if (oldestKey !== undefined) {
      avatarDataUriCache.delete(oldestKey);
    }
  }
  avatarDataUriCache.set(cacheKey, dataUri);
  return dataUri;
}

/**
 * Wraps the deterministic DiceBear Gaze SVG inside a styled `.ks-entity-avatar` badge container.
 */
export function renderEntityGazeAvatarHtml(entityName: string, size = 20): string {
  const cleanSeed = entityName.replace(/^@+/, "").trim() || "entity";
  const svg = renderEntityGazeAvatarSvg(cleanSeed, size);
  return `<span class="ks-entity-avatar" data-avatar-style="dicebear-gaze" data-entity-seed="${escapeAttr(cleanSeed)}">${svg}</span>`;
}
