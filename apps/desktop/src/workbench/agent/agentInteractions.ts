// Agent panel DOM wiring.
import type { PiProviderKind } from "../../piAgentRuntime.ts";
import { getAgentComposerInput, showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc, callIpcResult } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { ByokProjectPolicyId, ByokScopeViewId, SettingsModalTabId } from "../core/types.ts";
import { closeRightDrawer, expandRightDrawer, syncDrawerViewSegSlider } from "../drawer/rightDrawer.ts";
import { initByokModelCombobox } from "../settings/byokModelCombobox.ts";
import { refreshByokModels, testByokConnection } from "../settings/byokProbe.ts";
import {
  closeComposerModelSwitcherPopover,
  normalizePiProvider,
  populateByokEditorFieldsFromConfig,
  renderByokModelsChips,
  renderComposerModelSwitcherPopover,
  syncByokEnableToggleUi,
  syncByokScopeViewChrome,
  syncByokSettingsAndRuntimeUi,
  syncProviderPresetCardsHighlight,
} from "../settings/byokSettings.ts";
import { openSettingsModalAtTab, setActiveSettingsTab } from "../settings/settingsModal.ts";
import { closeActiveCustomSelect } from "../toolbar/customSelect.ts";
import { computeHorizontalWheelTranslation } from "../workspaceSync.ts";
import {
  autosizeAgentComposer,
  closeAgentPopover,
  onAgentComposerInput,
  onAgentComposerKeydown,
  submitAgentPrompt,
} from "./agentComposer.ts";
import { bumpAgentFeed, detectAgentIntent } from "./agentContext.ts";
import {
  onAgentActivityClick,
  onAgentContextBarClick,
  onAgentFeedClick,
  onAgentFeedHover,
  onAgentFeedInput,
} from "./agentFeedActions.ts";
import { toggleAgentFocusMode } from "./agentPanel.ts";
import { renderAgentActivity, renderAgentIntentHint, renderAgentPanel } from "./agentRender.ts";
import { piAgentRuntime } from "./agentRuntime.ts";
import { setAgentSubView, triggerSimulatedExternalAgent } from "./agentSkills.ts";
import type { AgentPanelSubView } from "./agentTypes.ts";

export const KEYSTAVE_VAULT_PROMPT = `请帮我将当前工作区的 Keystave 知识库接入你的 MCP 工具中，并在接入后调用 MCP 工具读取当前项目上下文：

1. 自动接入 Keystave MCP 服务（stdio 模式）：
   请根据你所处的运行环境，自动执行对应的配置命令或写入配置文件（将 \`./my-vault\` 替换为包含 \`.keystave/\` 的当前工作区路径）：
   - Claude Code: 运行 \`claude mcp add keystave -- ks mcp --vault ./my-vault\`
   - DSH (DeepSeek Harness): 运行 \`dsh mcp add keystave -- ks mcp --vault ./my-vault\`
   - OpenCode: 运行 \`opencode mcp add keystave -- ks mcp --vault ./my-vault\`
   - Codex CLI: 使用 \`codex --mcp "ks mcp --vault ./my-vault"\`
   - Cursor / Pi 等配置文件客户端: 在 \`.cursor/mcp.json\` 或 \`~/.pi/agent/mcp.json\` 中写入：
     \`{ "mcpServers": { "keystave": { "command": "ks", "args": ["mcp", "--vault", "./my-vault"] } } }\`

2. 接入后立即可用的 MCP 工具（MCP 2026-07-28 协议）：
   - \`keystave_overview\`: 获取当前项目全貌、节点统计与最近变更
   - \`keystave_recall\`: 按关键词与时间切片 (\`as_of_time\`) 检索因果案例 (\`cases/*.md\`)、原则 (\`principles/*.md\`) 与随写 (\`sources/*.md\`)
   - \`keystave_upsert\`: 新增或更新带显式方向与极性的因果节点与边 (\`causes\` / \`supports\` / \`depends_on\` / \`falsifies\` / \`supersedes\`)
   - \`keystave_invalidate\`: 非破坏性证伪节点 (\`status = 'falsified'\`) 并自动将下游依赖级联标记为 \`stale\`
   - \`keystave_branch_what_if\`: 在 SQLite 沙箱分支 (\`what-if/<slug>\`) 中进行平行推演，不改动主线 \`.md\` 文件

现在请先检测当前目录的 \`.keystave/\` 路径，自动完成上述 MCP 接入，并调用 \`keystave_overview\` 向我汇报项目概况。`;

export function initAgentPanelInteractions() {
  const drawerViewSegEl =
    document.getElementById("drawer-view-seg") ??
    document.querySelector<HTMLElement>(".drawer-view-seg");

  const handleRightViewBtnActivate = (btn: HTMLElement) => {
    const viewAttr = btn.dataset.rightViewBtn;
    if (viewAttr) {
      expandRightDrawer({ view: viewAttr });
      if (
        viewAttr === "agent" &&
        wb.SNAP?.byok?.byok_configured &&
        (wb.activeStageMode === "preview" || wb.canvasDrawerState === "expanded")
      ) {
        requestAnimationFrame(() => getAgentComposerInput()?.focus());
      }
    }
  };

  if (drawerViewSegEl) {
    drawerViewSegEl.addEventListener("click", (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>(".drawer-seg-btn");
      if (!btn || !drawerViewSegEl.contains(btn)) return;
      ev.stopPropagation();
      handleRightViewBtnActivate(btn);
    });
    drawerViewSegEl.addEventListener(
      "wheel",
      (ev) => {
        const res = computeHorizontalWheelTranslation(
          ev.deltaX,
          ev.deltaY,
          drawerViewSegEl.scrollLeft,
          drawerViewSegEl.scrollWidth,
          drawerViewSegEl.clientWidth,
        );
        if (res.shouldTranslate) {
          ev.preventDefault();
          drawerViewSegEl.scrollLeft = res.nextScrollLeft;
        }
      },
      { passive: false },
    );
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => syncDrawerViewSegSlider(false));
      ro.observe(drawerViewSegEl);
    }
    if (typeof MutationObserver !== "undefined") {
      const mo = new MutationObserver(() => syncDrawerViewSegSlider(false));
      mo.observe(drawerViewSegEl, { childList: true, subtree: true, characterData: true });
    }
    requestAnimationFrame(() => syncDrawerViewSegSlider(false));
  } else {
    document.querySelectorAll<HTMLElement>("[data-right-view-btn]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        handleRightViewBtnActivate(btn);
      });
    });
  }
  document.querySelectorAll<HTMLElement>("[data-agent-subview-btn]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setAgentSubView((btn.dataset.agentSubviewBtn as AgentPanelSubView) || "chat");
    });
  });

  // Hijack Onboarding View CTAs (MCP Primary vs Optional BYOK Fallback)
  document.getElementById("agent-hijack-open-mcp-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    openSettingsModalAtTab("mcp");
  });
  document.getElementById("agent-hijack-open-byok-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    openSettingsModalAtTab("byok");
    wb.editingByokEnabled = true;
    syncByokEnableToggleUi();
  });

  // Hijack Onboarding View → Tool Tabs Switcher & Sliding Pill
  const toolTabsEl =
    document.getElementById("agent-hijack-tool-tabs") ??
    document.querySelector<HTMLElement>(".ap-hijack-tabs");
  const toolTabBtns = document.querySelectorAll<HTMLElement>(".ap-hijack-tab-btn[data-tool-tab]");
  const toolPanels = document.querySelectorAll<HTMLElement>(".ap-hijack-panel[data-tool-panel]");

  const syncHijackToolTabSlider = (scrollActiveIntoView = false) => {
    if (!toolTabsEl) return;
    const activeBtn = toolTabsEl.querySelector<HTMLElement>(".ap-hijack-tab-btn.active");
    if (!activeBtn || activeBtn.offsetWidth <= 0) return;
    toolTabsEl.style.setProperty("--hijack-tab-w", `${activeBtn.offsetWidth}px`);
    toolTabsEl.style.setProperty("--hijack-tab-x", `${activeBtn.offsetLeft}px`);
    toolTabsEl.setAttribute("data-slider-ready", "true");
    if (scrollActiveIntoView && toolTabsEl.scrollWidth > toolTabsEl.clientWidth) {
      const btnLeft = activeBtn.offsetLeft;
      const btnRight = btnLeft + activeBtn.offsetWidth;
      const viewLeft = toolTabsEl.scrollLeft;
      const viewRight = viewLeft + toolTabsEl.clientWidth;
      const pad = 8;
      if (btnLeft - pad < viewLeft) {
        toolTabsEl.scrollLeft = Math.max(0, btnLeft - pad);
      } else if (btnRight + pad > viewRight) {
        toolTabsEl.scrollLeft = Math.min(
          toolTabsEl.scrollWidth - toolTabsEl.clientWidth,
          btnRight - toolTabsEl.clientWidth + pad,
        );
      }
    }
  };

  toolTabBtns.forEach((tabBtn) => {
    tabBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const selected = tabBtn.dataset.toolTab;
      if (!selected) return;
      toolTabBtns.forEach((btn) => {
        const isActive = btn.dataset.toolTab === selected;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-selected", isActive ? "true" : "false");
      });
      toolPanels.forEach((panel) => {
        panel.classList.toggle("active", panel.dataset.toolPanel === selected);
      });
      syncHijackToolTabSlider(true);
    });
  });

  if (toolTabsEl) {
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => syncHijackToolTabSlider(false));
      ro.observe(toolTabsEl);
    }
    requestAnimationFrame(() => syncHijackToolTabSlider(false));
  }

  document.getElementById("agent-new-thread-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    wb.agentChatHistory = [];
    wb.agentPinnedContext = [];
    wb.agentDismissedContext.clear();
    piAgentRuntime.resetActiveSession();
    bumpAgentFeed();
    setAgentSubView("chat");
    renderAgentPanel();
    if (wb.SNAP?.byok?.byok_configured) {
      getAgentComposerInput()?.focus();
    }
  });
  document.getElementById("agent-focus-mode-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    toggleAgentFocusMode();
  });
  document.getElementById("agent-collapse-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    closeRightDrawer({ exitPreviewToCanvas: true });
  });

  document.getElementById("agent-context-bar")?.addEventListener("click", (ev) => onAgentContextBarClick(ev));

  const feed = document.getElementById("agent-chat-feed");
  if (feed) {
    feed.addEventListener("click", (ev) => void onAgentFeedClick(ev));
    feed.addEventListener("input", (ev) => onAgentFeedInput(ev));
    feed.addEventListener("mouseover", (ev) => onAgentFeedHover(ev, true));
    feed.addEventListener("mouseout", (ev) => onAgentFeedHover(ev, false));
  }
  document.getElementById("agent-activity-view")?.addEventListener("click", (ev) => void onAgentActivityClick(ev));

  const input = getAgentComposerInput();
  if (input) {
    input.addEventListener("input", () => onAgentComposerInput());
    input.addEventListener("keydown", (ev) => onAgentComposerKeydown(ev));
    input.addEventListener("blur", () => setTimeout(() => closeAgentPopover(), 160));
  }
  document.getElementById("agent-composer-popover")?.addEventListener("mousedown", (ev) => {
    const item = (ev.target as HTMLElement).closest<HTMLElement>("[data-pop-idx]");
    if (!item) return;
    ev.preventDefault();
    wb.agentPopoverItems[Number(item.dataset.popIdx)]?.apply();
  });
  document.getElementById("agent-intent-hint")?.addEventListener("click", () => {
    const hint = document.getElementById("agent-intent-hint");
    const inp = getAgentComposerInput();
    if (!hint || !inp || hint.getAttribute("data-toggleable") !== "true") return;
    const detected = detectAgentIntent(inp.value);
    if (detected === "slash") return;
    const current = wb.agentIntentOverride ?? detected;
    wb.agentIntentOverride = current === "weave" ? "ask" : "weave";
    renderAgentIntentHint();
    inp.focus();
  });
  document.getElementById("agent-slash-btn")?.addEventListener("click", () => {
    const inp = getAgentComposerInput();
    if (!inp || inp.disabled) return;
    inp.value = "/";
    inp.focus();
    onAgentComposerInput();
  });
  document.getElementById("agent-mention-btn")?.addEventListener("click", () => {
    const inp = getAgentComposerInput();
    if (!inp || inp.disabled) return;
    const needsSpace = inp.value.length > 0 && !/\s$/.test(inp.value);
    inp.value = `${inp.value}${needsSpace ? " " : ""}@`;
    inp.focus();
    onAgentComposerInput();
  });
  document.getElementById("agent-send-btn")?.addEventListener("click", () => {
    const inp = getAgentComposerInput();
    if (!inp || inp.disabled || !inp.value.trim()) return;
    const text = inp.value;
    inp.value = "";
    autosizeAgentComposer(inp);
    const override = wb.agentIntentOverride;
    wb.agentIntentOverride = null;
    renderAgentIntentHint();
    void submitAgentPrompt(text, override);
  });

  // Top-level 3-Tab Settings Modal Switcher (`workspace` | `byok` | `mcp`)
  document.querySelectorAll<HTMLElement>("[data-settings-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = (btn.dataset.settingsTab as SettingsModalTabId) || "workspace";
      setActiveSettingsTab(tab);
      if (tab === "byok") {
        syncByokSettingsAndRuntimeUi(true);
      }
    });
  });

  // Model Pill in Composer -> Toggles Multi-Model Switcher Popover (when BYOK active) or opens BYOK Settings
  document.getElementById("agent-model-pill")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (!wb.SNAP?.byok?.byok_configured) {
      openSettingsModalAtTab("byok");
      wb.editingByokEnabled = true;
      syncByokEnableToggleUi();
      return;
    }
    const popEl = document.getElementById("agent-model-switcher-popover");
    if (!popEl) {
      openSettingsModalAtTab("byok");
      return;
    }
    const willOpen = !popEl.classList.contains("open");
    if (willOpen) {
      renderComposerModelSwitcherPopover();
      popEl.classList.add("open");
    } else {
      popEl.classList.remove("open");
    }
  });

  document.getElementById("agent-model-switcher-popover")?.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    const target = ev.target as HTMLElement;
    const openBtn = target.closest<HTMLElement>("[data-open-byok-settings]");
    if (openBtn) {
      closeComposerModelSwitcherPopover();
      openSettingsModalAtTab("byok");
      return;
    }
    const modelBtn = target.closest<HTMLElement>("[data-switch-model]");
    if (modelBtn && wb.SNAP?.byok) {
      const chosenModel = modelBtn.dataset.switchModel?.trim();
      closeComposerModelSwitcherPopover();
      if (!chosenModel) return;
      const isProj = wb.SNAP.byok.project_override_enabled;
      const eff = wb.SNAP.byok.effective_config;
      await callIpc("configure_byok_provider", {
        scope: isProj ? "project" : "global",
        enabled: true,
        override_global: isProj,
        provider: eff.provider,
        model: chosenModel,
        models: eff.models ?? [chosenModel],
        base_url: eff.base_url,
        api_key_env: eff.api_key_env,
      });
      syncByokSettingsAndRuntimeUi(true);
      showToast(
        wb.currentLang === "zh" ? `已切换当前模型为 ${chosenModel}` : `Switched active model to ${chosenModel}`,
        "BYOK · MODEL",
      );
    }
  });

  window.addEventListener("click", () => {
    closeComposerModelSwitcherPopover();
  });

  // 2-Scope BYOK Switcher (`global` vs `project`), Enable Toggle & Multi-Model Chip Manager
  const byokOverrideCheckbox = document.getElementById(
    "settings-byok-override-checkbox",
  ) as HTMLInputElement | null;
  const byokProviderSelect = document.getElementById(
    "settings-byok-provider-select",
  ) as HTMLSelectElement | null;
  const byokModelInput = document.getElementById(
    "settings-byok-model-input",
  ) as HTMLInputElement | null;
  const byokBaseUrlInput = document.getElementById(
    "settings-byok-baseurl-input",
  ) as HTMLInputElement | null;
  const byokApiKeyInput = document.getElementById(
    "settings-byok-apikey-input",
  ) as HTMLInputElement | null;
  const byokSaveBtn = document.getElementById("settings-byok-save-btn");

  document.getElementById("byok-enabled-toggle-btn")?.addEventListener("click", async () => {
    wb.editingByokEnabled = !wb.editingByokEnabled;
    syncByokEnableToggleUi();
    const provider = normalizePiProvider(byokProviderSelect?.value);
    const model = byokModelInput?.value.trim() || wb.editingActiveModel || "qwen2.5:14b";
    if (!wb.editingByokModels.includes(model)) {
      wb.editingByokModels.unshift(model);
    }
    const base_url = byokBaseUrlInput?.value.trim() || "http://127.0.0.1:11434/v1";
    // Empty keeps the stored key (the host drops it if provider / base URL changed).
    const api_key = byokApiKeyInput?.value.trim() || undefined;
    const isProjScope = wb.activeByokScopeTab === "project" && wb.activeProjectByokPolicy === "custom";
    await callIpc("configure_byok_provider", {
      scope: isProjScope ? "project" : "global",
      enabled: wb.editingByokEnabled,
      override_global: isProjScope,
      provider,
      model,
      models: wb.editingByokModels,
      base_url,
      api_key,
    });
    syncByokSettingsAndRuntimeUi(true);
    showToast(
      wb.editingByokEnabled
        ? wb.currentLang === "zh"
          ? "已启用内置 BYOK 兜底引擎，助理对话已解锁"
          : "Built-in BYOK fallback enabled; Copilot chat unlocked"
        : wb.currentLang === "zh"
          ? "已关闭内置 BYOK 兜底，助理面板已置灰并恢复 MCP 引导"
          : "Built-in BYOK disabled; Copilot dimmed with MCP onboarding",
      "BYOK",
    );
  });

  const addModelToChipList = (rawModelId: string) => {
    const cleaned = rawModelId.trim();
    if (!cleaned) return;
    if (!wb.editingByokModels.includes(cleaned)) {
      wb.editingByokModels.push(cleaned);
    }
    wb.editingActiveModel = cleaned;
    if (byokModelInput) {
      byokModelInput.value = cleaned;
    }
    renderByokModelsChips();
  };

  document.getElementById("byok-add-model-btn")?.addEventListener("click", () => {
    addModelToChipList(byokModelInput?.value ?? "");
  });

  // One input picks from the provider's models (endpoint list, models.dev, bundled) or takes any id.
  initByokModelCombobox(addModelToChipList);

  document.getElementById("byok-models-chip-list")?.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement;
    const removeBtn = target.closest<HTMLElement>("[data-byok-model-remove]");
    if (removeBtn) {
      ev.stopPropagation();
      const rmModel = removeBtn.dataset.byokModelRemove ?? "";
      wb.editingByokModels = wb.editingByokModels.filter((m) => m !== rmModel);
      if (wb.editingByokModels.length === 0) {
        wb.editingByokModels = ["qwen2.5:14b"];
      }
      if (wb.editingActiveModel === rmModel) {
        wb.editingActiveModel = wb.editingByokModels[0];
        if (byokModelInput) byokModelInput.value = wb.editingActiveModel;
      }
      renderByokModelsChips();
      return;
    }
    const chipEl = target.closest<HTMLElement>("[data-byok-model-chip]");
    if (chipEl) {
      const m = chipEl.dataset.byokModelChip ?? "";
      if (m) {
        wb.editingActiveModel = m;
        if (byokModelInput) byokModelInput.value = m;
        renderByokModelsChips();
      }
    }
  });

  document.querySelectorAll<HTMLElement>("[data-byok-scope-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!wb.SNAP?.byok) return;
      closeActiveCustomSelect();
      const nextScope = (btn.dataset.byokScopeTab as ByokScopeViewId) || "global";
      wb.activeByokScopeTab = nextScope;
      if (nextScope === "project") {
        wb.activeProjectByokPolicy = wb.SNAP.byok.project_override_enabled ? "custom" : "inherit";
      }
      const targetCfg =
        nextScope === "global" ? wb.SNAP.byok.global_config : wb.SNAP.byok.project_config;
      populateByokEditorFieldsFromConfig(targetCfg);
      syncByokScopeViewChrome();
      void refreshByokModels({ auto: true });
    });
  });

  document.querySelectorAll<HTMLElement>("[data-byok-proj-policy]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!wb.SNAP?.byok) return;
      closeActiveCustomSelect();
      const nextPolicy = (btn.dataset.byokProjPolicy as ByokProjectPolicyId) || "inherit";
      wb.activeByokScopeTab = "project";
      wb.activeProjectByokPolicy = nextPolicy;
      if (nextPolicy === "custom") {
        populateByokEditorFieldsFromConfig(wb.SNAP.byok.project_config);
      }
      syncByokScopeViewChrome();
      if (nextPolicy === "custom") void refreshByokModels({ auto: true });
    });
  });

  document.getElementById("byok-jump-global-btn")?.addEventListener("click", () => {
    if (!wb.SNAP?.byok) return;
    wb.activeByokScopeTab = "global";
    populateByokEditorFieldsFromConfig(wb.SNAP.byok.global_config);
    syncByokScopeViewChrome();
    void refreshByokModels({ auto: true });
  });

  document.getElementById("byok-copy-from-global-btn")?.addEventListener("click", () => {
    if (!wb.SNAP?.byok) return;
    populateByokEditorFieldsFromConfig(wb.SNAP.byok.global_config);
    void refreshByokModels({ auto: true });
    showToast(
      wb.currentLang === "zh"
        ? "已将全局默认参数复制到当前项目表单"
        : "Copied Global Default parameters into project form",
      "BYOK",
    );
  });

  byokOverrideCheckbox?.addEventListener("change", () => {
    if (!wb.SNAP?.byok) return;
    if (byokOverrideCheckbox.checked) {
      wb.activeByokScopeTab = "project";
      wb.activeProjectByokPolicy = "custom";
      populateByokEditorFieldsFromConfig(wb.SNAP.byok.project_config);
    } else {
      wb.activeProjectByokPolicy = "inherit";
      populateByokEditorFieldsFromConfig(wb.SNAP.byok.global_config);
    }
    syncByokScopeViewChrome();
    void refreshByokModels({ auto: true });
  });

  const applyProviderDefaultsToInputs = (prov: PiProviderKind) => {
    syncProviderPresetCardsHighlight(prov);
    if (byokProviderSelect && byokProviderSelect.value !== prov) {
      byokProviderSelect.value = prov;
    }
    if (prov === "openai") {
      wb.editingByokModels = ["gpt-4.1", "gpt-4.1-mini", "o4-mini"];
      wb.editingActiveModel = wb.editingByokModels[0];
      if (byokBaseUrlInput) byokBaseUrlInput.value = "https://api.openai.com/v1";
    } else if (prov === "anthropic") {
      wb.editingByokModels = ["claude-sonnet-4-20250514", "claude-3-7-sonnet-latest"];
      wb.editingActiveModel = wb.editingByokModels[0];
      if (byokBaseUrlInput) byokBaseUrlInput.value = "https://api.anthropic.com";
    } else {
      // openai-compatible (Custom Base URL: Ollama / DeepSeek / OpenRouter / Magpie / vLLM)
      wb.editingByokModels = ["qwen2.5:14b", "deepseek-chat", "gpt-4.1-mini"];
      wb.editingActiveModel = wb.editingByokModels[0];
      if (byokBaseUrlInput) byokBaseUrlInput.value = "http://127.0.0.1:11434/v1";
    }
    if (byokModelInput) byokModelInput.value = wb.editingActiveModel;
    renderByokModelsChips();
  };

  document
    .querySelectorAll<HTMLElement>("#byok-provider-preset-cards [data-provider-preset]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const prov = normalizePiProvider(btn.dataset.providerPreset);
        applyProviderDefaultsToInputs(prov);
        void refreshByokModels({ prunePresetModels: true });
      });
    });

  byokProviderSelect?.addEventListener("change", () => {
    const prov = normalizePiProvider(byokProviderSelect.value);
    applyProviderDefaultsToInputs(prov);
    void refreshByokModels({ prunePresetModels: true });
  });

  // A new endpoint or key may serve other models: re-list once the field is committed.
  byokBaseUrlInput?.addEventListener("change", () => void refreshByokModels());
  byokApiKeyInput?.addEventListener("change", () => void refreshByokModels());
  document
    .getElementById("byok-fetch-models-btn")
    ?.addEventListener("click", () => void refreshByokModels({ explicit: true }));
  document
    .getElementById("byok-test-connection-btn")
    ?.addEventListener("click", () => void testByokConnection());

  byokSaveBtn?.addEventListener("click", async () => {
    const provider = normalizePiProvider(byokProviderSelect?.value);
    const typedModel = byokModelInput?.value.trim() || wb.editingActiveModel || "qwen2.5:14b";
    if (!wb.editingByokModels.includes(typedModel)) {
      wb.editingByokModels.unshift(typedModel);
    }
    wb.editingActiveModel = typedModel;
    const base_url = byokBaseUrlInput?.value.trim() || "http://127.0.0.1:11434/v1";
    // Empty keeps the stored key (the host drops it if provider / base URL changed).
    const api_key = byokApiKeyInput?.value.trim() || undefined;

    if (wb.activeByokScopeTab === "global") {
      wb.editingByokEnabled = true;
      syncByokEnableToggleUi();
      await callIpc("configure_byok_provider", {
        scope: "global",
        enabled: true,
        override_global: false,
        provider,
        model: wb.editingActiveModel,
        models: wb.editingByokModels,
        base_url,
        api_key,
      });
      syncByokSettingsAndRuntimeUi(true);
      showToast(t("settings.byokSavedGlobal"), "BYOK · GLOBAL");
      return;
    }

    const enableCustom = wb.activeProjectByokPolicy === "custom";
    if (enableCustom) {
      wb.editingByokEnabled = true;
      syncByokEnableToggleUi();
    }
    await callIpc("configure_byok_provider", {
      scope: "project",
      enabled: enableCustom ? true : Boolean(wb.SNAP?.byok?.global_config.enabled),
      override_global: enableCustom,
      provider,
      model: wb.editingActiveModel,
      models: wb.editingByokModels,
      base_url,
      api_key,
    });
    syncByokSettingsAndRuntimeUi(true);
    showToast(
      t(enableCustom ? "settings.byokSavedProject" : "settings.byokSavedInherit"),
      enableCustom ? "BYOK · PROJECT" : "BYOK · INHERIT",
    );
  });

  // Settings & Hijack View → Agent Integrations (MCP & Prompt) 1-Click Copy
  document.querySelectorAll<HTMLElement>("[data-copy-mcp]").forEach((btn) => {
    btn.onclick = async () => {
      const kind = btn.dataset.copyMcp ?? "prompt";
      let snippet = "";
      if (kind === "prompt") {
        const promptEl =
          document.getElementById("ap-hijack-prompt-snippet") ||
          document.getElementById("settings-mcp-prompt-snippet");
        snippet = promptEl?.textContent?.trim() ?? KEYSTAVE_VAULT_PROMPT;
      } else if (kind === "cursor" || kind === "pi") {
        snippet = `{ "mcpServers": { "keystave": { "command": "ks", "args": ["mcp", "--vault", "./my-vault"] } } }`;
      } else if (kind === "codex") {
        snippet = `codex --mcp "ks mcp --vault ./my-vault"`;
      } else if (kind === "dsh") {
        snippet = `dsh mcp add keystave -- ks mcp --vault ./my-vault`;
      } else if (kind === "opencode") {
        snippet = `opencode mcp add keystave -- ks mcp --vault ./my-vault`;
      } else {
        snippet = `claude mcp add keystave -- ks mcp --vault ./my-vault`;
      }
      try {
        await navigator.clipboard?.writeText(snippet);
      } catch {
        // Clipboard may be unavailable in headless environments
      }
      showToast(kind === "prompt" ? t("agent.copiedPrompt") : t("agent.copied"), kind === "prompt" ? "PROMPT" : "MCP");
    };
  });
  document.querySelectorAll<HTMLElement>("[data-sim-ext]").forEach((btn) => {
    btn.onclick = async () => {
      await triggerSimulatedExternalAgent(btn.dataset.simExt ?? "claude_code");
    };
  });
  const permissionSel = document.getElementById("settings-agent-permission-select") as HTMLSelectElement | null;
  if (permissionSel) {
    permissionSel.onchange = async () => {
      const level = permissionSel.value;
      const { error } = await callIpcResult("set_agent_permission", { level });
      if (error) {
        permissionSel.value = piAgentRuntime.getPermissionLevel();
        showToast(error, "AGENT");
        return;
      }
      piAgentRuntime.setPermissionLevel(level);
      showToast(permissionSel.selectedOptions[0]?.textContent ?? level, "AGENT");
    };
  }
  const mcpPermissionSel = document.getElementById("settings-mcp-permission-select") as HTMLSelectElement | null;
  if (mcpPermissionSel) {
    mcpPermissionSel.onchange = async () => {
      const { error } = await callIpcResult("set_mcp_permission", { level: mcpPermissionSel.value });
      if (error) {
        mcpPermissionSel.value = wb.SNAP?.mcp_permission ?? "allow_writes";
        showToast(error, "MCP");
        return;
      }
      showToast(mcpPermissionSel.selectedOptions[0]?.textContent ?? mcpPermissionSel.value, "MCP");
    };
  }
  const followSel = document.getElementById("settings-follow-select") as HTMLSelectElement | null;
  if (followSel) {
    followSel.onchange = () => {
      wb.autoFollowExternalAgent = followSel.value === "on";
      renderAgentActivity(true);
    };
  }
}
