// Leaf store for AI Assistant React islands (`AgentLaunchpadIsland`, `AgentMenusIsland`, `AgentComposerChromeIsland`).
// Pure `.ts` so legacy agent modules and `node --test` can import it without touching `.tsx`.
import { createStore } from "zustand/vanilla";
import type { ConversationMenuItem } from "./agentConversationModel.ts";
import type { AgentQuickConfirmPayload } from "./agentOnboardingModel.ts";
import type { AgentContextItem } from "./agentTypes.ts";

export interface AgentQuickConfirmView {
  isOpen: boolean;
  actionKey: string | null;
  payload: AgentQuickConfirmPayload | null;
  trigger: HTMLElement | null;
}

export interface AgentConversationMenuView {
  open: boolean;
  leftPx: number;
  topPx: number;
  items: ConversationMenuItem[];
  pendingDeleteId: string | null;
}

export interface AgentContextBarView {
  shown: Array<{ item: AgentContextItem; isNew: boolean }>;
  hiddenCount: number;
  expanded: boolean;
  empty: boolean;
  rev: number;
}

export interface AgentIntentHintView {
  mode: "ask" | "weave" | "slash";
  label: string;
  toggleable: boolean;
  title: string;
}

export interface AgentComposerPopoverView {
  mode: "slash" | "mention" | null;
  activeIndex: number;
  rev: number;
}

export interface AgentStoreState {
  pendingApproval: { actions: HTMLElement; count: number } | null;
  launchpadRev: number;
  agentQuickConfirm: AgentQuickConfirmView;
  conversationMenu: AgentConversationMenuView;
  modelSwitcherOpen: boolean;
  modelSwitcherRev: number;
  contextBar: AgentContextBarView;
  intentHint: AgentIntentHintView;
  composerPopover: AgentComposerPopoverView;
}

const initialAgentQuickConfirm: AgentQuickConfirmView = {
  isOpen: false,
  actionKey: null,
  payload: null,
  trigger: null,
};

const initialConversationMenu: AgentConversationMenuView = {
  open: false,
  leftPx: 12,
  topPx: 44,
  items: [],
  pendingDeleteId: null,
};

const initialContextBar: AgentContextBarView = {
  shown: [],
  hiddenCount: 0,
  expanded: false,
  empty: true,
  rev: 0,
};

const initialIntentHint: AgentIntentHintView = {
  mode: "ask",
  label: "",
  toggleable: false,
  title: "",
};

const initialComposerPopover: AgentComposerPopoverView = {
  mode: null,
  activeIndex: 0,
  rev: 0,
};

const initialState: AgentStoreState = {
  pendingApproval: null,
  launchpadRev: 0,
  agentQuickConfirm: { ...initialAgentQuickConfirm },
  conversationMenu: { ...initialConversationMenu },
  modelSwitcherOpen: false,
  modelSwitcherRev: 0,
  contextBar: { ...initialContextBar },
  intentHint: { ...initialIntentHint },
  composerPopover: { ...initialComposerPopover },
};

export const agentStore = createStore<AgentStoreState>(() => ({ ...initialState }));

export function bumpAgentLaunchpadRev(): void {
  agentStore.setState((s) => ({ launchpadRev: s.launchpadRev + 1 }));
}

export function setAgentQuickConfirmView(view: AgentQuickConfirmView): void {
  agentStore.setState({ agentQuickConfirm: view });
}

export function setAgentConversationMenuState(
  patch: Partial<AgentConversationMenuView>,
): void {
  agentStore.setState((s) => ({
    conversationMenu: { ...s.conversationMenu, ...patch },
  }));
}

export function dismissAgentModelMenu(): boolean {
  if (!agentStore.getState().modelSwitcherOpen) return false;
  setAgentModelSwitcherOpen(false);
  return true;
}

export function setAgentModelSwitcherOpen(open: boolean): void {
  agentStore.setState((s) => ({
    modelSwitcherOpen: open,
    modelSwitcherRev: s.modelSwitcherRev + 1,
  }));
}

export function bumpAgentModelSwitcherRev(): void {
  agentStore.setState((s) => ({ modelSwitcherRev: s.modelSwitcherRev + 1 }));
}

export function setAgentContextBarView(
  view: Omit<AgentContextBarView, "rev">,
): void {
  agentStore.setState((s) => ({
    contextBar: { ...view, rev: s.contextBar.rev + 1 },
  }));
}

export function setAgentIntentHintView(view: AgentIntentHintView): void {
  agentStore.setState({ intentHint: view });
}

export function setAgentComposerPopoverView(
  view: Omit<AgentComposerPopoverView, "rev">,
): void {
  agentStore.setState((s) => ({
    composerPopover: { ...view, rev: s.composerPopover.rev + 1 },
  }));
}

export function resetAgentStoreForTest(): void {
  agentStore.setState({
    launchpadRev: 0,
    agentQuickConfirm: { ...initialAgentQuickConfirm },
    conversationMenu: { ...initialConversationMenu },
    modelSwitcherOpen: false,
    modelSwitcherRev: 0,
    contextBar: { ...initialContextBar },
    intentHint: { ...initialIntentHint },
    composerPopover: { ...initialComposerPopover },
  });
}
