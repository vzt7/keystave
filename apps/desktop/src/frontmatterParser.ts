export interface ParsedMarkdownProperties {
  rawFrontmatterBlock: string;
  properties: Record<string, string | string[]>;
  title: string;
  bodyMarkdown: string;
  /** Number of lines occupied by the frontmatter block before `bodyMarkdown` starts. */
  frontmatterLineCount: number;
}

/**
 * Splits a Keystone `.md` document into its Obsidian 1.5+ Properties metadata and clean Markdown body,
 * and allows lossless re-assembly when editing the body in CodeMirror 6.
 */
export function splitMarkdownFrontmatterAndBody(rawMarkdown: string): ParsedMarkdownProperties {
  const normalized = rawMarkdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return {
      rawFrontmatterBlock: "",
      properties: {},
      title: extractFirstH1(normalized) ?? "Untitled Document",
      bodyMarkdown: normalized,
      frontmatterLineCount: 0,
    };
  }

  const endMarkerIdx = normalized.indexOf("\n---\n", 4);
  if (endMarkerIdx === -1) {
    return {
      rawFrontmatterBlock: "",
      properties: {},
      title: extractFirstH1(normalized) ?? "Untitled Document",
      bodyMarkdown: normalized,
      frontmatterLineCount: 0,
    };
  }

  const yamlInner = normalized.slice(4, endMarkerIdx);
  let bodyStartIdx = endMarkerIdx + 5;
  // Also skip a single leading blank line after `---` so CodeMirror starts cleanly at `# Heading` or `## Section`
  if (normalized[bodyStartIdx] === "\n") {
    bodyStartIdx += 1;
  }

  const rawFrontmatterBlock = normalized.slice(0, bodyStartIdx);
  const bodyMarkdown = normalized.slice(bodyStartIdx);
  const frontmatterLineCount = rawFrontmatterBlock.split("\n").length - 1;

  const properties: Record<string, string | string[]> = {};
  for (const line of yamlInner.split("\n")) {
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    const rawVal = line.slice(colonIdx + 1).trim();
    if (!key) continue;

    if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
      const inner = rawVal.slice(1, -1).trim();
      properties[key] = inner
        ? inner.split(",").map((s) => s.trim().replace(/^["']|["']$/g, ""))
        : [];
    } else {
      properties[key] = rawVal.replace(/^["']|["']$/g, "");
    }
  }

  const title =
    (typeof properties.title === "string" && properties.title) ||
    extractFirstH1(bodyMarkdown) ||
    (typeof properties.case_id === "string" && properties.case_id) ||
    (typeof properties.principles_set === "string" && properties.principles_set) ||
    "Untitled Case";

  return {
    rawFrontmatterBlock,
    properties,
    title,
    bodyMarkdown,
    frontmatterLineCount,
  };
}

export function reassembleMarkdownFrontmatterAndBody(
  rawFrontmatterBlock: string,
  editedBodyMarkdown: string,
): string {
  if (!rawFrontmatterBlock) {
    return editedBodyMarkdown;
  }
  return `${rawFrontmatterBlock}${editedBodyMarkdown}`;
}

function extractFirstH1(md: string): string | null {
  for (const line of md.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("# ")) {
      return trimmed.slice(2).trim();
    }
  }
  return null;
}
