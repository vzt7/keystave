// Settings: BYOK provider/model editor and runtime sync.
import { Icons } from "../../icons.ts";
import type { PiProviderKind } from "../../piAgentRuntime.ts";
import { getCatalogModelsForProvider } from "../../piAiBrowserShim.ts";
import { renderShadcnBadgeHtml } from "../../shadcnPrimitives.ts";
import { piAgentRuntime } from "../agent/agentRuntime.ts";
import { escapeHtml, getAgentComposerInput } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import type { RouterSectionSnapshot } from "../core/types.ts";
import { refreshAllCustomSelects } from "../toolbar/customSelect.ts";
import { byokDraftKey, isByokReady, resolveByokApiKeyPlaceholder } from "./byokModel.ts";

let lastSyncedProjectIdForByok = "";
let lastByokFormSignature = "";

export function normalizePiProvider(raw: string | undefined): PiProviderKind {
  if (raw === "anthropic") return "anthropic";
  if (raw === "openai") return "openai";
  return "openai-compatible";
}

export function syncProviderPresetCardsHighlight(prov: PiProviderKind) {
  document
    .querySelectorAll<HTMLElement>("#byok-provider-preset-cards [data-provider-preset]")
    .forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.providerPreset === prov);
    });
}

export function syncByokEnableToggleUi() {
  const toggleBtn = document.getElementById("byok-enabled-toggle-btn");
  const toggleLabel = document.getElementById("byok-enabled-toggle-label");
  const enabledCheckbox = document.getElementById(
    "settings-byok-enabled-checkbox",
  ) as HTMLInputElement | null;
  if (toggleBtn) {
    toggleBtn.classList.toggle("active", wb.editingByokEnabled);
    toggleBtn.classList.toggle("is-enabled", wb.editingByokEnabled);
  }
  if (toggleLabel) {
    toggleLabel.setAttribute(
      "data-i18n",
      wb.editingByokEnabled ? "settings.byokEnabledOn" : "settings.byokEnabledOff",
    );
    toggleLabel.textContent = t(
      wb.editingByokEnabled ? "settings.byokEnabledOn" : "settings.byokEnabledOff",
    );
  }
  if (enabledCheckbox) {
    enabledCheckbox.checked = wb.editingByokEnabled;
  }
}

export function renderByokModelsChips() {
  const listEl = document.getElementById("byok-models-chip-list");
  if (!listEl) return;
  if (wb.editingByokModels.length === 0) {
    wb.editingByokModels = [wb.editingActiveModel || "qwen2.5:14b"];
  }
  if (!wb.editingByokModels.includes(wb.editingActiveModel)) {
    wb.editingActiveModel = wb.editingByokModels[0];
  }
  listEl.innerHTML = wb.editingByokModels
    .map((m) => {
      const isPrimary = m === wb.editingActiveModel;
      const innerHtml = [
        `<span>${escapeHtml(m)}</span>`,
        isPrimary
          ? `<span class="ks-chip-primary-tag">${wb.currentLang === "zh" ? "当前" : "ACTIVE"}</span>`
          : "",
        wb.editingByokModels.length > 1
          ? `<button type="button" class="ks-model-chip-remove ks-chip-remove" data-byok-model-remove="${escapeHtml(m)}" aria-label="remove">×</button>`
          : "",
      ].join("");
      return renderShadcnBadgeHtml({
        labelHtml: innerHtml,
        variant: isPrimary ? "active" : "outline",
        tone: isPrimary ? "emerald" : "neutral",
        active: isPrimary,
        dot: true,
        className: "ks-model-chip",
        attrs: `data-byok-model-chip="${escapeHtml(m)}" title="${escapeHtml(m)}"`,
      });
    })
    .join("");
  // The quick-add select tags models already in the list, so it follows every chip change.
  const providerSelect = document.getElementById(
    "settings-byok-provider-select",
  ) as HTMLSelectElement | null;
  populateCatalogModelSelect(normalizePiProvider(providerSelect?.value));
  refreshAllCustomSelects();
}

function formatFriendlyProviderName(provRaw: string | undefined): string {
  const prov = normalizePiProvider(provRaw);
  if (prov === "openai") return "OpenAI";
  if (prov === "anthropic") return "Anthropic";
  return wb.currentLang === "zh" ? "OpenAI 兼容服务" : "OpenAI-Compatible";
}

/**
 * Fills the quick-add select (and the model input's type-ahead) with the models the provider
 * listed for the form's current endpoint, or with the bundled catalog until a list is fetched.
 */
export function populateCatalogModelSelect(prov: PiProviderKind) {
  const catalogSelect = document.getElementById(
    "byok-catalog-model-select",
  ) as HTMLSelectElement | null;
  if (!catalogSelect) return;
  const remote = currentRemoteByokModels(prov);
  const entries = remote
    ? remote.map((id) => ({ id, reasoning: false }))
    : getCatalogModelsForProvider(prov);
  const placeholder = remote
    ? wb.currentLang === "zh"
      ? `从服务商的 ${remote.length} 个模型中选择…`
      : `Pick from ${remote.length} provider models…`
    : wb.currentLang === "zh"
      ? "从常用模型快速添加…"
      : "Quick-add a popular model…";
  const reasoningTag = wb.currentLang === "zh" ? " · 深度推理" : " · Reasoning";
  const addedTag = wb.currentLang === "zh" ? " · 已添加" : " · Added";
  catalogSelect.innerHTML = [
    `<option value="">${escapeHtml(placeholder)}</option>`,
    ...entries.map((entry) => {
      const tags = `${entry.reasoning ? reasoningTag : ""}${wb.editingByokModels.includes(entry.id) ? addedTag : ""}`;
      return `<option value="${escapeHtml(entry.id)}">${escapeHtml(entry.id)}${tags}</option>`;
    }),
  ].join("");
  catalogSelect.value = "";

  const suggestions = document.getElementById("byok-remote-models-list");
  if (suggestions) {
    suggestions.innerHTML = (remote ?? [])
      .map((id) => `<option value="${escapeHtml(id)}"></option>`)
      .join("");
  }
}

/** The fetched model list, if it was fetched for the endpoint the form shows right now. */
function currentRemoteByokModels(prov: PiProviderKind): string[] | null {
  const baseUrl =
    (document.getElementById("settings-byok-baseurl-input") as HTMLInputElement | null)?.value ?? "";
  const scope =
    wb.activeByokScopeTab === "project" && wb.activeProjectByokPolicy === "custom" ? "project" : "global";
  const cached = wb.byokRemoteModels;
  return cached && cached.key === byokDraftKey(scope, prov, baseUrl) ? cached.models : null;
}

export function populateByokEditorFieldsFromConfig(cfg: RouterSectionSnapshot) {
  const prov = normalizePiProvider(cfg.provider);
  const providerSelect = document.getElementById(
    "settings-byok-provider-select",
  ) as HTMLSelectElement | null;
  const modelInput = document.getElementById("settings-byok-model-input") as HTMLInputElement | null;
  const baseUrlInput = document.getElementById(
    "settings-byok-baseurl-input",
  ) as HTMLInputElement | null;
  const apiKeyInput = document.getElementById(
    "settings-byok-apikey-input",
  ) as HTMLInputElement | null;

  wb.editingByokEnabled = Boolean(cfg.enabled);
  const rawModels = Array.isArray(cfg.models) && cfg.models.length > 0 ? [...cfg.models] : [];
  const primaryModel = (cfg.model || rawModels[0] || "qwen2.5:14b").trim();
  if (!rawModels.includes(primaryModel)) {
    rawModels.unshift(primaryModel);
  }
  wb.editingByokModels = rawModels;
  wb.editingActiveModel = primaryModel;

  if (providerSelect) providerSelect.value = prov;
  if (modelInput) modelInput.value = wb.editingActiveModel;
  if (baseUrlInput) baseUrlInput.value = cfg.base_url || "http://127.0.0.1:11434/v1";
  if (apiKeyInput) {
    apiKeyInput.value = "";
    apiKeyInput.dataset.defaultPlaceholder ??= apiKeyInput.placeholder;
    apiKeyInput.placeholder = resolveByokApiKeyPlaceholder(
      cfg,
      wb.currentLang,
      apiKeyInput.dataset.defaultPlaceholder,
    );
  }

  syncByokEnableToggleUi();
  renderByokModelsChips();
  syncProviderPresetCardsHighlight(prov);
}

export function syncByokScopeViewChrome() {
  if (!wb.SNAP?.byok) return;
  const byok = wb.SNAP.byok;
  const isProjActiveInBackend = byok.project_override_enabled;
  const isGlobalTab = wb.activeByokScopeTab === "global";
  const showInheritCard = !isGlobalTab && wb.activeProjectByokPolicy === "inherit";
  const showEditorCard = isGlobalTab || wb.activeProjectByokPolicy === "custom";

  const modal = document.getElementById("ks-settings-modal");
  modal?.setAttribute("data-byok-scope-view", wb.activeByokScopeTab);

  document.querySelectorAll<HTMLElement>("[data-byok-scope-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.byokScopeTab === wb.activeByokScopeTab);
  });

  document.querySelectorAll<HTMLElement>("[data-byok-proj-policy]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.byokProjPolicy === wb.activeProjectByokPolicy);
  });

  const overrideCheckbox = document.getElementById(
    "settings-byok-override-checkbox",
  ) as HTMLInputElement | null;
  if (overrideCheckbox) {
    overrideCheckbox.checked = !isGlobalTab && wb.activeProjectByokPolicy === "custom";
  }

  const policyBar = document.getElementById("byok-project-policy-bar");
  const inheritedCard = document.getElementById("byok-project-inherited-card");
  const editorCard = document.getElementById("byok-endpoint-editor-card");
  const copyFromGlobalBtn = document.getElementById("byok-copy-from-global-btn");
  const editorScopeTitle = document.getElementById("byok-editor-scope-title");
  const targetFileCode = document.getElementById("byok-target-file-code");
  const saveLabel = document.getElementById("settings-byok-save-label");
  const inheritNote = document.getElementById("byok-inherited-status-note");

  if (policyBar) policyBar.style.display = isGlobalTab ? "none" : "flex";
  if (inheritedCard) inheritedCard.style.display = showInheritCard ? "flex" : "none";
  if (editorCard) editorCard.style.display = showEditorCard ? "flex" : "none";
  if (copyFromGlobalBtn) {
    copyFromGlobalBtn.style.display =
      !isGlobalTab && wb.activeProjectByokPolicy === "custom" ? "inline-flex" : "none";
  }

  if (editorScopeTitle) {
    editorScopeTitle.textContent = isGlobalTab
      ? wb.currentLang === "zh"
        ? "服务商与模型参数（对所有项目默认生效）"
        : "Provider & Model Settings (Default for all projects)"
      : wb.currentLang === "zh"
        ? `当前项目专属设置（仅对 ${wb.SNAP.active_project_id} 生效）`
        : `Custom Settings for Project (${wb.SNAP.active_project_id})`;
  }

  if (targetFileCode) {
    targetFileCode.textContent = isGlobalTab
      ? ".keystave/config.toml"
      : `${wb.SNAP.active_project_id}/.keystave/config.toml`;
  }

  if (saveLabel) {
    if (isGlobalTab) {
      saveLabel.textContent = t("settings.byokSaveBtn");
    } else if (wb.activeProjectByokPolicy === "custom") {
      saveLabel.textContent = t("settings.byokSaveProjectBtn");
    } else {
      saveLabel.textContent = t("settings.byokApplyInheritBtn");
    }
  }

  if (inheritNote) {
    const pendingRevert = isProjActiveInBackend && wb.activeProjectByokPolicy === "inherit";
    inheritNote.classList.toggle("is-pending-revert", pendingRevert);
    if (pendingRevert) {
      inheritNote.textContent =
        wb.currentLang === "zh"
          ? `当前项目原本使用了独立设置。点击下方「恢复使用全局默认」即可立即恢复为全局默认模型。`
          : `This project currently uses custom settings. Click "${t("settings.byokApplyInheritBtn")}" below to switch back to the global default.`;
    } else {
      inheritNote.textContent =
        wb.currentLang === "zh"
          ? "当前项目直接沿用全局默认设置。如需为这个项目单独指定其他服务商或模型，请点击上方「为此项目单独设置」。"
          : "This project uses your Global Default model settings. To set a different model just for this project, select 'Custom for This Project' above.";
    }
  }
}

export function renderComposerModelSwitcherPopover() {
  const popEl = document.getElementById("agent-model-switcher-popover");
  if (!popEl || !wb.SNAP?.byok) return;
  const eff = wb.SNAP.byok.effective_config;
  const models =
    Array.isArray(eff.models) && eff.models.length > 0 ? eff.models : [eff.model || "qwen2.5:14b"];
  const headerText =
    wb.currentLang === "zh"
      ? "切换当前对话模型"
      : "SWITCH ACTIVE MODEL";
  const settingsBtnText =
    wb.currentLang === "zh"
      ? "管理模型与连接设置…"
      : "Manage Models & Connections…";

  popEl.innerHTML = `
    <div class="ap-model-switcher-head">${escapeHtml(headerText)}</div>
    ${models
      .map(
        (m) => `<button type="button" class="ap-model-switcher-item ${m === eff.model ? "active" : ""}" data-switch-model="${escapeHtml(m)}">
          <span>${escapeHtml(m)}</span>
          <span class="ap-ms-provider">${escapeHtml(formatFriendlyProviderName(eff.provider))}</span>
        </button>`,
      )
      .join("")}
    <button type="button" class="ap-model-switcher-footer-btn" data-open-byok-settings="true">
      ${Icons.sliders}<span>${escapeHtml(settingsBtnText)}</span>
    </button>
  `;
}

export function closeComposerModelSwitcherPopover() {
  document.getElementById("agent-model-switcher-popover")?.classList.remove("open");
}

export function syncByokSettingsAndRuntimeUi(forceForm = false) {
  if (!wb.SNAP?.byok) return;
  const byok = wb.SNAP.byok;
  const eff = byok.effective_config;
  const globalCfg = byok.global_config;
  const projCfg = byok.project_config;
  const isProj = byok.project_override_enabled;
  const isByokConfigured = isByokReady(byok);
  const providerKind = normalizePiProvider(eff.provider);

  if (lastSyncedProjectIdForByok !== wb.SNAP.active_project_id) {
    lastSyncedProjectIdForByok = wb.SNAP.active_project_id;
    wb.activeProjectByokPolicy = isProj ? "custom" : "inherit";
  }

  const hasStoredApiKey = Boolean(eff.api_key_set);

  piAgentRuntime.setEndpointConfig({
    enabled: isByokConfigured,
    provider: providerKind,
    modelId: eff.model || "qwen2.5:14b",
    models: Array.isArray(eff.models) && eff.models.length > 0 ? eff.models : [eff.model || "qwen2.5:14b"],
    baseUrl: eff.base_url || "http://127.0.0.1:11434/v1",
    apiKeyEnv: eff.api_key_env || "OPENAI_API_KEY",
    scope: isProj ? "project" : "global",
    apiKeySet: eff.api_key_available ?? hasStoredApiKey,
  });

  // Sync dimmed / hijack state (`data-byok-ready="true" | "false"`) on AI Assistant & entry triggers
  const readyAttr = isByokConfigured ? "true" : "false";
  document.getElementById("agent-panel-view")?.setAttribute("data-byok-ready", readyAttr);
  document
    .querySelectorAll<HTMLElement>('[data-right-view-btn="agent"]')
    .forEach((btn) => btn.setAttribute("data-byok-ready", readyAttr));
  document.getElementById("open-cmdk-btn")?.setAttribute("data-byok-ready", readyAttr);

  const composerInput = getAgentComposerInput();
  if (composerInput) {
    composerInput.disabled = !isByokConfigured;
  }
  const sendBtn = document.getElementById("agent-send-btn") as HTMLButtonElement | null;
  if (sendBtn) {
    sendBtn.disabled = !isByokConfigured;
  }

  const aiConvertBtnEl = document.getElementById("ai-convert-sources-btn") as HTMLButtonElement | null;
  if (aiConvertBtnEl) {
    aiConvertBtnEl.disabled = !isByokConfigured;
    aiConvertBtnEl.setAttribute("data-byok-ready", readyAttr);
    aiConvertBtnEl.setAttribute("aria-disabled", isByokConfigured ? "false" : "true");
    aiConvertBtnEl.title = isByokConfigured
      ? wb.currentLang === "zh"
        ? "使用 AI 自动将源文件 (sources/*.md) 转化为结构化卷宗 (cases/*.md)"
        : "Auto-convert source notes (sources/*.md) into structured cases (cases/*.md)"
      : wb.currentLang === "zh"
        ? "请先配置内置 AI 模型 (BYOK) 后使用 AI 转化"
        : "Configure built-in AI model (BYOK) before using AI Convert";
    if (!isByokConfigured) {
      document.getElementById("ai-convert-confirm-popover")?.classList.remove("visible");
      const pop = document.getElementById("ai-convert-confirm-popover");
      if (pop) {
        pop.hidden = true;
        pop.setAttribute("data-confirm-open", "false");
      }
      aiConvertBtnEl.removeAttribute("data-confirm-active");
      aiConvertBtnEl.setAttribute("aria-expanded", "false");
    }
  }

  const friendlyEffProvider = formatFriendlyProviderName(eff.provider);

  const pillLabel = document.getElementById("agent-model-pill-label");
  if (pillLabel) {
    const modelCount = Array.isArray(eff.models) ? eff.models.length : 1;
    pillLabel.textContent = isByokConfigured
      ? `${ eff.model }${modelCount > 1 ? ` (+${modelCount - 1})` : ""}`
      : wb.currentLang === "zh"
        ? "未开启内置模型"
        : "Built-in Model Off";
  }
  const pillScope = document.getElementById("agent-model-scope-tag");
  if (pillScope) {
    pillScope.textContent = !isByokConfigured
      ? "MCP"
      : isProj
        ? wb.currentLang === "zh"
          ? "项目"
          : "PROJECT"
        : wb.currentLang === "zh"
          ? "全局"
          : "GLOBAL";
    pillScope.classList.toggle("is-project", isByokConfigured && isProj);
  }

  const effDot = document.getElementById("byok-effective-dot");
  if (effDot) {
    effDot.classList.toggle("is-unconfigured", !isByokConfigured);
    effDot.classList.toggle("is-disabled", !isByokConfigured);
    effDot.classList.toggle("is-project", isByokConfigured && isProj);
  }
  const effRouteSummary = document.getElementById("byok-effective-route-summary");
  if (effRouteSummary) {
    const extraCount = Array.isArray(eff.models) && eff.models.length > 1 ? ` (+${eff.models.length - 1})` : "";
    effRouteSummary.textContent = isByokConfigured
      ? `${friendlyEffProvider} · ${eff.model}${extraCount}`
      : wb.currentLang === "zh"
        ? "内置 AI 对话助手（当前未开启）"
        : "Built-in AI Chat (Currently Off)";
  }
  const effUrlSummary = document.getElementById("byok-effective-url-summary");
  if (effUrlSummary) {
    effUrlSummary.textContent = isByokConfigured
      ? eff.base_url
      : wb.currentLang === "zh"
        ? "如果你没有使用 Claude Code 或 Cursor 等外部工具，可在此开启内置对话模型"
        : "Enable a built-in model here if you aren't connecting an external tool via MCP";
  }

  const badgeEl = document.getElementById("settings-byok-effective-badge");
  if (badgeEl) {
    badgeEl.classList.toggle("is-unconfigured", !isByokConfigured);
    badgeEl.classList.toggle("is-disabled", !isByokConfigured);
    badgeEl.classList.toggle("is-project", isByokConfigured && isProj);
    badgeEl.textContent = !isByokConfigured
      ? wb.currentLang === "zh"
        ? "未开启"
        : "Off"
      : isProj
        ? wb.currentLang === "zh"
          ? "当前项目专属"
          : "Project Custom"
        : wb.currentLang === "zh"
          ? "全局生效"
          : "Active";
  }

  const envStatusEl = document.getElementById("settings-byok-env-status");
  if (envStatusEl) {
    const hasKey = hasStoredApiKey || byok.api_key_env_present;
    envStatusEl.classList.toggle("is-ready", isByokConfigured && hasKey);
    envStatusEl.textContent = hasStoredApiKey
      ? wb.currentLang === "zh"
        ? "已填写密钥"
        : "Key Configured"
      : wb.currentLang === "zh"
        ? "未填写密钥"
        : "No Key Set";
  }

  // Update 2-Scope Switcher Cards & Read-Only Inherited Snapshot Card
  const globalTabSummary = document.getElementById("byok-scope-global-summary");
  if (globalTabSummary) {
    const gModelsCount = Array.isArray(globalCfg.models) ? globalCfg.models.length : 1;
    globalTabSummary.textContent =
      wb.currentLang === "zh"
        ? `${formatFriendlyProviderName(globalCfg.provider)} · ${globalCfg.model} (${gModelsCount})`
        : `${formatFriendlyProviderName(globalCfg.provider)} · ${globalCfg.model} (${gModelsCount})`;
  }
  const projTabId = document.getElementById("byok-scope-project-id");
  if (projTabId) {
    projTabId.textContent = wb.SNAP.active_project_id;
  }
  const projTabTag = document.getElementById("byok-scope-project-tag");
  if (projTabTag) {
    projTabTag.classList.toggle("is-project", isProj);
    projTabTag.textContent = isProj
      ? wb.currentLang === "zh"
        ? "独立设置"
        : "Custom"
      : wb.currentLang === "zh"
        ? "使用全局"
        : "Global";
  }
  const projTabSummary = document.getElementById("byok-scope-project-summary");
  if (projTabSummary) {
    projTabSummary.textContent = isProj
      ? `${formatFriendlyProviderName(projCfg.provider)} · ${projCfg.model}`
      : `${formatFriendlyProviderName(globalCfg.provider)} · ${globalCfg.model}`;
  }

  const inhProv = document.getElementById("byok-inherit-val-provider");
  const inhModel = document.getElementById("byok-inherit-val-model");
  const inhUrl = document.getElementById("byok-inherit-val-url");
  const inhEnv = document.getElementById("byok-inherit-val-env");
  if (inhProv) inhProv.textContent = formatFriendlyProviderName(globalCfg.provider);
  if (inhModel) {
    inhModel.textContent =
      Array.isArray(globalCfg.models) && globalCfg.models.length > 0
        ? globalCfg.models.join(", ")
        : globalCfg.model;
  }
  if (inhUrl) inhUrl.textContent = globalCfg.base_url;
  if (inhEnv) {
    inhEnv.textContent = globalCfg.api_key_set
      ? wb.currentLang === "zh"
        ? "已配置密钥"
        : "API Key Set"
      : wb.currentLang === "zh"
        ? "未填写（本地免密服务可留空）"
        : "Empty (Local / Keyless)";
  }

  syncByokScopeViewChrome();

  const gModelsSig = Array.isArray(globalCfg.models) ? globalCfg.models.join(",") : globalCfg.model;
  const pModelsSig = Array.isArray(projCfg.models) ? projCfg.models.join(",") : projCfg.model;
  const sig = `${wb.SNAP.active_project_id}|${wb.activeByokScopeTab}|${isProj}|${isByokConfigured}|${globalCfg.enabled}|${globalCfg.provider}|${globalCfg.model}|${gModelsSig}|${globalCfg.base_url}|${globalCfg.api_key_hint ?? ""}|${projCfg.enabled}|${projCfg.provider}|${projCfg.model}|${pModelsSig}|${projCfg.base_url}|${projCfg.api_key_hint ?? ""}`;
  if (!forceForm && sig === lastByokFormSignature) return;
  lastByokFormSignature = sig;

  const targetCfg = wb.activeByokScopeTab === "global" ? globalCfg : projCfg;
  populateByokEditorFieldsFromConfig(targetCfg);
}
