// Leaf store for AI Assistant React islands (`AgentLaunchpadIsland`, `AgentActivityAndMenuIsland`).
// Pure `.ts` so legacy agent modules and `node --test` can import it without touching `.tsx`.
import { createStore } from "zustand/vanilla";
import type { AgentQuickConfirmPayload } from "./agentOnboardingModel.ts";

export interface ProjectRulesConfirmView {
  isOpen: boolean;
  actionKey: string | null;
  payload: AgentQuickConfirmPayload | null;
  leftPx: number;
  topPx: number;
  openAbove: boolean;
}

export interface AgentStoreState {
  launchpadRev: number;
  projectRulesConfirm: ProjectRulesConfirmView;
  activityRev: number;
  conversationMenuRev: number;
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

const initialState: AgentStoreState = {
  launchpadRev: 0,
  projectRulesConfirm: { ...initialProjectRulesConfirm },
  activityRev: 0,
  conversationMenuRev: 0,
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

export function bumpAgentConversationMenuRev(): void {
  agentStore.setState((s) => ({ conversationMenuRev: s.conversationMenuRev + 1 }));
}

export function bumpAgentModelSwitcherRev(): void {
  agentStore.setState((s) => ({ modelSwitcherRev: s.modelSwitcherRev + 1 }));
}

export function resetAgentStoreForTest(): void {
  agentStore.setState({
    launchpadRev: 0,
    projectRulesConfirm: { ...initialProjectRulesConfirm },
    activityRev: 0,
    conversationMenuRev: 0,
    modelSwitcherRev: 0,
  });
}
