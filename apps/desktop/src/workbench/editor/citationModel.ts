// `@source` citation parsing and per-node linked sources (pure).
import { fileBaseName } from "../core/dom.ts";

export interface LinkedSourceChipSpec {
  raw: string;
  relPath: string;
  startLine: number | null;
  endLine: number | null;
  label: string;
}

export function parseSourceCitationSpec(raw: string): {
  relPath: string;
  startLine: number | null;
  endLine: number | null;
  label: string;
} {
  const cleaned = raw
    .trim()
    .replace(/^(?:-\s*)?@(?:source|引用|来源):\s*/i, "")
    .trim();
  const m = cleaned.match(
    /^(sources\/[^\s"#]+?\.(?:md|markdown|txt))(?:#L(\d+)(?:-L?(\d+))?)?(?:\s+"([^"]+)")?/i,
  );
  if (!m) {
    const fallbackPath =
      cleaned.split(/\s+/)[0]?.split("#")[0] || "";
    return {
      relPath: fallbackPath,
      startLine: null,
      endLine: null,
      label: fileBaseName(fallbackPath),
    };
  }
  const relPath = m[1];
  const startLine = m[2] ? Number(m[2]) : null;
  const endLine = m[3] ? Number(m[3]) : startLine;
  const rangeSuffix = startLine
    ? endLine && endLine !== startLine
      ? ` (L${startLine}-${endLine})`
      : ` (L${startLine})`
    : "";
  const label = m[4] ? `${m[4]}${rangeSuffix}` : `${fileBaseName(relPath)}${rangeSuffix}`;
  return { relPath, startLine, endLine, label };
}

export function resolveNodeLinkedSources(node: {
  sources?: string[];
  content?: string;
}): LinkedSourceChipSpec[] {
  const rawList: string[] = [];
  if (Array.isArray(node.sources)) {
    for (const s of node.sources) {
      const trimmed = (s || "").trim();
      if (trimmed && !rawList.includes(trimmed)) {
        rawList.push(trimmed);
      }
    }
  }
  if (typeof node.content === "string" && node.content.includes("@source:")) {
    const inlineMatches = node.content.matchAll(
      /@source:\s*(sources\/[^\s,;)]+(?:\s+"[^"]+")?)/gi,
    );
    for (const m of inlineMatches) {
      const candidate = (m[1] || "").trim();
      if (candidate && !rawList.includes(candidate)) {
        rawList.push(candidate);
      }
    }
  }
  return rawList.map((raw) => ({
    raw,
    ...parseSourceCitationSpec(raw),
  }));
}

export interface SourceExtractionPromptInput {
  sourcePath: string;
  rawExcerpt?: string;
  lineRange?: string;
  lang: "zh" | "en";
}

/**
 * Builds the natural-language prompt sent to the built-in AI assistant (or copied for an external
 * MCP Agent) when extracting a `sources/*.md` manuscript (or a selected passage of it) into
 * structured causal nodes.
 */
export function buildSourceExtractionAgentPrompt(input: SourceExtractionPromptInput): string {
  const { sourcePath, rawExcerpt, lineRange, lang } = input;
  const excerpt = rawExcerpt?.trim();
  const anchor = lineRange?.trim().replace(/^#/, "");
  if (excerpt) {
    const loc = anchor ? `${sourcePath}#${anchor}` : sourcePath;
    return lang === "zh"
      ? `请将文档 \`${loc}\` 中的选中段落提炼为结构化节点，结合当前项目已有的因果脉络自动判断归属（支持将不同议题的要点拆分投递到多篇不同的 \`cases/*.md\`，若属于新议题可新建 \`cases/*.md\`），仅在有直接依据时建立关联，并为每个要点挂载 \`@source: ${loc}\` 溯源引用：\n\n「${excerpt}」`
      : `Extract the selected passage from \`${loc}\` into structured nodes, automatically determining the target \`cases/*.md\` document(s) (splitting points across multiple \`cases/*.md\` files by topic or creating a new case document if needed), adding only directly supported relations and attaching \`@source: ${loc}\` citations:\n\n"${excerpt}"`;
  }
  return lang === "zh"
    ? `请读取文档 \`${sourcePath}\` 并将其核心要点提炼为结构化节点，结合当前项目已有的因果脉络自动判断每个要点的归属（支持将同一篇文档里的不同要点拆分投递到多篇不同的 \`cases/*.md\`，若属于新议题可新建 \`cases/*.md\`），仅在有直接依据时建立关联，并为每个要点挂载 \`@source\` 溯源引用。`
    : `Read the document \`${sourcePath}\` and extract its key points into structured nodes, automatically determining the target \`cases/*.md\` document for each topic (splitting points across multiple \`cases/*.md\` files or creating a new case document if needed), adding only directly supported relations and attaching \`@source\` citations.`;
}
