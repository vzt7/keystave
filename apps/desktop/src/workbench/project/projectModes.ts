// Create-project modal: humanistic mode presets and theme tabs.
import { wb } from "../core/state.ts";

export type ProjectThemeTabId = "universal" | "strategy" | "humanistic" | "creative";

export interface HumanisticProjectModePreset {
  modeId:
    | "universal_core"
    | "adr_architect"
    | "decision_os"
    | "self_mastery"
    | "relationship_bond"
    | "kinship_chronicle"
    | "venture_decision"
    | "research_inquiry"
    | "knowledge_inquiry"
    | "narrative_engine";
  themeTab: ProjectThemeTabId;
  titleKey: string;
  descKey: string;
  entityScopeKey: string;
  tagsZh: readonly [string, string, string, string, string];
  tagsEn: readonly [string, string, string, string, string];
  sampleNameZh: string;
  sampleNameEn: string;
  sampleSlug: string;
  sampleDescZh: string;
  sampleDescEn: string;
}

export const HUMANISTIC_PROJECT_MODES: readonly HumanisticProjectModePreset[] = [
  {
    modeId: "universal_core",
    themeTab: "universal",
    titleKey: "mode.universalCore",
    descKey: "mode.universalDesc",
    entityScopeKey: "mode.universalEntity",
    tagsZh: ["记录", "剖析", "灵感", "定夺", "准则"],
    tagsEn: ["Fact", "Note", "Idea", "Decision", "Principle"],
    sampleNameZh: "个人全景主库",
    sampleNameEn: "Personal Vault",
    sampleSlug: "proj-personal-vault",
    sampleDescZh: "统一记录重要事件、思考、关系与决策，沉淀长期经验准则",
    sampleDescEn: "Capture key events, reflections, relationships, and decisions in one personal vault",
  },
  {
    modeId: "adr_architect",
    themeTab: "strategy",
    titleKey: "mode.adrArchitect",
    descKey: "mode.adrDesc",
    entityScopeKey: "mode.adrEntity",
    tagsZh: ["现象", "根因", "排查", "决议", "规范"],
    tagsEn: ["Incident", "Cause", "Probe", "Decision", "Rule"],
    sampleNameZh: "核心系统架构与排障复盘",
    sampleNameEn: "System Architecture & Root-Cause",
    sampleSlug: "proj-system-architecture",
    sampleDescZh: "梳理架构选型决议（ADR）、性能指标与故障根因排查（RCA），当早期假设被推翻时自动预警下游模块",
    sampleDescEn: "Track architectural decisions (ADRs), benchmarks, and incident root-cause analysis with stale cascades",
  },
  {
    modeId: "venture_decision",
    themeTab: "strategy",
    titleKey: "mode.ventureDecision",
    descKey: "mode.ventureDesc",
    entityScopeKey: "mode.ventureEntity",
    tagsZh: ["局势", "推演", "变数", "拍板", "纪律"],
    tagsEn: ["Signal", "Thesis", "Risk", "Call", "Discipline"],
    sampleNameZh: "商业筹划与资产配置推演",
    sampleNameEn: "Venture & Capital Strategy",
    sampleSlug: "proj-venture-strategy",
    sampleDescZh: "盘点客观局势与筹码，推演利弊赔率与潜在变数，严守拍板与止损纪律",
    sampleDescEn: "Assess market signals, game out risks and odds, and enforce strict execution discipline",
  },
  {
    modeId: "research_inquiry",
    themeTab: "humanistic",
    titleKey: "mode.researchInquiry",
    descKey: "mode.researchDesc",
    entityScopeKey: "mode.researchEntity",
    tagsZh: ["线索", "推论", "疑点", "定论", "模型"],
    tagsEn: ["Clue", "Claim", "Doubt", "Verdict", "Model"],
    sampleNameZh: "深度背调与求真档案",
    sampleNameEn: "Deep Investigation & Due Diligence",
    sampleSlug: "proj-deep-investigation",
    sampleDescZh: "汇总一手访谈与实证线索，交叉排查逻辑疑点，用证据链得出可靠定论",
    sampleDescEn: "Cross-check primary clues, expose anomalies, and establish verified conclusions",
  },
  {
    modeId: "decision_os",
    themeTab: "humanistic",
    titleKey: "mode.decisionOs",
    descKey: "mode.decisionOsDesc",
    entityScopeKey: "mode.decisionOsEntity",
    tagsZh: ["痛点", "盲区", "实验", "验证", "内化"],
    tagsEn: ["Pain", "Blindspot", "Trial", "Outcome", "Habit"],
    sampleNameZh: "习惯重塑与心智破局",
    sampleNameEn: "Habit & Mindset Breakthrough",
    sampleSlug: "proj-self-mastery",
    sampleDescZh: "捕捉反复出现的行为卡点与认知盲区，通过最小破局实验完成知行内化",
    sampleDescEn: "Overcome behavioral blind spots through micro-experiments and habit internalization",
  },
  {
    modeId: "knowledge_inquiry",
    themeTab: "creative",
    titleKey: "mode.knowledgeInquiry",
    descKey: "mode.inquiryDesc",
    entityScopeKey: "mode.inquiryEntity",
    tagsZh: ["摘录", "思辨", "存疑", "新解", "通识"],
    tagsEn: ["Excerpt", "Insight", "Doubt", "Thesis", "Wisdom"],
    sampleNameZh: "经典精读与认知演进",
    sampleNameEn: "Reading & Philosophical Inquiry",
    sampleSlug: "proj-reading-inquiry",
    sampleDescZh: "追踪跨书目阅读摘录、存疑思辨与观念重构，沉淀跨学科通识模型",
    sampleDescEn: "Map book excerpts, philosophical questions, and evolving mental models",
  },
  {
    modeId: "narrative_engine",
    themeTab: "creative",
    titleKey: "mode.narrativeEngine",
    descKey: "mode.narrativeDesc",
    entityScopeKey: "mode.narrativeEntity",
    tagsZh: ["设定", "伏笔", "脑洞", "名场面", "法则"],
    tagsEn: ["Canon", "Clue", "Draft", "Scene", "Theme"],
    sampleNameZh: "故事世界观与伏笔手账",
    sampleNameEn: "Story & Worldbuilding Vault",
    sampleSlug: "proj-story-world",
    sampleDescZh: "编织角色命运、世界设定、草稿脑洞与伏笔回收，防止长篇叙事前后矛盾与时间线穿帮",
    sampleDescEn: "Weave character arcs, canon lore, foreshadowing, and key scenes without continuity holes",
  },
];

export const LEGACY_PROJECT_MODE_PRESETS: readonly HumanisticProjectModePreset[] = [
  {
    modeId: "relationship_bond",
    themeTab: "humanistic",
    titleKey: "mode.relationshipBond",
    descKey: "mode.relationshipDesc",
    entityScopeKey: "mode.relationshipEntity",
    tagsZh: ["言行", "底色", "磨合", "分寸", "识人经"],
    tagsEn: ["Event", "Motive", "Signal", "Boundary", "Wisdom"],
    sampleNameZh: "核心人际观察与关系经营",
    sampleNameEn: "Core Relationships & People Insight",
    sampleSlug: "proj-relationship-trust",
    sampleDescZh: "通过具体言行细节看清品性底色，把控伴侣、挚友与合作者的交往边界与默契",
    sampleDescEn: "Discern character through deeds and words to cultivate healthy boundaries and deep trust",
  },
  {
    modeId: "kinship_chronicle",
    themeTab: "humanistic",
    titleKey: "mode.kinshipChronicle",
    descKey: "mode.kinshipDesc",
    entityScopeKey: "mode.kinshipEntity",
    tagsZh: ["口述", "渊源", "疑云", "考证", "家训"],
    tagsEn: ["Event", "Lineage", "Lore", "Milestone", "Heritage"],
    sampleNameZh: "家族口述史与世系寻根",
    sampleNameEn: "Family Oral History & Lineage",
    sampleSlug: "proj-family-chronicle",
    sampleDescZh: "记录长辈口述往事、核实家族迁徙脉络，传承家族记忆与家训",
    sampleDescEn: "Preserve oral histories, verify family lineage, and pass down shared heritage",
  },
];

export function resolveProjectModePreset(modeId: string): HumanisticProjectModePreset {
  const normalizedId = modeId === "self_mastery" ? "decision_os" : modeId;
  return (
    HUMANISTIC_PROJECT_MODES.find((m) => m.modeId === normalizedId) ??
    LEGACY_PROJECT_MODE_PRESETS.find((m) => m.modeId === normalizedId) ??
    HUMANISTIC_PROJECT_MODES[0]
  );
}

export function switchCreateProjectThemeTab(
  tabId: ProjectThemeTabId,
  selectFirstInTab = true,
): ProjectThemeTabId {
  const validTab: ProjectThemeTabId =
    tabId === "strategy" || tabId === "humanistic" || tabId === "creative" ? tabId : "universal";
  if (typeof document === "undefined") {
    return validTab;
  }

  const modalEl = document.getElementById("create-project-modal");
  modalEl?.setAttribute("data-active-theme-tab", validTab);

  document
    .querySelectorAll<HTMLElement>("#new-proj-theme-tabs [data-proj-theme-tab]")
    .forEach((btn) => {
      const isMatch = btn.dataset.projThemeTab === validTab;
      btn.classList.toggle("active", isMatch);
      btn.setAttribute("aria-selected", isMatch ? "true" : "false");
    });

  document
    .querySelectorAll<HTMLElement>("#new-proj-mode-cards [data-proj-mode-card]")
    .forEach((cardEl) => {
      const group = cardEl.dataset.projThemeGroup || "universal";
      cardEl.hidden = group !== validTab;
    });

  if (selectFirstInTab) {
    const firstInTab = HUMANISTIC_PROJECT_MODES.find((m) => m.themeTab === validTab);
    if (firstInTab) {
      applyCreateProjectModeSelection(firstInTab.modeId, true);
    }
  }
  return validTab;
}

export function applyCreateProjectModeSelection(
  modeId: string,
  updateSampleInputs = false,
): HumanisticProjectModePreset {
  const preset = resolveProjectModePreset(modeId);
  if (typeof document === "undefined") {
    return preset;
  }

  switchCreateProjectThemeTab(preset.themeTab, false);

  const modeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
  if (modeSelect && modeSelect.value !== preset.modeId) {
    modeSelect.value = preset.modeId;
  }

  document
    .querySelectorAll<HTMLElement>("#new-proj-mode-cards [data-proj-mode-card]")
    .forEach((cardEl) => {
      const isSelected = cardEl.dataset.projModeCard === preset.modeId;
      cardEl.classList.toggle("active", isSelected);
      cardEl.setAttribute("aria-checked", isSelected ? "true" : "false");
    });

  const nameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
  const idInput = document.getElementById("new-proj-id") as HTMLInputElement | null;
  const descInput = document.getElementById("new-proj-desc") as HTMLInputElement | null;
  const sampleName = wb.currentLang === "zh" ? preset.sampleNameZh : preset.sampleNameEn;
  const sampleDesc = wb.currentLang === "zh" ? preset.sampleDescZh : preset.sampleDescEn;
  const examplePrefix = wb.currentLang === "zh" ? "例如：" : "e.g. ";

  if (nameInput) {
    nameInput.placeholder = `${examplePrefix}${sampleName}`;
  }
  if (idInput) {
    idInput.placeholder = `${examplePrefix}${preset.sampleSlug}`;
  }
  if (descInput) {
    descInput.placeholder = `${examplePrefix}${sampleDesc}`;
  }

  if (updateSampleInputs && !wb.createProjFieldsManuallyEdited) {
    const inspectedName = wb.pendingProjectDirectoryInspection?.suggested_name;
    const inspectedId = wb.pendingProjectDirectoryInspection?.suggested_project_id;
    if (nameInput) {
      nameInput.value = inspectedName || sampleName;
    }
    if (idInput) {
      idInput.value = inspectedId || preset.sampleSlug;
    }
    if (descInput) {
      descInput.value = sampleDesc;
    }
  }

  return preset;
}
