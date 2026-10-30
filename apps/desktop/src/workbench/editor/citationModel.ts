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
    /^(sources\/[^\s"#]+?\.md)(?:#L(\d+)(?:-L?(\d+))?)?(?:\s+"([^"]+)")?/i,
  );
  if (!m) {
    const fallbackPath =
      cleaned.split(/\s+/)[0]?.split("#")[0] || "sources/2026-06-17-w-meeting.md";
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
      ? ` · L${startLine}-${endLine}`
      : ` · L${startLine}`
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
