// Project export package and markdown bundle.
import {
  getCachedProjectFileContent,
  getProjectAssets,
  type ProjectAssetDescriptor,
  type ProjectExportSnapshotInput,
} from "./projectAssets.ts";

export type ProjectExportScope = "sources_only" | "project_bundle" | "active_doc";

export interface ProjectExportOptions {
  includeSources?: boolean;
  includeDerived?: boolean;
  includeAssets?: boolean;
  fileContentsByPath?: Record<string, string>;
  assets?: ProjectAssetDescriptor[];
}

export interface ProjectExportFileEntry {
  relPath: string;
  fileName: string;
  category:
    | "source_md"
    | "derived_case_md"
    | "derived_principle_md"
    | "non_md_asset"
    | "manifest_json";
  mimeType: string;
  isBinaryAsset: boolean;
  content: string;
}

export interface ProjectExportPackage {
  projectId: string;
  projectName: string;
  scope: ProjectExportScope;
  includeSources: boolean;
  includeDerived: boolean;
  includeAssets: boolean;
  files: ProjectExportFileEntry[];
  summaryMarkdown: string;
}

export function buildProjectExportPackage(
  snapshot: ProjectExportSnapshotInput | null,
  scope: ProjectExportScope = "sources_only",
  options: ProjectExportOptions = {},
): ProjectExportPackage {
  const activeProjId = snapshot?.active_project_id || "keystave-project";
  const activeFilePath = snapshot?.active_file_path || "cases/01-kickoff.md";
  const activeContent = snapshot?.active_file_content || "";
  const activeProj = snapshot?.projects?.find((p) => p.project_id === activeProjId);
  const projTitle = activeProj?.name || activeProjId;
  const projMode = activeProj?.mode || snapshot?.active_mode || "universal_core";
  const fileList = snapshot?.vault_files ?? [];
  const extraContents = options.fileContentsByPath ?? {};

  const resolveDocContent = (relPath: string, title?: string, kind?: string): string => {
    if (typeof extraContents[relPath] === "string") {
      return extraContents[relPath];
    }
    if (relPath === activeFilePath && activeContent) {
      return activeContent;
    }
    const cached = getCachedProjectFileContent(activeProjId, relPath);
    if (typeof cached === "string") {
      return cached;
    }
    return `---\ntitle: "${(title || relPath).replace(/"/g, '\\"')}"\nkind: ${kind || "source"}\n---\n\n# ${title || relPath}\n`;
  };

  if (scope === "active_doc") {
    const baseName = activeFilePath.split("/").pop() || "document.md";
    const fileName = baseName.endsWith(".md") ? baseName : `${baseName}.md`;
    const isSource = activeFilePath.startsWith("sources/");
    const entry: ProjectExportFileEntry = {
      relPath: activeFilePath,
      fileName,
      category: isSource ? "source_md" : "derived_case_md",
      mimeType: "text/markdown",
      isBinaryAsset: false,
      content: activeContent,
    };
    return {
      projectId: activeProjId,
      projectName: projTitle,
      scope,
      includeSources: isSource,
      includeDerived: !isSource,
      includeAssets: false,
      files: [entry],
      summaryMarkdown: activeContent,
    };
  }

  const includeSources = options.includeSources ?? true;
  const includeDerived =
    typeof options.includeDerived === "boolean"
      ? options.includeDerived
      : scope === "project_bundle";
  const includeAssets = options.includeAssets ?? true;

  const files: ProjectExportFileEntry[] = [];

  if (includeSources) {
    const sourceDocs = fileList.filter(
      (f) => f.kind === "source" || f.rel_path.startsWith("sources/"),
    );
    if (sourceDocs.length > 0) {
      for (const src of sourceDocs) {
        const baseName = src.rel_path.split("/").pop() || "source.md";
        files.push({
          relPath: src.rel_path,
          fileName: baseName.endsWith(".md") ? baseName : `${baseName}.md`,
          category: "source_md",
          mimeType: "text/markdown",
          isBinaryAsset: false,
          content: resolveDocContent(src.rel_path, src.title, "source"),
        });
      }
    } else if (!includeDerived) {
      // Fallback if project only has cases/*.md and user requested sources_only: extract clean source markdown
      const fallbackSlug = (activeFilePath.split("/").pop() || "01-kickoff.md").replace(/\.md$/i, "");
      const cleanRelPath = `sources/${fallbackSlug}.md`;
      files.push({
        relPath: cleanRelPath,
        fileName: `${fallbackSlug}.md`,
        category: "source_md",
        mimeType: "text/markdown",
        isBinaryAsset: false,
        content: activeContent || `# ${projTitle}\n`,
      });
    }
  }

  if (includeDerived) {
    const derivedDocs = fileList.filter(
      (f) => f.kind !== "source" && !f.rel_path.startsWith("sources/"),
    );
    for (const doc of derivedDocs) {
      const baseName = doc.rel_path.split("/").pop() || "case.md";
      const isPrinciple = doc.kind === "principle" || doc.rel_path.startsWith("principles/");
      files.push({
        relPath: doc.rel_path,
        fileName: baseName.endsWith(".md") ? baseName : `${baseName}.md`,
        category: isPrinciple ? "derived_principle_md" : "derived_case_md",
        mimeType: "text/markdown",
        isBinaryAsset: false,
        content: resolveDocContent(doc.rel_path, doc.title, doc.kind),
      });
    }
  }

  const projectAssets = options.assets ?? getProjectAssets(activeProjId);
  if (includeAssets && projectAssets.length > 0) {
    for (const asset of projectAssets) {
      files.push({
        relPath: asset.relPath,
        fileName: asset.originalName,
        category: "non_md_asset",
        mimeType: asset.mimeType,
        isBinaryAsset: true,
        content:
          asset.dataRef ||
          `[Binary/Media Asset Placeholder: ${asset.relPath} (${asset.mimeType}, ${asset.byteSize} bytes)]`,
      });
    }
  }

  if (includeDerived) {
    const manifestObj = {
      project_id: activeProjId,
      project_name: projTitle,
      mode: projMode,
      exported_at: new Date().toISOString(),
      include_sources: includeSources,
      include_derived: includeDerived,
      include_assets: includeAssets,
      files: files.map((f) => ({
        rel_path: f.relPath,
        category: f.category,
        mime_type: f.mimeType,
        is_binary_asset: f.isBinaryAsset,
      })),
    };
    files.push({
      relPath: ".keystave/export-manifest.json",
      fileName: `${activeProjId}-manifest.json`,
      category: "manifest_json",
      mimeType: "application/json",
      isBinaryAsset: false,
      content: JSON.stringify(manifestObj, null, 2),
    });
  }

  const summarySections: string[] = [
    "---",
    `project_id: ${activeProjId}`,
    `project_name: "${projTitle.replace(/"/g, '\\"')}"`,
    `mode: ${projMode}`,
    `export_scope: ${scope}`,
    `include_sources: ${includeSources}`,
    `include_derived: ${includeDerived}`,
    `include_assets: ${includeAssets}`,
    `exported_file_count: ${files.length}`,
    "---",
    "",
    `# ${projTitle} (${activeProjId})`,
    "",
    "## 导出文件清单 (Exported Files)",
    ...files.map((f) => `- \`${f.relPath}\` (${f.category} · ${f.mimeType})`),
    "",
  ];

  for (const f of files) {
    if (!f.isBinaryAsset && f.category !== "manifest_json") {
      summarySections.push(`## 文件：\`${f.relPath}\``, "", f.content.trim(), "");
    }
  }

  return {
    projectId: activeProjId,
    projectName: projTitle,
    scope,
    includeSources,
    includeDerived,
    includeAssets,
    files,
    summaryMarkdown: summarySections.join("\n"),
  };
}

export function buildProjectExportMarkdown(
  snapshot: ProjectExportSnapshotInput | null,
  scope: ProjectExportScope = "active_doc",
  options: ProjectExportOptions = {},
): { fileName: string; markdown: string; files: ProjectExportFileEntry[] } {
  const pkg = buildProjectExportPackage(snapshot, scope, options);
  if (scope === "active_doc" && pkg.files.length === 1) {
    return {
      fileName: pkg.files[0].fileName,
      markdown: pkg.files[0].content,
      files: pkg.files,
    };
  }
  const suffix = scope === "sources_only" && !pkg.includeDerived ? "sources" : "export";
  return {
    fileName: `${pkg.projectId}-${suffix}.md`,
    markdown: pkg.summaryMarkdown,
    files: pkg.files,
  };
}
