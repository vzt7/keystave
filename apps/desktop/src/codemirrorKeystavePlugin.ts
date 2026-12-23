import { RangeSetBuilder, StateEffect } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import {
  extractEntityNameFromToken,
  renderEntityAvatarDataUri,
  resolveEntityAvatarChoice,
  type EntityAvatarSelection,
} from "./entityAvatar.ts";
import { localDateString } from "./lib/localDate.ts";
import {
  listModeCompletionKinds,
  resolveKindFromModeSchema,
  resolveNodeKindLabel,
} from "./modeCatalog.ts";
import type { ModeSchemaManifest, NodeClass } from "./types.ts";
import { getEntityAvatarSelection } from "./workbench/sidebar/entityAvatarStore.ts";

export interface KeystaveTokenMatch {
  from: number;
  to: number;
  kind:
    | "node_type"
    | "node_id"
    | "status_falsified"
    | "status_stale"
    | "date_tag"
    | "entity_tag"
    | "edge_positive"
    | "edge_negative"
    | "source_ref";
  label: string;
  subkind?: string;
  colorHex?: string;
  raw: string;
}

export interface CustomKeystaveTokenRule {
  id: string;
  regex: RegExp;
  kind: KeystaveTokenMatch["kind"] | (string & {});
  formatLabel: (m: RegExpExecArray) => string;
  getSubkind?: (m: RegExpExecArray) => string;
  colorHex?: string;
}

export type EditorLangCode = "zh" | "en";

let dynamicEditorTokenRules: CustomKeystaveTokenRule[] = [];
let activeEditorDomainMode = "decision_os";
let activeEditorModeSchema: ModeSchemaManifest | null = null;
let activeEditorLang: EditorLangCode = "zh";
let activeEditorProjectId = "";

export function setActiveEditorProjectId(projectId: string | null | undefined): void {
  activeEditorProjectId = (projectId ?? "").trim();
}

export function getActiveEditorProjectId(): string {
  return activeEditorProjectId;
}

export function setDynamicEditorTokenRules(rules: CustomKeystaveTokenRule[]): void {
  dynamicEditorTokenRules = [...rules];
}

export function getDynamicEditorTokenRules(): readonly CustomKeystaveTokenRule[] {
  return dynamicEditorTokenRules;
}

export function setActiveEditorDomainMode(modeId: string): void {
  const next = modeId || "decision_os";
  if (next !== activeEditorDomainMode && activeEditorModeSchema?.id !== next) {
    activeEditorModeSchema = null;
  }
  activeEditorDomainMode = next;
}

export function getActiveEditorDomainMode(): string {
  return activeEditorDomainMode;
}

export function setActiveEditorModeSchema(schema: ModeSchemaManifest | null | undefined): void {
  activeEditorModeSchema = schema ?? null;
  if (schema?.id) {
    activeEditorDomainMode = schema.id;
  }
}

export function getActiveEditorModeSchema(): ModeSchemaManifest | null {
  return activeEditorModeSchema;
}

export function setActiveEditorLang(lang: EditorLangCode): void {
  activeEditorLang = lang === "en" ? "en" : "zh";
}

export function getActiveEditorLang(): EditorLangCode {
  return activeEditorLang;
}

function resolveSchemaForModeArg(modeId?: string): ModeSchemaManifest | string {
  if (!modeId || modeId === activeEditorDomainMode) {
    return activeEditorModeSchema ?? activeEditorDomainMode;
  }
  return modeId;
}

export function resolveChineseNodeTypeLabel(
  rawTag: string,
  modeId: string = activeEditorDomainMode,
): string {
  return resolveNodeKindLabel(rawTag, resolveSchemaForModeArg(modeId), "zh");
}

export function resolveEnglishNodeTypeLabel(
  rawTag: string,
  modeId: string = activeEditorDomainMode,
): string {
  return resolveNodeKindLabel(rawTag, resolveSchemaForModeArg(modeId), "en");
}

export function resolveNodeTypeLabel(
  rawTag: string,
  modeId: string = activeEditorDomainMode,
  lang: EditorLangCode = activeEditorLang,
): string {
  return resolveNodeKindLabel(rawTag, resolveSchemaForModeArg(modeId), lang);
}

/** Resolves a `[<kind>]` tag's `NodeClass` strictly via the active `ModeSchema` (zero substring guessing). */
export function classifyNodeTagClass(
  rawTag: string,
  modeId: string = activeEditorDomainMode,
): NodeClass {
  return resolveKindFromModeSchema(rawTag, resolveSchemaForModeArg(modeId)).class;
}

const GFM_TASK_PREFIX_RE = /^\s*-\s*\[[ xX]\](\s|$)/;

/**
 * Pure tokenizer for Keystave Bi-Temporal Markdown lines (Obsidian Minimal / Linear style — zero emojis).
 * Skips GFM task list items (`- [ ]`, `- [x]`, `- [X]`) and supports `@[Entity Name]` bracketed entities.
 */
export function scanKeystaveLineTokens(
  lineText: string,
  lineStartOffset = 0,
  extraRules: readonly CustomKeystaveTokenRule[] = dynamicEditorTokenRules,
  lang: EditorLangCode = activeEditorLang,
): KeystaveTokenMatch[] {
  if (GFM_TASK_PREFIX_RE.test(lineText)) {
    return [];
  }

  const matches: KeystaveTokenMatch[] = [];
  const schemaArg = activeEditorModeSchema ?? activeEditorDomainMode;

  const rules: Array<{
    regex: RegExp;
    kind: KeystaveTokenMatch["kind"];
    formatLabel: (m: RegExpExecArray) => string;
    getSubkind?: (m: RegExpExecArray) => string;
    colorHex?: string;
  }> = [
    ...extraRules.map((r) => ({
      regex: new RegExp(
        r.regex.source,
        r.regex.flags.includes("g") ? r.regex.flags : `${r.regex.flags}g`,
      ),
      kind: (r.kind as KeystaveTokenMatch["kind"]) || "status_stale",
      formatLabel: r.formatLabel,
      getSubkind: r.getSubkind,
      colorHex: r.colorHex,
    })),
    {
      // Node `[<kind>]` tag followed by `#node-id` on a bullet line
      regex: /\[([^\][\s]{1,24})\](?=\s+#[a-zA-Z0-9_-]+)/g,
      kind: "node_type",
      formatLabel: (m) => resolveNodeKindLabel(m[1], schemaArg, lang),
      getSubkind: (m) => resolveKindFromModeSchema(m[1], schemaArg).class,
    },
    {
      regex: /\(falsified(?:\s+@([0-9]{4}-[0-9]{2}-[0-9]{2}))?\)/g,
      kind: "status_falsified",
      formatLabel: (m) => (m[1] ? `FALSIFIED ${m[1].slice(5)}` : "FALSIFIED"),
    },
    {
      regex: /\(stale\)/g,
      kind: "status_stale",
      formatLabel: () => "STALE",
    },
    {
      regex:
        /(?:-\s*)?@(?:source|引用|来源):\s*(sources\/[^\s"]+?\.(?:md|markdown|txt)(?:#L\d+(?:-L?\d+)?)?)(?:\s+"([^"]+)")?/g,
      kind: "source_ref",
      formatLabel: (m) => {
        const shortTarget = m[1].replace(/^sources\//, "");
        return m[2] ? `SOURCE: ${m[2]} (${shortTarget})` : `SOURCE: ${shortTarget}`;
      },
      getSubkind: (m) => (m[2] ? `${m[1]} "${m[2]}"` : m[1]),
    },
    {
      regex: /(?:<-\s*(?:causes|supports|depends_on)|->\s*links):/g,
      kind: "edge_positive",
      formatLabel: (m) => {
        const isOut = m[0].trim().startsWith("->");
        const rel = m[0].replace(/^(<-|->)\s*/, "").replace(/:$/, "");
        return `${isOut ? "→" : "←"} ${rel}`;
      },
    },
    {
      regex: /!\s*(?:falsifies|supersedes):/g,
      kind: "edge_negative",
      formatLabel: (m) => `! ${m[0].replace(/^!\s*/, "").replace(/:$/, "")}`,
    },
    {
      regex: /#[a-zA-Z0-9_-]+/g,
      kind: "node_id",
      formatLabel: (m) => m[0],
    },
    {
      regex: /@([0-9]{4}-[0-9]{2}-[0-9]{2})/g,
      kind: "date_tag",
      formatLabel: (m) => m[1],
    },
    {
      // Bracketed spaced entity `@[New York]`
      regex: /@\[([^\][\n]+)\]/g,
      kind: "entity_tag",
      formatLabel: (m) => `@${m[1].trim()}`,
    },
    {
      regex: /@([^\s@#()[\].,;:!?0-9][^\s@#()[\].,;:!?]*)/g,
      kind: "entity_tag",
      formatLabel: (m) => `@${m[1]}`,
    },
  ];

  for (const rule of rules) {
    let m: RegExpExecArray | null;
    while ((m = rule.regex.exec(lineText)) !== null) {
      const from = lineStartOffset + m.index;
      const to = from + m[0].length;
      const overlaps = matches.some((ex) => !(to <= ex.from || from >= ex.to));
      if (!overlaps) {
        matches.push({
          from,
          to,
          kind: rule.kind,
          label: rule.formatLabel(m),
          subkind: rule.getSubkind ? rule.getSubkind(m) : undefined,
          colorHex: rule.colorHex,
          raw: m[0],
        });
      }
    }
  }

  matches.sort((a, b) => a.from - b.from);
  return matches;
}

/** Computes 1-indexed line numbers inside fenced code blocks (` ``` ` / `~~~`) or HTML comments (`<!-- ... -->`). */
export function collectSkippedMarkdownLineNumbers(docText: string): Set<number> {
  const skipped = new Set<number>();
  const lines = docText.split("\n");
  let fenceMarker: string | null = null;
  let inHtmlComment = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const raw = lines[idx] ?? "";
    const trimmed = raw.trimStart();

    if (fenceMarker) {
      skipped.add(lineNo);
      if (trimmed.startsWith(fenceMarker)) {
        fenceMarker = null;
      }
      continue;
    }

    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      fenceMarker = fenceMatch[1];
      skipped.add(lineNo);
      continue;
    }

    if (inHtmlComment) {
      skipped.add(lineNo);
      if (raw.includes("-->")) {
        inHtmlComment = false;
      }
      continue;
    }

    if (trimmed.startsWith("<!--")) {
      skipped.add(lineNo);
      if (!raw.includes("-->")) {
        inHtmlComment = true;
      }
    }
  }

  return skipped;
}

/**
 * Extracts the nearest `#node-id` at or above `cursorLineNumber` (1-indexed) in a Markdown document,
 * enabling bidirectional Cursor -> Graph node highlighting while ignoring fenced code blocks and task lists.
 */
export function extractNodeIdAtCursorLine(docText: string, cursorLineNumber: number): string | null {
  const lines = docText.split("\n");
  const skipped = collectSkippedMarkdownLineNumbers(docText);
  const startIdx = Math.min(Math.max(0, cursorLineNumber - 1), lines.length - 1);
  if (skipped.has(startIdx + 1)) {
    return null;
  }

  for (let i = startIdx; i >= Math.max(0, startIdx - 8); i--) {
    if (skipped.has(i + 1)) break;
    const line = lines[i] ?? "";
    if (GFM_TASK_PREFIX_RE.test(line)) continue;
    const m = line.match(/^\s*-\s*\[[^\]]+\]\s*(#[a-zA-Z0-9_-]+)/);
    if (m) {
      return m[1];
    }
    if (i < startIdx && /^\s*-\s*\[/.test(line)) {
      break;
    }
  }
  return null;
}

class KeystavePillWidget extends WidgetType {
  readonly token: KeystaveTokenMatch;
  readonly entityName: string;
  readonly entitySelection: EntityAvatarSelection | null;
  readonly avatarStyleId: string;
  readonly avatarSeed: string;

  constructor(token: KeystaveTokenMatch) {
    super();
    this.token = token;
    if (token.kind === "entity_tag") {
      this.entityName = extractEntityNameFromToken(token.raw || token.label);
      this.entitySelection = this.entityName
        ? getEntityAvatarSelection(activeEditorProjectId, this.entityName)
        : null;
      const choice = this.entityName
        ? resolveEntityAvatarChoice(this.entityName, this.entitySelection)
        : null;
      this.avatarStyleId = choice?.styleId ?? "";
      this.avatarSeed = choice?.seed ?? "";
    } else {
      this.entityName = "";
      this.entitySelection = null;
      this.avatarStyleId = "";
      this.avatarSeed = "";
    }
  }

  override eq(other: KeystavePillWidget): boolean {
    return (
      this.token.kind === other.token.kind &&
      this.token.label === other.token.label &&
      this.token.subkind === other.token.subkind &&
      this.token.colorHex === other.token.colorHex &&
      this.token.raw === other.token.raw &&
      this.avatarStyleId === other.avatarStyleId &&
      this.avatarSeed === other.avatarSeed
    );
  }

  override toDOM(): HTMLElement {
    const span = document.createElement("span");
    const subClass =
      this.token.subkind && this.token.kind === "node_type"
        ? ` cm-ks-type-${this.token.subkind}`
        : "";
    const hasAvatar = this.token.kind === "entity_tag" && Boolean(this.entityName);
    span.className = `cm-ks-pill cm-ks-${this.token.kind}${subClass}${hasAvatar ? " has-entity-avatar" : ""}`;
    const isStatus = this.token.kind === "status_stale" || this.token.kind === "status_falsified";
    if (isStatus) {
      span.classList.add("ks-status-chip");
      span.dataset.size = "compact";
      span.dataset.tone = this.token.kind === "status_stale" ? "stale" : "falsified";
    }
    if (hasAvatar) {
      const wrap = document.createElement("span");
      wrap.className = "ks-entity-avatar ks-entity-avatar-xs";
      wrap.dataset.avatarStyle = `dicebear-${this.avatarStyleId}`;
      wrap.dataset.entitySeed = this.avatarSeed;
      const img = document.createElement("img");
      img.className = "ks-entity-avatar-svg";
      img.dataset.avatarStyle = `dicebear-${this.avatarStyleId}`;
      img.dataset.entitySeed = this.avatarSeed;
      img.src = renderEntityAvatarDataUri(this.entityName, 14, this.entitySelection);
      img.width = 13;
      img.height = 13;
      img.alt = "";
      img.setAttribute("aria-hidden", "true");
      img.draggable = false;
      wrap.appendChild(img);
      span.appendChild(wrap);
      span.appendChild(document.createTextNode(this.token.label));
    } else {
      span.textContent = this.token.label;
    }
    span.title = `${this.token.raw}`;
    span.dataset.raw = this.token.raw;
    span.dataset.kind = this.token.kind;
    if (this.token.subkind) {
      span.dataset.subkind = this.token.subkind;
    }
    if (this.token.colorHex) {
      span.dataset.colorHex = this.token.colorHex;
      if (isStatus) {
        span.style.setProperty("--status-chip-accent", this.token.colorHex);
      } else {
        span.style.color = this.token.colorHex;
        span.style.borderColor = `${this.token.colorHex}55`;
      }
    }
    return span;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

export const refreshDynamicTokensEffect = StateEffect.define<number>();

export function createKeystaveLivePreviewExtension(options?: {
  onCursorNodeChange?: (nodeId: string | null, lineNumber: number) => void;
}) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = this.buildDecorations(view);
      }

      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.selectionSet ||
          update.transactions.some((t) =>
            t.effects.some((e) => e.is(refreshDynamicTokensEffect)),
          )
        ) {
          this.decorations = this.buildDecorations(update.view);
        }
        if (update.selectionSet && options?.onCursorNodeChange) {
          const head = update.state.selection.main.head;
          const line = update.state.doc.lineAt(head);
          const nodeId = extractNodeIdAtCursorLine(update.state.doc.toString(), line.number);
          options.onCursorNodeChange(nodeId, line.number);
        }
      }

      buildDecorations(view: EditorView): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();
        const skippedLines = collectSkippedMarkdownLineNumbers(view.state.doc.toString());
        const activeLines = new Set<number>();
        for (const r of view.state.selection.ranges) {
          const startLine = view.state.doc.lineAt(r.from).number;
          const endLine = view.state.doc.lineAt(r.to).number;
          for (let l = startLine; l <= endLine; l++) {
            activeLines.add(l);
          }
        }

        for (const { from, to } of view.visibleRanges) {
          let pos = from;
          while (pos <= to) {
            const line = view.state.doc.lineAt(pos);
            if (!skippedLines.has(line.number)) {
              const trimmed = line.text.trimStart();
              const isIndentedEdge =
                line.text.startsWith("  ") &&
                (trimmed.startsWith("<-") ||
                  trimmed.startsWith("->") ||
                  trimmed.startsWith("!") ||
                  trimmed.startsWith("- <-") ||
                  trimmed.startsWith("- ->") ||
                  trimmed.startsWith("- !") ||
                  trimmed.startsWith("- @source:") ||
                  trimmed.startsWith("@source:") ||
                  trimmed.startsWith("- @引用:") ||
                  trimmed.startsWith("- @来源:"));

              if (isIndentedEdge) {
                builder.add(line.from, line.from, Decoration.line({ class: "cm-ks-indented-edge-line" }));
              } else if (trimmed.startsWith("## ")) {
                builder.add(line.from, line.from, Decoration.line({ class: "cm-ks-section-h2-line" }));
              } else if (trimmed.startsWith("# ")) {
                builder.add(line.from, line.from, Decoration.line({ class: "cm-ks-doc-h1-line" }));
              }

              if (!activeLines.has(line.number)) {
                const tokens = scanKeystaveLineTokens(line.text, line.from);
                for (const tok of tokens) {
                  builder.add(
                    tok.from,
                    tok.to,
                    Decoration.replace({
                      widget: new KeystavePillWidget(tok),
                    }),
                  );
                }
              }
            }
            pos = line.to + 1;
          }
        }
        return builder.finish();
      }
    },
    {
      decorations: (v) => v.decorations,
    },
  );
}

export interface KeystaveCompletionItem {
  kind: "node_type" | "edge_rel" | "node_id" | "entity_or_date";
  label: string;
  detail: string;
  insertText: string;
  /** Character offset from the start of `linePrefix` where replacement begins. */
  replaceFromOffset: number;
  /** Clean entity name when this completion targets an `@entity` anchor (omitted for `@today` / `@source:`). */
  entityName?: string;
}

export interface KeystaveCompletionContext {
  linePrefix: string;
  modeId?: string;
  modeSchema?: ModeSchemaManifest | null;
  lang?: EditorLangCode;
  nodes?: ReadonlyArray<{
    id: string;
    kind?: string;
    content?: string;
  }>;
  entities?: ReadonlyArray<string>;
  today?: string;
}

const EDGE_RELATION_COMPLETIONS: ReadonlyArray<{
  rel: string;
  label: string;
  detailZh: string;
  detailEn: string;
}> = [
  { rel: "<- causes: #", label: "<- causes:", detailZh: "正向因果（导致）", detailEn: "Positive: Causes" },
  { rel: "<- supports: #", label: "<- supports:", detailZh: "正向支撑（印证）", detailEn: "Positive: Supports" },
  { rel: "<- depends_on: #", label: "<- depends_on:", detailZh: "正向依赖（前提）", detailEn: "Positive: Depends on" },
  { rel: "-> links: #", label: "-> links:", detailZh: "正向关联（延伸）", detailEn: "Positive: Links" },
  { rel: "! falsifies: #", label: "! falsifies:", detailZh: "反向证伪（推翻）", detailEn: "Negative: Falsifies" },
  { rel: "! supersedes: #", label: "! supersedes:", detailZh: "反向迭代（取代）", detailEn: "Negative: Supersedes" },
];

export function resolveKeystaveEditorCompletions(
  ctx: KeystaveCompletionContext,
): KeystaveCompletionItem[] {
  const { linePrefix } = ctx;
  const schemaArg = ctx.modeSchema ?? resolveSchemaForModeArg(ctx.modeId);
  const lang = ctx.lang ?? activeEditorLang;

  // 1. Node kind tag at start of bullet: `- [ev` or `- [现`
  const nodeTypeMatch = linePrefix.match(/^(\s*-\s*)\[([^\][\s]*)$/);
  if (nodeTypeMatch) {
    const replaceFromOffset = nodeTypeMatch[1].length;
    const rawQuery = nodeTypeMatch[2];
    const query = rawQuery.toLowerCase();
    return listModeCompletionKinds(schemaArg)
      .filter(
        (item) =>
          !query ||
          item.tag.toLowerCase().startsWith(query) ||
          item.tag.includes(rawQuery) ||
          (lang === "en"
            ? item.enLabel.toLowerCase().startsWith(query)
            : item.zhLabel.includes(rawQuery)),
      )
      .slice(0, 16)
      .map((item) => ({
        kind: "node_type" as const,
        label: `[${item.tag}]`,
        detail: lang === "en" ? item.enLabel : item.zhLabel,
        insertText: `[${item.tag}] `,
        replaceFromOffset,
      }));
  }

  // 2. Indented causal edge relation: `  - <-` or `  !`
  const edgeRelMatch = linePrefix.match(
    /^(\s{2,}(?:-\s*)?)((?:<-|->|!)\s*[a-zA-Z_]*)$/,
  );
  if (edgeRelMatch) {
    const replaceFromOffset = edgeRelMatch[1].length;
    const rawQuery = edgeRelMatch[2].replace(/\s+/g, " ").trim().toLowerCase();
    return EDGE_RELATION_COMPLETIONS.filter(
      (c) =>
        c.rel.toLowerCase().startsWith(rawQuery) ||
        c.label.toLowerCase().includes(rawQuery),
    ).map((c) => ({
      kind: "edge_rel" as const,
      label: c.label,
      detail: lang === "en" ? c.detailEn : c.detailZh,
      insertText: c.rel,
      replaceFromOffset,
    }));
  }

  // 3. Target `#node-id` after whitespace, `:`, or `(`
  const nodeIdMatch = linePrefix.match(/([\s:(])#([a-zA-Z0-9_-]*)$/);
  if (nodeIdMatch) {
    const replaceFromOffset = linePrefix.lastIndexOf("#");
    const rawQuery = nodeIdMatch[2];
    const query = rawQuery.toLowerCase();
    const nodes = ctx.nodes ?? [];
    const matched = nodes
      .map((n) => {
        const cleanId = n.id.replace(/^#/, "");
        const rawContent = (n.content ?? "").trim().replace(/\s+/g, " ");
        const detail =
          rawContent.length > 34
            ? `${rawContent.slice(0, 34)}…`
            : rawContent || (n.kind ?? "node");
        return {
          kind: "node_id" as const,
          label: `#${cleanId}`,
          detail,
          insertText: `#${cleanId}`,
          replaceFromOffset,
          cleanId,
          rawContent,
        };
      })
      .filter(
        (item) =>
          !query ||
          item.cleanId.toLowerCase().includes(query) ||
          item.rawContent.toLowerCase().includes(query),
      )
      .slice(0, 8);
    if (matched.length === 1 && matched[0].cleanId === rawQuery) {
      return [];
    }
    return matched.map(({ cleanId: _c, rawContent: _r, ...rest }) => rest);
  }

  // 4. `@entity` / `@[Entity Name]`, `@today`, or `@source:` after whitespace, `(`, or bullet prefix
  const atMatch = linePrefix.match(/(?:[\s(]|^\s*-\s*)@([^\s@#()[\]]*)$/);
  if (atMatch) {
    const replaceFromOffset = linePrefix.lastIndexOf("@");
    const rawQuery = atMatch[1];
    const query = rawQuery.toLowerCase();
    const today = ctx.today || localDateString();
    const candidates: KeystaveCompletionItem[] = [
      {
        kind: "entity_or_date",
        label: `@${today}`,
        detail: lang === "en" ? "Today (@time)" : "今日日期 (@time)",
        insertText: `@${today} `,
        replaceFromOffset,
      },
    ];
    if (/^\s{2,}(?:-\s*)?@[^\s]*$/.test(linePrefix)) {
      candidates.push({
        kind: "entity_or_date",
        label: "@source:",
        detail: lang === "en" ? "Source citation" : "来源溯源引用",
        insertText: "@source: sources/",
        replaceFromOffset,
      });
    }
    for (const ent of ctx.entities ?? []) {
      const cleanEnt = ent.replace(/^@/, "").trim();
      if (!cleanEnt) continue;
      const formatted = /\s/.test(cleanEnt) ? `@[${cleanEnt}]` : `@${cleanEnt}`;
      candidates.push({
        kind: "entity_or_date",
        label: formatted,
        detail: lang === "en" ? "Entity (@entity)" : "实体锚点 (@entity)",
        insertText: `${formatted} `,
        replaceFromOffset,
        entityName: cleanEnt,
      });
    }
    const filtered = candidates
      .filter((item) => !query || item.label.slice(1).toLowerCase().includes(query))
      .slice(0, 8);
    if (filtered.length === 1 && filtered[0].label === `@${rawQuery}`) {
      return [];
    }
    return filtered;
  }

  return [];
}
