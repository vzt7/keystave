# Workbench Shell, Explorer & Document Editor

- **Owns**: [`apps/desktop/index.html`](../../apps/desktop/index.html); in `apps/desktop/src/`: `main.tsx`, `browserEntry.ts`, `index.ts`, `types.ts`, `entityAvatar.ts`, `codemirrorKeystavePlugin.ts`, `frontmatterParser.ts`, `lib/{portal,toast,localDate}.ts`, `workbench/{workspaceSync,globalInput,language}.ts`, `workbench/core/` (except `ipc.ts`, `hudStore.ts`, `islands.ts`), `workbench/sidebar/`, `workbench/drawer/`, `workbench/editor/`, `workbench/overview/`, `workbench/project/` (except `projectModes.ts`), `workbench/settings/{settingsControls,settingsModal,appUpdater,appUpdateModel}.ts`
- **Tests**: [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts), [`drawerInput.test.tsx`](../../apps/desktop/src/workbench/editor/drawerInput.test.tsx), [`createDocModal.test.tsx`](../../apps/desktop/src/workbench/editor/createDocModal.test.tsx), [`createProjectModal.test.tsx`](../../apps/desktop/src/workbench/project/createProjectModal.test.tsx), [`sidebarExplorerDom.test.tsx`](../../apps/desktop/src/workbench/sidebar/sidebarExplorerDom.test.tsx), [`dialog.test.tsx`](../../apps/desktop/src/components/ui/dialog.test.tsx), [`toast.test.tsx`](../../apps/desktop/src/components/ui/toast.test.tsx)
- **Related**: HUD baseline & React Islands rules: [`frontend-and-canvas.md`](../standards/frontend-and-canvas.md); visual system: [`DESIGN.md`](../../DESIGN.md); AST & domain modes: [`schemas-and-modes.md`](../standards/schemas-and-modes.md); IPC commands: [`ipc-and-mcp-contracts.md`](../standards/ipc-and-mcp-contracts.md); canvas stage & framing: [`canvas-engine.md`](canvas-engine.md); timeline & diff helpers: [`timeline-and-what-if.md`](timeline-and-what-if.md); assistant view: [`assistant.md`](assistant.md)

This document covers the workbench frame around the canvas—boot & snapshot reconciliation, top bar, left sidebar (`sources/` Explorer, entities, mutations), modals & settings, global input—and the right document drawer & CodeMirror 6 editor.

---

## 1. Boot Sequence & Snapshot Reconciliation

[`main.tsx`](../../apps/desktop/src/main.tsx) installs `mountHudRoot` onto `workbench/core/hooks.ts` and imports [`browserEntry.ts`](../../apps/desktop/src/browserEntry.ts), keeping `browserEntry.ts` loadable under `node --test`. On `DOMContentLoaded`, `bootWorkbench()` runs in deterministic listener order:
1. `wireWindowChrome()` — sets `<html data-window-chrome>` (`mac-overlay` with 84px traffic-light inset on `.topbar-left`, `mac-fullscreen`, or `system`).
2. `restorePersistedHudState()` — custom positions, viewport, sidebar state.
3. `mountPanels()` — `<HudRoot>` (`flushSync`) first, then CodeMirror, drawer, sidebar, custom selects, tray, plugin host, and restored drawer state.
4. `wireHudControls()` — panel `wire*` handlers, ending with `wireGlobalShortcuts()`.
5. `startWorkbench()` — `applyLanguage("zh")`, canvas render loop, initial `snapshot_state`, `ks://revisions-changed` push subscription (`listenHostRevisionsChanged` / `syncSnapshotOnHostRevisions`), and a 15 s `pollSnapshotIfChanged` fallback (2 s without native events, paused during pending saves or timeline playback).

When `callIpc` receives a new snapshot, it updates `wb.SNAP` and `hudStore`, then triggers `applySnapshotToWorkspace` (`workspaceSync.ts`): restores/fits viewport on project switch, installs `canvas_theme_catalog`, reconciles legacy panels via HTML-diffing (`lastRendered*Html` so unchanged polls preserve scroll and focus, [PIT-21](../lessons/pitfalls.md)), reloads the open editor buffer under `wb.isApplyingRemoteDoc` when disk content changed, and emits plugin graph events.

---

## 2. Top Bar, Ribbon & Left Sidebar

### 2.1 Top Bar (`header.ks-topbar`)

A 44px three-track grid (`data-tauri-drag-region="deep"`, no `#branch-select` or `#top-undo-btn`):
- **Left**: `#brand-logo`, `#project-select` (`path_missing` entries open `#relocate-project-modal`, else `switch_project`), `#new-project-btn`, and `#save-status-badge` (`synced | syncing | editing`).
- **Center**: `#stage-mode-segmented` (`#stage-toggle-canvas` | `#stage-toggle-agent` *(default)*, `Cmd+\`), a unified two-tab segmented track keeping the same layout shell while defaulting to the full-stage Agent chat view and treating Canvas as a secondary inspection lens.
- **Right**: `#top-open-target-split` (`#top-reveal-project-btn` + `#top-open-target-menu-btn` opening `<OpenTargetMenuIsland>`'s `#ks-open-target-portal` inside `#ks-react-portal` via `openTargetsStore.ts`, remembering the last non-IDE app from `list_open_targets` / `open_project_with_target` + Copy Path) and `#toggle-right-drawer-btn`. Portals mount outside `.ks-topbar` so overflow never clips them ([PIT-03](../lessons/pitfalls.md)).

### 2.2 Ribbon & Left Sidebar (`#ks-ribbon` + `aside#ks-sidebar`)

`#ks-ribbon` switches three separate full-height `section.sidebar-tab-panel` views (`docs`, `entities`, `mutations`, plus plugin `sidebar.tab` panels) with `#ribbon-settings-btn` at the bottom. `#ks-sidebar` is an out-of-flow overlay (`overflow-x: clip`, `--sidebar-width` `180..420px`, default `248px`, persisted in `keystave_left_sidebar_state_v1`) so toggling or resizing never resizes the canvas framebuffer:
- **Pinned (`data-sidebar-state="pinned"`)**: shifts floating canvas chrome (toolbar, jump-return pill, overview, dock, preview drawer) right by `--sidebar-width`; clicking the active ribbon icon collapses it.
- **Collapsed**: hovering a ribbon icon peeks (`data-sidebar-hover="true"`) and hides 110 ms after pointer leave.

Panel behaviors (each rendered into its `[data-react-island]` host via `sidebarStore.ts`):
- **Docs & nested `sources/` Explorer (`<SidebarDocsIsland>`, `sidebarExplorer.ts`, `fileTreeModel.ts`)**: Header holds `#new-source-btn`, `#sidebar-chronicle-toggle-btn` (`files` ⇄ date-grouped `chronicle` stream via `buildSidebarChronicleGroups`), `#tree-collapse-all-btn`, and `.tree-scope-pill` filters (`全部`, `cases/`, `principles/`, `sources/`).
  - `cases/` and `principles/` start collapsed (`DEFAULT_COLLAPSED_SIDEBAR_FOLDERS`); `sources/` starts root-expanded with nested subfolders collapsed (`expandedSourceSubdirs`, auto-expanding active file ancestors via `collectAncestorSourceDirs`), builds typed rows via `buildSidebarExplorerRows`, and shows extraction badges (`evaluateSourceExtractionStatus`: `unextracted`, `extracted`, `updated_pending`).
  - Supports `#ks-tree-context-menu` portaled into `#ks-react-portal` (mutating actions disabled on `cases/` & `principles/`), inline folder create / rename (`.tree-inline-input`, `validateInlineTreeEntryName`), Trash confirmation (`#ks-action-confirm-modal` → `trash_vault_entry`), internal pointer drag (`move_source_entry`), OS `ks://external-file-drop` (`import_external_paths_to_source_dir`), and drag-to-Copilot context pinning (`pinDocToAgentContext`).
- **Entities (`<SidebarEntitiesIsland>`)**: `.entity-chip` cards with offline DiceBear Gaze SVG data-URI avatars (`renderEntityGazeAvatarDataUri` in `entityAvatar.ts`), toggling `highlight_entity_thread` (`#clear-entity-filter-btn`).
- **Mutations (`<SidebarMutationsIsland>`)**: `.mutation-card` items (`classifyMutationOperation`, local `formatMutationDateTime` `YYYY-MM-DD HH:MM:SS`); clicking opens the drawer Diff view (§4.3), and `.mut-undo-btn` confirms via `#ks-action-confirm-modal` before `undo_last_mutation`.

---

## 3. Onboarding, Project Overview, Settings & Global Input

- **Onboarding & project modals (`firstRunOnboarding.ts`, `createProjectModal.ts`, `modals.ts`)**:
  - On first launch (`shouldAutoOpenFirstRunOnboarding`), the fullscreen split-stage `#ks-first-run-onboarding` (`role="region"`, `onboarding.css`) guides users through skippable Agent configuration (see [`assistant.md`](assistant.md)); `Esc` (`dismissFirstRunOnboarding`) and `#onboarding-skip-btn` dismiss it smoothly, and `#empty-workspace-agent-setup-btn` or `#settings-open-onboarding-btn` reopen it anytime.
  - When `has_active_project === false`, `#ks-empty-workspace-overlay` (`<WorkspaceOverlaysIsland>`) covers the stage (offering `#empty-workspace-open-btn`, `#empty-workspace-agent-setup-btn`, and `path_missing` relocation).
  - `#create-project-modal` opens modal-first without auto-popping the OS picker; `#new-proj-repick-btn` runs `pick_project_directory` + `inspect_project_directory` (`applyInspectionToCreateProjectModal`) to adapt across already-registered (`switch_project`), existing `.keystave/`, and fresh folders (4-tab × 7-scenario selector synced with `#new-proj-mode`, plus dynamic `#new-proj-user-modes-bar` pills from `~/.keystave/modes/` and `#new-proj-agent-custom-mode-toggle` to launch `/mode` co-creation right after creation).
  - Submitting a newly imported or created project lands directly on the `对话` (`agent`) stage so the Agent Launchpad or two-phase post-import onboarding guides the next step instead of an empty canvas. Missing folders open `#relocate-project-modal` (`relocate_project_directory` / `remove_project_from_registry`).
- **Project overview drawer (`#project-overview-drawer`, `overview/`)**: Floating overlay below the canvas toolbar driven by `stepProjectOverviewOpenState` (hover preview with 130 ms close, click to pin, outside mousedown or `Esc` to close), displaying project mode/KPIs (including `overview.kpi` plugins) and expandable `.proj-doc-card-slot` cards (`resolveOverviewCardHoverPlacement`).
- **Settings modal (`#ks-settings-modal`, `settingsModal.ts`)**: Four panes (`workspace`, `mcp`, `byok` owned by [`assistant.md`](assistant.md), `plugins` owned by [`plugin-kernel.md`](plugin-kernel.md)), toggling `hidden` + `data-active-settings-tab` ([PIT-14](../lessons/pitfalls.md)):
  - `workspace`: `#lang-select`, `#settings-layout-select`, `#settings-edge-intensity-select`, `#settings-territory-padding-select`, `#settings-canvas-theme-group`, `#settings-mode-library-group` (`modeLibrarySettings.ts` — built-in/user mode gallery, `#mode-yaml-editor-panel` live validation + `preview_mode_change` + `save_mode_to_library` / `apply_mode_to_project` / `openActionConfirmModal`-gated delete, and `#mode-unclassified-strip` quick-classify via `classify_unclassified_kind`), and signed in-app updater `#settings-app-update-group` (`appUpdater.ts` / `stepAppUpdateState` in `appUpdateModel.ts`, lighting `#ribbon-update-dot` when an update is available/installed).
  - `mcp`: `#settings-enter-lightweight-btn`, `#settings-mcp-scope-select`, `#settings-mcp-permission-select`, tray status toggles, 1-click client/rules copy rows (`resolveMcpCopyText`), and `#settings-follow-select`.
- **Global input (`globalInput.ts`), language & toasts**: `window` `keydown` skips `ev.defaultPrevented`, runs plugin shortcuts first, then `Cmd+K`/`Cmd+J` (assistant), `Cmd+\` (stage mode), `Cmd+0` (camera reset), `Alt+←` (jump return), and layered `Esc` (menus/popovers → overview → bottom dock → help popover → modals → `#ks-first-run-onboarding` → assistant preview → `temporary` drawer → selection). `wireOutsideClickDismissal` uses `eventTargetsElement` (`composedPath`, [PIT-47](../lessons/pitfalls.md)). `applyLanguage` (`language.ts`) switches `zh` / `en` across `data-i18n*`, `hudStore`, and CodeMirror pills (`refreshDynamicTokensEffect`). `showToast` dispatches onto `<Toaster>` inside `#ks-react-portal`.

---

## 4. Right Drawer & CodeMirror 6 Document Editor

### 4.1 Drawer Layout, Width Cap & State Machine

`#ks-editor-pane` is a real-width flex sibling of `#ks-graph-pane` (never an overlay):
- **Stage modes**: In `canvas` mode it animates `0px ⇄ var(--drawer-w)` (`0.24s`), keeping `.drawer-head` and `.drawer-full-body` locked at `var(--drawer-w)` so text never re-wraps mid-transition ([PIT-06](../lessons/pitfalls.md)). In `preview` mode it fills the stage (minus pinned `--sidebar-width`).
- **Width cap & transition hold (`drawerModel.ts`, `drawerMetrics.ts`, `rightDrawer.ts`)**: Default `560px` (`300..920px`), capped by `resolveCanvasDrawerMaxWidth = max(300, min(920, round(0.72 × stage), round(stage − pinnedSidebar − 280)))` so the canvas keeps ≥ `CANVAS_MIN_VISIBLE_WIDTH` (`280px`) for its toolbar ([PIT-29](../lessons/pitfalls.md)). Every state change goes through `applyRightDrawerState`, arming `wb.drawerTransitionHoldUntilMs` (`+260ms`) so the canvas skips intermediate framebuffer resizes ([PIT-44](../lessons/pitfalls.md)).
- **`temporary` vs `pinned` (`stepRightDrawerState`)**: `#toggle-right-drawer-btn` cycles `closed → temporary → pinned → closed` (hovering over closed previews `data-drawer-hover="true"`; clicking inside settles as `temporary`). Programmatic `expandRightDrawer` opens `temporary` by default and never downgrades an open `pinned` drawer.
  - **Dismissal ([PIT-12](../lessons/pitfalls.md))**: A `temporary` drawer closes on `Esc`, grip click, width drag `< 300px` (reopening past `360px` in the same drag), and capture-phase mousedown outside `DRAWER_OUTSIDE_MOUSEDOWN_EXEMPT` (`documentDrawer.ts`: exempting `#ks-react-portal`, select/autocomplete/context/extract/conversation portals, modals, sidebar rows, dock, toolbar, overview cards). A `pinned` drawer ignores those and stops resize at `300px`; `Cmd+K` / `Cmd+J` closes either mode when showing the assistant. Persisted in `keystave_right_drawer_state_v2`.
- **Header views (`#drawer-view-seg`)**: Switches `agent` (`助理`, first), `doc` (`文档`, second), and plugin `rightDrawer.tab` views inside a unified recessed track with measured `.drawer-seg-slider` (`computeDrawerSegSliderStyle`) and per-view `.drawer-head-actions`.

### 4.2 Lossless Frontmatter, Read-Only Structured Tiers & Autocomplete

- **Frontmatter isolation (`frontmatterParser.ts`, `propertiesPanel.ts`)**: `splitMarkdownFrontmatterAndBody` extracts leading `---\n...\n---\n` into `wb.currentRawFrontmatterBlock`, renders read-only pills/metadata in `#obs-properties-grid`, mounts only the body in `#cm6-editor-host` (gutter line numbers offset by `frontmatterLineCount`, `.cm-gutters` opaque `var(--bg-drawer)` flush left, [PIT-11](../lessons/pitfalls.md)), and prepends the raw block byte-for-byte on 380 ms debounced autosave or `Mod-s` (`reassembleMarkdownFrontmatterAndBody`). `jumpToEditorLine` focuses the editor only when requested or in `preview` mode.
- **Read-only structured tiers & Node Inspector (`codeMirrorSetup.ts`, `nodeInspectorModal.ts`)**: Structured documents (`cases/*.md`, `principles/*.md`, `what-if/*.md`, or any project with `read_only_newer_format: true`) lock CodeMirror via `EditorState.readOnly` (`syncEditorReadOnlyState`), preserving cursor tracking and pill clicks. Structured edits, polarized edges, and principle promotion go through `#node-inspector-modal` (`openNodeInspectorModal` → `upsert_structured_node` / `delete_structured_node` / `promote_node_to_principle`).
- **Live-Preview pills (`codemirrorKeystavePlugin.ts`)**: Replaces tokens on unselected lines with `.cm-ks-pill` widgets (`plugin` `editor.tokenRule` first, then `node_type` localized via `resolveNodeTypeLabel`, `status_falsified` / `status_stale`, `source_ref`, `edge_positive` / `edge_negative`, `node_id`, `date_tag`, `entity_tag`). Clicking `node_id`, `entity_tag`, or `source_ref` navigates/frames (pushing a jump-return point). Cursor movement updates `wb.focusedNodeId` via `extractNodeIdAtCursorLine`.
- **Autocomplete (`resolveKeystaveEditorCompletions`)**: Pure completion menu (`.cm-ks-autocomplete-menu` on `body`, active when `!update.state.readOnly`) triggered on `- [` (mode tags), indented `<-` / `->` / `!` (6 polarized relations), `#` (scene node IDs + snippets), and `@` (`localDateString()`, indented `@source: sources/`, `@entity` names).

### 4.3 `@source` Citations, Extraction & Mutation Diff

- **Citations & `#source-manuscript-bar` (`<DocHeaderPropertiesIsland>`, `sourceCitations.ts`, `citationModel.ts`, `drawerStore.ts`)**: `openSourceCitation` stores `wb.sourceReturnBreadcrumb`, opens the source file, and highlights `#L<a>-L<b>`.
  - On `sources/*.md`, `#source-manuscript-bar` shows Back to Document, extraction state, and `#extract-source-to-case-btn` (`#source-extract-confirm-popover` portaled into `#ks-react-portal` via `stepSourceExtractConfirmPopoverState`: `copy-mcp-prompt` or `confirm` → `hooks.extractSourceViaAgent`).
  - On `cases/*.md` / `principles/*.md` / `what-if/*.md`, it displays the structured read-only / newer-format badge (`data-structured-readonly`), `#doc-add-node-btn` / `#doc-edit-node-btn` inspector controls, and up to 4 `.smb-source-chip` provenance chips.
- **Mutation Diff (`<DocMutationDiffIsland>`, `mutationDiff.ts`, `drawerStore.ts`)**: `openMutationDiffInDrawer(mutationId)` sets `.drawer-view-doc[data-diff-open="true"]`, renders line diffs (`resolveMutationBeforeAfterMarkdown`, `computeMarkdownLineDiff`) in `#doc-mutation-diff-panel`, frames the affected node/branch/territory, and routes `#diff-revert-mutation-btn` (`revertActiveMutationDiff`) through `#ks-action-confirm-modal` → `undo_last_mutation`.
- **Create-document dialog (`#create-doc-modal`, `createDocModal.ts` / `createDocModel.ts`)**: Creates `sources/[<parentDir>/]<slug>.md` dated via `localDateString()` (`vaultPathLabel` preview, `buildCreateSourcePayload` → `create_source_file`); structured `cases/*.md` are authored via extraction, Cmd+K, or MCP.
