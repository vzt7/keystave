// Bundle entry (esbuild -> dist/workbench-bundle.js). It loads browserEntry.ts, which boots the workbench
// on DOMContentLoaded, and installs the React HUD root before that event fires. browserEntry.ts never
// imports .tsx itself, so `node --test` (which cannot load .tsx) keeps importing it.
import "./browserEntry.ts";
import { installWorkbenchHooks } from "./workbench/core/hooks.ts";
import { listenForWindowRelease } from "./workbench/editor/windowRelease.ts";
import { mountHudRoot } from "./workbench/hudRoot.tsx";

installWorkbenchHooks({ mountHudRoot });
void listenForWindowRelease().catch(console.error);
