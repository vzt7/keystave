// Markdown import: file classification, transforms, batch plans and AI conversion.
import { splitMarkdownFrontmatterAndBody } from "../../frontmatterParser.ts";
import {
  getCachedProjectFileContent,
  getProjectAssets,
  type ProjectAssetDescriptor,
  type ProjectExportSnapshotInput,
} from "./projectAssets.ts";
import { HUMANISTIC_PROJECT_MODES } from "./projectModes.ts";

export type ImportedFileCategory =
  | "keystave_case"
  | "keystave_principle"
  | "raw_source_md"
  | "asset_image"
  | "asset_document"
  | "asset_data"
  | "asset_binary";

export interface ClassifiedImportFileInfo {
  originalName: string;
  relPath: string;
  slug: string;
  category: ImportedFileCategory;
  isReadableMarkdown: boolean;
  needsAiConversion: boolean;
  targetRelPath: string;
  caseRelPath: string | null;
  mimeType: string;
  byteSize: number;
}

export interface ImportedMarkdownTransformResult {
  slug: string;
  title: string;
  hasNativeNodes: boolean;
  casePath: string;
  caseContent: string;
  sourcePath: string | null;
  sourceContent: string | null;
  aiConverted: boolean;
  linkedAssetPaths: string[];
}

export interface BatchImportInputFile {
  name: string;
  webkitRelativePath?: string;
  content?: string | null;
  type?: string;
  size?: number;
  dataRef?: string;
}

export interface BatchProjectImportPlan {
  inferredProjectName: string;
  inferredProjectSlug: string;
  sourceFiles: Array<{
    relPath: string;
    slug: string;
    title: string;
    content: string;
  }>;
  caseFiles: Array<{
    relPath: string;
    slug: string;
    title: string;
    content: string;
    fromSourceRelPath: string | null;
    aiConverted: boolean;
    overwritesExisting: boolean;
  }>;
  principleFiles: Array<{
    relPath: string;
    slug: string;
    title: string;
    content: string;
  }>;
  assetFiles: ProjectAssetDescriptor[];
  conflictCasePaths: string[];
  conflictSourcePaths: string[];
  requiresOverwriteConfirmation: boolean;
}

export interface AiConversionTargetItem {
  sourceRelPath: string;
  caseRelPath: string;
  slug: string;
  title: string;
  sourceContent: string;
  generatedCaseContent: string;
  alreadyExists: boolean;
}

export interface AiConversionPlan {
  modeId: string;
  targets: AiConversionTargetItem[];
  conflictCasePaths: string[];
  newCasePaths: string[];
  requiresOverwriteConfirmation: boolean;
}

export function classifyImportedFile(
  fileNameOrRelPath: string,
  rawContent?: string | null,
  mimeType = "",
  byteSize = 0,
): ClassifiedImportFileInfo {
  const normalizedPath = fileNameOrRelPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const baseName = normalizedPath.split("/").pop() || "imported-file";
  const extMatch = baseName.match(/\.([a-zA-Z0-9]+)$/);
  const ext = extMatch ? extMatch[1].toLowerCase() : "";

  const rawStem = baseName.replace(/\.[^.]+$/, "").trim() || "imported-doc";
  const slug =
    rawStem
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "imported-doc";

  const isMarkdownOrText =
    ext === "md" ||
    ext === "markdown" ||
    ext === "txt" ||
    mimeType.startsWith("text/markdown") ||
    (ext === "" && typeof rawContent === "string" && rawContent.length > 0);

  if (isMarkdownOrText) {
    const text = rawContent ?? "";
    const split = splitMarkdownFrontmatterAndBody(text);
    const kindProp = typeof split.properties.kind === "string" ? split.properties.kind.trim().toLowerCase() : "";
    const hasNativeNodes = /^-\s*\[[^\]]+\]\s+#[a-zA-Z0-9_-]+/m.test(split.bodyMarkdown);

    if (kindProp === "principle" || normalizedPath.startsWith("principles/")) {
      return {
        originalName: baseName,
        relPath: normalizedPath,
        slug,
        category: "keystave_principle",
        isReadableMarkdown: true,
        needsAiConversion: false,
        targetRelPath: `principles/${slug}.md`,
        caseRelPath: null,
        mimeType: mimeType || "text/markdown",
        byteSize: byteSize || text.length,
      };
    }

    if (hasNativeNodes || kindProp === "case") {
      return {
        originalName: baseName,
        relPath: normalizedPath,
        slug,
        category: "keystave_case",
        isReadableMarkdown: true,
        needsAiConversion: false,
        targetRelPath: `cases/${slug}.md`,
        caseRelPath: `cases/${slug}.md`,
        mimeType: mimeType || "text/markdown",
        byteSize: byteSize || text.length,
      };
    }

    return {
      originalName: baseName,
      relPath: normalizedPath,
      slug,
      category: "raw_source_md",
      isReadableMarkdown: true,
      needsAiConversion: true,
      targetRelPath: `sources/${slug}.md`,
      caseRelPath: `cases/${slug}.md`,
      mimeType: mimeType || "text/markdown",
      byteSize: byteSize || text.length,
    };
  }

  // Non-MD / attachment asset compatibility (images, PDFs, structured data, or binary files)
  const imageExts = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico"]);
  const docExts = new Set(["pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "epub"]);
  const dataExts = new Set(["csv", "tsv", "json", "yaml", "yml", "toml", "xml"]);

  let assetCategory: "asset_image" | "asset_document" | "asset_data" | "asset_binary" = "asset_binary";
  let resolvedMime = mimeType || "application/octet-stream";

  if (imageExts.has(ext) || mimeType.startsWith("image/")) {
    assetCategory = "asset_image";
    resolvedMime = mimeType || `image/${ext === "svg" ? "svg+xml" : ext || "png"}`;
  } else if (docExts.has(ext) || mimeType === "application/pdf") {
    assetCategory = "asset_document";
    resolvedMime = mimeType || (ext === "pdf" ? "application/pdf" : "application/octet-stream");
  } else if (dataExts.has(ext) || mimeType.startsWith("application/json") || mimeType.startsWith("text/csv")) {
    assetCategory = "asset_data";
    resolvedMime = mimeType || "application/json";
  }

  const safeAssetName = baseName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]+/g, "-");
  return {
    originalName: baseName,
    relPath: normalizedPath,
    slug,
    category: assetCategory,
    isReadableMarkdown: false,
    needsAiConversion: false,
    targetRelPath: `assets/${safeAssetName}`,
    caseRelPath: null,
    mimeType: resolvedMime,
    byteSize,
  };
}

export function transformImportedMarkdownToProjectFiles(
  fileName: string,
  rawContent: string,
  modeId = "universal_core",
  linkedAssetPaths: string[] = [],
  slugOverride?: string,
): ImportedMarkdownTransformResult {
  const classified = classifyImportedFile(fileName, rawContent);
  const slug = slugOverride || classified.slug;

  const split = splitMarkdownFrontmatterAndBody(rawContent);
  const firstHeadingMatch = split.bodyMarkdown.match(/^#\s+(.+)$/m);
  const rawStem = fileName.replace(/\\/g, "/").split("/").pop()?.replace(/\.[^.]+$/, "").trim() || slug;
  const title =
    (typeof split.properties.title === "string" && split.properties.title.trim()) ||
    firstHeadingMatch?.[1]?.trim() ||
    rawStem;

  const hasNativeNodes = /^-\s*\[[^\]]+\]\s+#[a-zA-Z0-9_-]+/m.test(split.bodyMarkdown);
  const casePath = `cases/${slug}.md`;

  if (hasNativeNodes) {
    const caseContent = split.rawFrontmatterBlock
      ? rawContent
      : [
          "---",
          `case_id: ${slug}`,
          `title: "${title.replace(/"/g, '\\"')}"`,
          `mode: ${modeId}`,
          "status: active",
          "---",
          "",
          rawContent.trim(),
          "",
        ].join("\n");
    return {
      slug,
      title,
      hasNativeNodes: true,
      casePath,
      caseContent,
      sourcePath: null,
      sourceContent: null,
      aiConverted: false,
      linkedAssetPaths,
    };
  }

  // Raw source Markdown: preserve verbatim in sources/<slug>.md and run AI semantic structuring into cases/<slug>.md
  const sourcePath = `sources/${slug}.md`;
  const preset =
    HUMANISTIC_PROJECT_MODES.find((m) => m.modeId === (modeId === "self_mastery" ? "decision_os" : modeId)) ??
    HUMANISTIC_PROJECT_MODES[0];
  const [l1Tag, l2Tag, l3Tag, l4Tag, l5Tag] = preset.tagsZh;

  // Detect any inline Markdown image/attachment links ![alt](path) for non-MD asset compatibility
  const inlineAssetRefs: string[] = [...linkedAssetPaths];
  const mdLinkRegex = /!\[[^\]]*\]\(([^)]+)\)/g;
  let linkMatch: RegExpExecArray | null = null;
  while ((linkMatch = mdLinkRegex.exec(split.bodyMarkdown)) !== null) {
    const refRaw = linkMatch[1].trim().split(/\s+/)[0];
    if (refRaw && !refRaw.startsWith("http://") && !refRaw.startsWith("https://")) {
      const cleanAsset = refRaw.startsWith("assets/")
        ? refRaw
        : `assets/${refRaw.split("/").pop() || refRaw}`;
      if (!inlineAssetRefs.includes(cleanAsset)) {
        inlineAssetRefs.push(cleanAsset);
      }
    }
  }

  const candidateLines = split.bodyMarkdown
    .split(/\r?\n/)
    .map((line, idx) => ({
      text: line
        .replace(/^[-*+]\s+/, "")
        .replace(/^#+\s+/, "")
        .replace(/^>\s+/, "")
        .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
        .trim(),
      lineNum: split.frontmatterLineCount + idx + 1,
    }))
    .filter((item) => item.text.length >= 4 && !item.text.startsWith("```") && !item.text.startsWith("---"))
    .slice(0, 6);

  const today = new Date().toISOString().slice(0, 10);
  const idPrefix = slug.replace(/[^a-z0-9]/g, "").slice(0, 6) || "imp";
  const nodeBlocks: string[] = [];

  const inferLayerTagForSentence = (sentence: string, idx: number, total: number): string => {
    if (/(原则|铁律|准则|纪律|家训|定律|法则|通识|心法|界限)/.test(sentence)) return l5Tag;
    if (/(决定|定夺|拍板|结论|定论|验证|结果|采纳|方案|转折)/.test(sentence)) return l4Tag;
    if (/(也许|待办|假设|灵感|脑洞|疑点|存疑|尝试|实验|如果)/.test(sentence)) return l3Tag;
    if (/(原因|因为|剖析|分析|推演|思考|洞察|盲区|底色|归因)/.test(sentence)) return l2Tag;
    if (idx === 0) return l1Tag;
    if (idx === total - 1 && total >= 3) return l4Tag;
    return l2Tag;
  };

  if (candidateLines.length === 0) {
    nodeBlocks.push(
      `- [${l1Tag}] #${idPrefix}-101 @${today} AI 提炼自《${title}》的初始记录`,
      `  - @source: ${sourcePath}#L1-L1`,
    );
  } else {
    candidateLines.forEach((item, idx) => {
      const nodeId = `${idPrefix}-${101 + idx}`;
      const tag = inferLayerTagForSentence(item.text, idx, candidateLines.length);
      nodeBlocks.push(`- [${tag}] #${nodeId} @${today} ${item.text}`);
      nodeBlocks.push(`  - @source: ${sourcePath}#L${item.lineNum}-L${item.lineNum}`);
      if (idx === 0 && inlineAssetRefs.length > 0) {
        for (const assetPath of inlineAssetRefs.slice(0, 3)) {
          nodeBlocks.push(`  - @source: ${assetPath}#L1-L1`);
        }
      }
      if (idx > 0) {
        nodeBlocks.push(`  <- causes: #${idPrefix}-${100 + idx}`);
      }
    });
  }

  const caseContent = [
    "---",
    `case_id: ${slug}`,
    `title: "${title.replace(/"/g, '\\"')}"`,
    `mode: ${modeId}`,
    "tags: [ai-converted, imported]",
    "status: active",
    `summary: "AI 转化自源文件 ${sourcePath}"`,
    "---",
    "",
    `# ${title}`,
    "",
    ...nodeBlocks,
    "",
  ].join("\n");

  return {
    slug,
    title,
    hasNativeNodes: false,
    casePath,
    caseContent,
    sourcePath,
    sourceContent: rawContent,
    aiConverted: true,
    linkedAssetPaths: inlineAssetRefs,
  };
}

export function planBatchProjectImport(
  files: BatchImportInputFile[],
  modeId = "universal_core",
  existingRelPaths: string[] = [],
): BatchProjectImportPlan {
  const existingSet = new Set(existingRelPaths.map((p) => p.replace(/^\/+/, "")));
  const usedSlugs = new Set<string>();

  const assetFiles: ProjectAssetDescriptor[] = [];
  const markdownInputs: Array<{ input: BatchImportInputFile; classified: ClassifiedImportFileInfo }> = [];

  let folderNameCandidate = "";
  for (const file of files) {
    const rel = (file.webkitRelativePath || file.name || "").replace(/\\/g, "/");
    if (rel.includes("/") && !folderNameCandidate) {
      folderNameCandidate = rel.split("/")[0].trim();
    }
    const classified = classifyImportedFile(rel || file.name, file.content, file.type, file.size);
    if (classified.isReadableMarkdown) {
      markdownInputs.push({ input: file, classified });
    } else if (
      classified.category === "asset_image" ||
      classified.category === "asset_document" ||
      classified.category === "asset_data" ||
      classified.category === "asset_binary"
    ) {
      assetFiles.push({
        relPath: classified.targetRelPath,
        originalName: classified.originalName,
        category: classified.category,
        mimeType: classified.mimeType,
        byteSize: classified.byteSize,
        dataRef: file.dataRef,
      });
    }
  }

  const linkedAssetPaths = assetFiles.map((a) => a.relPath);
  const sourceFiles: BatchProjectImportPlan["sourceFiles"] = [];
  const caseFiles: BatchProjectImportPlan["caseFiles"] = [];
  const principleFiles: BatchProjectImportPlan["principleFiles"] = [];
  const conflictCasePaths: string[] = [];
  const conflictSourcePaths: string[] = [];

  for (const { input, classified } of markdownInputs) {
    let uniqueSlug = classified.slug;
    let counter = 2;
    while (usedSlugs.has(uniqueSlug)) {
      uniqueSlug = `${classified.slug}-${counter}`;
      counter += 1;
    }
    usedSlugs.add(uniqueSlug);

    const rawText = input.content ?? "";
    if (classified.category === "keystave_principle") {
      const relPath = `principles/${uniqueSlug}.md`;
      principleFiles.push({
        relPath,
        slug: uniqueSlug,
        title: classified.originalName.replace(/\.[^.]+$/, ""),
        content: rawText,
      });
      continue;
    }

    const transformed = transformImportedMarkdownToProjectFiles(
      input.name,
      rawText,
      modeId,
      linkedAssetPaths,
      uniqueSlug,
    );

    if (transformed.sourcePath && transformed.sourceContent !== null) {
      if (existingSet.has(transformed.sourcePath)) {
        conflictSourcePaths.push(transformed.sourcePath);
      }
      sourceFiles.push({
        relPath: transformed.sourcePath,
        slug: uniqueSlug,
        title: transformed.title,
        content: transformed.sourceContent,
      });
    }

    const overwritesExisting = existingSet.has(transformed.casePath);
    if (overwritesExisting) {
      conflictCasePaths.push(transformed.casePath);
    }
    caseFiles.push({
      relPath: transformed.casePath,
      slug: uniqueSlug,
      title: transformed.title,
      content: transformed.caseContent,
      fromSourceRelPath: transformed.sourcePath,
      aiConverted: transformed.aiConverted,
      overwritesExisting,
    });
  }

  // If the user imported only non-MD assets (e.g. a folder of images/PDFs), synthesize an asset index source & case
  if (markdownInputs.length === 0 && assetFiles.length > 0) {
    const slug = "imported-assets-index";
    const sourcePath = `sources/${slug}.md`;
    const assetLines = assetFiles.map(
      (a, idx) => `${idx + 1}. ![${a.originalName}](${a.relPath}) (${a.category} · ${a.mimeType})`,
    );
    const sourceMd = [
      "---",
      "kind: source",
      `title: "导入资源索引 (${assetFiles.length} 项)"`,
      "---",
      "",
      `# 导入资源清单`,
      "",
      ...assetLines,
      "",
    ].join("\n");
    const transformed = transformImportedMarkdownToProjectFiles(
      `${slug}.md`,
      sourceMd,
      modeId,
      linkedAssetPaths,
      slug,
    );
    sourceFiles.push({
      relPath: sourcePath,
      slug,
      title: transformed.title,
      content: sourceMd,
    });
    const overwritesExisting = existingSet.has(transformed.casePath);
    if (overwritesExisting) {
      conflictCasePaths.push(transformed.casePath);
    }
    caseFiles.push({
      relPath: transformed.casePath,
      slug,
      title: transformed.title,
      content: transformed.caseContent,
      fromSourceRelPath: sourcePath,
      aiConverted: true,
      overwritesExisting,
    });
  }

  const inferredProjectName =
    folderNameCandidate ||
    caseFiles[0]?.title ||
    sourceFiles[0]?.title ||
    assetFiles[0]?.originalName.replace(/\.[^.]+$/, "") ||
    "导入项目";
  const inferredProjectSlug = `proj-${
    inferredProjectName
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "imported"
  }`;

  return {
    inferredProjectName,
    inferredProjectSlug,
    sourceFiles,
    caseFiles,
    principleFiles,
    assetFiles,
    conflictCasePaths,
    conflictSourcePaths,
    requiresOverwriteConfirmation: conflictCasePaths.length > 0,
  };
}

export function evaluateAiConversionPlan(
  snapshot: ProjectExportSnapshotInput | null,
  fileContentsByPath: Record<string, string> = {},
  modeIdOverride?: string,
): AiConversionPlan {
  const activeProjId = snapshot?.active_project_id || "keystave-project";
  const activeProj = snapshot?.projects?.find((p) => p.project_id === activeProjId);
  const modeId = modeIdOverride || activeProj?.mode || snapshot?.active_mode || "universal_core";
  const vaultFiles = snapshot?.vault_files ?? [];

  const existingCasePaths = new Set(
    vaultFiles
      .filter((f) => f.kind === "case" || f.rel_path.startsWith("cases/"))
      .map((f) => f.rel_path),
  );
  const sourceEntries = vaultFiles.filter(
    (f) => f.kind === "source" || f.rel_path.startsWith("sources/"),
  );

  const projectAssets = getProjectAssets(activeProjId).map((a) => a.relPath);
  const targets: AiConversionTargetItem[] = [];
  const conflictCasePaths: string[] = [];
  const newCasePaths: string[] = [];

  for (const srcEntry of sourceEntries) {
    const relPath = srcEntry.rel_path;
    const rawContent =
      fileContentsByPath[relPath] ??
      (snapshot?.active_file_path === relPath ? snapshot?.active_file_content : undefined) ??
      getCachedProjectFileContent(activeProjId, relPath) ??
      `# ${srcEntry.title || relPath}\n\n- 原始记录来自 ${relPath}`;

    const baseName = relPath.split("/").pop() || "source.md";
    const transformed = transformImportedMarkdownToProjectFiles(
      baseName,
      rawContent,
      modeId,
      projectAssets,
    );
    const alreadyExists = existingCasePaths.has(transformed.casePath);
    if (alreadyExists) {
      conflictCasePaths.push(transformed.casePath);
    } else {
      newCasePaths.push(transformed.casePath);
    }
    targets.push({
      sourceRelPath: relPath,
      caseRelPath: transformed.casePath,
      slug: transformed.slug,
      title: transformed.title,
      sourceContent: rawContent,
      generatedCaseContent: transformed.caseContent,
      alreadyExists,
    });
  }

  return {
    modeId,
    targets,
    conflictCasePaths,
    newCasePaths,
    requiresOverwriteConfirmation: conflictCasePaths.length > 0,
  };
}

export interface AiConversionReadinessInput {
  byok_configured?: boolean;
  byok_config?: {
    enabled?: boolean;
    api_key_set?: boolean;
    models?: string[];
    model?: string;
  } | null;
  byok?: {
    byok_configured?: boolean;
    effective_config?: {
      enabled?: boolean;
      api_key_set?: boolean;
      models?: string[];
      model?: string;
    } | null;
  } | null;
}

export function isAiConversionReady(
  snapshot: AiConversionReadinessInput | null | undefined,
): boolean {
  if (!snapshot) return false;
  if (typeof snapshot.byok_configured === "boolean") {
    return snapshot.byok_configured;
  }
  if (snapshot.byok && typeof snapshot.byok.byok_configured === "boolean") {
    return snapshot.byok.byok_configured;
  }
  const cfg = snapshot.byok_config ?? snapshot.byok?.effective_config;
  if (!cfg || cfg.enabled === false) return false;
  const hasModels =
    (Array.isArray(cfg.models) && cfg.models.some((m) => m.trim().length > 0)) ||
    Boolean(cfg.model && cfg.model.trim().length > 0);
  return Boolean(cfg.api_key_set && hasModels);
}

export interface AiConvertConfirmPopoverState {
  isOpen: boolean;
  byokReady: boolean;
  targetCount: number;
  conflictCount: number;
  newCount: number;
}

export type AiConvertConfirmPopoverAction =
  | {
      type: "toggle";
      byokReady: boolean;
      plan: Pick<AiConversionPlan, "targets" | "conflictCasePaths" | "newCasePaths">;
    }
  | {
      type: "open";
      byokReady: boolean;
      plan: Pick<AiConversionPlan, "targets" | "conflictCasePaths" | "newCasePaths">;
    }
  | { type: "close" | "confirm" | "cancel" };

export function stepAiConvertConfirmPopoverState(
  prev: AiConvertConfirmPopoverState,
  action: AiConvertConfirmPopoverAction,
): AiConvertConfirmPopoverState {
  if (action.type !== "toggle" && action.type !== "open") {
    return {
      ...prev,
      isOpen: false,
    };
  }
  if (!action.byokReady) {
    return {
      isOpen: false,
      byokReady: false,
      targetCount: action.plan.targets.length,
      conflictCount: action.plan.conflictCasePaths.length,
      newCount: action.plan.newCasePaths.length,
    };
  }
  const nextOpen = action.type === "toggle" ? !prev.isOpen : true;
  return {
    isOpen: nextOpen,
    byokReady: true,
    targetCount: action.plan.targets.length,
    conflictCount: action.plan.conflictCasePaths.length,
    newCount: action.plan.newCasePaths.length,
  };
}
