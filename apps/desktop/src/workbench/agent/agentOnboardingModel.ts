// Pure post-import onboarding state resolution and two-phase (plan -> confirm -> execute) prompt builders.
import type { AgentEnvironmentProbe, LangCode, RuntimeSnapshot, SourceFileSummary } from "../core/types.ts";

export type ProjectOnboardingKind = "imported_sources" | "empty_kickoff" | "populated";

export interface ProjectOnboardingState {
  kind: ProjectOnboardingKind;
  projectId: string;
  projectName: string;
  projectMode: string;
  totalSources: number;
  extractedSources: number;
  unextractedSources: number;
  candidateSources: Array<{ relPath: string; title: string; extracted: boolean }>;
  mainNodeCount: number;
  staleCount: number;
  falsifiedCount: number;
}

function citedSourceRelPathsFromScene(snap: Pick<RuntimeSnapshot, "scene">): Set<string> {
  const cited = new Set<string>();
  for (const node of snap.scene?.nodes ?? []) {
    if (node.branch_id !== "main") continue;
    for (const raw of node.sources ?? []) {
      const cleaned = raw
        .trim()
        .replace(/^(?:-\s*)?@(?:source|引用|来源):\s*/i, "")
        .trim();
      const rel = cleaned.split(/\s+/)[0]?.split("#")[0]?.replace(/\\/g, "/") ?? "";
      if (rel.startsWith("sources/")) cited.add(rel);
    }
  }
  return cited;
}

export function resolveProjectOnboardingState(
  snap: Pick<RuntimeSnapshot, "active_project_id" | "projects" | "vault_files" | "overview" | "scene">,
): ProjectOnboardingState {
  const proj =
    snap.projects.find((p) => p.project_id === snap.active_project_id) ?? snap.projects[0];
  const projectId = snap.active_project_id || proj?.project_id || "";
  const projectName = proj?.name || projectId || "Project";
  const projectMode = proj?.mode || "universal_core";

  const mainNodes = (snap.scene?.nodes ?? []).filter((n) => n.branch_id === "main");
  const mainNodeCount = mainNodes.length;
  const staleCount = snap.overview?.stale_nodes ?? mainNodes.filter((n) => n.status === "stale").length;
  const falsifiedCount =
    snap.overview?.falsified_nodes ?? mainNodes.filter((n) => n.status === "falsified").length;

  const inv = snap.overview?.source_inventory;
  let totalSources = 0;
  let extractedSources = 0;
  let unextractedSources = 0;
  let candidateSources: Array<{ relPath: string; title: string; extracted: boolean }> = [];

  if (inv) {
    totalSources = inv.total_sources;
    extractedSources = inv.extracted_sources;
    unextractedSources = inv.unextracted_sources;
    candidateSources = (inv.recent_unextracted ?? []).map((s: SourceFileSummary) => ({
      relPath: s.rel_path,
      title: s.title || s.rel_path.replace(/^sources\//, ""),
      extracted: s.extracted,
    }));
  } else {
    const sourceFiles = (snap.vault_files ?? []).filter(
      (f) => f.kind === "source" || f.rel_path.startsWith("sources/"),
    );
    const cited = citedSourceRelPathsFromScene(snap);
    totalSources = sourceFiles.length;
    extractedSources = sourceFiles.filter((f) => cited.has(f.rel_path)).length;
    unextractedSources = Math.max(0, totalSources - extractedSources);
    candidateSources = sourceFiles
      .filter((f) => !cited.has(f.rel_path))
      .slice(0, 12)
      .map((f) => ({
        relPath: f.rel_path,
        title: f.title || f.rel_path.replace(/^sources\//, ""),
        extracted: false,
      }));
  }

  let kind: ProjectOnboardingKind = "populated";
  if (totalSources > 0 && mainNodeCount === 0) {
    kind = "imported_sources";
  } else if (totalSources === 0 && mainNodeCount <= 1) {
    kind = "empty_kickoff";
  }

  return {
    kind,
    projectId,
    projectName,
    projectMode,
    totalSources,
    extractedSources,
    unextractedSources,
    candidateSources,
    mainNodeCount,
    staleCount,
    falsifiedCount,
  };
}

export interface DetectedLocalModel {
  runtimeId: string;
  runtimeLabel: string;
  baseUrl: string;
  model: string;
  models: string[];
}

/** Picks the first reachable local OpenAI-compatible runtime that already exposes at least one model. */
export function pickBestLocalRuntime(
  probe: AgentEnvironmentProbe | null | undefined,
): DetectedLocalModel | null {
  if (!probe) return null;
  for (const rt of probe.local_runtimes ?? []) {
    if (rt.reachable && Array.isArray(rt.models) && rt.models.length > 0) {
      return {
        runtimeId: rt.id,
        runtimeLabel: rt.label,
        baseUrl: rt.base_url,
        model: rt.models[0]!,
        models: rt.models,
      };
    }
  }
  return null;
}

export type ScanPlanScopeKind = "all" | "selected" | "pending_batch";

function formatInlineSourceList(paths: readonly string[], lang: LangCode): string {
  // A later inventory query cannot reconstruct the exact selection the user confirmed.
  return paths.map((p) => `\`${p}\``).join(lang === "zh" ? "、" : ", ");
}

export interface ColdStartScanPlanInput {
  projectName: string;
  totalSources: number;
  selectedSources?: readonly string[];
  scopeKind?: ScanPlanScopeKind;
  lang: LangCode;
}

/**
 * Phase 1 (read-only): instructs the agent to inspect `sources/` and propose a topic-grouped
 * extraction plan WITHOUT calling any write tools until the user explicitly confirms.
 */
export function buildColdStartScanPlanPrompt(input: ColdStartScanPlanInput): string {
  const picked = (input.selectedSources ?? []).map((s) => s.trim()).filter(Boolean);
  const scopeKind: ScanPlanScopeKind =
    input.scopeKind ?? (picked.length > 0 ? "selected" : "all");

  if (scopeKind === "pending_batch") {
    const count = picked.length || input.totalSources;
    if (input.lang === "zh") {
      const listLine =
        picked.length > 0
          ? `本批次只读取清单中的原始文档（${formatInlineSourceList(picked, "zh")}）。`
          : `请调用 \`keystave_list_sources\`（\`unextracted_only: true\`）获取待提炼文档清单。`;
      return [
        `请对项目「${input.projectName}」中 ${count} 篇待提炼或已更新文档执行只读扫描，先生成分主题提炼计划（暂不写入任何文件）：`,
        listLine,
        ``,
        `请先调用 \`keystave_overview\` 了解当前项目已有的 \`cases/*.md\` 脉络结构，再用 \`keystave_read_document\` 阅读相关文档，并输出提炼计划：`,
        `1. 主题归属与拆分方案（哪些要点归入已有 \`cases/*.md\`，哪些新议题需新建 \`cases/<slug>.md\`）；`,
        `2. 计划优先提炼的 \`sources/\` 文档清单与覆盖范围；`,
        `3. 识别出的关键对象（\`@实体\`）、核心决策或待验证假设；`,
        `4. 预计写入的节点数量与主要因果关联方向。`,
        ``,
        `注意：本阶段严格只读，不要调用 \`keystave_upsert\`、\`keystave_create_document\` 或 \`keystave_edit_document\`，待我确认后再执行写入。`,
      ].join("\n");
    }
    const listLine =
      picked.length > 0
        ? `Read only the source notes in this batch (${formatInlineSourceList(picked, "en")}).`
        : `Call \`keystave_list_sources\` (\`unextracted_only: true\`) to retrieve the pending source list.`;
    return [
      `Run a read-only scan of the ${count} pending or updated source document(s) in project "${input.projectName}" and propose a topic-grouped extraction plan (do NOT write any files yet):`,
      listLine,
      ``,
      `First call \`keystave_overview\` to inspect existing \`cases/*.md\` files, then read the relevant notes with \`keystave_read_document\`, and present an Extraction Plan covering:`,
      `1. Topic routing (which points belong in existing \`cases/*.md\` vs. new \`cases/<slug>.md\` files to create);`,
      `2. The \`sources/\` files to digest in this batch and their scope;`,
      `3. Key \`@entities\`, decisions, and open hypotheses discovered;`,
      `4. Estimated nodes and causal links to write.`,
      ``,
      `Important: stay strictly read-only in this turn—do NOT call \`keystave_upsert\`, \`keystave_create_document\`, or \`keystave_edit_document\` until I confirm the plan.`,
    ].join("\n");
  }

  if (input.lang === "zh") {
    const scopeLine =
      scopeKind === "selected" && picked.length > 0
        ? `本次只读取已勾选的 ${picked.length} 篇原始文档（${formatInlineSourceList(picked, "zh")}）。请先调用 \`keystave_overview\` 了解现有 \`cases/*.md\` 结构，并用 \`keystave_read_document\` 阅读上述文档。`
        : `当前项目「${input.projectName}」共有 ${input.totalSources} 篇原始文档（\`sources/\`）。请先调用 \`keystave_overview\` 与 \`keystave_list_sources\`（\`unextracted_only: true\`），并挑选最具代表性的核心文档用 \`keystave_read_document\` 阅读。`;
    return [
      `【阶段 1：只读扫描与提炼计划】${scopeLine}`,
      `注意：本阶段严格只读，**不要**调用 \`keystave_upsert\`、\`keystave_create_document\` 或 \`keystave_edit_document\` 写入任何文件。`,
      `请输出一份清晰的「项目提炼计划」，包含：`,
      `1. 主题归属与拆分方案（归入已有 \`cases/*.md\` 或拟新建的 \`cases/<slug>.md\` 清单及各自覆盖范围）；`,
      `2. 首批计划提炼的 \`sources/\` 文档清单；`,
      `3. 识别出的关键对象（\`@实体\`）与核心决策/待验证问题；`,
      `4. 预计写入的节点数量与主要因果关联方向。`,
      `最后请询问我是否确认按此计划开始提炼，或需要调整范围。`,
    ].join("\n");
  }
  const scopeLine =
    scopeKind === "selected" && picked.length > 0
      ? `Read only the ${picked.length} selected source document(s) (${formatInlineSourceList(picked, "en")}). First call \`keystave_overview\` to inspect existing \`cases/*.md\` files, then read these notes with \`keystave_read_document\`.`
      : `Project "${input.projectName}" has ${input.totalSources} source document(s) under \`sources/\`. First call \`keystave_overview\` and \`keystave_list_sources\` (\`unextracted_only: true\`), then read the most representative notes with \`keystave_read_document\`.`;
  return [
    `[Phase 1: Read-Only Scan & Extraction Plan] ${scopeLine}`,
    `Important: stay strictly read-only in this turn—do NOT call \`keystave_upsert\`, \`keystave_create_document\`, or \`keystave_edit_document\` yet.`,
    `Present a clear Extraction Plan containing:`,
    `1. Proposed causal case topics (routing into existing \`cases/*.md\` or new \`cases/<slug>.md\` files and scope);`,
    `2. The first batch of \`sources/\` files to digest;`,
    `3. Key \`@entities\`, decisions, and open questions discovered;`,
    `4. Estimated nodes and causal links to write.`,
    `Then ask me to confirm or adjust the plan before executing any writes.`,
  ].join("\n");
}

/** Phase 2 (after explicit user confirmation): executes the confirmed plan with `@source` provenance. */
export function buildColdStartExecutePrompt(lang: LangCode): string {
  if (lang === "zh") {
    return [
      `我已确认上述提炼计划，请开始执行阶段 2 提炼：`,
      `- 只读取已确认计划中的原始文档。`,
      `- 按确认的主题划分创建或更新对应的 \`cases/<slug>.md\`（使用 \`keystave_create_document\` / \`keystave_upsert\`）；`,
      `- 每个节点务必附上准确的 \`@source: sources/<file>.md#L<start>-L<end>\` 溯源引用。原文明示的原因、中间环节和结果分别建点，逐步保留条件与因果方向。仅添加有直接依据的关系（\`causes\` / \`supports\` / \`depends_on\` / \`falsifies\` 等）；`,
      `- 完成后汇总本次新建的脉络文档、关键 \`#node-id\` 列表，并提示我可随时切到「画布」查看因果脉络。`,
    ].join("\n");
  }
  return [
    `I confirm the extraction plan above—please proceed with Phase 2:`,
    `- Read only the source notes in the confirmed plan.`,
    `- Create or update the planned \`cases/<slug>.md\` files via \`keystave_create_document\` / \`keystave_upsert\`;`,
    `- Attach exact \`@source: sources/<file>.md#L<start>-L<end>\` citations to every node. Separate stated causes, intermediate steps and effects, preserving their conditions. Add directed edges (\`causes\`, \`supports\`, \`depends_on\`, \`falsifies\`, etc.) only with direct source support.`,
    `- Summarize the created cases and key \`#node-id\` entries when finished so I can inspect them on the Canvas if needed.`,
  ].join("\n");
}

const MODE_KICKOFF_ANGLE: Record<string, { zh: string; en: string }> = {
  adr_architect: {
    zh: "系统架构选型、性能指标约束、故障排查线索或备选技术方案",
    en: "architecture trade-offs, performance constraints, incident root causes, or candidate designs",
  },
  venture_decision: {
    zh: "当前博弈局势、关键假设与变数、核心对手方/标的及止损底线",
    en: "current stakes, key assumptions, counterparties/targets, and downside guardrails",
  },
  research_inquiry: {
    zh: "核心调研命题、已有线索与信源、目前最关键的疑点或待证伪假设",
    en: "the core inquiry question, existing clues/sources, and top hypotheses to verify or falsify",
  },
  decision_os: {
    zh: "当前想攻克的痛点或习惯、常见触发盲区以及准备尝试的小步实验",
    en: "the core friction or habit, blind spots/triggers, and the first small experiment to run",
  },
  knowledge_inquiry: {
    zh: "正在精读的主题/著作、引发思考的核心命题以及存疑的对立观点",
    en: "the books/topics under study, central theses, and competing arguments",
  },
  narrative_engine: {
    zh: "核心世界观设定、主要角色阵营与当前想埋设的关键伏笔/冲突",
    en: "core worldbuilding canon, key characters/factions, and major plot threads or conflicts",
  },
  universal_core: {
    zh: "这个项目的目标背景、目前已经确认的关键事实，以及近期最需要推进的决策或问题",
    en: "project background, confirmed facts so far, and the top decision or open question ahead",
  },
};

/** Mode-tailored 3-question kickoff interview for newly created empty projects (read-only first turn). */
export function buildModeKickoffInterviewPrompt(
  projectName: string,
  projectMode: string,
  lang: LangCode,
): string {
  const angle = MODE_KICKOFF_ANGLE[projectMode] ?? MODE_KICKOFF_ANGLE.universal_core!;
  if (lang === "zh") {
    return [
      `我刚刚新建了项目「${projectName}」，希望通过对话完成冷启动建档。`,
      `请先围绕「${angle.zh}」向我提出 3 个简短、具体的问题，帮我梳理出首批事实、假设与决策脉络。`,
      `注意：等我回答后，请先列出拟写入的节点草案并等我确认，再写入 \`cases/\`。`,
    ].join("\n");
  }
  return [
    `I just created project "${projectName}" and want to bootstrap it through conversation.`,
    `Ask me 3 brief, concrete questions focused on ${angle.en} to help map our initial facts, hypotheses, and decisions.`,
    `Wait for my answers, propose the initial nodes for confirmation first, and only write into \`cases/\` after I approve.`,
  ].join("\n");
}

/** Ready-to-paste prompt for external MCP agents (Cursor / Codex / OpenCode / Pi). */
export function buildExternalMcpOnboardPrompt(input: {
  projectId: string;
  projectName: string;
  unextractedCount: number;
  selectedSources?: readonly string[];
  scopeKind?: ScanPlanScopeKind;
  lang: LangCode;
}): string {
  const target = input.projectId ? `project_id: "${input.projectId}"` : "the active Keystave project";
  const picked = (input.selectedSources ?? []).map((s) => s.trim()).filter(Boolean);
  const scopeKind: ScanPlanScopeKind =
    input.scopeKind ?? (picked.length > 0 ? "selected" : "all");
  if (input.lang === "zh") {
    const scope =
      picked.length > 0
        ? scopeKind === "pending_batch"
          ? `只读取这 ${picked.length} 篇待提炼或已更新文档（${formatInlineSourceList(picked, "zh")}）`
          : `只读取已勾选的原始文档（${formatInlineSourceList(picked, "zh")}）`
        : `调用 keystave_list_sources(unextracted_only: true) 扫描未提炼的 ${input.unextractedCount} 篇原始文档，并用 keystave_read_document 阅读核心内容`;
    return `请通过 Keystave MCP（${target}）先调用 keystave_overview，再${scope}。本阶段请先只读分析并向我展示「分主题 cases/ 提炼计划」（说明归入已有 cases/*.md 或新建 cases/<slug>.md 的安排），优先复用原有主题。先保留原文明示的因果链，再合并复述。每个结果用 causes 指向直接原因，中间环节单独建点。保留条件、数值、独立证据和反例，不从先后顺序推断因果。等我确认后再调用 keystave_upsert 写入结构化节点与 @source 溯源引用。`;
  }
  const scope =
    picked.length > 0
      ? scopeKind === "pending_batch"
        ? `read only these ${picked.length} pending or updated note(s) (${formatInlineSourceList(picked, "en")})`
        : `read only the selected source notes (${formatInlineSourceList(picked, "en")})`
      : `call keystave_list_sources(unextracted_only: true) to inspect the ${input.unextractedCount} unextracted note(s) and read key files via keystave_read_document`;
  return `Using Keystave MCP (${target}), call keystave_overview, then ${scope}. Stay read-only first and present a topic-grouped cases/ extraction plan (routing into existing cases/*.md or creating new ones) for my confirmation before calling keystave_upsert with @source citations. Prefer existing topics. Trace explicit causal chains before merging restatements. Keep separate points for each step, with causes on the effect targeting its direct cause. Preserve conditions, measurements, independent evidence and exceptions. Order alone never implies causation.`;
}

export type AgentQuickConfirmPayload =
  | {
      kind: "enable_local_model";
      runtimeLabel: string;
      baseUrl: string;
      model: string;
    }
  | {
      kind: "confirm_agent_turn";
      title: string;
      badge: string;
      targetCode: string;
      description: string;
      submitLabel: string;
      tone?: "default" | "write";
    };

export interface AgentQuickConfirmPopoverState {
  isOpen: boolean;
  actionKey: string | null;
  payload: AgentQuickConfirmPayload | null;
}

export type AgentQuickConfirmPopoverAction =
  | {
      type: "toggle" | "open";
      actionKey: string;
      payload: AgentQuickConfirmPayload;
    }
  | {
      type: "close" | "confirm" | "cancel";
    };

export function stepAgentQuickConfirmPopoverState(
  prev: AgentQuickConfirmPopoverState,
  action: AgentQuickConfirmPopoverAction,
): AgentQuickConfirmPopoverState {
  if (action.type !== "toggle" && action.type !== "open") {
    return {
      ...prev,
      isOpen: false,
    };
  }
  const cleanKey = action.actionKey.trim();
  if (!cleanKey) {
    return {
      isOpen: false,
      actionKey: null,
      payload: null,
    };
  }
  const nextOpen =
    action.type === "toggle" ? !(prev.isOpen && prev.actionKey === cleanKey) : true;
  return {
    isOpen: nextOpen,
    actionKey: cleanKey,
    payload: action.payload,
  };
}

/** Prompt for assistant-led domain mode co-creation (`/mode`, `/场景`), yielding a ```keystave-mode block. */
export function buildModeDesignSkillPrompt(input: {
  projectName: string;
  activeModeId: string;
  unclassifiedKinds?: readonly { kind: string; count: number }[];
  userRequest?: string;
  lang: LangCode;
}): string {
  const uncList = (input.unclassifiedKinds ?? [])
    .slice(0, 12)
    .map((u) => `[${u.kind}] (×${u.count})`)
    .join(", ");
  const extra = input.userRequest?.trim() ?? "";

  if (input.lang === "zh") {
    return [
      `我想为项目「${input.projectName}」（当前场景 \`${input.activeModeId}\`）定制一套专属的场景词汇表（Domain Mode）。`,
      uncList ? `当前项目中尚未归类的节点标签有：${uncList}。` : "",
      extra ? `用户补充说明：${extra}` : "",
      `要求：`,
      `1. 你没有直接修改场景配置的权限/工具，请勿试图调用任何写入工具。`,
      `2. 如果我还缺少领域背景、常用记录词汇或关心哪些 \`@实体\`，先向我提最多 3 个简短问题；如果已有足够线索（或上面列出了未归类标签），也可以直接给出草案。`,
      `3. 当产出方案时，请务必输出一个完整的 \`\`\`keystave-mode 代码块，严格遵守以下约束与多行结构：`,
      `   - \`id\` 必须为英文小写 \`[a-z0-9_-]\` 自定义 ID，**严禁**使用 \`_core\` 或 7 个内置 ID（\`universal_core\`、\`decision_os\`、\`venture_decision\`、\`research_inquiry\`、\`knowledge_inquiry\`、\`narrative_engine\`、\`adr_architect\`）；`,
      `   - \`kinds:\` 下每条词项必须是完整对象，并显式映射到 8 个固定语义类之一（\`evidence\` / \`claim\` / \`question\` / \`option\` / \`decision\` / \`outcome\` / \`goal\` / \`principle\`），参考结构：`,
      `     schema: 1`,
      `     id: my_domain_mode`,
      `     extends: _core`,
      `     name: { zh: 定制场景名, en: Custom Mode }`,
      `     description: { zh: 场景说明, en: Domain description }`,
      `     entity_label: { zh: 核心实体, en: Key Entity }`,
      `     kinds:`,
      `       示例观察: { class: evidence, aliases: [sample_obs], label: { zh: 示例观察, en: Observation } }`,
      `       示例拍板: { class: decision, aliases: [sample_dec], label: { zh: 示例拍板, en: Decision } }`,
      `   系统会自动将其渲染为可一键预览影响、保存到场景库或套用到项目的草案卡。`,
    ]
      .filter(Boolean)
      .join("\n");
  }
  return [
    `Help me design a custom Domain Mode vocabulary for project "${input.projectName}" (currently \`${input.activeModeId}\`).`,
    uncList ? `Current unclassified [kind] tags in the project: ${uncList}.` : "",
    extra ? `Additional domain context: ${extra}` : "",
    `Rules:`,
    `1. Do not call any write tools to alter modes or settings.`,
    `2. If the domain context is still sparse, ask at most 3 brief questions first (domain focus, typical node terms, and key @entities); otherwise output a complete draft directly.`,
    `3. Whenever outputting a mode schema, emit ONE complete fenced \`\`\`keystave-mode YAML block following this exact structure:`,
    `   - Choose a custom lowercase \`[a-z0-9_-]\` \`id\`, and NEVER reuse \`_core\` or the 7 built-in IDs (\`universal_core\`, \`decision_os\`, \`venture_decision\`, \`research_inquiry\`, \`knowledge_inquiry\`, \`narrative_engine\`, \`adr_architect\`).`,
    `   - Every entry under \`kinds:\` MUST be an object mapped to one of the 8 classes (\`evidence\`, \`claim\`, \`question\`, \`option\`, \`decision\`, \`outcome\`, \`goal\`, \`principle\`):`,
    `     schema: 1`,
    `     id: my_domain_mode`,
    `     extends: _core`,
    `     name: { zh: 定制场景名, en: Custom Mode }`,
    `     description: { zh: 场景说明, en: Domain description }`,
    `     entity_label: { zh: 核心实体, en: Key Entity }`,
    `     kinds:`,
    `       sample_fact: { class: evidence, aliases: [obs], label: { zh: 示例观察, en: Observation } }`,
    `       sample_choice: { class: decision, aliases: [dec], label: { zh: 示例决策, en: Decision } }`,
    `   The UI will render an interactive preview, save, and apply card from it.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Structured prompt builder for workflow slash commands (`/whatif`, `/distill`) and empty-state quick skills. */
export function buildQuickSkillPrompt(skillId: string, lang: LangCode, userRequest?: string): string {
  const arg = userRequest?.trim() ?? "";
  if (skillId === "propose_what_if") {
    if (lang === "zh") {
      return arg
        ? `请基于假设「${arg}」发起一条平行分支推演（What-If）：先调用 keystave_recall 检索最相关的决策或待复核节点作为分叉支点，再调用 keystave_branch_what_if（auto_execute: false）生成供我确认的平行分支提案卡；保持主线文档只读，不要直接创建分支或改动主线。`
        : `请从当前焦点节点、关键决策或待复核链路出发，提出一条最有价值的平行推演（What-If）假设：先调用 keystave_recall 定位分叉支点与关联上下文，再调用 keystave_branch_what_if（auto_execute: false）生成平行分支提案卡供我确认，不要改动主线文档。`;
    }
    return arg
      ? `Propose a What-If scenario branch for the hypothesis "${arg}": first call keystave_recall to ground the best pivot node and context, then call keystave_branch_what_if (auto_execute: false) to present a branch proposal card for confirmation without modifying mainline documents.`
      : `Inspect the current focus, key decisions, or stale chain via keystave_recall, choose the highest-leverage pivot node, and call keystave_branch_what_if (auto_execute: false) to propose a What-If branch card for confirmation without modifying mainline documents.`;
  }
  if (skillId === "distill_principle") {
    if (lang === "zh") {
      return arg
        ? `请围绕主题「${arg}」沉淀一条可复用的经验原则：先调用 keystave_recall 检索相关的已证伪教训、待复核节点与关键决策作为来源节点，再调用 keystave_distill_principle（commit_immediately: false）生成原则草案卡（distill principle）供我编辑和确认保存。`
        : `请从当前项目已证伪节点、待复核教训与关键决策中提炼一条可复用的经验原则：先调用 keystave_recall 确认支撑该原则的来源节点，再调用 keystave_distill_principle（commit_immediately: false）生成原则草案卡（distill principle）供我编辑和确认保存。`;
    }
    return arg
      ? `Distill a reusable principle on "${arg}": first call keystave_recall to gather supporting falsified lessons, stale nodes, and key decisions, then call keystave_distill_principle (commit_immediately: false) to render an editable principle draft card for confirmation.`
      : `Review falsified lessons, stale nodes, and key decisions via keystave_recall, then call keystave_distill_principle (commit_immediately: false) to render a reusable principle draft card with derived_from node links for confirmation.`;
  }
  if (skillId === "inspect_stale") {
    if (lang === "zh") {
      return arg
        ? `请重点排查与「${arg}」相关的待复核（stale）与已证伪（falsified）因果链路：先调用 keystave_recall 和只读的 keystave_invalidate（apply: false），说明根因节点、波及范围与建议修复动作。`
        : `请诊断当前项目中的待复核（stale）与已证伪（falsified）节点：调用 keystave_recall 和只读的 keystave_invalidate（apply: false），梳理是哪条证据或假设失效引起的下游待复核链路，并给出可行的后续修复建议。`;
    }
    return arg
      ? `Diagnose stale and falsified causal chains related to "${arg}" using keystave_recall and read-only keystave_invalidate (apply: false), explaining the root cause, downstream impact, and recommended next steps.`
      : `Diagnose stale and falsified nodes in the active project using keystave_recall and read-only keystave_invalidate (apply: false), explaining the root cause and downstream impact.`;
  }
  if (skillId === "trace_entities") {
    const cleanTarget = arg.replace(/^@/, "");
    if (lang === "zh") {
      return cleanTarget
        ? `请围绕实体 @${cleanTarget} 调用 keystave_recall，梳理其在各文档、时间里程碑与关键决策中的完整关联脉络，并分析潜在风险或矛盾点。`
        : `请调用 keystave_recall 梳理当前项目中主要 @实体 在各文档与关键决策间的关联轨迹，并标出存在冲突或待复核的关键节点。`;
    }
    return cleanTarget
      ? `Call keystave_recall to trace @${cleanTarget} across documents, timeline milestones, and key decisions, highlighting tensions or stale dependencies.`
      : `Call keystave_recall to trace the project's key @entities across documents and decisions, highlighting conflicts or stale nodes.`;
  }
  if (skillId === "audit_project") {
    if (lang === "zh") {
      return `请调用 keystave_overview 与 keystave_recall，总结当前项目的核心决策脉络、关键假设与风险点（包括已证伪与待复核节点，以及尚未提炼的来源文档）。`;
    }
    return `Call keystave_overview and keystave_recall to summarize the project's core decision storyline, key assumptions, falsified/stale risks, and any unextracted source notes.`;
  }
  return arg || `/${skillId}`;
}

/**
 * Builds the composer draft text when clicking an empty-state suggestion chip so the user can
 * review or refine the prompt before pressing Enter / Send (no unconfirmed LLM turn on click).
 */
export function buildSuggestPrefillDraft(
  skillId: string,
  lang: LangCode,
  opts?: { label?: string; arg?: string },
): string {
  const arg = opts?.arg?.trim() ?? "";
  switch (skillId) {
    case "mode_design":
      return "/mode ";
    case "onboard_project":
      return "/onboard ";
    case "propose_what_if":
      return arg ? `/whatif ${arg} ` : "/whatif ";
    case "distill_principle":
      return "/distill ";
    case "inspect_stale":
      return lang === "zh"
        ? "请诊断当前项目中的待复核（stale）与已证伪（falsified）因果链路，说明根因与建议动作。"
        : "Diagnose stale and falsified causal chains in this project, explaining root causes and next steps.";
    case "audit_project":
      return lang === "zh"
        ? "请总结当前项目的核心决策脉络、关键假设与主要风险点。"
        : "Summarize this project's core decision storyline, key assumptions, and main risks.";
    case "trace_entities": {
      const ent = arg.replace(/^@/, "").trim();
      if (ent) {
        return lang === "zh"
          ? `请梳理实体 @${ent} 在各文档与关键决策中的完整关联脉络。`
          : `Trace entity @${ent} across documents, timeline milestones, and key decisions.`;
      }
      return lang === "zh"
        ? "请梳理当前项目中主要 @实体 在各文档与决策中的关联脉络。"
        : "Trace the project's key @entities across documents and decisions.";
    }
    default:
      return opts?.label?.trim() || "";
  }
}
