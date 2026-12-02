import { Avatar, Style } from "@dicebear/core";
import gazeDefinition from "@dicebear/styles/gaze.json" with { type: "json" };
import loreleiNeutralDefinition from "@dicebear/styles/lorelei-neutral.json" with { type: "json" };
import notionistsNeutralDefinition from "@dicebear/styles/notionists-neutral.json" with { type: "json" };
import planetsDefinition from "@dicebear/styles/planets.json" with { type: "json" };
import ringsDefinition from "@dicebear/styles/rings.json" with { type: "json" };
import shapesDefinition from "@dicebear/styles/shapes.json" with { type: "json" };
import thumbsDefinition from "@dicebear/styles/thumbs.json" with { type: "json" };
import voxelBotDefinition from "@dicebear/styles/voxel-bot.json" with { type: "json" };

export type EntityAvatarStyleId =
  | "gaze"
  | "notionists-neutral"
  | "lorelei-neutral"
  | "thumbs"
  | "voxel-bot"
  | "shapes"
  | "rings"
  | "planets";

export const DEFAULT_ENTITY_AVATAR_STYLE_ID: EntityAvatarStyleId = "gaze";

export interface BuiltinEntityAvatarStyleSpec {
  id: EntityAvatarStyleId;
  labelZh: string;
  labelEn: string;
  scale?: number;
}

/**
 * Curated CC0 1.0 avatar collections from the bundled `@dicebear/styles` library.
 * Users may only pick from these offline built-in styles and preset seeds.
 */
export const ENTITY_AVATAR_STYLES: readonly BuiltinEntityAvatarStyleSpec[] = [
  { id: "gaze", labelZh: "灵眸", labelEn: "Gaze", scale: 1.15 },
  { id: "notionists-neutral", labelZh: "简笔", labelEn: "Notionists" },
  { id: "lorelei-neutral", labelZh: "插画", labelEn: "Lorelei" },
  { id: "thumbs", labelZh: "萌趣", labelEn: "Thumbs" },
  { id: "voxel-bot", labelZh: "机甲", labelEn: "Voxel Bot" },
  { id: "shapes", labelZh: "几何", labelEn: "Shapes" },
  { id: "rings", labelZh: "星环", labelEn: "Rings" },
  { id: "planets", labelZh: "星球", labelEn: "Planets" },
] as const;

/**
 * 23 curated built-in preset seeds paired with slot 0 (`presetSeed: null`, the entity's own
 * deterministic seed) to form a 24-tile (6 × 4) built-in picker grid per style.
 */
export const ENTITY_AVATAR_PRESET_SEEDS: readonly string[] = [
  "ks-preset-01",
  "ks-preset-02",
  "ks-preset-03",
  "ks-preset-04",
  "ks-preset-05",
  "ks-preset-06",
  "ks-preset-07",
  "ks-preset-08",
  "ks-preset-09",
  "ks-preset-10",
  "ks-preset-11",
  "ks-preset-12",
  "ks-preset-13",
  "ks-preset-14",
  "ks-preset-15",
  "ks-preset-16",
  "ks-preset-17",
  "ks-preset-18",
  "ks-preset-19",
  "ks-preset-20",
  "ks-preset-21",
  "ks-preset-22",
  "ks-preset-23",
] as const;

export interface EntityAvatarSelection {
  styleId: EntityAvatarStyleId;
  /** Built-in preset seed from `ENTITY_AVATAR_PRESET_SEEDS`, or `null` for the entity's own seed. */
  presetSeed: string | null;
}

export interface ResolvedEntityAvatarChoice {
  styleId: EntityAvatarStyleId;
  seed: string;
  presetSeed: string | null;
  isCustom: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- DiceBear style definitions carry heterogeneous JSON schemas.
const STYLE_DEFINITIONS: Record<EntityAvatarStyleId, any> = {
  gaze: gazeDefinition,
  "notionists-neutral": notionistsNeutralDefinition,
  "lorelei-neutral": loreleiNeutralDefinition,
  thumbs: thumbsDefinition,
  "voxel-bot": voxelBotDefinition,
  shapes: shapesDefinition,
  rings: ringsDefinition,
  planets: planetsDefinition,
};

const STYLE_SPEC_MAP = new Map<EntityAvatarStyleId, BuiltinEntityAvatarStyleSpec>(
  ENTITY_AVATAR_STYLES.map((spec) => [spec.id, spec]),
);
const PRESET_SEED_SET = new Set<string>(ENTITY_AVATAR_PRESET_SEEDS);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cachedStyles = new Map<EntityAvatarStyleId, Style<any>>();
const avatarSvgCache = new Map<string, string>();
const avatarDataUriCache = new Map<string, string>();
const MAX_AVATAR_CACHE_ENTRIES = 512;

export function normalizeEntitySeed(entityName: string): string {
  return entityName.replace(/^@+/, "").trim() || "entity";
}

/**
 * Extracts a normalized `@entity` name from raw Markdown / pill tokens such as `@Alice` or
 * `@[New York]`, stripping outer brackets and leading `@` prefixes.
 */
export function extractEntityNameFromToken(raw: string): string {
  const trimmed = String(raw ?? "").trim();
  const bracketed = trimmed.match(/^@\[([^\]]+)\]$/);
  if (bracketed) {
    return bracketed[1]!.trim();
  }
  return trimmed.replace(/^@+/, "").trim();
}

const ENTITY_MENTION_BOUNDARY_RE = /[\s,.;:!?()[\]{}<>"'`/\\，。；：！？（）【】、]/;
const ASCII_EMAIL_PREFIX_RE = /[A-Za-z0-9._+-]/;
const ASCII_WORD_CHAR_RE = /[A-Za-z0-9_-]/;

/**
 * Returns true when `content` contains an explicit boundary-safe `@Entity` or `@[Entity Name]`
 * mention, avoiding email addresses (`user@Entity`) and false prefix hits (`@Al` inside `@Alice`).
 */
export function contentMentionsEntity(content: string, entityName: string): boolean {
  const clean = extractEntityNameFromToken(entityName);
  if (!content || !clean || !content.includes("@")) return false;
  const targets = clean.includes(" ")
    ? [`@[${clean}]`, `@${clean}`]
    : [`@${clean}`, `@[${clean}]`];
  const endsWithAsciiWord = ASCII_WORD_CHAR_RE.test(clean[clean.length - 1] ?? "");

  for (const needle of targets) {
    const isBracketed = needle.endsWith("]");
    let from = 0;
    while (from < content.length) {
      const idx = content.indexOf(needle, from);
      if (idx < 0) break;
      const prevCh = idx > 0 ? content[idx - 1] : undefined;
      const nextCh = content[idx + needle.length];
      const prevOk = prevCh === undefined || !ASCII_EMAIL_PREFIX_RE.test(prevCh);
      const nextOk =
        isBracketed ||
        nextCh === undefined ||
        (endsWithAsciiWord
          ? !ASCII_WORD_CHAR_RE.test(nextCh)
          : ENTITY_MENTION_BOUNDARY_RE.test(nextCh));
      if (prevOk && nextOk) {
        return true;
      }
      from = idx + 1;
    }
  }
  return false;
}

export function entityAvatarChoiceKey(
  entityName: string,
  selection?: EntityAvatarSelection | null,
): string {
  const choice = resolveEntityAvatarChoice(entityName, selection);
  return `${choice.styleId}::${choice.seed}`;
}

export function isBuiltinEntityAvatarStyleId(value: unknown): value is EntityAvatarStyleId {
  return typeof value === "string" && STYLE_SPEC_MAP.has(value as EntityAvatarStyleId);
}

export function isBuiltinEntityAvatarPresetSeed(value: unknown): value is string {
  return typeof value === "string" && PRESET_SEED_SET.has(value);
}

export function isDefaultEntityAvatarSelection(
  selection: EntityAvatarSelection | null | undefined,
): boolean {
  if (!selection) return true;
  return selection.styleId === DEFAULT_ENTITY_AVATAR_STYLE_ID && selection.presetSeed === null;
}

/**
 * Validates and normalizes a persisted or user-supplied avatar selection against the built-in
 * `@dicebear/styles` catalog. Rejects unknown styles or non-builtin seeds.
 */
export function normalizeEntityAvatarSelection(raw: unknown): EntityAvatarSelection | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (!isBuiltinEntityAvatarStyleId(record.styleId)) return null;
  const rawPreset = record.presetSeed;
  if (rawPreset === null || rawPreset === undefined) {
    return { styleId: record.styleId, presetSeed: null };
  }
  if (!isBuiltinEntityAvatarPresetSeed(rawPreset)) return null;
  return { styleId: record.styleId, presetSeed: rawPreset };
}

export function resolveEntityAvatarChoice(
  entityName: string,
  selection?: EntityAvatarSelection | null,
): ResolvedEntityAvatarChoice {
  const cleanEntity = normalizeEntitySeed(entityName);
  const valid = normalizeEntityAvatarSelection(selection);
  if (!valid || isDefaultEntityAvatarSelection(valid)) {
    return {
      styleId: DEFAULT_ENTITY_AVATAR_STYLE_ID,
      seed: cleanEntity,
      presetSeed: null,
      isCustom: false,
    };
  }
  return {
    styleId: valid.styleId,
    seed: valid.presetSeed ?? cleanEntity,
    presetSeed: valid.presetSeed,
    isCustom: true,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getAvatarStyle(styleId: EntityAvatarStyleId): Style<any> {
  let cached = cachedStyles.get(styleId);
  if (!cached) {
    cached = new Style(STYLE_DEFINITIONS[styleId]);
    cachedStyles.set(styleId, cached);
  }
  return cached;
}

function escapeAttr(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function cacheSetWithLimit(cache: Map<string, string>, key: string, value: string): void {
  if (cache.size >= MAX_AVATAR_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

/**
 * Strips comments/metadata and decorates the root `<svg>` element without ever duplicating
 * `width`/`height` or data attributes (duplicate attributes are a fatal XML error in
 * `data:image/svg+xml` `<img />` sources).
 */
function decorateAvatarSvg(
  rawSvg: string,
  styleId: EntityAvatarStyleId,
  cleanSeed: string,
  size: number,
): string {
  const sanitized = rawSvg
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<metadata[\s\S]*?<\/metadata>/g, "");

  const escapedStyle = escapeAttr(styleId);
  const escapedSeed = escapeAttr(cleanSeed);
  return sanitized.replace(/^<svg\b([^>]*)>/, (_match, rawAttrs: string) => {
    const cleanedAttrs = rawAttrs
      .replace(
        /\s+(?:class|data-avatar-style|data-entity-seed|width|height)=(?:"[^"]*"|'[^']*')/g,
        "",
      )
      .trim();
    const injected =
      `class="ks-entity-avatar-svg" ` +
      `data-avatar-style="dicebear-${escapedStyle}" ` +
      `data-entity-seed="${escapedSeed}" ` +
      `width="${size}" height="${size}"`;
    return cleanedAttrs ? `<svg ${injected} ${cleanedAttrs}>` : `<svg ${injected}>`;
  });
}

/**
 * Generates a deterministic, offline, strict-XML-valid DiceBear SVG avatar for a `@entity` name
 * using either the default Gaze style or a validated built-in style/preset override.
 */
export function renderEntityAvatarSvg(
  entityName: string,
  size = 20,
  selection?: EntityAvatarSelection | null,
): string {
  const choice = resolveEntityAvatarChoice(entityName, selection);
  const cacheKey = `${choice.styleId}::${choice.seed}::${size}`;
  const hit = avatarSvgCache.get(cacheKey);
  if (hit) return hit;

  const spec = STYLE_SPEC_MAP.get(choice.styleId);
  const avatarOptions: Record<string, unknown> = {
    seed: choice.seed,
    size,
    idRandomization: false,
  };
  if (spec?.scale !== undefined) {
    avatarOptions.scale = spec.scale;
  }

  const avatar = new Avatar(getAvatarStyle(choice.styleId), avatarOptions);
  const decoratedSvg = decorateAvatarSvg(avatar.toString(), choice.styleId, choice.seed, size);
  cacheSetWithLimit(avatarSvgCache, cacheKey, decoratedSvg);
  return decoratedSvg;
}

/**
 * Encodes a built-in DiceBear SVG into an RFC 2397 `data:image/svg+xml;charset=utf-8` URI
 * for CSP-compliant React `<img />` rendering without `dangerouslySetInnerHTML`.
 */
export function renderEntityAvatarDataUri(
  entityName: string,
  size = 20,
  selection?: EntityAvatarSelection | null,
): string {
  const choice = resolveEntityAvatarChoice(entityName, selection);
  const cacheKey = `${choice.styleId}::${choice.seed}::${size}`;
  const hit = avatarDataUriCache.get(cacheKey);
  if (hit) return hit;

  const svg = renderEntityAvatarSvg(entityName, size, selection);
  const dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  cacheSetWithLimit(avatarDataUriCache, cacheKey, dataUri);
  return dataUri;
}

/**
 * Wraps the built-in DiceBear SVG inside a styled `.ks-entity-avatar` badge container.
 */
export function renderEntityAvatarHtml(
  entityName: string,
  size = 20,
  selection?: EntityAvatarSelection | null,
): string {
  const choice = resolveEntityAvatarChoice(entityName, selection);
  const svg = renderEntityAvatarSvg(entityName, size, selection);
  return `<span class="ks-entity-avatar" data-avatar-style="dicebear-${escapeAttr(choice.styleId)}" data-entity-seed="${escapeAttr(choice.seed)}">${svg}</span>`;
}

/**
 * Wraps an offline `data:image/svg+xml` `<img />` avatar inside `.ks-entity-avatar` for
 * CSP-compliant HTML strings (`agentRender.ts`, autocomplete menus) without inline `<svg>` ID collisions.
 */
export function renderEntityAvatarImgHtml(
  entityName: string,
  size = 14,
  selection?: EntityAvatarSelection | null,
  extraClass = "ks-entity-avatar-xs",
): string {
  const choice = resolveEntityAvatarChoice(entityName, selection);
  const uri = renderEntityAvatarDataUri(entityName, size, selection);
  const cls = extraClass ? `ks-entity-avatar ${escapeAttr(extraClass)}` : "ks-entity-avatar";
  return (
    `<span class="${cls}" data-avatar-style="dicebear-${escapeAttr(choice.styleId)}" data-entity-seed="${escapeAttr(choice.seed)}" aria-hidden="true">` +
    `<img class="ks-entity-avatar-svg" data-avatar-style="dicebear-${escapeAttr(choice.styleId)}" data-entity-seed="${escapeAttr(choice.seed)}" src="${escapeAttr(uri)}" width="${size}" height="${size}" alt="" aria-hidden="true" draggable="false" />` +
    `</span>`
  );
}

/**
 * Backward-compatible helper generating the default DiceBear Gaze SVG avatar for a `@entity` name.
 */
export function renderEntityGazeAvatarSvg(entityName: string, size = 20): string {
  return renderEntityAvatarSvg(entityName, size, null);
}

/**
 * Backward-compatible helper encoding the default DiceBear Gaze SVG into a `data:image/svg+xml` URI.
 */
export function renderEntityGazeAvatarDataUri(entityName: string, size = 20): string {
  return renderEntityAvatarDataUri(entityName, size, null);
}

/**
 * Backward-compatible helper wrapping the default DiceBear Gaze SVG in `.ks-entity-avatar`.
 */
export function renderEntityGazeAvatarHtml(entityName: string, size = 20): string {
  return renderEntityAvatarHtml(entityName, size, null);
}
