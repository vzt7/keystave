// Late-bound hooks that let low layers (IPC, drawer shell) call up into the HUD layer.
import type { NavigationOutcome } from "../../piUserActions.ts";
import type { RuntimeSnapshot } from "./types.ts";

/** Late-bound calls from low layers up into the HUD orchestration layer (see `installWorkbenchHooks`). */
export interface OpenNodeInspectorOptions {
  mode: "create" | "edit";
  nodeId?: string;
  caseId?: string;
  branchId?: string;
  defaultKind?: string;
  defaultMaturity?: "draft" | "working" | "settled";
}

export interface WorkbenchHooks {
  /** `callIpc` hands every changed snapshot here right after it became the current snapshot. */
  onSnapshotApplied(data: RuntimeSnapshot, command: string): void;
  prepareProjectConversations(projectId: string, projectRoot: string, retiringProject?: string):
    { error: string } | { ready?: Promise<void>; release: () => void } | undefined;
  /** Finish an edit under its original project and branch before navigating away. */
  prepareEditorNavigation(
    command: string, payload: Record<string, unknown>,
  ): Promise<{ error: string } | { payload: Record<string, unknown>; release?: () => void }> | undefined;
  /** Re-renders HUD panels (`#vault-file-list`, `#project-select`, etc.) from `wb.SNAP` + `wb` state. */
  syncWorkspaceUi(): void;
  /** `setRightPanelView("agent")` re-renders the agent panel through this. */
  renderAgentPanel(): void;
  onAgentDraftRestored(input: HTMLTextAreaElement): void;
  /** Re-renders `#agent-context-bar` when canvas view state changes without creating a module cycle. */
  renderAgentContextBar(): void;
  /** `mountPanels()` renders the React HUD root through this; `main.tsx` installs it. */
  mountHudRoot(): void;
  /** Pushes latest workbench state (selection, hover, spotlight, scope, timeline, theme) to the active `canvas.view` host. */
  syncCanvasViewState(options?: { skipGraphHash?: boolean }): void;
  /** Re-syncs the bottom timeline ruler & metrics when `canvasScope` changes without importing `dock/timeline.ts`. */
  syncTimelineDock(): void;
  /** The assistant's `keystave_navigate` runs the feed's own navigation handlers through this. */
  runAgentNavigation(action: string, value: string): Promise<NavigationOutcome>;
  /** Routes single-file source-to-node extraction into the streaming AI assistant. */
  extractSourceViaAgent(opts?: {
    sourcePath?: string;
    rawExcerpt?: string;
    lineRange?: string;
  }): Promise<void>;
  /** Explicit selections can include notes that already have citations. */
  extractBatchSourcesViaAgent(opts?: { sourcePaths?: string[] }): Promise<void>;
  /** Opens `#node-inspector-modal` for structured node creation, editing, edge editing, or principle promotion. */
  openNodeInspector(opts: OpenNodeInspectorOptions): void;
  /** Pins selected nodes into the Agent composer and prefills a prompt without running a turn. */
  discussNodesWithAgent(nodeIds: readonly string[]): void;
  /** Closes open legacy menus and popovers before opening a Base UI plugin dialog. */
  closeHostPopups(): void;
  /** Opens the first-run guided Agent onboarding overlay. */
  openFirstRunOnboarding(opts?: { resetToFirstStep?: boolean; source?: "auto" | "manual" }): void;
  /** Dismisses the first-run guided Agent onboarding overlay as skipped if open. */
  dismissFirstRunOnboarding(): boolean;
  /** Refreshes dynamic text/state inside the first-run onboarding overlay (e.g. on language switch). */
  renderFirstRunOnboardingUi(options?: { syncGlobalByok?: boolean }): void;
}

export const hooks: WorkbenchHooks = {
  onSnapshotApplied: () => {},
  prepareProjectConversations: () => undefined,
  prepareEditorNavigation: () => undefined,
  syncWorkspaceUi: () => {},
  renderAgentPanel: () => {},
  onAgentDraftRestored: () => {},
  renderAgentContextBar: () => {},
  mountHudRoot: () => {},
  syncCanvasViewState: () => {},
  syncTimelineDock: () => {},
  runAgentNavigation: async () => {},
  extractSourceViaAgent: async () => {},
  extractBatchSourcesViaAgent: async () => {},
  openNodeInspector: () => {},
  discussNodesWithAgent: () => {},
  closeHostPopups: () => {},
  openFirstRunOnboarding: () => {},
  dismissFirstRunOnboarding: () => false,
  renderFirstRunOnboardingUi: () => {},
};

/**
 * IPC and the right drawer shell sit below the modules that render on top of them, so they call
 * up through these hooks instead of importing them (which would create import cycles).
 * `browserEntry.ts` installs the real implementations once, at bundle load; `main.tsx` adds
 * `mountHudRoot`, because `browserEntry.ts` must not import `.tsx` (`node --test` loads it).
 */
export function installWorkbenchHooks(impl: Partial<WorkbenchHooks>): void {
  Object.assign(hooks, impl);
}
