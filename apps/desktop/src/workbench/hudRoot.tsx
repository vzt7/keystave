// The single React root of the HUD (docs/standards/frontend-and-canvas.md D4). <HudRoot> portals
// global Base UI overlays (<Toaster />, business dialogs, <SettingsDialog />) into #ks-react-portal
// and each migrated panel into its container in index.html.
import { type ReactNode, StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { Toaster } from "#components/ui/toast";
import { ActionConfirmDialog } from "./ui/ActionConfirmDialog.tsx";
import { AgentBranchBarIsland } from "./ui/AgentBranchBarIsland.tsx";
import { AgentComposerChromeIsland } from "./ui/AgentComposerChromeIsland.tsx";
import { AgentGuideIsland } from "./ui/AgentGuideIsland.tsx";
import { AgentLaunchpadIsland } from "./ui/AgentLaunchpadIsland.tsx";
import { AgentMenusIsland } from "./ui/AgentMenusIsland.tsx";
import { CanvasEmptyIsland } from "./ui/CanvasEmptyIsland.tsx";
import { CanvasHelpPopoverIsland } from "./ui/CanvasHelpPopoverIsland.tsx";
import { CanvasNodeDetailIsland } from "./ui/CanvasNodeDetailIsland.tsx";
import { CaptureIsland } from "./ui/CaptureIsland.tsx";
import { CreateDocDialog } from "./ui/CreateDocDialog.tsx";
import { DocHeaderPropertiesIsland } from "./ui/DocHeaderPropertiesIsland.tsx";
import { DocMutationDiffIsland } from "./ui/DocMutationDiffIsland.tsx";
import { ManualApprovalDialog } from "./ui/ManualApprovalDialog.tsx";
import { McpSelectionDialog } from "./ui/McpSelectionDialog.tsx";
import { DraftRecoveryDialog } from "./ui/DraftRecoveryDialog.tsx";
import { EntityAvatarPickerDialog } from "./ui/EntityAvatarPickerDialog.tsx";
import { FirstRunOnboardingIsland } from "./ui/FirstRunOnboardingIsland.tsx";
import { NodeInspectorDialog } from "./ui/NodeInspectorDialog.tsx";
import { OpenTargetMenuIsland } from "./ui/OpenTargetMenuIsland.tsx";
import { PluginModalHost } from "./ui/PluginModalHost.tsx";
import { CreateProjectDialog, RelocateProjectDialog } from "./ui/ProjectDialogs.tsx";
import { SettingsDialog } from "./ui/SettingsDialog.tsx";
import { SidebarDocsIsland } from "./ui/SidebarDocsIsland.tsx";
import { SidebarEntitiesIsland } from "./ui/SidebarEntitiesIsland.tsx";
import { SidebarMutationsIsland } from "./ui/SidebarMutationsIsland.tsx";
import { TimelineOverlaysIsland } from "./ui/TimelineOverlaysIsland.tsx";
import {
  CreateWhatIfDialog,
  EditWhatIfMetaDialog,
  WhatIfConfirmDialog,
  WhatIfStepDialog,
} from "./ui/WhatIfDialogs.tsx";
import { WhatIfDockIsland } from "./ui/WhatIfDockIsland.tsx";
import { WorkspaceOverlaysIsland } from "./ui/WorkspaceOverlaysIsland.tsx";

export const HUD_ROOT_ID = "ks-react-root";

export function HudRoot() {
  return (
    <>
      <Toaster />
      <PluginModalHost />
      <SidebarDocsIsland />
      <SidebarEntitiesIsland />
      <SidebarMutationsIsland />
      <TimelineOverlaysIsland />
      <WhatIfDockIsland />
      <DocMutationDiffIsland />
      <DocHeaderPropertiesIsland />
      <AgentLaunchpadIsland />
      <AgentMenusIsland />
      <AgentBranchBarIsland />
      <AgentGuideIsland />
      <AgentComposerChromeIsland />
      <CaptureIsland />
      <WorkspaceOverlaysIsland />
      <OpenTargetMenuIsland />
      <CanvasEmptyIsland />
      <CanvasHelpPopoverIsland />
      <CanvasNodeDetailIsland />
      <FirstRunOnboardingIsland />
      <SettingsDialog />
      <CreateDocDialog />
      <CreateWhatIfDialog />
      <EditWhatIfMetaDialog />
      <WhatIfConfirmDialog />
      <WhatIfStepDialog />
      <CreateProjectDialog />
      <RelocateProjectDialog />
      <NodeInspectorDialog />
      <EntityAvatarPickerDialog />
      <ActionConfirmDialog />
      <ManualApprovalDialog />
      <McpSelectionDialog />
      <DraftRecoveryDialog />
    </>
  );
}

/** Creates a root in `container` and commits `node` before returning (`flushSync`). */
export function renderRootSync(container: HTMLElement, node: ReactNode): Root {
  const root = createRoot(container);
  flushSync(() => {
    root.render(<StrictMode>{node}</StrictMode>);
  });
  return root;
}

let hudRoot: Root | null = null;

/**
 * Renders <HudRoot> into `#ks-react-root`. `mountPanels()` calls it before the legacy panels mount, and
 * the commit is synchronous, so React-owned panels exist before `wireHudControls()` registers listeners.
 */
export function mountHudRoot(): void {
  const container = document.getElementById(HUD_ROOT_ID);
  if (!container || hudRoot) return;
  hudRoot = renderRootSync(container, <HudRoot />);
  container.dataset.hudMounted = "true";
}
