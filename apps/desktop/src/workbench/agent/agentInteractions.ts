// Agent panel DOM wiring.
import { getAgentComposerInput, showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { isReactOwned } from "../core/islands.ts";
import { wb } from "../core/state.ts";
import {
  expandRightDrawer,
  syncAgentSubviewSlider,
  syncDrawerViewSegSlider,
} from "../drawer/rightDrawer.ts";
import {
  closeComposerModelSwitcherPopover,
  syncByokEnableToggleUi,
  syncByokSettingsAndRuntimeUi,
  toggleComposerModelSwitcherPopover,
} from "../settings/byokSettings.ts";
import { openSettingsModalAtTab } from "../settings/settingsModal.ts";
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
import {
  isActiveAgentSessionBusy,
  renderAgentActivity,
  renderAgentIntentHint,
  renderAgentPanel,
} from "./agentRender.ts";
import { wireAgentAreaFocusTracking } from "./agentPanel.ts";
import { piAgentRuntime } from "./agentRuntime.ts";
import {
  abortActiveAgentTurn,
  closeAgentQuickConfirmPopover,
  isAgentQuickConfirmPopoverOpen,
  refreshAgentEnvironmentProbe,
  setAgentSubView,
} from "./agentSkills.ts";
import type { AgentPanelSubView } from "./agentTypes.ts";
import { buildMcpClientSnippet, resolveMcpWorkspaceVaultPath } from "../tray/trayModel.ts";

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

  // Dual-Track Launchpad (`#agent-byok-hijack-view`) is React-owned (`AgentLaunchpadIsland.tsx`);
  // only kick off the host environment probe here.
  void refreshAgentEnvironmentProbe();
  wireAgentAreaFocusTracking();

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
  window.addEventListener("click", () => closeAgentConversationMenu());
  // The menu is placed once, under its trigger; a resize would leave it stranded.
  window.addEventListener("resize", () => closeAgentConversationMenu());

  const contextBarEl = document.getElementById("agent-context-bar");
  if (contextBarEl && !isReactOwned(contextBarEl)) {
    contextBarEl.addEventListener("click", (ev) => onAgentContextBarClick(ev));
  }
  document.getElementById("agent-follow-canvas-btn")?.addEventListener("click", () => toggleAgentFollowCanvas());

  const feed = document.getElementById("agent-chat-feed");
  if (feed) {
    feed.addEventListener("click", (ev) => void onAgentFeedClick(ev));
    feed.addEventListener("input", (ev) => onAgentFeedInput(ev));
    feed.addEventListener("mouseover", (ev) => onAgentFeedHover(ev, true));
    feed.addEventListener("mouseout", (ev) => onAgentFeedHover(ev, false));
    feed.addEventListener(
      "scroll",
      () => {
        if (isAgentQuickConfirmPopoverOpen()) {
          closeAgentQuickConfirmPopover("close");
        }
      },
      { passive: true },
    );
  }
  const activityEl = document.getElementById("agent-activity-view");
  if (activityEl && !isReactOwned(activityEl)) {
    activityEl.addEventListener("click", (ev) => void onAgentActivityClick(ev));
  }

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
  const composerPopEl = document.getElementById("agent-composer-popover");
  if (composerPopEl && !isReactOwned(composerPopEl)) {
    composerPopEl.addEventListener("mousedown", (ev) => {
      const item = (ev.target as HTMLElement).closest<HTMLElement>("[data-pop-idx]");
      if (!item) return;
      ev.preventDefault();
      wb.agentPopoverItems[Number(item.dataset.popIdx)]?.apply();
    });
  }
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
    if (isActiveAgentSessionBusy()) {
      abortActiveAgentTurn();
      return;
    }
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

  // Model Pill in Composer -> Toggles Multi-Model Switcher Popover (when BYOK active) or opens BYOK Settings
  document.getElementById("agent-model-pill")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (!wb.SNAP?.byok?.byok_configured) {
      openSettingsModalAtTab("byok");
      wb.editingByokEnabled = true;
      syncByokEnableToggleUi();
      return;
    }
    toggleComposerModelSwitcherPopover();
  });

  window.addEventListener("click", () => {
    closeComposerModelSwitcherPopover();
  });

  // Hijack View → Agent Integrations (MCP & Prompt) 1-Click Copy (Settings MCP & BYOK tabs are React-owned)
  document.querySelectorAll<HTMLElement>("[data-copy-mcp]").forEach((btn) => {
    if (isReactOwned(btn)) return;
    btn.onclick = async () => {
      const kind = btn.dataset.copyMcp ?? "prompt";
      const snippet = buildMcpClientSnippet(kind);
      try {
        await navigator.clipboard?.writeText(snippet);
      } catch {
        // Clipboard may be unavailable in headless environments
      }
      showToast(kind === "prompt" ? t("agent.copiedPrompt") : t("agent.copied"), kind === "prompt" ? "PROMPT" : "MCP");
    };
  });
}
