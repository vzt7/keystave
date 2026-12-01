// Leaf store for AI Assistant React islands (`AgentLaunchpadIsland`, `AgentActivityAndMenuIsland`).
// Pure `.ts` so legacy agent modules and `node --test` can import it without touching `.tsx`.
import { createStore } from "zustand/vanilla";
import type { ConversationMenuItem } from "./agentConversationModel.ts";
import type { AgentQuickConfirmPayload } from "./agentOnboardingModel.ts";

export interface ProjectRulesConfirmView {
  isOpen: boolean;
  actionKey: string | null;
  payload: AgentQuickConfirmPayload | null;
  leftPx: number;
  topPx: number;
  openAbove: boolean;
}

export interface AgentConversationMenuView {
  open: boolean;
  leftPx: number;
  topPx: number;
  items: ConversationMenuItem[];
  pendingDeleteId: string | null;
}

export interface AgentStoreState {
  launchpadRev: number;
  projectRulesConfirm: ProjectRulesConfirmView;
  activityRev: number;
  conversationMenu: AgentConversationMenuView;
  modelSwitcherOpen: boolean;
  modelSwitcherRev: number;
}

const initialProjectRulesConfirm: ProjectRulesConfirmView = {
  isOpen: false,
  actionKey: null,
  payload: null,
  leftPx: 12,
  topPx: 44,
  openAbove: false,
};

const initialConversationMenu: AgentConversationMenuView = {
  open: false,
  leftPx: 12,
  topPx: 44,
  items: [],
  pendingDeleteId: null,
};

const initialState: AgentStoreState = {
  launchpadRev: 0,
  projectRulesConfirm: { ...initialProjectRulesConfirm },
  activityRev: 0,
  conversationMenu: { ...initialConversationMenu },
  modelSwitcherOpen: false,
  modelSwitcherRev: 0,
};

export const agentStore = createStore<AgentStoreState>(() => ({ ...initialState }));

export function bumpAgentLaunchpadRev(): void {
  agentStore.setState((s) => ({ launchpadRev: s.launchpadRev + 1 }));
}

export function setProjectRulesConfirmView(view: ProjectRulesConfirmView): void {
  agentStore.setState({ projectRulesConfirm: view });
}

export function bumpAgentActivityRev(): void {
  agentStore.setState((s) => ({ activityRev: s.activityRev + 1 }));
}

export function setAgentConversationMenuState(
  patch: Partial<AgentConversationMenuView>,
): void {
  agentStore.setState((s) => ({
    conversationMenu: { ...s.conversationMenu, ...patch },
  }));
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

export function resetAgentStoreForTest(): void {
  agentStore.setState({
    launchpadRev: 0,
    projectRulesConfirm: { ...initialProjectRulesConfirm },
    activityRev: 0,
    conversationMenu: { ...initialConversationMenu },
    modelSwitcherOpen: false,
    modelSwitcherRev: 0,
  });
}
