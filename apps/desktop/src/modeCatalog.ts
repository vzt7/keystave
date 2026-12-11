// Pure, acyclic mode schema & kind resolver shared by CodeMirror, canvas, dock, and plugins.
// Never imports `wb` (`workbench/core/state.ts`) — follows `ModeSchema::resolve_kind` in `mode.rs`
// with zero hardcoded fallback word lists and zero substring guessing.
import type {
  ModeKindSpec,
  ModeSchemaManifest,
  NodeClass,
  NodeMaturity,
} from "./types.ts";
import { BUILTIN_MODE_SCHEMAS } from "./workbench/project/builtinModes.generated.ts";

export const STANDARD_NODE_CLASSES = [
  "evidence",
  "claim",
  "question",
  "option",
  "decision",
  "outcome",
  "goal",
  "principle",
] as const satisfies readonly Exclude<NodeClass, "unclassified">[];

export const ALL_NODE_CLASSES = [
  ...STANDARD_NODE_CLASSES,
  "unclassified",
] as const satisfies readonly NodeClass[];

export const DEFAULT_CLASS_RANKS: Readonly<Record<NodeClass, number>> = {
  evidence: 1,
  claim: 2,
  question: 2,
  unclassified: 2,
  option: 3,
  decision: 4,
  outcome: 5,
  principle: 6,
  goal: 6,
};

export const DEFAULT_CLASS_LABELS: Readonly<Record<NodeClass, { readonly zh: string; readonly en: string }>> = {
  evidence: { zh: "事实", en: "Evidence" },
  claim: { zh: "推断", en: "Claim" },
  question: { zh: "疑问", en: "Question" },
  option: { zh: "方案", en: "Option" },
  decision: { zh: "决策", en: "Decision" },
  outcome: { zh: "结果", en: "Outcome" },
  goal: { zh: "目标", en: "Goal" },
  principle: { zh: "原则", en: "Principle" },
  unclassified: { zh: "未归类", en: "Unclassified" },
};

/** Mirrors `NodeClass::id_prefix` in `crates/keystave-core/src/mode.rs`. */
export const DEFAULT_CLASS_ID_PREFIXES: Readonly<Record<NodeClass, string>> = {
  evidence: "f",
  claim: "c",
  question: "q",
  option: "o",
  decision: "d",
  outcome: "r",
  goal: "g",
  principle: "p",
  unclassified: "n",
};

const CORE_BASE_KEYS = new Set([
  "fact",
  "note",
  "idea",
  "question",
  "option",
  "decision",
  "outcome",
  "goal",
  "principle",
]);

const BUILTIN_SCHEMA_BY_ID = new Map<string, ModeSchemaManifest>(
  BUILTIN_MODE_SCHEMAS.map((s) => [s.id, s]),
);

const FALLBACK_SCHEMA: ModeSchemaManifest =
  BUILTIN_SCHEMA_BY_ID.get("decision_os") ?? BUILTIN_MODE_SCHEMAS[0]!;

export function normalizeKindKey(raw: string): string {
  return String(raw ?? "")
    .trim()
    .normalize("NFKC")
    .toLowerCase();
}

export function isNodeClass(raw: unknown): raw is NodeClass {
  return typeof raw === "string" && (ALL_NODE_CLASSES as readonly string[]).includes(raw);
}

export function isPrincipleTierNode(node: { tier?: string | null; case_id?: string }): boolean {
  return node.tier === "principle";
}

export function getBuiltinModeSchema(modeId?: string | null): ModeSchemaManifest {
  const clean = String(modeId ?? "").trim() || "decision_os";
  return BUILTIN_SCHEMA_BY_ID.get(clean) ?? FALLBACK_SCHEMA;
}

export function resolveModeSchema(
  schemaOrModeId?: ModeSchemaManifest | string | null,
): ModeSchemaManifest {
  if (schemaOrModeId && typeof schemaOrModeId === "object" && "kinds" in schemaOrModeId) {
    return schemaOrModeId;
  }
  return getBuiltinModeSchema(typeof schemaOrModeId === "string" ? schemaOrModeId : undefined);
}

export interface ResolvedModeKind {
  canonicalKind: string;
  class: NodeClass;
  maturity: NodeMaturity;
  rank: number;
  meshShape: string;
  label: { zh: string; en: string } | null;
}

function defaultMeshShapeForClass(cls: NodeClass): string {
  switch (cls) {
    case "evidence":
      return "fact_ashlar";
    case "claim":
      return "note_prism";
    case "question":
      return "idea_capsule";
    case "option":
      return "option_frame";
    case "decision":
      return "decision_stave";
    case "outcome":
      return "outcome_plinth";
    case "goal":
      return "goal_beacon";
    case "principle":
      return "principle_keystone";
    case "unclassified":
      return "unclassified_wire";
  }
}

function toResolvedKind(
  key: string,
  spec: ModeKindSpec,
  visual?: ModeSchemaManifest["visual"],
): ResolvedModeKind {
  const cls = isNodeClass(spec.class) ? spec.class : "unclassified";
  const vis = visual?.[cls];
  return {
    canonicalKind: key,
    class: cls,
    maturity: spec.maturity ?? "working",
    rank: spec.rank ?? vis?.rank ?? DEFAULT_CLASS_RANKS[cls],
    meshShape: spec.mesh_shape ?? vis?.mesh_shape ?? defaultMeshShapeForClass(cls),
    label: spec.label ? { zh: spec.label.zh, en: spec.label.en } : null,
  };
}

/**
 * Checks domain-specific kinds before `_core` base keys, and exact keys before aliases, so domain
 * aliases (`故障.aliases = [incident]`) always take precedence over `_core` base aliases.
 */
function lookupInKindsMap(
  norm: string,
  kinds: Readonly<Record<string, ModeKindSpec>> | undefined,
  visual?: ModeSchemaManifest["visual"],
): ResolvedModeKind | null {
  if (!kinds) return null;
  const entries = Object.entries(kinds);
  const domainEntries = entries.filter(([k]) => !CORE_BASE_KEYS.has(normalizeKindKey(k)));
  const coreEntries = entries.filter(([k]) => CORE_BASE_KEYS.has(normalizeKindKey(k)));
  const ordered = [...domainEntries, ...coreEntries];

  // 1. Exact key match
  for (const [key, spec] of ordered) {
    if (normalizeKindKey(key) === norm) {
      return toResolvedKind(key, spec, visual);
    }
  }
  // 2. Alias match (domain entries first, then core entries)
  for (const [key, spec] of ordered) {
    if ((spec.aliases ?? []).some((a) => normalizeKindKey(a) === norm)) {
      return toResolvedKind(key, spec, visual);
    }
  }
  return null;
}

/**
 * Exact 5-step resolution matching `ModeSchema::resolve_kind` in `crates/keystave-core/src/mode.rs`:
 * 1. NFKC + ASCII lowercase
 * 2. Active mode `kinds` keys & `aliases`
 * 3. `_core` base vocabulary (`fact`, `note`, `idea`, `question`, `option`, `decision`, `outcome`, `goal`, `principle`)
 * 4. Standard 8 `NodeClass` names
 * 5. `unclassified` (zero substring guessing)
 */
export function resolveKindFromModeSchema(
  rawKind: string,
  schemaOrModeId?: ModeSchemaManifest | string | null,
): ResolvedModeKind {
  const norm = normalizeKindKey(rawKind);
  if (!norm) {
    return {
      canonicalKind: "",
      class: "unclassified",
      maturity: "working",
      rank: DEFAULT_CLASS_RANKS.unclassified,
      meshShape: defaultMeshShapeForClass("unclassified"),
      label: null,
    };
  }
  const schema = resolveModeSchema(schemaOrModeId);
  const direct = lookupInKindsMap(norm, schema.kinds, schema.visual);
  if (direct) return direct;

  // Custom schemas that didn't inline `_core` still inherit `_core` base words via `FALLBACK_SCHEMA`
  const fromBase = lookupInKindsMap(
    norm,
    Object.fromEntries(
      Object.entries(FALLBACK_SCHEMA.kinds).filter(([k]) => CORE_BASE_KEYS.has(normalizeKindKey(k))),
    ),
    schema.visual,
  );
  if (fromBase) return fromBase;

  if ((STANDARD_NODE_CLASSES as readonly string[]).includes(norm)) {
    const cls = norm as Exclude<NodeClass, "unclassified">;
    const modePrimary = Object.entries(schema.kinds ?? {}).find(
      ([k, spec]) => spec.class === cls && !CORE_BASE_KEYS.has(normalizeKindKey(k)),
    );
    const vis = schema.visual?.[cls];
    return {
      canonicalKind: norm,
      class: cls,
      maturity: "working",
      rank: vis?.rank ?? DEFAULT_CLASS_RANKS[cls],
      meshShape: vis?.mesh_shape ?? defaultMeshShapeForClass(cls),
      label: modePrimary?.[1].label ?? DEFAULT_CLASS_LABELS[cls],
    };
  }

  return {
    canonicalKind: norm,
    class: "unclassified",
    maturity: "working",
    rank: DEFAULT_CLASS_RANKS.unclassified,
    meshShape: defaultMeshShapeForClass("unclassified"),
    label: null,
  };
}

function formatRawAsciiTag(clean: string): string {
  if (/^[A-Z0-9]{2,5}$/.test(clean)) return clean;
  return clean
    .replace(/[_-]+/g, " ")
    .toLowerCase()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

/**
 * Resolves the human display label of a node `kind` in `zh` or `en` strictly from `ModeSchema`.
 */
export function resolveNodeKindLabel(
  rawKind: string,
  schemaOrModeId?: ModeSchemaManifest | string | null,
  lang: "zh" | "en" = "zh",
): string {
  const clean = String(rawKind ?? "").trim();
  if (!clean) return "";

  const schema = resolveModeSchema(schemaOrModeId);
  const resolved = resolveKindFromModeSchema(clean, schema);

  if (resolved.label) {
    const isCoreKey = CORE_BASE_KEYS.has(normalizeKindKey(resolved.canonicalKind));
    if (isCoreKey && lang === "zh") {
      const domainEntries = Object.entries(schema.kinds ?? {}).filter(
        ([k]) => !CORE_BASE_KEYS.has(normalizeKindKey(k)),
      );
      const exactMaturityDomain = domainEntries.find(
        ([, spec]) =>
          spec.class === resolved.class && (spec.maturity ?? "working") === resolved.maturity,
      );
      const anyClassDomain = domainEntries.find(([, spec]) => spec.class === resolved.class);
      const picked = exactMaturityDomain ?? anyClassDomain;
      if (picked?.[1].label?.zh) {
        return picked[1].label.zh;
      }
    }
    return lang === "en" ? resolved.label.en : resolved.label.zh;
  }

  // When rendering English UI for a CJK tag written from another built-in mode (e.g. `记录`), check built-in labels for translation only (never alters `class`)
  if (lang === "en" && /[\u4e00-\u9fa5]/.test(clean)) {
    for (const builtin of BUILTIN_MODE_SCHEMAS) {
      const hit = lookupInKindsMap(normalizeKindKey(clean), builtin.kinds, builtin.visual);
      if (hit?.label?.en) return hit.label.en;
    }
    return clean;
  }

  if (/[\u4e00-\u9fa5]/.test(clean)) {
    return clean;
  }
  return lang === "en" ? formatRawAsciiTag(clean) : clean.toUpperCase();
}

/**
 * Resolves the canonical ASCII node-ID prefix (`f`/`c`/`q`/`o`/`d`/`r`/`g`/`p`/`n`) for a kind tag
 * using the active mode schema's semantic `NodeClass`, matching `NodeClass::id_prefix` in Rust.
 */
export function resolveNodeIdPrefix(
  rawKind: string,
  schemaOrModeId?: ModeSchemaManifest | string | null,
): string {
  const resolved = resolveKindFromModeSchema(rawKind, schemaOrModeId);
  return DEFAULT_CLASS_ID_PREFIXES[resolved.class] ?? "n";
}

/** Lists completion tags for `- [` in the active mode: mode-defined kinds first, then standard classes. */
export function listModeCompletionKinds(
  schemaOrModeId?: ModeSchemaManifest | string | null,
): Array<{ tag: string; class: NodeClass; zhLabel: string; enLabel: string }> {
  const schema = resolveModeSchema(schemaOrModeId);
  const seen = new Set<string>();
  const out: Array<{ tag: string; class: NodeClass; zhLabel: string; enLabel: string }> = [];

  const classOrder = (cls: NodeClass): number => {
    const idx = (STANDARD_NODE_CLASSES as readonly string[]).indexOf(cls);
    return idx >= 0 ? idx : STANDARD_NODE_CLASSES.length;
  };

  const domainItems = Object.entries(schema.kinds ?? {})
    .filter(([key]) => !CORE_BASE_KEYS.has(normalizeKindKey(key)))
    .sort(([, a], [, b]) => {
      const ca = isNodeClass(a.class) ? a.class : "unclassified";
      const cb = isNodeClass(b.class) ? b.class : "unclassified";
      return classOrder(ca) - classOrder(cb);
    });

  for (const [key, spec] of domainItems) {
    const norm = normalizeKindKey(key);
    if (seen.has(norm)) continue;
    seen.add(norm);
    const cls = isNodeClass(spec.class) ? spec.class : "unclassified";
    out.push({
      tag: key,
      class: cls,
      zhLabel: spec.label?.zh ?? key,
      enLabel: spec.label?.en ?? formatRawAsciiTag(key),
    });
  }

  for (const cls of STANDARD_NODE_CLASSES) {
    if (seen.has(cls)) continue;
    seen.add(cls);
    const defaults = DEFAULT_CLASS_LABELS[cls];
    out.push({
      tag: cls,
      class: cls,
      zhLabel: resolveNodeKindLabel(cls, schema, "zh") || defaults.zh,
      enLabel: defaults.en,
    });
  }

  return out;
}
