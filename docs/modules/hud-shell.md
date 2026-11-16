# HUD Shell

- **Owns**: [`apps/desktop/index.html`](../../apps/desktop/index.html); in `apps/desktop/src/`, everything no other doc owns: `main.tsx`, `browserEntry.ts`, `index.ts`, `types.ts`, `entityAvatar.ts`, `lib/portal.ts`, `lib/toast.ts`, `lib/localDate.ts`, and in `workbench/`: `core/` (except `ipc.ts`), `sidebar/`, `overview/`, `project/` (except `projectModes.ts`), the settings shell and updater (`settings/settingsControls.ts`, `settings/settingsModal.ts`, `settings/appUpdater.ts`, `settings/appUpdateModel.ts`), `ui/`, `hudRoot.tsx`, `workspaceSync.ts`, `globalInput.ts`, `language.ts`
- **Tests**:
  - `node --test`: [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts) (markup asserted against `index.html` as `INDEX_HTML`, window chrome, sidebar filter pills and chronicle, i18n coverage, no starter-sample ids), [`reactHouseRules.test.ts`](../../apps/desktop/src/reactHouseRules.test.ts).
  - Vitest: [`islandGuards.test.tsx`](../../apps/desktop/src/workbench/islandGuards.test.tsx), [`drawerInput.test.tsx`](../../apps/desktop/src/workbench/editor/drawerInput.test.tsx) (global shortcuts skip handled keys), [`createProjectModal.test.tsx`](../../apps/desktop/src/workbench/project/createProjectModal.test.tsx), [`hudRoot.test.tsx`](../../apps/desktop/src/workbench/hudRoot.test.tsx), [`hudStore.test.tsx`](../../apps/desktop/src/workbench/core/hudStore.test.tsx), [`PluginSlot.test.tsx`](../../apps/desktop/src/workbench/ui/PluginSlot.test.tsx), [`dialog.test.tsx`](../../apps/desktop/src/components/ui/dialog.test.tsx), [`toast.test.tsx`](../../apps/desktop/src/components/ui/toast.test.tsx).
- **Related**:
  - [`drawer-and-editor.md`](drawer-and-editor.md): the right drawer, its toggle button, the stage mode, the editor, the mutation diff and source extraction.
  - [`canvas.md`](canvas.md): the canvas, its toolbar (including the overview button) and camera.
  - [`assistant.md`](assistant.md): the agent panel and the BYOK settings tab.
  - [`timeline-and-what-if.md`](timeline-and-what-if.md): the bottom dock and branch switching.
  - [`plugin-kernel.md`](plugin-kernel.md): plugin slots, plugin ribbon tabs and the Plugins settings tab.
  - [`canvas-themes.md`](canvas-themes.md): the theme gallery in the General tab.
  - [`domain-modes.md`](domain-modes.md): the project modes offered when creating a project.
  - [`host-and-ipc.md`](../architecture/host-and-ipc.md): IPC, snapshot polling, system tray and lightweight mode.
  - [`DESIGN.md`](../../DESIGN.md): visual tokens, components, sliders, custom selects.
  - [`hud-react-migration.md`](../plans/hud-react-migration.md): the plan for moving panels to React.

The HUD shell is the frame around the canvas: the top bar, the ribbon and left sidebar, the project and document dialogs, the project overview, the settings modal, global keyboard input and language. It also owns how the HUD boots, how a snapshot reaches every panel, and how React panels live next to the legacy DOM code.

## 1. Rules

1. **Each piece of HUD markup has one source.** `index.html` holds the shell, the canvas and every panel not yet migrated to React; a migrated panel's markup lives only in its component, inside a `data-react-island` container. Never add a second copy of either. `workbench.test.ts` asserts against `index.html` itself, and a migrated panel's `*.test.tsx` asserts its component ([PIT-02](../engineering/pitfalls-playbook.md)).
2. **Snapshot-derived attributes come from pure functions** that the runtime and the tests both call: `data-byok-ready` and the BYOK key placeholder from `workbench/settings/byokModel.ts`, lightweight mode from `workbench/tray/trayModel.ts` (PIT-02).
3. **A `.ts` module never imports `.tsx`** (including `#components/*`): `node --test` loads `.ts` modules and cannot load `.tsx`. Components are tested with Vitest in `*.test.tsx`. Guarded by `reactHouseRules.test.ts`.
4. **Shared mutable state is a field of `wb`** (`workbench/core/state.ts`): an imported `let` cannot be assigned, so state written by more than one module lives there, and state used by one module stays a module-local `let`. Per-frame canvas state stays on `wb` and never enters `hudStore`.
5. **The module graph is acyclic**, type-only imports included. Lower layers (pure models → state → core → canvas → panels → orchestration) never import upward; the upward calls go through `workbench/core/hooks.ts` (§2). No test enforces this rule.
6. **Boot order is listener order.** New DOM wiring goes into a `wire*` / `init*` function of its domain module, called from `mountPanels()` or `wireHudControls()` in `browserEntry.ts` at the position that keeps listener order.
7. **React-owned DOM is off limits to legacy code** (§4 rules 1 and 2).
8. **The ribbon switches three separate full-height panels** (`docs`, `entities`, `mutations`); never merge them into one list ([`AGENTS.md`](../../AGENTS.md) §1 item 5).
9. **No native `window.alert` / `confirm` / `prompt`**: dialogs are `.ks-modal-backdrop > .ks-modal-card`. No inline `on*=` handlers or `eval`; the CSP blocks them in release builds ([PIT-24](../engineering/pitfalls-playbook.md)).
10. **The top bar has no branch selector and no undo button** (`#branch-select`, `#top-undo-btn`): branches live in the bottom dock, undo in the mutations panel and the diff view. `workbench.test.ts` asserts both ids are absent.
11. **Every visible string is translated**: static markup carries `data-i18n` / `data-i18n-placeholder` / `data-i18n-title`, runtime strings use `t()` / `tf()` (`workbench/core/i18n.ts`). A `workbench.test.ts` case fails on a key missing from `i18nZh.ts` or `i18nEn.ts`.
12. **No starter-sample ids in runtime code** (`#f-101`, `2025-w-partnership`, ...): a `workbench.test.ts` case scans every non-test module ([PIT-37](../engineering/pitfalls-playbook.md)).

## 2. Source layout and boot

[`main.tsx`](../../apps/desktop/src/main.tsx) is the esbuild entry (`dist/workbench-bundle.js`). It imports [`browserEntry.ts`](../../apps/desktop/src/browserEntry.ts) and installs `mountHudRoot` as a hook, because `browserEntry.ts` must stay loadable by `node --test`. `browserEntry.ts` installs the other hooks (`onSnapshotApplied`, `renderAgentPanel`, `runAgentNavigation`, `extractSourceViaAgent`) and re-exports the public API that [`index.ts`](../../apps/desktop/src/index.ts) and the tests import.

On `DOMContentLoaded`, `bootWorkbench()` runs five steps in a fixed order:

1. `wireWindowChrome()` sets `<html data-window-chrome>` (§5).
2. `restorePersistedHudState()`: node positions, viewport, sidebar state.
3. `mountPanels()`: the React root first (`hooks.mountHudRoot()`), then CodeMirror, the drawer, sidebar, custom selects, tray, plugin system and drawer state.
4. `wireHudControls()`: every `wire*` function of the panels, ending with global shortcuts.
5. `startWorkbench()`: `applyLanguage("zh")`, the render loop, the first `snapshot_state`, and a 2 s `pollSnapshotIfChanged` that skips while a save is pending or the timeline plays.

**Snapshot path.** `callIpc` (owned by [`host-and-ipc.md`](../architecture/host-and-ipc.md)) stores a changed snapshot as `wb.SNAP`, writes a copy into `hudStore`, and calls `hooks.onSnapshotApplied`, which is `applySnapshotToWorkspace` in `workspaceSync.ts`. That restores or fits the viewport on a project change, applies the canvas theme catalog, runs `syncWorkspaceUi()` (every legacy panel) and emits the plugin graph events. `syncWorkspaceUi()` compares each list's rendered HTML with the last one (`lastRendered*Html`) before touching `innerHTML`, so a poll that changes nothing keeps DOM, focus and scroll ([PIT-21](../engineering/pitfalls-playbook.md)).

**Upward calls.** IPC and the drawer shell sit below the panels that render on top of them, so they call up through `hooks` (`workbench/core/hooks.ts`) instead of importing them: `callIpc` → `onSnapshotApplied`, `setRightPanelView("agent")` → `renderAgentPanel`, `mountPanels()` → `mountHudRoot`, and the assistant's navigation and source extraction.

**Where code lives.** The HUD runtime is split by domain under `workbench/`; this doc's folders are in §11. The others: `canvas/`, `layout/`, `toolbar/` ([`canvas.md`](canvas.md)); `drawer/`, `editor/` ([`drawer-and-editor.md`](drawer-and-editor.md)); `dock/` ([`timeline-and-what-if.md`](timeline-and-what-if.md)); `agent/` and `settings/byok*` ([`assistant.md`](assistant.md)); `settings/theme*` ([`canvas-themes.md`](canvas-themes.md)); `settings/pluginManager.ts` and `pluginHostBootstrap.ts` ([`plugin-kernel.md`](plugin-kernel.md)); `tray/` and `core/ipc.ts` ([`host-and-ipc.md`](../architecture/host-and-ipc.md)). Outside `workbench/`, `src/components/ui/` and `src/components/icon.tsx` hold the generated shadcn/ui components and their icon ([`DESIGN.md`](../../DESIGN.md)).

## 3. React islands

The HUD has one React root. `#ks-react-root` (hidden, in `index.html`) receives `<HudRoot>` from `mountHudRoot()` in [`hudRoot.tsx`](../../apps/desktop/src/workbench/hudRoot.tsx), which `mountPanels()` calls before any legacy panel mounts. `renderRootSync` commits inside `flushSync` under `StrictMode`, so React-owned panels exist before `wireHudControls()` registers listeners; the container then carries `data-hud-mounted="true"` (`hudRoot.test.tsx`). `<HudRoot>` renders `<Toaster>` (portaled into `#ks-react-portal`) and will portal each migrated panel into its container in `index.html`.

- **Popup layer**: every Base UI popup portals into `#ks-react-portal` (`hudPortalContainer()` in `src/lib/portal.ts`), a stacking context at `--z-react-portal` (700, above every legacy overlay) with `isolation: isolate`.
- **Store**: `hudStore` (`workbench/core/hudStore.ts`, `zustand/vanilla`) holds `snapshot` and `lang`; updates replace objects, never mutate them. Components read it through `useHudStore(selector)` (`workbench/ui/useHudStore.ts`); legacy modules call `getState()`. A poll that changes only `latest_frame` renders nothing (`hudStore.test.tsx`).
- **Plugin slots** stay DOM-based: `<PluginSlot>` renders an empty `data-plugin-host` element that React never fills and hands it to a mount function, so plugins keep `render(ctx) => teardown` ([`plugin-kernel.md`](plugin-kernel.md)).
- **Components**: `src/components/ui/` holds `button.tsx`, `dialog.tsx` and `toast.tsx`, generated with `shadcn add` on Base UI (`@base-ui/react`).

### 3.1 Tailwind v4 next to the legacy CSS

`pnpm build` runs the Tailwind CLI on `src/styles/index.css` into `dist/workbench-bundle.css`. The legacy sheets stay unlayered, so they win over every Tailwind layer and render as they did before Tailwind.

1. **No Preflight, and utilities come only from `.tsx` files.** `index.css` declares `@layer theme, base, components, utilities`, imports Tailwind's theme and utilities with `source(none)`, and adds `@source "../**/*.tsx"` and `@source not "../**/*.test.tsx"` so legacy `.ts` files and test prose never trigger utility generation. `reactHouseRules.test.ts` builds the CSS and fails if any generated utility shares a name with `index.html`, a legacy sheet or a `.ts` class string.
2. **The legacy universal reset sits in `@layer base`** (`tokens.css`) so it cannot beat `p-*` / `m-*` utilities inside components. `reactHouseRules.test.ts` fails on any unlayered rule targeting `*` or a bare element, except `html`, `body`, `:root`, custom elements, scrollbar pseudo-elements and four drag-state cursor rules. Container-scoped tag rules (`.ap-body p`) leave when their container migrates.
3. **A scoped subset of Preflight** in `react-islands.css` (`@layer base`) applies only under `[data-react-island]` and `#ks-react-portal`, never inside `[data-plugin-host]`: zero margins, `border: 0 solid var(--border)`, inherited form font/color, unstyled lists/links/headings, and `[hidden]` hidden.
4. **Tokens are mapped, not changed.** `tokens.css` defines shadcn/ui's variables (`--background`, `--primary`, `--border`, `--ring`, `--radius`, and `-foreground` pairs); `@theme inline` in `react-islands.css` maps `--color-*` and the radius scale to them. Unlayered `:root` variables win over Tailwind's `--font-sans` and `--font-mono`.
5. **Dark only.** `<html class="dark">` and `@custom-variant dark (&:is(.dark *))` turn on `dark:` variants.
6. **`components.json`**: style `base-nova`, `rsc: false`, `tsx: true`, Tailwind v4 (`config: ""`, `css: "src/styles/index.css"`), `cssVariables: true`, `baseColor: "neutral"`, aliases on `#components` / `#lib` / `#hooks` (`package.json#imports`).

## 4. React and legacy coexistence

Numbered so code and plans can cite them ("§4 rule 8"). Parts marked **planned** land with the first migrated panel or dialog ([`hud-react-migration.md`](../plans/hud-react-migration.md) Phase 1).

1. **One owner per subtree.** A React-owned container carries `data-react-island="<name>"`. Legacy code never touches it, `#ks-react-root` or `#ks-react-portal` (`REACT_OWNED_SELECTOR` in `workbench/core/islands.ts`); React code never queries outside its island and uses refs and the store instead (§1 rule 1).
2. **Document-wide legacy walkers skip React-owned DOM** via `isReactOwned()`: `applyLanguage` (`data-i18n*` walks), `initCustomSelectsAndMenuHoverTransitions` and the select upgrade in `toolbar/customSelect.ts`, and `wireModalBackdrops` / `closeAllKsModals` in `core/modals.ts` (`islandGuards.test.tsx`). Components never use `data-i18n*`; they render `t()` and subscribe to `lang` in the store.
3. **Cross-boundary calls go through the store**, never DOM. The store keeps its own snapshot copy, unaffected by legacy in-place writes to `wb.SNAP` (`latest_frame`). Legacy writes that React must see call `patchSnapshot` (`active_theme_id` in `toolbar/viewControls.ts`, `active_file_content` in `pluginHostBootstrap.ts`).
4. **Escape and outside click.** Base UI listens for `keydown` on `document`; closing a popup on Escape calls `preventDefault()` and `stopPropagation()`, so `globalInput.ts` (on `window`) never sees it and one press closes one layer (`dialog.test.tsx`). Components never call `eventDetails.allowPropagation()` for Escape.
   - `wireGlobalShortcuts` starts with `if (ev.defaultPrevented) return;` for every key: CodeMirror calls `preventDefault()` on handled bindings, so Esc closing autocomplete never closes the drawer ([`drawer-and-editor.md` §6.2](drawer-and-editor.md#62-editor), `drawerInput.test.tsx`).
   - Outside-click checks treat React-owned DOM (`#ks-react-portal`, `[data-react-island]`) as inside: `DRAWER_OUTSIDE_MOUSEDOWN_EXEMPT` in `editor/documentDrawer.ts`, `wireOutsideClickDismissal` in `globalInput.ts`, and `wireProjectOverviewToggle` in `overview/overviewControls.ts` (`toast.test.tsx`). Drawer dismissal keeps working when no popup is open.
5. **`dangerouslySetInnerHTML` only on an allowlist.** Today the list is `<Icon>` alone (`src/components/icon.tsx`, the trusted SVG constants of `icons.ts`); sanitized plugin fragments (`sanitizePluginHtmlFragment`) and sanitized agent Markdown may join it when their panels migrate. `reactHouseRules.test.ts` fails on any other non-test `.tsx` use.
6. **[`AGENTS.md`](../../AGENTS.md) §1 item 5 invariants carry over unchanged** to React panels: custom dialogs only, no emoji, no left-border highlights, no gradients in `#aeon-scrubber-dock`, three separate sidebar panels, the drawer's `--drawer-w` layout, opaque `.cm-gutters`, BYOK dimming via `data-byok-ready`. Each migrated panel gets component tests for the invariants that apply to it.
7. **The CSP is unaffected.** React event props are delegated listeners, not inline `on*=` attributes ([PIT-24](../engineering/pitfalls-playbook.md)); Tailwind output is a static stylesheet; Base UI positioning writes inline `style`, which `style-src 'unsafe-inline'` in [`tauri.conf.json`](../../apps/desktop/src-tauri/tauri.conf.json) allows. Never use `javascript:` URLs.
8. **Generated components follow the house rules.** shadcn/ui code is a starting point the repo owns. `reactHouseRules.test.ts` scans every `.tsx` under `src/components/` for left-edge borders (`border-l`, `border-s`), gradient utilities, emoji, `window.alert` / `confirm` / `prompt` and `lucide-react` imports, and fails if `package.json` lists `lucide-react`.
   - `components.json` still names lucide as its icon library, so `shadcn add` writes lucide imports and adds the dependency: replace them with `<Icon>`, remove the dependency, and add a missing glyph to `icons.ts` at a 1.5–1.8px stroke.
   - Generated portals default their `container` to `hudPortalContainer()` (as `dialog.tsx` does). Generated files keep upstream formatting so `shadcn add <name> --diff` stays readable; review that diff before updating a component from upstream.
9. **No global shortcuts behind a modal (planned).** While a modal dialog is open (`isModalOpen()` in `core/modals.ts`), `globalInput.ts` will ignore `Cmd+K`, `Cmd+J`, `Cmd+\`, `Cmd+0` and plugin shortcuts; non-modal popups never block shortcuts.
10. **Plugin modals (planned).** `openPluginCustomModal` (`src/plugins/pluginDomMounter.ts`) will close open React popups via `closeHostPopups` (`workbench/pluginHostBootstrap.ts`) and later render as Base UI `Dialog`s from store state without changing `ctx.ui.openModal`.

## 5. Top bar

`header.ks-topbar` is one 44px row, a three-track grid (`minmax(0, 1fr) auto minmax(0, 1fr)`) that keeps the stage toggle centered on the window. Its buttons and segmented tabs use the ghost button and borderless segmented styles of [`DESIGN.md`](../../DESIGN.md).

- **Left** (`.topbar-left`): `#brand-logo`, `#project-select` (options `<name> (<case_count>)`; selecting a `path_missing` entry opens `#relocate-project-modal`, otherwise saves the old viewport, stops playback and calls `switch_project`), `#new-project-btn` (picks a local folder, §7), and `#save-status-badge` (`data-sync-state="synced" | "syncing" | "editing"`, `setSaveStatus` in `editor/editorCore.ts`).
- **Center** (`.topbar-center`): `#stage-mode-segmented` (`data-active-stage-tab="canvas" | "preview"`) with `#stage-toggle-canvas` (空间画布) and `#stage-toggle-preview` (文档编辑, `Cmd+\`, [`drawer-and-editor.md`](drawer-and-editor.md)).
- **Right** (`.topbar-right`): `#top-reveal-project-btn` (`reveal_in_file_manager`), `#top-copy-summary-btn` (`buildProjectSummaryMarkdown` in [`projectExport.ts`](../../apps/desktop/src/workbench/project/projectExport.ts)), and `#toggle-right-drawer-btn` ([`drawer-and-editor.md`](drawer-and-editor.md)). Hidden `#cursor-node-indicator` and `#theme-select` remain as legacy write targets.

Custom select menus open in `#ks-custom-select-portal` on `document.body`, because `.ks-topbar` clips its overflow ([PIT-03](../engineering/pitfalls-playbook.md)). The system tray and lightweight mode have no top-bar controls ([`host-and-ipc.md` §4](../architecture/host-and-ipc.md)).

**macOS title bar.** On macOS the host overlays the native title bar on the top bar (`TitleBarStyle::Overlay`, hidden title, traffic lights at `TRAFFIC_LIGHT_POSITION` in [`desktop_shell.rs`](../../apps/desktop/src-tauri/src/desktop_shell.rs)) and sets `window.__KS_WINDOW_CHROME__ = 'mac-overlay'` before the page runs. `wireWindowChrome` ([`windowChrome.ts`](../../apps/desktop/src/workbench/core/windowChrome.ts)) maps it through `resolveWindowChrome` to `<html data-window-chrome>`, again on every resize:

- `mac-overlay`: `.topbar-left` gets an 84px left padding inside its track, so the wordmark clears the lights and both tracks stay equal.
- `mac-fullscreen` (the window fills its screen and macOS hides the lights) and `system` (browser build, Windows, Linux, which keep a system title bar): no inset.

`.ks-topbar` carries `data-tauri-drag-region="deep"`: the bar drags the window and a double-click zooms it, while buttons and selects keep their clicks. This needs `core:window:allow-start-dragging` and `core:window:allow-internal-toggle-maximize` in [`capabilities/main-window.json`](../../apps/desktop/src-tauri/capabilities/main-window.json).

## 6. Ribbon and left sidebar

`nav#ks-ribbon` is a 44px column of `.ribbon-icon[data-sidebar-tab]` buttons (`docs` 项目文档, `entities` 关联对象, `mutations` 变更历史, then plugin tabs) with `#ribbon-settings-btn` at the bottom (§9); each button's `title` is its bare label (`data-i18n-title`, without parenthetical hints). `aside#ks-sidebar` holds one `section.sidebar-tab-panel[data-tab-panel="<tab>"]` per tab; `setActiveSidebarTab` shows the matching panel and hides the rest. Plugin tabs register through [`plugin-kernel.md`](plugin-kernel.md) and use the same ribbon delegation.

The sidebar is an absolutely positioned overlay beside the ribbon, so opening, hovering or resizing it never changes the canvas size. `#ks-workspace` carries its state, driven by `initLeftSidebarAndRibbonInteractions` ([`leftSidebar.ts`](../../apps/desktop/src/workbench/sidebar/leftSidebar.ts)):

- **Pinned** (`data-sidebar-state="pinned"`): clicking a ribbon icon activates its tab and pins the sidebar; clicking the active tab's icon again collapses it. A ribbon icon is `.active` only while pinned. The canvas toolbar, the overview drawer, the bottom dock and the drawer in preview mode shift right by `--sidebar-width`; the canvas stays full width underneath.
- **Collapsed** (`data-sidebar-state="collapsed"`): hovering a ribbon icon previews its tab (`data-sidebar-hover="true"`) without persisting it; leaving the ribbon and the sidebar hides it after 110 ms.
- **Width**: `#sidebar-resize-handle` drags between `SIDEBAR_MIN_WIDTH` (180px) and `SIDEBAR_MAX_WIDTH` (420px) and releases its resize lock on `mouseup` or `window` `blur` ([PIT-46](../engineering/pitfalls-playbook.md)); a double-click resets `SIDEBAR_DEFAULT_WIDTH` (248px). The width lives in `--sidebar-width` on `#ks-workspace`. `#ks-sidebar` uses `overflow-x: clip` so the handle's right protrusion never creates a horizontal scroll container or allows trackpad swipe shifts.
- **Persistence**: `localStorage` key `keystave_left_sidebar_state_v1` (`SIDEBAR_STORAGE_KEY` in `core/hudModels.ts`) stores `widthPx`, `pinnedOpen`, `activeTab`, `folderFilter` and per-project tree expansion (`projectTreeStates` via `syncSidebarTreeStateForProject`).

Hovering a list item shows the singleton `#ks-sidebar-tooltip`, which stays hidden while a list scrolls (`markSidebarScrolling`).

### 6.1 Docs panel & nested `sources` Explorer

The header (`.sidebar-section-header`) holds `#new-source-btn` (+ 新建文档) and `#sidebar-chronicle-toggle-btn` (时间流); causal cases (`cases/*.md`) are maintained by AI extraction, Cmd+K capture, or MCP. A vertical wheel scrolls the header sideways (`computeHorizontalWheelTranslation` in `workspaceSync.ts`), keeping trackpad swipe native (PIT-21). `#vault-file-list-head` shows the project folder label, `#tree-collapse-all-btn` (`collapseAllExplorerFolders`), `#sidebar-doc-count-pill`, and folder pills (`.tree-scope-pill[data-folder-filter]`: 全部, `cases/`, `principles/`, `sources/`, stepped by `stepSidebarFolderFilter`).

`#vault-file-list` is rendered by `renderSidebarExplorerHtml` ([`sidebarExplorer.ts`](../../apps/desktop/src/workbench/sidebar/sidebarExplorer.ts)) over [`fileTreeModel.ts`](../../apps/desktop/src/workbench/sidebar/fileTreeModel.ts):

- **Compact single-row `.tree-item`**: `Icons.fileText` (`Icons.scale` for principles) + basename + status badge; `computeExplorerRowIndentPx` aligns child icons/chevrons with their parent folder icon; hovering opens `#ks-sidebar-tooltip` with the full title, scoped path, and non-wrapping chips (`.ks-tip-kind`, `.ks-tip-chip`).
- **`cases/` and `principles/`** render as collapsible flat tier groups (collapsed by default via `DEFAULT_COLLAPSED_SIDEBAR_FOLDERS`) showing main-branch node counts.
- **`sources/`** renders expanded at root with nested subfolders collapsed by default (`expandedSourceSubdirs` whitelist in `buildNestedSourceTree` / `flattenVisibleSourceTree`) over `vault_files` + `source_dirs`, auto-revealing ancestors (`collectAncestorSourceDirs`) when navigating to an active file within the project. Extraction badges come from `evaluateSourceExtractionStatus`: `unextracted` (待提炼), `extracted` (已提炼 · N), `updated_pending` (有更新 · @N).
- **Context menu, inline input & Trash**: Right-click opens `#ks-tree-context-menu`. All three tier headers share `buildTierFolderContextMenuItems` (`cases/` and `principles/` disable New Document / New Subfolder via `.is-disabled` while keeping Reveal in File Manager enabled). `#new-source-btn`, folder-row `+` (`[data-tree-quick="new-note"]`), and context-menu New Document open `#create-doc-modal` (`openCreateDocumentDialog`) pre-scoped to the subfolder (§7). Inline `.tree-inline-input` (`validateInlineTreeEntryName`) handles New Folder (`create_source_directory`) and Rename (`move_source_entry`); `Esc` cancels via `preventDefault()` + `stopPropagation()`. Deleting confirms via `#ks-action-confirm-modal` before `trash_vault_entry`.
- **Drag-and-drop**: (1) Pointer drag moves source files/folders (`canMoveSourceEntryToDir`, 450 ms hover auto-expand, `move_source_entry` rewriting `@source:` citations); (2) `ks://external-file-drop` copies external files/folders into the hovered folder (`import_external_paths_to_source_dir`); (3) dragging any document onto `#agent-panel-view` or `[data-right-view-btn="agent"]` pins it to Copilot (`pinDocToAgentContext`).

Clicking an item calls `open_markdown_file`, expands the drawer, and (for a case or principle) centers the camera on its territory.

**Chronicle view.** `#sidebar-chronicle-toggle-btn` switches between `files` and `chronicle` (`aria-pressed`; not persisted, so each launch starts in `files`). The chronicle lists the project's nodes grouped by date, newest first, with undated nodes last under 未标注时间 (`buildSidebarChronicleGroups`). A node's date is its own time token or the date in its `##` section heading. On a what-if branch, that branch's nodes replace their mainline versions. Clicking a node pushes a jump-return point, selects it, opens its document at its line and centers the camera on it.

### 6.2 Entities and mutations panels

- **Entities** (`[data-tab-panel="entities"]`): one `.entity-chip[data-entity]` per `@entity` in `#sidebar-entity-list`, with its count in `#sidebar-entity-count-pill`. Each chip shows a deterministic offline DiceBear Gaze avatar (`renderEntityGazeAvatarHtml` in [`entityAvatar.ts`](../../apps/desktop/src/entityAvatar.ts), cached per name and size) and counts the main-branch nodes whose text names the entity. Clicking toggles `highlight_entity_thread` and focuses the thread on the canvas; `#clear-entity-filter-btn` appears while an entity is highlighted.
- **Mutations** (`[data-tab-panel="mutations"]`): one `.mutation-card[data-mut-id][data-mut-op]` per entry of `overview.recent_mutations` in `#sidebar-mutation-list`, with the count in `#sidebar-mutation-count-pill`, the latest entry's channel in `#sidebar-mutation-latest-label`, an operation-type icon in `.mut-op-icon` (`classifyMutationOperation` in `core/dom.ts`), and local date-time (`formatMutationDateTime(created_at)` as `YYYY-MM-DD HH:MM:SS`) in `.mut-time` above `.mut-channel`. Clicking a card opens its diff in the drawer (the card gets `.active-diff`, [`drawer-and-editor.md`](drawer-and-editor.md)); its `.mut-undo-btn` confirms through `#ks-action-confirm-modal` (`requestUndoMutationWithConfirm`) before calling `undo_last_mutation` with that `mutation_id`.

## 7. Empty-workspace onboarding, project, document and confirmation dialogs

Legacy `.ks-modal-backdrop` dialogs in `index.html` open by adding `.open`; backdrop click, close/cancel or Esc closes them. `#ks-action-confirm-modal` (`openActionConfirmModal` in [`modals.ts`](../../apps/desktop/src/workbench/core/modals.ts), `stepActionConfirmModalState` in [`hudModels.ts`](../../apps/desktop/src/workbench/core/hudModels.ts)) handles secondary confirmations (`trash_vault_entry`, stale-node review, `undo_last_mutation`, sandbox promote / step delete, theme / plugin / layout resets).

- **Empty-workspace onboarding (`#ks-empty-workspace-overlay`)**: shown over `#unified-main-stage` (`data-open="true"`) when `has_active_project === false`. Offers `#empty-workspace-open-btn` (`openCreateProjectModal`) and lists `path_missing` entries in `#empty-workspace-missing-list` (`[data-relocate-proj]` → `openRelocateProjectModal`).
- **Modal-first directory picker & project initialization (`#create-project-modal` & `#relocate-project-modal`, [`createProjectModal.ts`](../../apps/desktop/src/workbench/project/createProjectModal.ts))**:
  - `#new-project-btn` and `#empty-workspace-open-btn` call `openCreateProjectModal` immediately without auto-opening the OS folder dialog (`#new-proj-folder-bar[data-empty="true"]`, submit disabled in Tauri until a folder is chosen).
  - `#new-proj-repick-btn` (`pickDirectoryForCreateProjectModal`) invokes `pick_project_directory` + `inspect_project_directory`; `applyInspectionToCreateProjectModal` adapts `#new-proj-path-display`, `#new-proj-detect-banner`, `#new-proj-init-fields` (`#new-proj-name`, `#new-proj-desc`, and mode cards in [`domain-modes.md`](domain-modes.md); `project_id` is auto-generated internally and never asked of the user), and `#create-project-submit-btn` across registered (`switch_project`), existing `.keystave/` (`open_or_init_project_directory`), and uninitialized folders.
  - Missing paths open `#relocate-project-modal` (`#relocate-proj-pick-btn` → `relocate_project_directory`, `#relocate-proj-remove-btn` → `remove_project_from_registry`).
- **New document** (`#create-doc-modal`, [`drawer-and-editor.md` §9](drawer-and-editor.md)): creates plain Markdown documents (`sources/[<parentDir>/]<slug>.md`) via `create_source_file` and opens the right drawer.

## 8. Project overview drawer

`#project-overview-drawer` (`data-overview-layout="floating-overlay"`) floats over the top of the canvas below the toolbar, without taking layout height; the toolbar button `#toggle-project-overview-btn` belongs to [`canvas.md`](canvas.md). `stepProjectOverviewOpenState` (`core/hudModels.ts`) drives it:

- Hovering the button or the drawer opens it; leaving both closes it after 130 ms unless pinned.
- Clicking the button pins or unpins it (`data-overview-pinned` on the button).
- A mouse-down outside both, or Esc, closes it even when pinned.

The header shows the project mode, name and description and a KPI strip (documents, active, stale, falsified, cross-document edges, then plugin `overview.kpi` items). `.proj-doc-grid` holds one fixed-height `.proj-doc-card-slot` per document, cases first; hovering a card expands it in place with up to two node previews, upward when it sits in the bottom row (`resolveOverviewCardHoverPlacement`). Clicking a card closes the drawer, opens the document and centers its territory. In 当前文档 scope, cards of other documents are dimmed.

## 9. Settings modal

`#ks-settings-modal` is a legacy dialog (`.ks-modal-backdrop`, `.ks-settings-card`, `min(980px, 94vw)` by `min(740px, 90vh)`). `#ribbon-settings-btn` opens it through the hidden `#sidebar-settings-btn` at the last active tab; `openSettingsModalAtTab(tab)` ([`settingsModal.ts`](../../apps/desktop/src/workbench/settings/settingsModal.ts)) opens it at a given tab for the tray menu and the assistant's onboarding buttons. `setActiveSettingsTab` sets `data-active-settings-tab`, marks the `[data-settings-tab]` button and sets `hidden` on every other `.ks-settings-pane[data-settings-pane]` ([PIT-14](../engineering/pitfalls-playbook.md)).

| Tab (`data-settings-tab`) | Label | Owner |
| :--- | :--- | :--- |
| `workspace` | 通用 / General | this doc; the theme group: [`canvas-themes.md`](canvas-themes.md) |
| `mcp` | MCP 接入 / MCP Integration | this doc, linking [`mcp.md`](../architecture/mcp.md) and [`host-and-ipc.md` §4](../architecture/host-and-ipc.md) |
| `byok` | 内置模型 (BYOK) / Built-in Model (BYOK) | [`assistant.md`](assistant.md) |
| `plugins` | 插件扩展 / Plugins | [`plugin-kernel.md` §6](plugin-kernel.md) |

**General.** 外观与语言 holds `#lang-select` (§10). 画布与视图偏好 holds `#settings-layout-select` (the layout algorithm, the same setting as the canvas toolbar's layout menu), `#settings-edge-intensity-select` (`focus_reactive` by default, `minimal`, `full`) and `#settings-territory-padding-select` (`spacious` by default, `standard`, `compact`). Edge intensity and padding are kept in `wb` only and reset on each launch. 画布主题 (`#settings-canvas-theme-group`) is the theme gallery and customize panel ([`canvas-themes.md`](canvas-themes.md)).

版本与软件更新 (`#settings-app-update-group`, driven by `appUpdater.ts` over `stepAppUpdateState` in `appUpdateModel.ts`) shows `#settings-app-version-pill`, `#settings-update-status-pill`, `#settings-check-update-btn`, `#settings-install-update-btn`, `#settings-restart-update-btn` and `#settings-update-detail-card` ([`host-and-ipc.md` §2](../architecture/host-and-ipc.md)); when an update is available or installed, `#ribbon-update-dot` appears on `#ribbon-settings-btn` and clicking the gear opens the modal on `workspace`.

**MCP Integration.** What external agents connect to and what they may do is specified in [`mcp.md`](../architecture/mcp.md); the tray settings in [`host-and-ipc.md` §4](../architecture/host-and-ipc.md). The tab offers, top to bottom:

- `#settings-enter-lightweight-btn`: switch to lightweight mode (`enter_lightweight_mcp_mode`).
- 系统托盘与项目托管配置: the managed project scope (`#settings-mcp-scope-select`), the external agents' write permission (`#settings-mcp-permission-select`: `read_only`, `confirm_writes`, `allow_writes`; sent as `set_mcp_permission`), and the tray icon status and menu status rows.
- 连接外部 AI 工具: copy rows (`data-copy-mcp`) for a Prompt, the project rules, Claude Code, Cursor, DSH, OpenCode, Codex CLI and Pi. `resolveMcpCopyText` (`tray/trayModel.ts`) copies the host-rendered rules (`system_tray.mcp_agent_rules`) for `rules`, falling back to `keystave rules --write AGENTS.md`, and the client snippet for the others.
- `#settings-follow-select`: whether the canvas follows an external agent's latest change (on by default, not persisted).

## 10. Global input and language

[`globalInput.ts`](../../apps/desktop/src/workbench/globalInput.ts) registers document-level input once at the end of `wireHudControls()`. Its `window` `keydown` listener skips presses already handled (`defaultPrevented`, §4 rule 4).

| Key | Action |
| :--- | :--- |
| a plugin shortcut with `Cmd` / `Ctrl` / `Alt` | runs first, through the plugin host |
| `Cmd+K`, `Cmd+J` | toggle the agent panel |
| `Cmd+\` | canvas → document view in preview; preview → canvas |
| `Cmd+0` | reset the camera and fit (canvas stage, outside inputs and the editor) |
| `Cmd+A` | suppressed outside inputs, the editor and `[contenteditable="true"]` |
| `Alt+←` | return to the last jump point (outside inputs and the editor) |
| `Esc` | closes one layer in order: tray menu, Explorer `#ks-tree-context-menu`, agent conversation menu, source-extract popover, what-if confirmation, `#timeline-more-menu`, project overview, bottom dock, canvas help popover, legacy modals (`closeAllKsModals`), agent preview (back to canvas), temporary / hover drawer, canvas selection |

`wireOutsideClickDismissal` closes `#ks-tree-context-menu`, the source-extract and what-if popovers and (when unheld) the bottom dock on outside `mousedown` via `eventTargetsElement` ([PIT-47](../engineering/pitfalls-playbook.md)); overview (§8) and right drawer ([`drawer-and-editor.md`](drawer-and-editor.md)) run their own checks.

**Language.** The HUD speaks `zh` (default) and `en`. `applyLanguage` ([`language.ts`](../../apps/desktop/src/workbench/language.ts)) sets `wb.currentLang` and the store's `lang`, sets `<html lang>` (`zh-CN` / `en-US`), rewrites every legacy `data-i18n`, `data-i18n-placeholder` and `data-i18n-title`, and re-renders the panels that build strings at runtime. `t(key)` falls back to the Chinese string, then to the key. The boot applies `zh`, and `#lang-select` changes the language for the session only.

**Toasts.** `showToast(message, badge, options)` (`core/dom.ts`) builds a payload with `buildToastAddOptions` and dispatches it through `dispatchToast` (`src/lib/toast.ts`) onto `toastManager`, rendered at the bottom-right above the dock (`bottom: 46px; right: 16px`, stack limit 3, default 2.6 s, errors 4.2 s) by `<Toaster>` (`src/components/ui/toast.tsx`) inside `#ks-react-portal`.

## 11. Code map

| File / folder | Responsibility |
| :--- | :--- |
| [`apps/desktop/index.html`](../../apps/desktop/index.html) | Shell markup: top bar, ribbon, sidebar panels, canvas stage, drawer, dock, every legacy dialog, `#ks-react-root`, `#ks-react-portal` |
| [`src/main.tsx`](../../apps/desktop/src/main.tsx) | esbuild entry; installs `mountHudRoot` |
| [`src/browserEntry.ts`](../../apps/desktop/src/browserEntry.ts) | Hooks, `bootWorkbench()`, public re-exports |
| [`src/index.ts`](../../apps/desktop/src/index.ts), [`src/types.ts`](../../apps/desktop/src/types.ts) | Module barrel the tests import; shared renderer-facing types |
| [`src/lib/portal.ts`](../../apps/desktop/src/lib/portal.ts) | `hudPortalContainer()` |
| [`src/lib/toast.ts`](../../apps/desktop/src/lib/toast.ts) | `toastManager`, `resolveToastTone`, `buildToastAddOptions`, `dispatchToast` |
| [`src/lib/localDate.ts`](../../apps/desktop/src/lib/localDate.ts) | `localDateString()` (today on the local calendar, the HUD's `local_today()`; every date the HUD writes or suggests comes from it, never `toISOString()`, [PIT-35](../engineering/pitfalls-playbook.md)) and `formatMutationDateTime()` (`mutation_log.created_at` formatted as local `YYYY-MM-DD HH:MM:SS`) |
| [`src/entityAvatar.ts`](../../apps/desktop/src/entityAvatar.ts) | DiceBear Gaze entity avatars |
| [`workbench/core/`](../../apps/desktop/src/workbench/core) | `wb`, hooks, store, island guard, modal helpers, DOM helpers, i18n, HUD state machines, window chrome, types (`ipc.ts`: [`host-and-ipc.md`](../architecture/host-and-ipc.md)) |
| [`workbench/hudRoot.tsx`](../../apps/desktop/src/workbench/hudRoot.tsx), [`workbench/ui/`](../../apps/desktop/src/workbench/ui) | React root; `useHudStore`, `PluginSlot` |
| [`workbench/workspaceSync.ts`](../../apps/desktop/src/workbench/workspaceSync.ts) | Applies a snapshot to every legacy panel; project select, sidebar lists |
| [`workbench/sidebar/`](../../apps/desktop/src/workbench/sidebar) | Sidebar state and ribbon (`leftSidebar.ts`), header scrolling (`sidebarControls.ts`), nested `sources` Explorer, context menu, inline input and drag-and-drop (`sidebarExplorer.ts`), pure tree and chronicle model (`fileTreeModel.ts`) |
| [`workbench/overview/`](../../apps/desktop/src/workbench/overview) | Project overview drawer |
| [`workbench/project/`](../../apps/desktop/src/workbench/project) | Directory picker, three-state initialization & relocate modals (`createProjectModal.ts`), topbar folder reveal & Markdown summary (`projectExport.ts`; `projectModes.ts`: [`domain-modes.md`](domain-modes.md)) |
| [`settingsControls.ts`](../../apps/desktop/src/workbench/settings/settingsControls.ts), [`settingsModal.ts`](../../apps/desktop/src/workbench/settings/settingsModal.ts), [`appUpdater.ts`](../../apps/desktop/src/workbench/settings/appUpdater.ts), [`appUpdateModel.ts`](../../apps/desktop/src/workbench/settings/appUpdateModel.ts) | Settings modal open / close, tabs, language select, signed in-app updater UI & state machine |
| [`workbench/globalInput.ts`](../../apps/desktop/src/workbench/globalInput.ts), [`workbench/language.ts`](../../apps/desktop/src/workbench/language.ts) | Shortcuts, Esc order, outside clicks; language switching |
