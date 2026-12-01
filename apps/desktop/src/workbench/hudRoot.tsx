// The single React root of the HUD (docs/standards/frontend-and-canvas.md D4). <HudRoot> portals
// global Base UI overlays (<Toaster />) into #ks-react-portal and each migrated panel into its
// container in index.html.
import { type ReactNode, StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { Toaster } from "#components/ui/toast";
import { ActionConfirmDialog } from "./ui/ActionConfirmDialog.tsx";
import { CreateDocDialog } from "./ui/CreateDocDialog.tsx";
import { FirstRunOnboardingIsland } from "./ui/FirstRunOnboardingIsland.tsx";
import { NodeInspectorDialog } from "./ui/NodeInspectorDialog.tsx";
import { PluginModalHost } from "./ui/PluginModalHost.tsx";
import { CreateProjectDialog, RelocateProjectDialog } from "./ui/ProjectDialogs.tsx";
import { ProjectOverviewIsland } from "./ui/ProjectOverviewIsland.tsx";
import { SettingsAppUpdateIsland } from "./ui/SettingsAppUpdateIsland.tsx";
import { SettingsByokIsland } from "./ui/SettingsByokIsland.tsx";
import { SettingsCanvasThemeIsland } from "./ui/SettingsCanvasThemeIsland.tsx";
import { SettingsMcpIsland } from "./ui/SettingsMcpIsland.tsx";
import { SettingsModeLibraryIsland } from "./ui/SettingsModeLibraryIsland.tsx";
import { SettingsPluginsIsland } from "./ui/SettingsPluginsIsland.tsx";
import { CreateWhatIfDialog, WhatIfStepDialog } from "./ui/WhatIfDialogs.tsx";

export const HUD_ROOT_ID = "ks-react-root";

export function HudRoot() {
  return (
    <>
      <Toaster />
      <PluginModalHost />
      <ProjectOverviewIsland />
      <FirstRunOnboardingIsland />
      <SettingsCanvasThemeIsland />
      <SettingsModeLibraryIsland />
      <SettingsAppUpdateIsland />
      <SettingsMcpIsland />
      <SettingsByokIsland />
      <SettingsPluginsIsland />
      <CreateDocDialog />
      <CreateWhatIfDialog />
      <WhatIfStepDialog />
      <CreateProjectDialog />
      <RelocateProjectDialog />
      <NodeInspectorDialog />
      <ActionConfirmDialog />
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
