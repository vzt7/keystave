# Workbench Shell, Explorer & Document Editor

- **Entry points**: [`apps/desktop/index.html`](../../apps/desktop/index.html), `workbench/{core,sidebar,drawer,editor,project,settings}/`, `workbench/{workspaceSync,globalInput,language}.ts`, [`codemirrorKeystavePlugin.ts`](../../apps/desktop/src/codemirrorKeystavePlugin.ts), [`frontmatterParser.ts`](../../apps/desktop/src/frontmatterParser.ts) (`workbench/` = `apps/desktop/src/workbench/`)
- **Tests**: [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts), [`sidebarExplorerDom.test.tsx`](../../apps/desktop/src/workbench/sidebar/sidebarExplorerDom.test.tsx), [`drawerInput.test.tsx`](../../apps/desktop/src/workbench/editor/drawerInput.test.tsx), [`appZoom.test.tsx`](../../apps/desktop/src/workbench/settings/appZoom.test.tsx)
- **Related**: HUD baseline & React Islands rules: [`frontend-and-canvas.md`](../standards/frontend-and-canvas.md); visual system: [`DESIGN.md`](../../DESIGN.md); AST & domain modes: [`schemas-and-modes.md`](../standards/schemas-and-modes.md); IPC commands: [`ipc-and-mcp-contracts.md`](../standards/ipc-and-mcp-contracts.md); canvas stage & framing: [`canvas-engine.md`](canvas-engine.md); timeline & diff helpers: [`timeline-and-what-if.md`](timeline-and-what-if.md); assistant view: [`assistant.md`](assistant.md)

This document covers the desktop shell surrounding the canvas—boot & snapshot reconciliation, top bar, left sidebar, modals/settings, global input—and the right document drawer with CodeMirror 6.

---

## 1. Boot Sequence & Snapshot Reconciliation

[`main.tsx`](../../apps/desktop/src/main.tsx) wires `mountHudRoot` into `workbench/core/hooks.ts` and loads [`browserEntry.ts`](../../apps/desktop/src/browserEntry.ts), keeping `.ts` modules runnable under `node --test`. `bootWorkbench()` runs in deterministic phases on `DOMContentLoaded`:
1. **Window chrome & zoom** (`windowChrome.ts`, `appZoom.ts`): applies `<html data-window-chrome>` (macOS overlay traffic-light compensation vs fullscreen/system) and restores persisted UI zoom (`set_app_zoom` or browser CSS fallback).
2. **Persisted HUD state**: restores custom positions, viewport, and sidebar state.
3. **Panel mount**: mounts `<HudRoot>` synchronously (`flushSync`) before legacy CodeMirror, drawer, sidebar, custom select, tray, and plugin host wiring.
4. **Controls & input**: binds panel listeners, hover tooltips, and `wireGlobalShortcuts()` last.
5. **Runtime loop**: applies initial language, starts the canvas loop, fetches `snapshot_state`, subscribes to host `ks://revisions-changed` push events, and enables fallback polling (paused during pending saves or timeline playback). [Snapshot reconciliation](../standards/ipc-and-mcp-contracts.md#1-tauri-commands) coalesces duplicate notifications and checks the active project before merging a delta. External file additions preserve the open document when it still exists.

After [snapshot publication](../standards/frontend-and-canvas.md), `applySnapshotToWorkspace` (`workspaceSync.ts`) restores the project viewport, installs `canvas_theme_catalog`, reconciles controls without disturbing scroll or focus on unchanged polls ([PIT-21](../lessons/pitfalls.md)), reloads externally changed documents under `wb.isApplyingRemoteDoc` and emits plugin events with the restored view.

---

## 2. Top Bar, Ribbon & Left Sidebar

### 2.1 Top Bar (`header.ks-topbar`)

A three-track native drag bar (`data-tauri-drag-region="deep"`, intentionally without branch or undo controls):
- **Left**: brand logo and project switcher dropdown (`path_missing` routes to relocation modal, with an independently scrollable project list, auto-revealed search filter at 8+ projects, and a pinned new-project footer action).
- **Center**: unified two-tab stage toggle (`#stage-toggle-canvas` | `#stage-toggle-agent` *(default)*, `Cmd+\`) backed by `activeStageMode` (`"canvas" | "preview"`), keeping one layout shell and treating Canvas as a secondary inspection lens.
- **Right**: external open-target split menu (portaled into `#ks-react-portal` outside `.ks-topbar` so overflow never clips, [PIT-03](../lessons/pitfalls.md)) and right-drawer toggle.

### 2.2 Ribbon & Left Sidebar (`#ks-ribbon` + `aside#ks-sidebar`)

`#ks-ribbon` switches three separate full-height panels (`docs`, `entities`, `mutations`, plus plugin `sidebar.tab` panels) with Settings anchored at the bottom. `#ks-sidebar` is an **out-of-flow overlay** (`--sidebar-width`) so toggling or resizing never resizes the canvas framebuffer:
- **Pinned (`data-sidebar-state="pinned"`)**: shifts floating canvas chrome right by `--sidebar-width`; clicking the active ribbon icon collapses it.
- **Collapsed**: hovering a ribbon icon temporarily peeks the sidebar.

Panel boundaries (rendered via `sidebarStore.ts` into `[data-react-island]` hosts):
- **Docs (`<SidebarDocsIsland>`, `sidebarExplorer.ts`, `fileTreeModel.ts`)**: Nested `sources/` explorer with `files` ⇄ `chronicle` view and tier scope filters. `cases/` and `principles/` start collapsed, forbid destructive tree mutations, and offer right-click "Focus Only This Doc" (`file` scope + territory focus); `sources/` supports inline folder create/rename, OS Trash confirmation (`trash_vault_entry`), drag-move (rewriting `@source` citations via `move_source_entry`), OS external file drop (`ks://external-file-drop`), drag-to-Agent context pinning, and single/batch extraction triggers—all gated through `#source-extract-confirm-popover` (never single-click LLM turns).
- **Entities (`<SidebarEntitiesIsland>`, `entityAvatar.ts`, `entityAvatarStore.ts`)**: Renders offline built-in DiceBear SVG avatars customizable from the bundled library per project and synced live across canvas, CodeMirror, assistant, inspector, and board view. Hover previews canvas spotlight without moving the camera; click locks `highlight_entity_thread`, frames matches, and surfaces `#ks-entity-filter-pill`.
- **Mutations (`<SidebarMutationsIsland>`)**: Consolidates all external MCP and local `mutation_log` history with source filters (`all` / `external` / `local`), semantic color-coded operation icons, source-channel icons placed before timestamps, `undone` state badges, canvas node locate (`focusNodeFromAgent`), prefill-only Agent discuss (`discussMutationWithAgent`), Diff inspection (§4.3), confirmation-gated `undo_last_mutation` and `clear_mutation_log`, and `#ribbon-mutations-unread-dot` on `#ribbon-mutations-btn` for unseen external MCP writes.

---

An action confirmation expires on a project, canonical root or branch switch. The explorer binds inline edits, drops and extraction requests to their original selection. The node inspector and history diff retain the [write origin](../standards/ipc-and-mcp-contracts.md#project-write-isolation) from when they opened. Mode application retains it across YAML validation and preview. History clears unread state only after the host accepts the command. The new-note form binds the project when opened and keeps the draft on a collision. See the [required IPC fields](../standards/ipc-and-mcp-contracts.md) and [confirmation tests](../../apps/desktop/src/workbench/core/ipc.test.tsx).

## 3. Onboarding, Settings & Global Input

- **Onboarding & Project Modals**: First launch opens the skippable fullscreen `#ks-first-run-onboarding` ([`assistant.md`](assistant.md)); when no project is active, `#ks-empty-workspace-overlay` covers the stage. `#create-project-modal` opens modal-first without auto-popping the OS picker, inspects the selected folder (`inspect_project_directory`) to adapt across registered, existing `.keystave/`, and fresh directories with built-in/user modes, and lands directly on full-stage Chat (`preview` + `agent`) after submit. Missing project folders open `#relocate-project-modal`.
- **Settings (`#ks-settings-modal`, `<SettingsDialog>`, `settingsModal.ts`)**: Left-rail 5-tab navigation (`workspace`, `mcp`, `byok` in [`assistant.md`](assistant.md), `plugins` in [`plugin-kernel.md`](plugin-kernel.md), `about`), toggled via `hidden` + `data-active-settings-tab` ([PIT-14](../lessons/pitfalls.md)):
  - `workspace`: language, app zoom stepper, layout/edge/spacing controls, compact horizontal theme swatches, and collapsible mode library with YAML live preview (`preview_mode_change`) and unclassified-kind quick classification (`classify_unclassified_kind`).
  - `mcp`: lightweight background mode, project scope, permission level, auto-follow, single-client tabbed MCP snippets, and tray display toggles.
  - `about`: signed in-app updater (`appUpdater.ts`), onboarding re-entry, and local storage metadata.
- **Global Input (`globalInput.ts`), Language & Toasts**: `window` `keydown` skips `ev.defaultPrevented`, blocks non-Escape shortcuts while any modal is open, runs plugin shortcuts first, then app zoom (`Cmd/Ctrl` `+`/`-`/`0`, where `Cmd+0` resets non-100% UI zoom before fitting canvas), `Cmd+K`/`Cmd+J` (assistant), `Cmd+\` (stage mode), `Alt+←` (jump return), and composer quick-focus (`Enter`/`/` in the visible Agent area).
  - Layered `Esc` dismisses menus/popovers → bottom dock → help popover → modals → onboarding → assistant preview → `temporary` drawer → selection → entity filter. Outside-click dismissal uses `composedPath` ([PIT-47](../lessons/pitfalls.md)), and `globalInput.ts` suppresses the native WebView `contextmenu` on app chrome while preserving it in text inputs, `.cm-content`, `[contenteditable]`, and active text selections. `applyLanguage` (`language.ts`) switches `zh`/`en` across legacy DOM, `hudStore`, and CM6 pills; `showToast` dispatches into `#ks-react-portal`.

---

## 4. Right Drawer & CodeMirror 6 Document Editor

### 4.1 Layout, Width Cap & State Machine

`#ks-editor-pane` is a **real-width flex sibling** of `#ks-graph-pane` (never an overlay):
- **Stage modes & width cap (`drawerModel.ts`, `drawerMetrics.ts`, `rightDrawer.ts`)**: `#ks-editor-pane` keeps constant `flex: 0 0 auto` and `margin-left: 0` across `canvas` and `preview` so top stage switches transition `width` (`0px ⇄ var(--drawer-w) ⇄ 100%` or `calc(100% - --sidebar-width)` when pinned), `border-color`, and `opacity` from the current width without resetting `flex-basis` ([PIT-52](../lessons/pitfalls.md)). Both modes set `.drawer-head` and `.drawer-full-body` to `width: 100%; min-width: calc(var(--drawer-w, 560px) - 1px); max-width: none;` so prose never re-wraps ([PIT-06](../lessons/pitfalls.md)), switches leave no dark gap, and scrollbars stay unclipped ([PIT-51](../lessons/pitfalls.md)).
  - In `canvas` mode max width caps dynamically to preserve minimum toolbar width ([PIT-29](../lessons/pitfalls.md)). Drawer and stage switches arm `wb.drawerTransitionHoldUntilMs` (ignoring bubbled child `transitionend`) to skip intermediate canvas framebuffer resizes, and `frameLoop.ts` pauses renders once settled in `preview` ([PIT-44](../lessons/pitfalls.md)).
- **`temporary` vs `pinned` ([PIT-12](../lessons/pitfalls.md))**: Toggle cycles `closed → temporary → pinned → closed`; hovering closed previews, clicking inside settles as `temporary`. Programmatic opens default to `temporary` and never downgrade an open `pinned` drawer.
  - `temporary` dismisses on `Esc`, grip click, narrowing past the collapse threshold, or outside mousedown (exempting `#ks-react-portal`, tooltips, modals, sidebar, dock, toolbar, HUD pills, and node detail host). `pinned` ignores those and stops resize at minimum width; `Cmd+K`/`Cmd+J` toggles an open assistant closed in either mode.
- **Header views (`#drawer-view-seg`)**: Switches `agent` (`助理`), `doc` (`文档`), and plugin `rightDrawer.tab` views.

### 4.2 Lossless Frontmatter, Read-Only Structured Tiers & Autocomplete

- **Document identity.** [Editor sessions](../../apps/desktop/src/workbench/editor/documentSession.ts) bind each draft to the project ID, canonical directory, branch and logical path. Switching documents or replacing clean source text from disk resets CodeMirror history and autocomplete. A successful local save advances the baseline without clearing undo. [Editor regressions](../../apps/desktop/src/workbench/editor/documentSession.test.tsx) cover switching with pending input, delayed and failed saves, and same-path documents.
- **Pending edits.** Before navigation, the editor drains pending writes in order. A conflicting [save](../standards/ipc-and-mcp-contracts.md#2-workbench-commands-dispatch_ipc) leaves the original baseline and draft intact even when the host returns a full snapshot. Reopening the same binding restores its draft. If the user manually matches the latest known body, the host verifies the complete file still matches disk before clearing the draft. This comparison preserves external frontmatter and line endings without writing a history entry.
- **Draft protection.** Moving or trashing a file or folder checks drafts under that path. Branch promotion and discard check the selected branch, including drafts parked while viewing main. Project removal and relocation check the selected project, including inactive projects. Affected drafts block the action. The editor blocks input during these operations and undo until the host reply is applied.
- **Save ordering and shutdown.** A late acknowledgement reconciles the editor with an already published newer version only when there is no subsequent draft. Before [window release](../arch/system-and-host.md#4-system-tray--lightweight-background-mode), the editor blocks input and drains pending writes. A failed save or a draft parked on another binding vetoes release, keeping the draft in memory.
- **Draft recovery.** A blocked release or unbind offers a [recovery dialog](../../apps/desktop/src/workbench/ui/DraftRecoveryDialog.tsx), even if the original file or sandbox has disappeared. Copy the complete Markdown, explicitly confirm discard, or save a nonempty draft to a new source on the original project's writable main branch. Only a matching creation receipt retires the saved draft. Closing the dialog leaves the draft intact.
- **Host refresh.** Trusted snapshot replacements reach CodeMirror while user input is locked. Undo checks parked drafts against the branch file and both endpoints of a source move.
- **Frontmatter isolation (`frontmatterParser.ts`, `propertiesPanel.ts`)**: Leading YAML frontmatter is split out into read-only header properties while `#cm6-editor-host` mounts only the body (gutter line numbers offset to match disk lines; `.cm-gutters` stays opaque and flush left, [PIT-11](../lessons/pitfalls.md)) and reassembles byte-for-byte on debounced autosave or `Mod-s`. `jumpToEditorLine` focuses the editor only when explicitly requested or in `preview` mode so canvas clicks never steal keyboard focus ([PIT-44](../lessons/pitfalls.md)).
- **Read-only structured tiers (`codeMirrorSetup.ts`, `nodeInspectorModal.ts`)**: `cases/*`, `principles/*`, `what-if/*`, and `read_only_newer_format` projects lock CodeMirror via `EditorState.readOnly` while preserving cursor sync and pill navigation. Structured edits, polarized edges, and principle promotion route through `#node-inspector-modal` (`upsert_structured_node`, `delete_structured_node`, `promote_node_to_principle`).
- **Live-Preview pills & autocomplete (`codemirrorKeystavePlugin.ts`)**: Non-selected lines render inline widgets for plugin token rules, localized node types, statuses, polarized edges, dates, `@source`, `#id`, and `@entity` (with live avatars); clicking `#id`, `@entity`, or `@source` navigates and pushes a jump-return point. Autocomplete triggers on `- [`, indented relations, `#`, and `@` only on writable buffers.

### 4.3 `@source` Citations, Extraction & Mutation Diff

- A [selected passage](../../apps/desktop/src/workbench/editor/sourceCitations.ts) retains internal spaces, tabs and line breaks. The citation counts frontmatter and spans the first and last non-whitespace characters. Ending a selection at the start of the next line leaves that line outside the range. The [assistant](assistant.md) keeps that range even when the same text appears elsewhere.
- **Citations (`sourceCitations.ts`, `citationModel.ts`)**: Following `@source` opens the source note, highlights `#L<a>` or `#L<a>-L<b>`, and stores a return breadcrumb in `#source-manuscript-bar`. Extraction triggers live exclusively in the left sidebar `sources/` list; structured docs show read-only status, inspector buttons, and provenance chips.
- **Extraction.** The [host](../../crates/keystave-renderer/src/workbench/source_passage.rs) reads a regular UTF-8 source file. An optional range uses one-based inclusive line numbers. An excerpt must occur in the selected body, allowing normalized line endings. Without an excerpt the host takes up to two body lines, skipping frontmatter, headings, template metadata and the default instructions in an untouched new note. The citation uses the requested range or the actual lines read. [Invalid input](../../crates/keystave-renderer/tests/source_extraction.rs) stops before model access and case creation.
- **Mutation Diff (`mutationDiff.ts`)**: Renders before/after Markdown line diffs inside the drawer, frames affected canvas targets, and gates revert through confirmation → `undo_last_mutation`. The drawer, sidebar, agent cards and tray check the [host result](../../apps/desktop/src/workbench/core/undo.ts) before marking success. On conflict the drawer keeps the diff open and a toast reports the error. The confirmation pins the displayed mutation ID even if a newer entry arrives.
- **Create-document dialog (`#create-doc-modal`, `createDocModal.ts`)**: Creates `sources/` notes dated via `localDateString()`; structured `cases/*.md` are created through extraction, Cmd+K, or MCP.
