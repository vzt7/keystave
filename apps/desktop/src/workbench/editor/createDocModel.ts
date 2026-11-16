// Defaults of the create-document dialog (`#create-doc-modal`), dated on the local calendar.
import type { LangCode } from "../core/types.ts";

export type CreateDocKind = "case" | "source";

/** The prefilled title and slug for the `count`-th document of `kind`, and the slug used when the field is cleared. */
export function createDocDefaults(
  kind: CreateDocKind,
  lang: LangCode,
  today: string,
  count: number,
): { title: string; slug: string; fallbackSlug: string } {
  if (kind === "source") {
    return {
      title:
        lang === "zh" ? `${today} 随写与会议原始记录 #${count}` : `${today} Field & Meeting Note #${count}`,
      slug: `${today}-note-${count}`,
      fallbackSlug: `${today}-field-note`,
    };
  }
  return {
    title: lang === "zh" ? `${today} 关键决策与因果复盘 #${count}` : `${today} Case Review #${count}`,
    slug: `${today}-case-${count}`,
    fallbackSlug: `${today}-case`,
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

/** What the source tab of the dialog submits. */
export interface CreateSourceInput {
  slug: string;
  title: string;
  /** The local date, `YYYY-MM-DD`. */
  today: string;
  /** The optional first note, as typed. */
  body: string;
  linkedCaseId?: string;
  /** Optional relative subfolder under `sources/` (e.g. `"research/notes"`). */
  parentDir?: string;
}

/**
 * The `create_source_file` payload of the dialog's source tab. The host writes `content` as the
 * whole file, so a typed first note travels inside a full note: the title, the linked case and the
 * note under a dated heading. Without a note, `content` is left out and the host writes its template.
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
    ...(body ? { content: `# ${input.title}\n\n${linkLine}## ${input.today} 原始记录\n\n${body}\n` } : {}),
    ...(input.linkedCaseId ? { linked_case_id: input.linkedCaseId } : {}),
    ...(parentDir ? { parent_dir: parentDir } : {}),
  };
}
