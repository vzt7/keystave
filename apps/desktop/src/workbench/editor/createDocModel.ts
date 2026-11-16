// Defaults and payload builders for the create-document dialog (`#create-doc-modal`), dated on the local calendar.
import type { LangCode } from "../core/types.ts";

/** The prefilled title and slug for the `count`-th project document, and the slug used when the field is cleared. */
export function createDocDefaults(
  lang: LangCode,
  today: string,
  count: number,
): { title: string; slug: string; fallbackSlug: string } {
  return {
    title: lang === "zh" ? `${today} 新建文档 #${count}` : `${today} Document #${count}`,
    slug: `${today}-doc-${count}`,
    fallbackSlug: `${today}-doc`,
  };
}

/** Human-facing label for the active project (`ProjectSummary.name`, falling back to `active_project_id`). */
export function activeProjectDisplayLabel(
  snap:
    | {
        active_project_id?: string | null;
        projects?: ReadonlyArray<{ project_id: string; name?: string }>;
      }
    | null
    | undefined,
): string {
  const pid = (snap?.active_project_id ?? "").trim();
  if (!pid) return "";
  const match = snap?.projects?.find((p) => p.project_id === pid);
  const name = match?.name?.trim();
  return name || pid;
}

/** `relPath` as shown to the user: under the active project's display label, or bare when no project is open. */
export function vaultPathLabel(projectLabel: string | null | undefined, relPath: string): string {
  return projectLabel ? `${projectLabel}/${relPath}` : relPath;
}

/** What `#create-doc-modal` (or Save as Document) submits. */
export interface CreateSourceInput {
  slug: string;
  title: string;
  /** The local date, `YYYY-MM-DD`. */
  today: string;
  /** The optional initial body text, as typed. */
  body: string;
  linkedCaseId?: string;
  /** Optional relative subfolder under `sources/` (e.g. `"research/notes"`). */
  parentDir?: string;
}

/**
 * Builds the `create_source_file` payload. When `body` is provided, writes a clean Markdown document
 * starting with `# <title>`; when omitted, leaves `content` out so the host writes its blank heading template.
 */
export function buildCreateSourcePayload(input: CreateSourceInput): {
  source_id: string;
  title: string;
  content?: string;
  linked_case_id?: string;
  parent_dir?: string;
} {
  const body = input.body.trim();
  const linkLine = input.linkedCaseId ? `> 关联卷宗：\`cases/${input.linkedCaseId}.md\`\n\n` : "";
  const parentDir = (input.parentDir ?? "")
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/^sources\/?/, "");
  return {
    source_id: input.slug,
    title: input.title,
    ...(body ? { content: `# ${input.title}\n\n${linkLine}${body}\n` } : {}),
    ...(input.linkedCaseId ? { linked_case_id: input.linkedCaseId } : {}),
    ...(parentDir ? { parent_dir: parentDir } : {}),
  };
}
