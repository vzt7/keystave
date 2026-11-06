// Opening, toggling and focusing the agent panel.
import { getAgentComposerInput } from "../core/dom.ts";
import { wb } from "../core/state.ts";
import type { RightDrawerExpandMode } from "../drawer/drawerModel.ts";
import {
  closeRightDrawer,
  expandRightDrawer,
  setRightPanelView,
  setStageMode,
  syncStageToggleButtons,
} from "../drawer/rightDrawer.ts";
import { onAgentComposerInput } from "./agentComposer.ts";
import { isAgentPanelVisible } from "./agentContext.ts";
import { setAgentSubView } from "./agentSkills.ts";
import type { AgentPanelSubView } from "./agentTypes.ts";

export function openAgentPanel(
  opts: { prefill?: string; subView?: AgentPanelSubView; mode?: RightDrawerExpandMode } = {},
) {
  expandRightDrawer({ view: "agent", mode: opts.mode });
  setAgentSubView(opts.subView ?? "chat");
  requestAnimationFrame(() => {
    const input = getAgentComposerInput();
    if (input && (opts.subView ?? "chat") === "chat") {
      if (opts.prefill !== undefined) {
        input.value = opts.prefill;
        onAgentComposerInput();
      }
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    }
  });
}

export function toggleAgentPanel() {
  if (isAgentPanelVisible()) {
    closeRightDrawer({ exitPreviewToCanvas: true });
  } else {
    openAgentPanel();
  }
}

export function toggleAgentFocusMode() {
  if (wb.activeStageMode === "preview") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  } else {
    setRightPanelView("agent");
    setStageMode("preview");
  }
  syncStageToggleButtons();
}
