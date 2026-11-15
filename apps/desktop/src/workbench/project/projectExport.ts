// Lightweight project summary markdown builder and topbar folder/summary actions.
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { revealInFileManager } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";

export type ProjectSummarySnapshotInput = Pick<
  RuntimeSnapshot,
  | "active_project_id"
  | "active_project_root"
  | "active_file_path"
  | "active_file_content"
  | "projects"
  | "vault_files"
> & {
  active_mode?: string;
  scene?: Pick<RuntimeSnapshot["scene"], "nodes" | "edges">;
};

export function buildProjectSummaryMarkdown(
  snapshot: ProjectSummarySnapshotInput | null,
): string {
  if (!snapshot) {
    return "# Keystave Project Summary\n";
  }
  const activeProjId = snapshot.active_project_id || "project";
  const activeProj = snapshot.projects?.find((p) => p.project_id === activeProjId);
  const projTitle = activeProj?.name || activeProjId;
  const projMode = activeProj?.mode || snapshot.active_mode || "universal_core";
  const projRoot = activeProj?.root_path || snapshot.active_project_root || "";
  const files = snapshot.vault_files ?? [];
  const sourceFiles = files.filter(
    (f) => f.kind === "source" || f.rel_path.startsWith("sources/"),
  );
  const caseFiles = files.filter((f) => f.kind === "case");
  const principleFiles = files.filter((f) => f.kind === "principle");

  const mainNodes = (snapshot.scene?.nodes ?? []).filter((n) => n.branch_id === "main");
  const activeNodes = mainNodes.filter((n) => n.status === "active").length;
  const staleNodes = mainNodes.filter((n) => n.status === "stale").length;
  const falsifiedNodes = mainNodes.filter((n) => n.status === "falsified").length;

  const lines: string[] = [
    "---",
    `project_id: ${activeProjId}`,
    `project_name: "${projTitle.replace(/"/g, '\\"')}"`,
    `mode: ${projMode}`,
    ...(projRoot ? [`root_path: "${projRoot.replace(/"/g, '\\"')}"`] : []),
    `source_count: ${sourceFiles.length}`,
    `case_count: ${caseFiles.length}`,
    `principle_count: ${principleFiles.length}`,
    `node_counts: { active: ${activeNodes}, stale: ${staleNodes}, falsified: ${falsifiedNodes} }`,
    "---",
    "",
    `# ${projTitle}`,
    "",
  ];

  if (activeProj?.description) {
    lines.push(activeProj.description.trim(), "");
  }

  if (caseFiles.length > 0) {
    lines.push("## Cases", ...caseFiles.map((f) => `- \`${f.rel_path}\` — ${f.title}`), "");
  }
  if (principleFiles.length > 0) {
    lines.push(
      "## Principles",
      ...principleFiles.map((f) => `- \`${f.rel_path}\` — ${f.title}`),
      "",
    );
  }
  if (sourceFiles.length > 0) {
    lines.push("## Sources", ...sourceFiles.map((f) => `- \`${f.rel_path}\` — ${f.title}`), "");
  }

  if (snapshot.active_file_path && snapshot.active_file_content?.trim()) {
    lines.push(
      `## Active Document (\`${snapshot.active_file_path}\`)`,
      "",
      snapshot.active_file_content.trim(),
      "",
    );
  }

  return lines.join("\n");
}

export function wireProjectTopbarActions(): void {
  const revealBtn = document.getElementById("top-reveal-project-btn");
  if (revealBtn) {
    revealBtn.onclick = () => {
      if (wb.SNAP?.has_active_project === false) return;
      void revealInFileManager();
    };
  }

  const copySummaryBtn = document.getElementById("top-copy-summary-btn");
  if (copySummaryBtn) {
    copySummaryBtn.onclick = async () => {
      if (!wb.SNAP || wb.SNAP.has_active_project === false) return;
      const md = buildProjectSummaryMarkdown(wb.SNAP);
      try {
        await navigator.clipboard?.writeText(md);
      } catch {
        // Clipboard permission unavailable in headless test environments
      }
      showToast(t("top.copySummaryToast"), "SUMMARY");
    };
  }
}
