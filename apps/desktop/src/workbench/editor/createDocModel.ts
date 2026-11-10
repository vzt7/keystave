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

/** `relPath` as shown to the user: under the active project's id, or bare when no project is known. */
export function vaultPathLabel(projectId: string | null | undefined, relPath: string): string {
  return projectId ? `${projectId}/${relPath}` : relPath;
}
