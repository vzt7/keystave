// Agent panel DOM wiring.
import type { PiProviderKind } from "../../piAgentRuntime.ts";
import { getAgentComposerInput, showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc, callIpcResult } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { ByokProjectPolicyId, ByokScopeViewId, SettingsModalTabId } from "../core/types.ts";
import {
  expandRightDrawer,
  syncAgentSubviewSlider,
  syncDrawerViewSegSlider,
} from "../drawer/rightDrawer.ts";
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
import { detectAgentIntent } from "./agentContext.ts";
import {
  closeAgentConversationMenu,
  onAgentConversationMenuClick,
  onAgentConversationMenuKeydown,
  onAgentConversationSearchInput,
  startAgentConversation,
  toggleAgentConversationMenu,
} from "./agentConversations.ts";
import {
  onAgentActivityClick,
  onAgentContextBarClick,
  onAgentFeedClick,
  onAgentFeedHover,
  onAgentFeedInput,
  toggleAgentFollowCanvas,
} from "./agentFeedActions.ts";
import { renderAgentActivity, renderAgentIntentHint, renderAgentLaunchpadDynamicUi, renderAgentPanel } from "./agentRender.ts";
import { piAgentRuntime } from "./agentRuntime.ts";
import {
  copyExternalMcpOnboardPrompt,
  refreshAgentEnvironmentProbe,
  requestEnableLocalModelWithPopover,
  requestWriteProjectRulesWithPopover,
  setAgentSubView,
} from "./agentSkills.ts";
import type { AgentPanelSubView } from "./agentTypes.ts";
import { buildMcpClientSnippet, resolveMcpCopyText, resolveMcpWorkspaceVaultPath } from "../tray/trayModel.ts";

export { buildMcpClientSnippet, resolveMcpWorkspaceVaultPath };

export const KEYSTAVE_VAULT_PROMPT = buildMcpClientSnippet("prompt");

export function initAgentPanelInteractions() {
  const drawerViewSegEl =
    document.getElementById("drawer-view-seg") ??
    document.querySelector<HTMLElement>(".drawer-view-seg");

  const handleRightViewBtnActivate = (btn: HTMLElement) => {
    const viewAttr = btn.dataset.rightViewBtn;
    // Switching to the assistant never focuses the composer: focus would open it and shift the
    // feed the user had scrolled to. Clicking the composer (or Cmd+J) focuses it.
    if (viewAttr) expandRightDrawer({ view: viewAttr });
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
  const subviewSegEl = document.getElementById("agent-subview-seg");
  if (subviewSegEl) {
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => syncAgentSubviewSlider());
      ro.observe(subviewSegEl);
    }
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => syncAgentSubviewSlider());
    }
  }

  // Dual-Track Launchpad: Track A (Inline Built-in Agent quick-setup) + Track B (External MCP + 1-click rules)
  document.getElementById("agent-hijack-open-byok-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    openSettingsModalAtTab("byok");
    wb.editingByokEnabled = true;
    syncByokEnableToggleUi();
  });

  const quickBaseUrlInput = document.getElementById("agent-quick-baseurl-input") as HTMLInputElement | null;
  const quickApiKeyInput = document.getElementById("agent-quick-apikey-input") as HTMLInputElement | null;
  const quickModelInput = document.getElementById("agent-quick-model-input") as HTMLInputElement | null;
  const quickStatusEl = document.getElementById("agent-quick-status");
  let quickProvider: PiProviderKind = "openai-compatible";

  const quickProviderRowEl = document.getElementById("agent-quick-provider-row");
  const applyQuickProviderPreset = (prov: PiProviderKind) => {
    quickProvider = prov;
    quickProviderRowEl?.setAttribute("data-active-quick-provider", prov);
    document.querySelectorAll<HTMLElement>("[data-quick-provider]").forEach((btn) => {
      const isActive = btn.dataset.quickProvider === prov;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-selected", isActive ? "true" : "false");
    });
    if (prov === "openai") {
      if (quickBaseUrlInput) quickBaseUrlInput.value = "https://api.openai.com/v1";
      if (quickModelInput) quickModelInput.value = "gpt-4.1";
    } else if (prov === "anthropic") {
      if (quickBaseUrlInput) quickBaseUrlInput.value = "https://api.anthropic.com";
      if (quickModelInput) quickModelInput.value = "claude-sonnet-4-20250514";
    } else {
      if (quickBaseUrlInput) quickBaseUrlInput.value = "http://127.0.0.1:11434/v1";
      if (quickModelInput) quickModelInput.value = "qwen2.5:14b";
    }
    if (quickStatusEl) {
      const envHit = wb.agentEnvProbe?.env_keys.find((k) => k.provider === prov && k.present);
      quickStatusEl.removeAttribute("data-state");
      quickStatusEl.textContent = envHit
        ? t("agent.quickEnvHint").replace("{env}", envHit.env_var)
        : "";
    }
  };

  document.querySelectorAll<HTMLElement>("[data-quick-provider]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      applyQuickProviderPreset(normalizePiProvider(btn.dataset.quickProvider));
    });
  });

  const activateBuiltInAgentQuick = async (params: {
    provider: PiProviderKind;
    baseUrl: string;
    model: string;
    apiKey?: string;
  }) => {
    const cleanModel = params.model.trim() || "qwen2.5:14b";
    const cleanUrl = params.baseUrl.trim() || "http://127.0.0.1:11434/v1";
    if (quickStatusEl) {
      quickStatusEl.removeAttribute("data-state");
      quickStatusEl.textContent = t("agent.quickEnabling");
    }
    const { error } = await callIpcResult("configure_byok_provider", {
      scope: "global",
      enabled: true,
      override_global: false,
      provider: params.provider,
      model: cleanModel,
      models: [cleanModel],
      base_url: cleanUrl,
      api_key: params.apiKey?.trim() || undefined,
    });
    if (error) {
      if (quickStatusEl) {
        quickStatusEl.setAttribute("data-state", "error");
        quickStatusEl.textContent = error;
      }
      showToast(error, "AGENT");
      return;
    }
    if (quickApiKeyInput) quickApiKeyInput.value = "";
    if (quickStatusEl) {
      quickStatusEl.setAttribute("data-state", "ok");
      quickStatusEl.textContent = "";
    }
    syncByokSettingsAndRuntimeUi(true);
    renderAgentPanel();
    showToast(t("agent.quickEnabledToast"), "AGENT");
  };

  document.getElementById("agent-quick-enable-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    void activateBuiltInAgentQuick({
      provider: quickProvider,
      baseUrl: quickBaseUrlInput?.value ?? "http://127.0.0.1:11434/v1",
      model: quickModelInput?.value ?? "qwen2.5:14b",
      apiKey: quickApiKeyInput?.value,
    });
  });

  document.getElementById("agent-launchpad-local-detect")?.addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-quick-local-enable]");
    if (!btn) return;
    ev.stopPropagation();
    const baseUrl = btn.dataset.localBaseUrl || "http://127.0.0.1:11434/v1";
    const model = btn.dataset.localModel || "qwen2.5:14b";
    const runtimeLabel = btn.dataset.localRuntime || "Ollama";
    requestEnableLocalModelWithPopover(btn, { runtimeLabel, baseUrl, model }, () =>
      activateBuiltInAgentQuick({
        provider: "openai-compatible",
        baseUrl,
        model,
      }),
    );
  });

  document.querySelectorAll<HTMLElement>("[data-write-project-rules]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const target = btn.dataset.writeProjectRules ?? "";
      if (target) requestWriteProjectRulesWithPopover(btn, target);
    });
  });

  document.getElementById("agent-copy-onboard-prompt-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    void copyExternalMcpOnboardPrompt();
  });

  document.getElementById("agent-open-activity-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setAgentSubView("activity");
  });

  renderAgentLaunchpadDynamicUi();
  void refreshAgentEnvironmentProbe();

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
    toolTabsEl.addEventListener(
      "wheel",
      (ev) => {
        const res = computeHorizontalWheelTranslation(
          ev.deltaX,
          ev.deltaY,
          toolTabsEl.scrollLeft,
          toolTabsEl.scrollWidth,
          toolTabsEl.clientWidth,
        );
        if (res.shouldTranslate) {
          ev.preventDefault();
          toolTabsEl.scrollLeft = res.nextScrollLeft;
        }
      },
      { passive: false },
    );
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => syncHijackToolTabSlider(false));
      ro.observe(toolTabsEl);
    }
    if (typeof MutationObserver !== "undefined") {
      const mo = new MutationObserver(() => syncHijackToolTabSlider(false));
      mo.observe(toolTabsEl, { childList: true, subtree: true, characterData: true });
    }
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => syncHijackToolTabSlider(false));
    }
  }

  // Conversations (`#agent-conversation-bar`): a new one from the bar or the menu; the menu
  // lists, switches and deletes.
  document.getElementById("agent-conv-new-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (!startAgentConversation()) return;
    setAgentSubView("chat");
    renderAgentPanel();
    if (wb.SNAP?.byok?.byok_configured) {
      getAgentComposerInput()?.focus();
    }
  });
  document.getElementById("agent-conversations-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    toggleAgentConversationMenu();
  });
  const conversationMenu = document.getElementById("agent-conversation-menu");
  conversationMenu?.addEventListener("click", (ev) => {
    onAgentConversationMenuClick(ev);
    setAgentSubView("chat");
  });
  conversationMenu?.addEventListener("keydown", (ev) => onAgentConversationMenuKeydown(ev));
  conversationMenu?.addEventListener("input", () => onAgentConversationSearchInput());
  window.addEventListener("click", () => closeAgentConversationMenu());
  // The menu is placed once, under its trigger; a resize would leave it stranded.
  window.addEventListener("resize", () => closeAgentConversationMenu());

  document.getElementById("agent-context-bar")?.addEventListener("click", (ev) => onAgentContextBarClick(ev));
  document.getElementById("agent-follow-canvas-btn")?.addEventListener("click", () => toggleAgentFollowCanvas());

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
    input.addEventListener("blur", (ev) => {
      // Focus moving into the composer itself (a popover field, the model switcher) keeps it open.
      const next = ev.relatedTarget as Node | null;
      const composer = input.closest(".ap-composer");
      autosizeAgentComposer(input, !!next && !!composer?.contains(next));
      // The input may have taken focus back by then (a composer button reopened a popover).
      setTimeout(() => {
        if (document.activeElement !== input) closeAgentPopover();
      }, 160);
    });
    // Focus opens the box to about three lines; blur folds an empty box back to one line.
    input.addEventListener("focus", () => autosizeAgentComposer(input, true));
  }
  // Pressing a composer button (`/`, `@`, intent hint, model pill, send, popover rows) must not
  // blur the input: the blur would fold the box mid-click, shift the button out from under the
  // pointer and close the popover the click is about to open.
  document.querySelector(".ap-composer")?.addEventListener("mousedown", (ev) => {
    const target = ev.target as HTMLElement;
    if (target.closest("textarea, input, select, [contenteditable='true']")) return;
    if (document.activeElement === input) ev.preventDefault();
  });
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
          ? "已启用内置 Agent，可以直接开始对话"
          : "Built-in Agent enabled; Chat is ready"
        : wb.currentLang === "zh"
          ? "已关闭内置 Agent，返回 Agent 接入启动台"
          : "Built-in Agent disabled; showing Agent setup launchpad",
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
      const snippet = resolveMcpCopyText(kind, wb.SNAP);
      try {
        await navigator.clipboard?.writeText(snippet);
      } catch {
        // Clipboard may be unavailable in headless environments
      }
      if (kind === "rules") showToast(t("agent.copiedRules"), "RULES");
      else showToast(kind === "prompt" ? t("agent.copiedPrompt") : t("agent.copied"), kind === "prompt" ? "PROMPT" : "MCP");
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
