# HUD Shell

- **Owns**: [`apps/desktop/index.html`](../../apps/desktop/index.html); in `apps/desktop/src/`, everything no other doc owns: `main.tsx`, `browserEntry.ts`, `index.ts`, `types.ts`, `entityAvatar.ts`, `lib/portal.ts`, `lib/localDate.ts`, and in `workbench/`: `core/` (except `ipc.ts`), `sidebar/`, `overview/`, `project/` (except `projectModes.ts`), the settings shell (`settings/settingsControls.ts`, `settings/settingsModal.ts`), `ui/`, `hudRoot.tsx`, `workspaceSync.ts`, `globalInput.ts`, `language.ts`
- **Tests**:
  - `node --test`: [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts) (markup asserted against `index.html` as `INDEX_HTML`, window chrome, sidebar filter pills and chronicle, i18n coverage, no starter-sample ids), [`reactHouseRules.test.ts`](../../apps/desktop/src/reactHouseRules.test.ts).
  - Vitest: [`islandGuards.test.tsx`](../../apps/desktop/src/workbench/islandGuards.test.tsx), [`drawerInput.test.tsx`](../../apps/desktop/src/workbench/editor/drawerInput.test.tsx) (global shortcuts skip handled keys), [`exportProjectModal.test.tsx`](../../apps/desktop/src/workbench/project/exportProjectModal.test.tsx), [`hudRoot.test.tsx`](../../apps/desktop/src/workbench/hudRoot.test.tsx), [`hudStore.test.tsx`](../../apps/desktop/src/workbench/core/hudStore.test.tsx), [`PluginSlot.test.tsx`](../../apps/desktop/src/workbench/ui/PluginSlot.test.tsx), [`dialog.test.tsx`](../../apps/desktop/src/components/ui/dialog.test.tsx).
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

The HUD has one React root. `#ks-react-root` (hidden, in `index.html`) receives `<HudRoot>` from `mountHudRoot()` in [`hudRoot.tsx`](../../apps/desktop/src/workbench/hudRoot.tsx), which `mountPanels()` calls before any legacy panel mounts. `renderRootSync` commits inside `flushSync` under `StrictMode`, so React-owned panels exist before `wireHudControls()` registers listeners; the container then carries `data-hud-mounted="true"` (`hudRoot.test.tsx`). `<HudRoot>` will portal each migrated panel into its container in `index.html`; no panel is migrated yet, so it renders nothing.

- **Popup layer**: every Base UI popup portals into `#ks-react-portal` (`hudPortalContainer()` in `src/lib/portal.ts`), a stacking context at `--z-react-portal` (700, above every legacy overlay) with `isolation: isolate`.
- **Store**: `hudStore` (`workbench/core/hudStore.ts`, `zustand/vanilla`) holds `snapshot` and `lang`; updates replace objects, never mutate them. Components read it through `useHudStore(selector)` (`workbench/ui/useHudStore.ts`); legacy modules call `getState()`. A poll that changes only `latest_frame` renders nothing (`hudStore.test.tsx`).
- **Plugin slots** stay DOM-based: `<PluginSlot>` renders an empty `data-plugin-host` element that React never fills and hands it to a mount function, so plugins keep `render(ctx) => teardown` ([`plugin-kernel.md`](plugin-kernel.md)).
- **Components**: `src/components/ui/` holds `button.tsx` and `dialog.tsx`, generated with `shadcn add` on Base UI (`@base-ui/react`).

### 3.1 Tailwind v4 next to the legacy CSS

`pnpm build` runs the Tailwind CLI on `src/styles/index.css` into `dist/workbench-bundle.css`. The legacy sheets stay unlayered, so they win over every Tailwind layer and render as they did before Tailwind.

1. **No Preflight, and utilities come only from `.tsx` files.** `index.css` declares `@layer theme, base, components, utilities`, imports Tailwind's theme and its utilities with `source(none)`, and adds `@source "../**/*.tsx"` and `@source not "../**/*.test.tsx"`. Automatic detection would generate utilities from class names in legacy `.ts` files (`flex`, `hidden`) and from test prose, and restyle legacy markup. Tailwind still matches words anywhere in a component, so `reactHouseRules.test.ts` builds the CSS and fails when a generated utility shares a name with a class used by `index.html`, a legacy sheet or a `.ts` class string.
2. **The legacy universal reset sits in `@layer base`** (`tokens.css`): an unlayered `* { margin: 0; padding: 0 }` would beat every layer and cancel the `p-*` / `m-*` utilities inside components. `reactHouseRules.test.ts` fails on any unlayered rule whose subject is `*` or a bare element, except `html`, `body`, `:root`, custom elements, scrollbar pseudo-elements and four drag-state cursor rules. Legacy rules that target a tag inside a legacy container (`.ap-body p`) reach an island only inside that container; the change that migrates a container removes or scopes them.
3. **A scoped subset of Preflight** in `react-islands.css` (`@layer base`) applies only under `[data-react-island]` and `#ks-react-portal`, never inside a `[data-plugin-host]`: zero margins, `border: 0 solid var(--border)`, form controls that inherit font and color, unstyled lists, links and headings, and `[hidden]` hidden.
4. **Tokens are mapped, not changed.** `tokens.css` defines shadcn/ui's variable names (`--background`, `--primary`, `--border`, `--ring`, `--radius`, the `-foreground` pairs); an `@theme inline` block in `react-islands.css` points `--color-*` and the radius scale at them. Legacy `:root` variables are unlayered, so they also win over Tailwind's same-named theme variables (`--font-sans`, `--font-mono`).
5. **Dark only.** `<html class="dark">` and `@custom-variant dark (&:is(.dark *))` turn on shadcn/ui's `dark:` variants.
6. **`components.json`**: style `base-nova`, `rsc: false`, `tsx: true`, Tailwind v4 (`config: ""`, `css: "src/styles/index.css"`), `cssVariables: true`, `baseColor: "neutral"` (it only seeds generation), aliases on the `#components` / `#lib` / `#hooks` imports of `package.json#imports`.

## 4. React and legacy coexistence

These rules hold while React panels and legacy DOM code share the page. They are numbered so code and plans can cite them ("§4 rule 8"). Parts marked **planned** have no code yet; they land with the first migrated panel or dialog ([`hud-react-migration.md`](../plans/hud-react-migration.md) Phase 1).

1. **One owner per subtree.** A React-owned container carries `data-react-island="<name>"`. Legacy code never reads or writes inside it, inside `#ks-react-root` or inside `#ks-react-portal` (`REACT_OWNED_SELECTOR` in `workbench/core/islands.ts`); React code never queries outside its island and uses refs and the store instead. Each piece of markup keeps exactly one source (§1 rule 1).
2. **Document-wide legacy walkers skip React-owned DOM** through `isReactOwned()`: `applyLanguage` (all three `data-i18n*` walks), `initCustomSelectsAndMenuHoverTransitions` and the select upgrade in `toolbar/customSelect.ts`, and `wireModalBackdrops` / `closeAllKsModals` in `core/modals.ts` (`islandGuards.test.tsx`). A new walker gets the same guard and a test. Components never use `data-i18n*`; they render `t()` output and subscribe to `lang` in the store.
3. **Cross-boundary calls go through the store**, never through DOM. The store keeps its own copy of the snapshot, so legacy code that writes `wb.SNAP` fields in place (`latest_frame` on every gated poll) never mutates it. A legacy in-place write that React panels must see also calls `patchSnapshot` (today `active_theme_id` in `toolbar/viewControls.ts` and `active_file_content` in `pluginHostBootstrap.ts`). Store actions such as opening a dialog arrive with the panel that needs them.
4. **Escape and outside click.** Base UI listens for `keydown` on `document`; when Escape closes a popup it calls `preventDefault()` and `stopPropagation()`, and among nested dialogs only the topmost reacts. `globalInput.ts` listens on `window`, so it never sees that press and one press closes one layer (`dialog.test.tsx`). Components never call `eventDetails.allowPropagation()` for Escape.
   - The `keydown` listener of `wireGlobalShortcuts` starts with `if (ev.defaultPrevented) return;`, for every key: a press an earlier listener handled is never also a global shortcut. CodeMirror calls `preventDefault()` whenever its keymap runs a binding, so Esc that closes the editor's autocomplete menu does not also close the drawer ([`drawer-and-editor.md` §6.2](drawer-and-editor.md#62-editor), `drawerInput.test.tsx`).
   - **Planned**: the legacy outside-click checks treat `#ks-react-portal` as inside: the drawer's exclusion list in `editor/documentDrawer.ts` (it already lists `#ks-custom-select-portal` and `.ks-modal-backdrop`) and `wireOutsideClickDismissal` in `globalInput.ts`. Drawer dismissal (Esc, canvas click, grip click, `Cmd+K` / `Cmd+J`) keeps working when no popup is open.
5. **`dangerouslySetInnerHTML` only on an allowlist.** Today the list is `<Icon>` alone (`src/components/icon.tsx`, the trusted SVG constants of `icons.ts`); sanitized plugin fragments (`sanitizePluginHtmlFragment`) and sanitized agent Markdown may join it when their panels migrate. `reactHouseRules.test.ts` fails on any other non-test `.tsx` use.
6. **[`AGENTS.md`](../../AGENTS.md) §1 item 5 invariants carry over unchanged** to React panels: custom dialogs only, no emoji, no left-border highlights, no gradients in `#aeon-scrubber-dock`, three separate sidebar panels, the drawer's `--drawer-w` layout, opaque `.cm-gutters`, BYOK dimming via `data-byok-ready`. Each migrated panel gets component tests for the invariants that apply to it.
7. **The CSP is unaffected.** React event props are delegated listeners, not inline `on*=` attributes ([PIT-24](../engineering/pitfalls-playbook.md)); Tailwind output is a static stylesheet; Base UI positioning writes inline `style`, which `style-src 'unsafe-inline'` in [`tauri.conf.json`](../../apps/desktop/src-tauri/tauri.conf.json) allows. Never use `javascript:` URLs.
8. **Generated components follow the house rules.** shadcn/ui code is a starting point the repo owns. `reactHouseRules.test.ts` scans every `.tsx` under `src/components/` for left-edge borders (`border-l`, `border-s`), gradient utilities, emoji, `window.alert` / `confirm` / `prompt` and `lucide-react` imports, and fails if `package.json` lists `lucide-react`.
   - `components.json` still names lucide as its icon library, so `shadcn add` writes lucide imports and adds the dependency: replace them with `<Icon>`, remove the dependency, and add a missing glyph to `icons.ts` at a 1.5–1.8px stroke.
   - Generated portals default their `container` to `hudPortalContainer()` (as `dialog.tsx` does). Generated files keep upstream formatting so `shadcn add <name> --diff` stays readable; review that diff before updating a component from upstream.
9. **No global shortcuts behind a modal (planned).** While a modal dialog is open (a Base UI `Dialog` or a legacy `.ks-modal-backdrop.open`), `globalInput.ts` ignores `Cmd+K`, `Cmd+J`, `Cmd+\`, `Cmd+0` and plugin shortcuts, through one helper, `isModalOpen()` in `core/modals.ts`, that checks the store's open dialogs and the legacy class. Today these shortcuts still act behind a legacy modal; behind a Base UI dialog, its focus trap would keep the user from what just opened. Non-modal popups (`Popover`, `Select`, `Tooltip`) never block shortcuts.
10. **Plugin modals (planned).** `ctx.ui.openModal` (`openPluginCustomModal` in `src/plugins/pluginDomMounter.ts`) appends a `.ks-modal-backdrop` (z-index 100) to `document.body` and listens for Escape on `document`. Next to an open Base UI modal dialog it would sit under `#ks-react-portal`, outside the focus trap, and one Escape would close both, because `stopPropagation()` does not stop other listeners on the same node.
    - First step (planned): `openPluginCustomModal` closes open React popups through a new `PluginHostEnvironment` callback, `closeHostPopups`, wired in `workbench/pluginHostBootstrap.ts`, so `src/plugins/` never imports the store.
    - Second step (planned): plugin modals render as Base UI `Dialog`s from a store entry, with the body still `sanitizePluginHtmlFragment` output and `onConfirm` still receiving the modal element. The `ctx.ui.openModal` contract does not change.

## 5. Top bar

`header.ks-topbar` is one 44px row, a three-track grid (`minmax(0, 1fr) auto minmax(0, 1fr)`) that keeps the stage toggle centered on the window. Its buttons and segmented tabs use the ghost button and borderless segmented styles of [`DESIGN.md`](../../DESIGN.md).

- **Left** (`.topbar-left`): the wordmark `#brand-logo`, the project switcher `#project-select` (options `<name> (<case_count>)`; a change saves the old project's viewport, stops timeline playback and calls `switch_project`), `#new-project-btn` (opens `#create-project-modal`, §7), and the save badge `#save-status-badge` (`data-sync-state="synced" | "syncing" | "editing"`, set by `setSaveStatus` in `editor/editorCore.ts`; its icon spins while editing or syncing and 650 ms after).
- **Center** (`.topbar-center`): `#stage-mode-segmented` (`data-active-stage-tab="canvas" | "preview"`) with `#stage-toggle-canvas` (空间画布) and `#stage-toggle-preview` (文档编辑, `Cmd+\`). The stage mode itself belongs to [`drawer-and-editor.md`](drawer-and-editor.md).
- **Right** (`.topbar-right`): `#top-export-project-btn` (opens `#export-project-modal`, §7) and `#toggle-right-drawer-btn`, whose closed / temporary / pinned states are specified in [`drawer-and-editor.md`](drawer-and-editor.md). The hidden `#cursor-node-indicator` and `#theme-select` (`display: none`) remain as targets of older writes.

Custom select menus open in `#ks-custom-select-portal` on `document.body`, because `.ks-topbar` clips its overflow ([PIT-03](../engineering/pitfalls-playbook.md)). The system tray and lightweight mode have no top-bar controls ([`host-and-ipc.md` §4](../architecture/host-and-ipc.md)).

**macOS title bar.** On macOS the host overlays the native title bar on the top bar (`TitleBarStyle::Overlay`, hidden title, traffic lights at `TRAFFIC_LIGHT_POSITION` in [`desktop_shell.rs`](../../apps/desktop/src-tauri/src/desktop_shell.rs)) and sets `window.__KS_WINDOW_CHROME__ = 'mac-overlay'` before the page runs. `wireWindowChrome` ([`windowChrome.ts`](../../apps/desktop/src/workbench/core/windowChrome.ts)) maps it through `resolveWindowChrome` to `<html data-window-chrome>`, again on every resize:

- `mac-overlay`: `.topbar-left` gets an 84px left padding inside its track, so the wordmark clears the lights and both tracks stay equal.
- `mac-fullscreen` (the window fills its screen and macOS hides the lights) and `system` (browser build, Windows, Linux, which keep a system title bar): no inset.

`.ks-topbar` carries `data-tauri-drag-region="deep"`: the bar drags the window and a double-click zooms it, while buttons and selects keep their clicks. This needs `core:window:allow-start-dragging` and `core:window:allow-internal-toggle-maximize` in [`capabilities/main-window.json`](../../apps/desktop/src-tauri/capabilities/main-window.json).

## 6. Ribbon and left sidebar

`nav#ks-ribbon` is a 44px column of `.ribbon-icon[data-sidebar-tab]` buttons (`docs` 项目文档, `entities` 关联实体, `mutations` 变更历史, then plugin tabs) with `#ribbon-settings-btn` at the bottom (§9). `aside#ks-sidebar` holds one `section.sidebar-tab-panel[data-tab-panel="<tab>"]` per tab; `setActiveSidebarTab` shows the matching panel and hides the rest. Plugin tabs register through [`plugin-kernel.md`](plugin-kernel.md) and use the same ribbon delegation.

The sidebar is an absolutely positioned overlay beside the ribbon, so opening, hovering or resizing it never changes the canvas size. `#ks-workspace` carries its state, driven by `initLeftSidebarAndRibbonInteractions` ([`leftSidebar.ts`](../../apps/desktop/src/workbench/sidebar/leftSidebar.ts)):

- **Pinned** (`data-sidebar-state="pinned"`): clicking a ribbon icon activates its tab and pins the sidebar; clicking the active tab's icon again collapses it. A ribbon icon is `.active` only while pinned. The canvas toolbar, the overview drawer, the bottom dock and the drawer in preview mode shift right by `--sidebar-width`; the canvas stays full width underneath.
- **Collapsed** (`data-sidebar-state="collapsed"`): hovering a ribbon icon previews its tab (`data-sidebar-hover="true"`) without persisting it; leaving the ribbon and the sidebar hides it after 110 ms.
- **Width**: `#sidebar-resize-handle` drags between `SIDEBAR_MIN_WIDTH` (180px) and `SIDEBAR_MAX_WIDTH` (420px) and releases its resize lock on `mouseup` or `window` `blur` ([PIT-46](../engineering/pitfalls-playbook.md)); a double-click resets `SIDEBAR_DEFAULT_WIDTH` (248px). The width lives in `--sidebar-width` on `#ks-workspace`. `#ks-sidebar` uses `overflow-x: clip` so the handle's right protrusion never creates a horizontal scroll container or allows trackpad swipe shifts.
- **Persistence**: `localStorage` key `keystave_left_sidebar_state_v1` (`SIDEBAR_STORAGE_KEY` in `core/hudModels.ts`) stores `widthPx`, `pinnedOpen`, `activeTab`, `folderFilter` and `collapsedFolders`.

Hovering a list item shows the singleton `#ks-sidebar-tooltip`, which stays hidden while a list scrolls (`markSidebarScrolling`).

### 6.1 Docs panel

The header (`.sidebar-section-header`) holds `#new-source-btn` (+ 随写) and `#new-case-btn` (+ 文档), both opening the create-document dialog (§7), and `#sidebar-chronicle-toggle-btn` (时间流). `#ai-convert-sources-btn` is in the markup but stays `hidden`; a source note is turned into nodes from its own document ([`drawer-and-editor.md`](drawer-and-editor.md)). A vertical wheel over the header scrolls it sideways (`computeHorizontalWheelTranslation` in `workspaceSync.ts`), while a trackpad's horizontal swipe stays native (PIT-21).

`#vault-file-list-head` shows the project root row (`<project_id>/` and the document count `#sidebar-doc-count-pill`). In the default `files` view it adds folder pills (`.tree-scope-pill[data-folder-filter]`: 全部, `cases/`, `principles/`, `sources/`); clicking the active pill returns to 全部 (`stepSidebarFolderFilter`). When the active document changes to one the filter hides, the filter resets to 全部.

`#vault-file-list` is a flat list of `.tree-item.kind-<case | principle | source>` in that order (`filterSidebarVaultFiles` in [`fileTreeModel.ts`](../../apps/desktop/src/workbench/sidebar/fileTreeModel.ts)), each with `data-rel-path` and `data-scoped-path` (`<project_id>/<rel_path>`). A case or principle shows its main-branch node count. A source shows its extraction state from `evaluateSourceExtractionStatus`:

| State | Badge | When |
| :--- | :--- | :--- |
| `unextracted` | 待提炼 | no main-branch node cites the source |
| `extracted` | 已提炼 · N | N nodes cite it |
| `updated_pending` | 有更新 · @N | the source's latest mutation is newer than the latest mutation of every citing case |

Clicking an item opens it (`open_markdown_file`), expands the drawer (a source in the document view) and, for a case or principle, centers the camera on its territory.

**Chronicle view.** `#sidebar-chronicle-toggle-btn` switches between `files` and `chronicle` (`aria-pressed`; not persisted, so each launch starts in `files`). The chronicle lists the project's nodes grouped by date, newest first, with undated nodes last under 未标注时间 (`buildSidebarChronicleGroups`). A node's date is its own time token or the date in its `##` section heading. On a what-if branch, that branch's nodes replace their mainline versions. Clicking a node pushes a jump-return point, selects it, opens its document at its line and centers the camera on it.

### 6.2 Entities and mutations panels

- **Entities** (`[data-tab-panel="entities"]`): one `.entity-chip[data-entity]` per `@entity` in `#sidebar-entity-list`, with its count in `#sidebar-entity-count-pill`. Each chip shows a deterministic offline DiceBear Gaze avatar (`renderEntityGazeAvatarHtml` in [`entityAvatar.ts`](../../apps/desktop/src/entityAvatar.ts), cached per name and size) and counts the main-branch nodes whose text names the entity. Clicking toggles `highlight_entity_thread` and focuses the thread on the canvas; `#clear-entity-filter-btn` appears while an entity is highlighted.
- **Mutations** (`[data-tab-panel="mutations"]`): one `.mutation-card[data-mut-id]` per entry of `overview.recent_mutations` in `#sidebar-mutation-list`, with the count in `#sidebar-entity-count-pill` / `#sidebar-mutation-count-pill` and the latest entry's channel in `#sidebar-mutation-latest-label`. Clicking a card opens its diff in the drawer (the card gets `.active-diff`, [`drawer-and-editor.md`](drawer-and-editor.md)); its `.mut-undo-btn` confirms through `#ks-action-confirm-modal` (`requestUndoMutationWithConfirm`) before calling `undo_last_mutation` with that `mutation_id`.

## 7. Project, document and confirmation dialogs

All four are legacy `.ks-modal-backdrop` dialogs in `index.html`, opened by adding `.open`; a backdrop click, the close or cancel button, or Esc closes them. `#ks-action-confirm-modal` (`openActionConfirmModal` in [`modals.ts`](../../apps/desktop/src/workbench/core/modals.ts), state machine `stepActionConfirmModalState` in [`hudModels.ts`](../../apps/desktop/src/workbench/core/hudModels.ts)) is the shared secondary confirmation dialog for destructive or state-mutating actions across the HUD (canvas stale-node review actions, `undo_last_mutation`, sandbox bar promote / step delete, resetting a modified built-in theme, resetting plugin settings, and resetting custom dragged layout positions).

- **New project** (`#create-project-modal`, [`createProjectModal.ts`](../../apps/desktop/src/workbench/project/createProjectModal.ts)): name, id, description and mode cards ([`domain-modes.md`](domain-modes.md)), plus an optional Markdown file or folder import planned by `planBatchProjectImport` (`projectImport.ts`). Submitting calls `create_project`, then writes the imported files with `save_markdown_file`.
  - Import (`classifyImportedFile`, `planBatchProjectImport` in [`projectImport.ts`](../../apps/desktop/src/workbench/project/projectImport.ts)): a Markdown or text file under `principles/` or with `kind: principle` becomes a principles file; one with node lines (`- [type] #id`) or `kind: case` becomes `cases/<slug>.md`; any other note becomes `sources/<slug>.md` plus a generated `cases/<slug>.md` that cites it (`transformImportedMarkdownToProjectFiles`). Other files are classified as `asset_image`, `asset_document`, `asset_data` or `asset_binary` and only recorded in the HUD's in-memory asset list (`registerProjectAssets`); nothing is written for them. An import of assets alone adds `sources/imported-assets-index.md` and its case.
- **Export** (`#export-project-modal`, [`exportProjectModal.ts`](../../apps/desktop/src/workbench/project/exportProjectModal.ts)): three scopes in `#export-scope-cards` (`sources_only`, the default; `project_bundle`; `active_doc`), the toggles `#export-include-sources-cb`, `#export-include-derived-cb`, `#export-include-assets-cb`, and a file preview `#export-file-list-preview` that escapes each path, because vault file names come from disk and may hold any character the file system allows. `#confirm-export-project-btn` downloads each file separately (`/` in its path becomes `__`); `#copy-export-markdown-btn` copies one Markdown bundle.
  - The pure model is [`projectExport.ts`](../../apps/desktop/src/workbench/project/projectExport.ts) (`buildProjectExportPackage`). Only the active document and files created or imported this session are cached in the HUD; any other file is exported as a front-matter stub.
- **New document** (`#create-doc-modal`, wired by `wireCreateDocModal` in `editor/createDocModal.ts`): `#new-source-btn` opens it on the `source` tab and `#new-case-btn` on the `case` tab (`.ks-doc-kind-switch`, `data-doc-modal-kind`). The path field shows `<project_id>/cases/` or `<project_id>/sources/` + `#new-doc-slug` + `.md`; the source tab also opens `.ks-doc-source-collapse` with a linked case and an optional first note. Submitting calls `create_markdown_file` (a case, then centers its territory) or `create_source_file`, and opens the drawer on the new document.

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

**General.** 外观与语言 holds `#lang-select` (§10). 画布与视图偏好 holds `#settings-layout-select` (the layout algorithm, the same setting as the canvas toolbar's layout menu), `#settings-edge-intensity-select` (`focus_reactive` by default, `minimal`, `full`) and `#settings-territory-padding-select` (`spacious` by default, `standard`, `compact`). Edge intensity and padding are kept in `wb` only and reset on each launch. The third group, 画布主题 (`#settings-canvas-theme-group`), is the theme gallery and customize panel ([`canvas-themes.md`](canvas-themes.md)).

**MCP Integration.** What external agents connect to and what they may do is specified in [`mcp.md`](../architecture/mcp.md); the tray settings in [`host-and-ipc.md` §4](../architecture/host-and-ipc.md). The tab offers, top to bottom:

- `#settings-enter-lightweight-btn`: switch to lightweight mode (`enter_lightweight_mcp_mode`).
- 系统托盘与项目托管配置: the managed project scope (`#settings-mcp-scope-select`), the external agents' write permission (`#settings-mcp-permission-select`: `read_only`, `confirm_writes`, `allow_writes`; sent as `set_mcp_permission`), and the tray icon status and menu status rows.
- 连接外部 AI 工具: copy rows (`data-copy-mcp`) for a Prompt, the project rules, Claude Code, Cursor, DSH, OpenCode, Codex CLI and Pi. `resolveMcpCopyText` (`tray/trayModel.ts`) copies the host-rendered rules (`system_tray.mcp_agent_rules`) for `rules`, falling back to `keystave rules --write AGENTS.md`, and the client snippet for the others.
- `#settings-follow-select`: whether the canvas follows an external agent's latest change (on by default, not persisted).

## 10. Global input and language

[`globalInput.ts`](../../apps/desktop/src/workbench/globalInput.ts) registers the document-level input once, at the end of `wireHudControls()`. Its `keydown` listener on `window` skips a press an earlier listener already handled (`defaultPrevented`, §4 rule 4), so a key the focused editor or popup used triggers nothing below.

| Key | Action |
| :--- | :--- |
| a plugin shortcut with `Cmd` / `Ctrl` / `Alt` | runs first, through the plugin host |
| `Cmd+K`, `Cmd+J` | toggle the agent panel |
| `Cmd+\` | canvas → document view in preview; preview → canvas |
| `Cmd+0` | reset the camera and fit (canvas stage, not in an input or the editor) |
| `Cmd+A` | suppressed outside inputs, the editor and `[contenteditable="true"]` so the WebView never selects HUD chrome |
| `Alt+←` | return to the last jump point (not in an input, nor in the editor, whose keymap moves the cursor with it) |
| `Esc` | closes one layer, in this order: tray menu, AI-convert popover, agent conversation menu, source-extract popover, what-if confirmation, project overview, bottom dock, canvas help popover, legacy modals (`closeAllKsModals`), the agent view in preview (back to the canvas), a temporary or hover-opened drawer, then the canvas selection |

`wireOutsideClickDismissal` closes the AI-convert, source-extract and what-if popovers and the bottom dock on a mouse-down outside them; the overview drawer (§8) and the right drawer ([`drawer-and-editor.md`](drawer-and-editor.md)) have their own checks.

**Language.** The HUD speaks `zh` (default) and `en`. `applyLanguage` ([`language.ts`](../../apps/desktop/src/workbench/language.ts)) sets `wb.currentLang` and the store's `lang`, sets `<html lang>` (`zh-CN` / `en-US`), rewrites every legacy `data-i18n`, `data-i18n-placeholder` and `data-i18n-title`, and re-renders the panels that build strings at runtime. `t(key)` falls back to the Chinese string, then to the key. The boot applies `zh`, and `#lang-select` changes the language for the session only.

**Toasts.** `showToast(message, badge)` (`core/dom.ts`) appends an item to `#ks-toast-container` for 2.4 s.

## 11. Code map

| File / folder | Responsibility |
| :--- | :--- |
| [`apps/desktop/index.html`](../../apps/desktop/index.html) | Shell markup: top bar, ribbon, sidebar panels, canvas stage, drawer, dock, every legacy dialog, `#ks-react-root`, `#ks-react-portal` |
| [`src/main.tsx`](../../apps/desktop/src/main.tsx) | esbuild entry; installs `mountHudRoot` |
| [`src/browserEntry.ts`](../../apps/desktop/src/browserEntry.ts) | Hooks, `bootWorkbench()`, public re-exports |
| [`src/index.ts`](../../apps/desktop/src/index.ts), [`src/types.ts`](../../apps/desktop/src/types.ts) | Module barrel the tests import; shared renderer-facing types |
| [`src/lib/portal.ts`](../../apps/desktop/src/lib/portal.ts) | `hudPortalContainer()` |
| [`src/lib/localDate.ts`](../../apps/desktop/src/lib/localDate.ts) | `localDateString()`: today on the local calendar, the HUD's `local_today()`; every date the HUD writes or suggests comes from it, never `toISOString()` ([PIT-35](../engineering/pitfalls-playbook.md)) |
| [`src/entityAvatar.ts`](../../apps/desktop/src/entityAvatar.ts) | DiceBear Gaze entity avatars |
| [`workbench/core/`](../../apps/desktop/src/workbench/core) | `wb`, hooks, store, island guard, modal helpers, DOM helpers, i18n, HUD state machines, window chrome, types (`ipc.ts`: [`host-and-ipc.md`](../architecture/host-and-ipc.md)) |
| [`workbench/hudRoot.tsx`](../../apps/desktop/src/workbench/hudRoot.tsx), [`workbench/ui/`](../../apps/desktop/src/workbench/ui) | React root; `useHudStore`, `PluginSlot` |
| [`workbench/workspaceSync.ts`](../../apps/desktop/src/workbench/workspaceSync.ts) | Applies a snapshot to every legacy panel; project select, sidebar lists |
| [`workbench/sidebar/`](../../apps/desktop/src/workbench/sidebar) | Sidebar state and ribbon (`leftSidebar.ts`), header scrolling (`sidebarControls.ts`), file list and chronicle model (`fileTreeModel.ts`) |
| [`workbench/overview/`](../../apps/desktop/src/workbench/overview) | Project overview drawer |
| [`workbench/project/`](../../apps/desktop/src/workbench/project) | New project, import, AI convert, export (`projectModes.ts`: [`domain-modes.md`](domain-modes.md)) |
| [`settingsControls.ts`](../../apps/desktop/src/workbench/settings/settingsControls.ts), [`settingsModal.ts`](../../apps/desktop/src/workbench/settings/settingsModal.ts) | Settings modal open / close, tabs, language select |
| [`workbench/globalInput.ts`](../../apps/desktop/src/workbench/globalInput.ts), [`workbench/language.ts`](../../apps/desktop/src/workbench/language.ts) | Shortcuts, Esc order, outside clicks; language switching |
