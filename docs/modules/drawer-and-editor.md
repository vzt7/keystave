# Right Drawer & Editor

- **Owns**: `apps/desktop/src/workbench/drawer/`, `apps/desktop/src/workbench/editor/`, `apps/desktop/src/codemirrorKeystavePlugin.ts`, `apps/desktop/src/frontmatterParser.ts`
- **Tests**:
  - `node --test`: [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts) (drawer markup and `stepRightDrawerState` assertions; "expanded drawer leaves the canvas room for its toolbar beside the pinned sidebar"; "Obsidian 1.5+ Properties parser splits YAML frontmatter and reassembles losslessly"; "CodeMirror 6 Live-Preview scanner tokenizes Keystave pills and resolves cursor node ID"; "resolveKeystaveEditorCompletions suggests ..."; "Three-Tier Epistemic Funnel ..."; "Mutation History Diff View ..."), [`canvasPerf.test.ts`](../../apps/desktop/src/workbench/canvas/canvasPerf.test.ts) ("Right drawer transition canvas jitter prevention (PIT-44)").
  - Vitest: [`drawerInput.test.tsx`](../../apps/desktop/src/workbench/editor/drawerInput.test.tsx) (editor keys, outside mousedown), [`createDocModal.test.tsx`](../../apps/desktop/src/workbench/editor/createDocModal.test.tsx) (the source tab's `create_source_file` payload).
- **Related**:
  - [hud-shell.md](hud-shell.md): top bar (stage toggle, save badge), left sidebar (file list, mutation cards, source extraction status), global input wiring, create-doc modal markup.
  - [assistant.md](assistant.md): the assistant view (`#agent-panel-view`) that shares this drawer, and the extraction run it starts.
  - [canvas.md](canvas.md): how the canvas holds its size during drawer transitions and centers the camera.
  - [timeline-and-what-if.md](timeline-and-what-if.md): line diff and before/after resolution behind the mutation diff view, and the what-if sandbox bar in the document view.
  - [plugin-kernel.md](plugin-kernel.md): `rightDrawer.tab`, `editor.headerAction` and `editor.tokenRule` slots.
  - [storage-and-schema.md](../architecture/storage-and-schema.md) §2 and §4: the Markdown grammar the editor highlights, and the `mutation_log` behind undo.
  - [host-and-ipc.md](../architecture/host-and-ipc.md) §3: the `dispatch_ipc` commands named here.

The right drawer (`#ks-editor-pane`) is the content area beside the canvas: it shows the active document in a CodeMirror editor, the assistant, or a plugin tab. This doc owns the drawer's widths, states and dismissal rules, and the document editor inside it: properties, token pills, autocomplete, source citations, source extraction and the mutation diff view.

## 1. Rules

1. The drawer is a real-width flex sibling of `#ks-graph-pane`, never an overlay: in `canvas` stage mode it takes `var(--drawer-w)` of the stage and `0px` when closed. The expanded width lives only in `--drawer-w` on `#unified-main-stage`, written by `syncCanvasDrawerWidth` (§2.2).
2. `.drawer-head` and `.drawer-full-body` keep `width`, `min-width` and `max-width` at `var(--drawer-w)` in `canvas` mode, so opening and closing never re-wraps text; only a width drag may ([PIT-06](../engineering/pitfalls-playbook.md)).
3. Every drawer state change goes through `applyRightDrawerState` ([`rightDrawer.ts`](../../apps/desktop/src/workbench/drawer/rightDrawer.ts)), which arms `wb.drawerTransitionHoldUntilMs` when the drawer opens or closes in `canvas` mode. Never set `data-drawer-state` directly: the canvas would resize its framebuffer on every transition frame ([PIT-44](../engineering/pitfalls-playbook.md); guarded by `canvasPerf.test.ts`).
4. Any expansion other than the toggle button calls `expandRightDrawer(options)`. It opens `temporary` unless `{ mode: "pinned" }` is passed, and it never turns an open `pinned` drawer into `temporary`, even when a caller asks for it (guarded by the `stepRightDrawerState` assertions).
5. A `temporary` drawer must always have a way out: outside mousedown, `Esc`, a click on the left grip, and `Cmd+K` / `Cmd+J` (§4). A `pinned` drawer ignores the first three ([PIT-12](../engineering/pitfalls-playbook.md)).
6. The CodeMirror gutter (`.cm-gutters`) stays opaque (`var(--bg-drawer)`) and flush with the drawer's left edge: `.cm-scroller` has no left padding and `.drawer-view-doc` uses `inset: 0` in `canvas` mode. Any strip left of the sticky gutter shows horizontally scrolled lines through it. No test guards this; check it by eye after CSS changes.
7. The editor holds only the document body. The frontmatter block is kept byte-exact (`wb.currentRawFrontmatterBlock`) and prepended unchanged on every save; never rebuild it from the parsed properties (guarded by the parser test).
8. The drawer state machine (`stepRightDrawerState`), the width cap (`resolveCanvasDrawerMaxWidth`), the slider math, the frontmatter parser, the token scanner and the completion resolver stay pure functions, so `node --test` covers them without a DOM.
9. The drawer head carries only the view track and the head action bars. `workbench.test.ts` asserts that `#toggle-raw-yaml-btn`, `#drawer-full-preview-btn` and `#drawer-collapse-peek-btn` are absent from `index.html`.

## 2. Layout and width

### 2.1 Stage modes

`#unified-main-stage` is a flex row: `#ks-graph-pane` (`flex: 1 1 0%`) and `#ks-editor-pane`. Its `data-stage-mode` picks the drawer layout:

- `canvas`: the drawer is `flex: 0 0 var(--drawer-w)` with a 1px left hairline. Closed (`data-drawer-state="closed"`), it is `0px` wide, transparent and ignores the pointer. `width` and `flex-basis` animate over `0.24s cubic-bezier(0.22, 1, 0.36, 1)` ([DESIGN.md › What to animate](../../DESIGN.md#what-to-animate)).
- `preview`: the drawer fills the stage (minus `--sidebar-width` when the left sidebar is pinned) and the grip is hidden. The stage toggle and `Cmd+\` switch modes ([hud-shell.md](hud-shell.md)); `setStageMode` persists the mode; entering `preview` focuses the editor when the document view is shown.

### 2.2 Width

Constants in [`drawerModel.ts`](../../apps/desktop/src/workbench/drawer/drawerModel.ts):

| Constant | Value | Use |
| :--- | :--- | :--- |
| `DRAWER_DEFAULT_WIDTH` | 560 | Initial width; a double-click on the grip restores it |
| `DRAWER_MIN_WIDTH` / `DRAWER_MAX_WIDTH` | 300 / 920 | Drag range of the width preference |
| `DRAWER_MAX_STAGE_RATIO` | 0.72 | Shown width is at most 72% of the stage |
| `CANVAS_MIN_VISIBLE_WIDTH` | 280 | Canvas width left beside the pinned sidebar (room for the canvas toolbar's icon-only density) |
| `DRAWER_EXPAND_AT` | 360 | A drag that closed the drawer reopens it past this width |
| `DRAWER_GRIP_HIT_ZONE` | 8 | Width of the grip zone at the left edge |

The dragged width is a preference (`wb.canvasDrawerWidth`, persisted). The shown width is that preference capped by `resolveCanvasDrawerMaxWidth(stageWidth, pinnedSidebarWidth)` = `max(300, min(920, round(0.72 × stage), round(stage − pinned sidebar − 280)))`. `syncCanvasDrawerWidth` ([`drawerMetrics.ts`](../../apps/desktop/src/workbench/drawer/drawerMetrics.ts)) writes it to `--drawer-w` and sets `wb.canvasRectNeedsSync`; it runs on window resize, on sidebar pin / collapse and on sidebar width changes, so a narrow window shrinks the drawer only while it lasts.

### 2.3 Transition hold

When the drawer opens or closes in `canvas` mode, `applyRightDrawerState` sets `wb.drawerTransitionHoldUntilMs` to now + 260 ms, just longer than the 240 ms CSS transition. Until then, or until the pane's `width` / `flex-basis` `transitionend`, the canvas keeps measuring the full stage width instead of the animating one ([canvas.md](canvas.md), [PIT-44](../engineering/pitfalls-playbook.md)). Code that centers the camera after opening the drawer must compute the settled width from the target drawer state ([PIT-23](../engineering/pitfalls-playbook.md)).

### 2.4 Grip and resize

`.drawer-edge-grip` is the 8px `col-resize` zone at the drawer's left edge ([`documentDrawer.ts`](../../apps/desktop/src/workbench/editor/documentDrawer.ts)). Its 2px × 34px pill shows at `opacity: 0.22` while the drawer is expanded and grows to 52px at full opacity on hover or during a drag.

- A drag starts after 3px of movement; dragging left widens. The width is clamped to the current cap.
- In `temporary` mode, dragging below 300px closes the drawer live, and dragging back past 360px in the same gesture reopens it. In `pinned` mode the width stops at 300px.
- During a drag the pane has `data-drawer-resizing="true"` (no transition) and `body` has `ks-drawer-resizing`. On `mouseup` the width is saved and the trailing `click` is swallowed; `window` `blur` also ends an active drag and clears `ks-drawer-resizing` ([PIT-46](../engineering/pitfalls-playbook.md)).
- A click without a drag closes a `temporary` drawer (§4). A double-click restores 560px.

## 3. States and the toggle button

### 3.1 State

The runtime keeps `wb.activeStageMode`, `wb.canvasDrawerState` (`closed` / `expanded`) and `wb.rightDrawerState` (`RightDrawerOpenState`: `expandMode`, `lastExpandMode`, `hoverOpen`, `hoverClickedInside`). Expanded has two modes: `temporary` (临时展开) and `pinned` (固定展开). The pure `stepRightDrawerState(prev, action, explicitMode?)` decides every transition:

| Action | Result |
| :--- | :--- |
| `hover_enter` | Closed in `canvas` mode: opens as a hover preview (`temporary`, `hoverOpen`) |
| `hover_leave_timeout` | Closes a hover preview nobody clicked inside |
| `click_inside` | Turns a hover preview into a settled drawer, `temporary` unless `explicitMode` says `pinned` |
| `click_outside` | Closes a `temporary` drawer or a hover preview in `canvas` mode; a `pinned` drawer stays |
| `click_toggle_btn` | Closed or unclicked hover preview → `temporary` → `pinned` → closed; in `preview` mode → `canvas`, closed |
| `expand_from_other` | Opens; an open `pinned` drawer stays `pinned`, an open `temporary` one stays `temporary` unless `pinned` is asked, a closed one becomes `explicitMode` or `temporary` |
| `close` | Closes |

The defaults are `canvas`, expanded, `temporary`, 560px, document view; the persisted state replaces them at boot.

### 3.2 Toggle button and hover preview

`#toggle-right-drawer-btn` in the top bar steps the cycle (`toggleRightDrawer`). After a click that closes the drawer, hover preview stays off until the pointer leaves the button. Hovering the button over a closed drawer in `canvas` mode opens the hover preview (`#ks-editor-pane[data-drawer-hover="true"]`, not persisted). Leaving both the button and the drawer starts a 150 ms timer that closes it; a 10px `::after` bridge under the button (10px wider on each side) keeps the pointer path between them covered. A mousedown or click inside the drawer (capture phase) settles it as `temporary`.

The button reflects the state in `data-drawer-open`, `data-drawer-mode` (`closed` / `temporary` / `pinned`; a hover preview shows `temporary`), `data-drawer-hover`, `data-last-expand-mode`, `aria-expanded` and an `aria-label` from `top.drawerTip*`. While hovered it shows `#ks-right-drawer-tooltip` (`data-tip-mode`; 已收起 / 悬浮预览 / 临时展开 / 固定展开, Closed / Hover Preview / Temporary / Pinned) and three icons `.drawer-icon-closed` / `-temporary` / `-pinned`.

### 3.3 Opening and closing from code

- `expandRightDrawer({ mode?, view?, exitPreviewToCanvas?, persist? })` cancels the hover timer, switches the view, optionally leaves `preview` mode, then applies `expand_from_other`. When the stage stays in `preview` mode and no `mode` is given, it only switches the view. Callers include the file list, `@source` pills and chips, mutation cards, territory title headers, project overview cards, created documents, the view track, the assistant and plugins (`ctx.ui.activateRightDrawerTab(tab, mode)`).
- `closeRightDrawer({ exitPreviewToCanvas?, persist? })` applies `close` and sends the plugin tab lifecycle event `close` for the shown view.
- `applyRightDrawerState` writes `data-drawer-state` and `data-drawer-expand-mode` on both `#ks-editor-pane` and `#unified-main-stage`, syncs the button, persists (unless told not to) and asks CodeMirror to re-measure on the next frame.

### 3.4 Persistence

`localStorage["keystave_right_drawer_state_v2"]` (`RIGHT_DRAWER_STORAGE_KEY`) holds `stageMode`, `drawerState`, `expandMode`, `lastExpandMode`, `rightView` and `drawerWidth`. `loadRightDrawerStateFromStorage` replays it at boot through `closeRightDrawer` / `expandRightDrawer`, so a restored drawer gets the same attributes as a live one. Read and write errors are ignored.

## 4. Dismissal

| Trigger | `temporary` or hover preview | `pinned` |
| :--- | :--- | :--- |
| Mousedown outside the drawer and the toggle button | Closes | Stays open |
| `Esc` (after higher Esc layers) | Closes | Stays open |
| Click in the 8px grip zone | Closes | Stays open |
| Width drag below 300px | Closes | Width stops at 300px |
| `#toggle-right-drawer-btn` | Becomes `pinned` (hover preview: becomes `temporary`) | Closes |
| `Cmd+K` / `Cmd+J` | Closes when the assistant view is shown, otherwise opens the assistant | Same: closes a `pinned` drawer that shows the assistant |

**Outside mousedown** is one capture-phase `mousedown` listener on `document` (`initPureDocumentDrawerInteractions`), active only in `canvas` mode. Any canvas mousedown counts as outside, a node hit or the start of a pan included. `DRAWER_OUTSIDE_MOUSEDOWN_EXEMPT` in [`documentDrawer.ts`](../../apps/desktop/src/workbench/editor/documentDrawer.ts) lists what never counts:

- Controls that open or feed the drawer: `#ks-react-portal`, `.ks-custom-select-portal` (the shared select menu and the BYOK model list), `.ks-modal-backdrop`, `#stage-toggle-preview`, `#sidebar-chronicle-toggle-btn`, the file list's rows, pills and mode buttons, `.mutation-card`, `.ks-plugin-list-card`, `#aeon-scrubber-dock`, `#canvas-zoom-hud`, `.pane-tab-bar` and `.proj-doc-card-slot`.
- Body-level popovers that belong to the drawer's or sidebar's content: `.cm-ks-autocomplete-menu`, `#ks-tree-context-menu`, `#source-extract-confirm-popover` and `#agent-conversation-menu`. The listener runs in the capture phase, before a popover's own handlers, so their `stopPropagation()` cannot protect them. A new popover the drawer appends to `body` joins this group.

**`Esc`** is layered in `wireGlobalShortcuts` ([`globalInput.ts`](../../apps/desktop/src/workbench/globalInput.ts)), which ignores a press an earlier listener already `defaultPrevented` (§6.2): the tray menu, `#ks-tree-context-menu`, the conversation menu, the source-extraction popover, the what-if confirmation, the project overview, the bottom dock, the canvas help popover and open modals close first. Next, `preview` mode on the assistant view returns to `canvas` with the drawer open. Only then does `Esc` close a `temporary` drawer or hover preview; otherwise it clears the canvas selection.

**`Cmd+K` and `Cmd+J`** both call `toggleAgentPanel` ([assistant.md](assistant.md)): if the assistant view is visible (drawer expanded on it, or `preview` mode on it) the drawer closes and the stage returns to `canvas`; otherwise `openAgentPanel` expands the drawer on the assistant view.

## 5. Drawer head and views

`.drawer-head` is 38px high, matching the canvas toolbar (`.pane-tab-bar`). It holds:

- `#drawer-view-seg` (`role="tablist"`, `data-overflow-x="scroll-hidden"`): `[data-right-view-btn="doc"]` (文档 / Doc), `[data-right-view-btn="agent"]` (助理 / Copilot) and one button per plugin `rightDrawer.tab`. Buttons never wrap (`flex: 0 0 auto`); the track scrolls horizontally with a hidden scrollbar, and a vertical wheel scrolls it sideways (`computeHorizontalWheelTranslation`). Clicking a button calls `expandRightDrawer({ view })`.
- `.drawer-seg-slider`, sized from the active button by `computeDrawerSegSliderStyle` through `--seg-slider-w` / `--seg-slider-x`. `syncDrawerViewSegSlider(scrollActiveIntoView)` also scrolls the active button into view with 6px of margin; a `ResizeObserver` and a `MutationObserver` on the track re-sync it.
- `.drawer-head-actions[data-for="doc"]` for plugin `editor.headerAction` buttons and `.drawer-head-actions[data-for="agent"]` for the assistant's `.ap-subview-seg`; only the bar of the shown view is active.

`setRightPanelView(view)` sets `#ks-editor-pane[data-right-view]` and `.active-drawer-view`, sends the plugin tab lifecycle events (`close` for the previous view, then `open` and `activate`), persists the view, and re-renders the assistant or re-measures the editor. The views are absolutely positioned layers that cross-fade with a 20px slide (`opacity 0.2s`, `transform 0.26s`).

## 6. Document view

`.drawer-view-doc` stacks, top to bottom: `#doc-mutation-diff-panel` (§8), `#doc-whatif-sandbox-bar` ([timeline-and-what-if.md](timeline-and-what-if.md)), `#ks-doc-header` (`#active-tab-filename`, `#obs-doc-title`, `#obs-properties-grid`, `#source-manuscript-bar`) and `#cm6-editor-host`.

### 6.1 Frontmatter and properties

`splitMarkdownFrontmatterAndBody` ([`frontmatterParser.ts`](../../apps/desktop/src/frontmatterParser.ts)) treats a file as having frontmatter only when it starts with `---\n` and has a closing `\n---\n`. The raw block runs through the closing marker and the blank line after it, if there is one; `frontmatterLineCount` is its line count. Properties are read as flat `key: value` lines, and `[a, b]` values become lists. `reassembleMarkdownFrontmatterAndBody` prepends the raw block unchanged.

`renderObsidianPropertiesPanel` ([`propertiesPanel.ts`](../../apps/desktop/src/workbench/editor/propertiesPanel.ts)) runs whenever a snapshot brings new file content. It sets the title (`title`, else the first `# ` heading, else `case_id`, else `principles_set`) and renders every other property read-only in `#obs-properties-grid`: `tags` as pills, `status` as a badge with a dot, `summary` as a clipped row, the rest as monospace text. It then renders the source bar (§7.2) and returns the body for the editor. Nothing in the UI edits frontmatter.

### 6.2 Editor

`initCodeMirrorEditor` ([`codeMirrorSetup.ts`](../../apps/desktop/src/workbench/editor/codeMirrorSetup.ts)) mounts CodeMirror 6 in `#cm6-editor-host` at boot. It uses Markdown mode, history, the active-line highlight, the Keystave live-preview extension (§6.3) and line numbers offset by `frontmatterLineCount`, so the gutter shows file line numbers.

- **Saving**: each body change sets the save badge to editing and saves 380 ms after the last keystroke through `save_markdown_file`, with the frontmatter prepended (`saveMarkdownNow` in [`editorCore.ts`](../../apps/desktop/src/workbench/editor/editorCore.ts); the badge then shows the elapsed milliseconds). `Mod-s` saves at once.
- **Snapshots**: when the snapshot's active file or content differs from what was last loaded, [`workspaceSync.ts`](../../apps/desktop/src/workbench/workspaceSync.ts) replaces the editor body under `wb.isApplyingRemoteDoc` (no save, no completion). New `- [` lines in the same file get the `cm-ks-ai-woven-line` highlight.
- **Keys**: CodeMirror calls `preventDefault()` on a key its keymap handles, and the window-level shortcuts skip such a press ([hud-shell.md §4](hud-shell.md#4-react-and-legacy-coexistence) rule 4). So `Escape` that closes the autocomplete menu or collapses a selection leaves the drawer open, and `Shift-Mod-k` deletes the line without toggling the assistant. The keymap leaves `Mod-k` and `Mod-j` unbound, so they reach the window handler and toggle the assistant as they do elsewhere (§4); an `Escape` the editor does not handle closes a `temporary` drawer.
- **Clicks**: a mousedown on empty space below the text puts the cursor at the end of the document.

`jumpToEditorLine(fileLine, nodeId?, focusEditor?)` converts a file line to a body line, selects it, scrolls it to the center and gives it the woven-line highlight. It focuses the editor only when `focusEditor` is true or in `preview` mode, because focusing a drawer that is still `0px` wide makes the browser scroll its ancestors ([PIT-44](../engineering/pitfalls-playbook.md)).

### 6.3 Token pills

`createKeystaveLivePreviewExtension` ([`codemirrorKeystavePlugin.ts`](../../apps/desktop/src/codemirrorKeystavePlugin.ts)) replaces Keystave tokens with `.cm-ks-pill` widgets (`data-kind`, `data-raw`, `data-subkind`) on every line except the lines a selection touches, which show raw Markdown. `scanKeystaveLineTokens` runs plugin `editor.tokenRule` patterns first, then the built-in kinds:

| Kind | Matches |
| :--- | :--- |
| `node_type` | `[fact]`-style tags from the built-in list, or any 1–12 character `[tag]` followed by `#id`; labelled by `resolveNodeTypeLabel` for the active UI language (`setActiveEditorLang`) and domain mode (`setActiveEditorDomainMode`, [domain-modes.md](domain-modes.md)) |
| `status_falsified` / `status_stale` | `(falsified)` or `(falsified @YYYY-MM-DD)`; `(stale)` |
| `source_ref` | `@source: sources/<subpath>.{md,markdown,txt}#L<a>-L<b> "label"` (also `@引用:` / `@来源:`) |
| `edge_positive` / `edge_negative` | `<- causes:`, `<- supports:`, `<- depends_on:`, `-> links:`; `! falsifies:`, `! supersedes:` |
| `node_id`, `date_tag`, `entity_tag` | `#id`, `@YYYY-MM-DD`, `@name` |

The grammar itself belongs to [storage-and-schema.md](../architecture/storage-and-schema.md) §2. Three pill kinds act on click: `node_id` selects the node and centers the camera on it, `entity_tag` toggles the entity thread (`highlight_entity_thread`) and frames it, and `source_ref` opens the citation (§7.1). Node and source clicks first push a jump-return point ([canvas.md](canvas.md)). The extension also marks indented edge and `@source` lines (`cm-ks-indented-edge-line`), `## ` lines and `# ` lines.

When the selection moves, `extractNodeIdAtCursorLine` finds the nearest `- [type] #id` line at or up to 8 lines above the cursor. A new node id becomes `wb.focusedNodeId` and updates the cursor node indicator, the floating node inspector and the source bar.

### 6.4 Autocomplete

`resolveKeystaveEditorCompletions({ linePrefix, modeId, lang, nodes, entities })` is pure; the editor calls it on each edit, and on cursor moves while the menu is open, as long as the editor has focus and nothing is selected. It is off for `sources/*.md`. Suggestions (with `detail` localized to `lang`), at most 8 for ids and `@` items:

- `- [` → `[fact]`, `[note]`, `[idea]`, `[decision]`, `[outcome]`, each with the active mode's label; typing filters by tag or label.
- An indented `<-`, `->` or `!` (optionally after `- `) → `<- causes: #`, `<- supports: #`, `<- depends_on: #`, `-> links: #`, `! falsifies: #`, `! supersedes: #`.
- `#` after a space, `:` or `(` → node ids of the current scene, matched on id or content, with a 34-character content snippet.
- `@` → today's date on the local calendar (`localDateString`, not UTC), `@source: sources/` (only on an indented line) and the project's entity names.

The menu (`.cm-ks-autocomplete-menu`, 284px, appended to `body`) sits under the replaced text. `ArrowUp` / `ArrowDown` move, `Enter` or `Tab` accept, `Escape` closes only the menu (§6.2), and a mousedown on an item accepts it without closing a `temporary` drawer (§4).

## 7. Source citations and extraction

### 7.1 Opening a citation

`openSourceCitation(raw, originNodeId?)` ([`sourceCitations.ts`](../../apps/desktop/src/workbench/editor/sourceCitations.ts)) parses the citation (`parseSourceCitationSpec` in [`citationModel.ts`](../../apps/desktop/src/workbench/editor/citationModel.ts)) and expands the drawer on the document view. It records a return breadcrumb (`wb.sourceReturnBreadcrumb`: the case being read, or the origin node's case and line) and opens the source with `open_markdown_file`. Then it selects and highlights the cited line range, converting file lines to body lines, and shows a toast with the citation label.

### 7.2 Source bar (`#source-manuscript-bar`)

`renderSourceAndProvenanceBar` has two modes:

- **Source note** (`sources/*.md`, class `mode-source`): an optional 返回文档 / Back to Document button that reopens the breadcrumb's case and node, the extraction status badge (`data-extraction-state`: `unextracted` / `extracted` / `updated_pending`, from `evaluateSourceExtractionStatus`; [hud-shell.md](hud-shell.md)) and `#extract-source-to-case-btn` (提炼为节点 / Extract to Document).
- **Provenance** (any other document, class `mode-provenance`): up to 4 `.smb-source-chip` buttons for the citations of the selected nodes, or of the focused node; when those cite nothing, of every main-branch node in the active case. Clicking one calls `openSourceCitation`. With no citations the bar is hidden.

### 7.3 Extraction popover

`#extract-source-to-case-btn` toggles `#source-extract-confirm-popover`, a body-level popover (316px) placed under the button. The button's mousedown is prevented, so an editor selection survives the click. The scope is the selected text with its file line range (`L<a>` or `L<a>-L<b>`), or the whole note when nothing is selected. Actions (`data-extract-popover-action`):

- `cancel` closes the popover.
- `copy-mcp-prompt` copies `buildSourceExtractionAgentPrompt(...)` for an external MCP agent (no BYOK needed) and shows a toast.
- `confirm` calls `extractActiveSourceToCase`, which runs `hooks.extractSourceViaAgent` (the assistant's extraction run, [assistant.md](assistant.md)).

The popover closes on an outside mousedown, on `Esc`, and when the active document is no longer that source. Its open / toggle / close logic is the pure `stepSourceExtractConfirmPopoverState`.

## 8. Mutation diff view

Clicking a `.mutation-card` in the left sidebar calls `openMutationDiffInDrawer(mutationId)` ([`mutationDiff.ts`](../../apps/desktop/src/workbench/drawer/mutationDiff.ts)). It opens the mutation's file if needed and resolves the before / after Markdown (`resolveMutationBeforeAfterMarkdown`, `computeMarkdownLineDiff`; [timeline-and-what-if.md](timeline-and-what-if.md)). It sets `.drawer-view-doc[data-diff-open="true"]`, which hides the header, sandbox bar and editor and shows `#doc-mutation-diff-panel`:

- `#diff-mut-title` (readable summary), `#diff-mut-meta` (document, channel, time) and `#diff-mut-stats` (`+N / -M`).
- `#doc-mutation-diff-body`: one row per line with old and new line numbers and `diff-line-add` / `diff-line-del` / `diff-line-ctx`; the first change scrolls into view.
- `#diff-revert-mutation-btn` (还原到此变更前 / Revert to Before) confirms through `#ks-action-confirm-modal` (`requestUndoMutationWithConfirm`), then closes the view and calls `undo_last_mutation` with the mutation id; `#diff-close-btn` (返回编辑 / Back to Editor) closes it.

It also expands the drawer on the document view (leaving `preview` mode), marks the card `.active-diff`, and frames the change on the canvas: the what-if branch named in the summary when it is shown, else the `#node` it names, else the case's territory. The view closes when a file-list item or a canvas node is selected, when the card's own undo runs, and when the mutation leaves `recent_mutations`.

## 9. Create-document modal

[`createDocModal.ts`](../../apps/desktop/src/workbench/editor/createDocModal.ts) wires `#create-doc-modal` (markup and layout: [hud-shell.md](hud-shell.md)), opened by `#new-case-btn` and `#new-source-btn`.

- Switching the kind (`[data-doc-kind-tab]`) resets the title and slug defaults, swaps the hint and submit label (创建文档 / Create Document, 创建随写 / Create Note) and shows the source-only fields (linked case, body).
- Defaults come from `createDocDefaults` (`createDocModel.ts`), dated by the local calendar (`localDateString`): a case is `<date> 关键决策与因果复盘 #<n>` / `<date> Case Review #<n>` with slug `<date>-case-<n>` (`<date>-case` if cleared), a source `<date> 随写与会议原始记录 #<n>` / `<date> Field & Meeting Note #<n>` with slug `<date>-note-<n>` (`<date>-field-note` if cleared).
- The slug follows the title until edited: lowercase ASCII words when there are at least 3 characters of them, else `<date>-<kind>-<n>`. `#new-doc-path-preview` shows `<project>/<cases|sources>/<slug>.md`, without the `<project>/` part while the snapshot names no project (`vaultPathLabel`; the mutation diff labels paths the same way).
- Submit calls `create_markdown_file` (case: then centers the camera on the new territory) or `create_source_file`, then opens the drawer on the document view. The source payload comes from `buildCreateSourcePayload` (`createDocModel.ts`) and names the linked case; the host writes `content` as the whole file, so a typed first note is sent there inside a full note (the title heading, a `cases/<id>.md` line for the linked case, the note under a `<date> 原始记录` heading), and without one `content` is left out and the host writes its template.

## 10. Code map

| File / folder | Responsibility |
| :--- | :--- |
| [`workbench/drawer/drawerModel.ts`](../../apps/desktop/src/workbench/drawer/drawerModel.ts) | Pure: width constants, `resolveCanvasDrawerMaxWidth`, `stepRightDrawerState`, `RightDrawerExpandOptions`, `computeDrawerSegSliderStyle`, storage key |
| [`workbench/drawer/drawerMetrics.ts`](../../apps/desktop/src/workbench/drawer/drawerMetrics.ts) | Shown drawer width, `--drawer-w`, width preference; floating sidebar's visible width |
| [`workbench/drawer/rightDrawer.ts`](../../apps/desktop/src/workbench/drawer/rightDrawer.ts) | `applyRightDrawerState`, `expandRightDrawer`, `closeRightDrawer`, `toggleRightDrawer`, persistence, stage mode, view switching, toggle button and tooltip sync |
| [`workbench/drawer/drawerControls.ts`](../../apps/desktop/src/workbench/drawer/drawerControls.ts) | Diff view buttons |
| [`workbench/drawer/mutationDiff.ts`](../../apps/desktop/src/workbench/drawer/mutationDiff.ts) | Mutation diff view |
| [`workbench/editor/documentDrawer.ts`](../../apps/desktop/src/workbench/editor/documentDrawer.ts) | Pointer wiring: toggle hover and click, inside click, grip resize, outside mousedown |
| [`workbench/editor/codeMirrorSetup.ts`](../../apps/desktop/src/workbench/editor/codeMirrorSetup.ts) | Editor construction, keymap, autosave, autocomplete menu, pill clicks |
| [`workbench/editor/editorCore.ts`](../../apps/desktop/src/workbench/editor/editorCore.ts) | Woven-line highlight, save and save badge, `jumpToEditorLine` |
| [`workbench/editor/propertiesPanel.ts`](../../apps/desktop/src/workbench/editor/propertiesPanel.ts) | Title and properties grid |
| [`workbench/editor/citationModel.ts`](../../apps/desktop/src/workbench/editor/citationModel.ts) | Pure: citation parsing, a node's linked sources, extraction prompt |
| [`workbench/editor/sourceCitations.ts`](../../apps/desktop/src/workbench/editor/sourceCitations.ts) | Opening citations, source bar, extraction popover |
| [`workbench/editor/createDocModal.ts`](../../apps/desktop/src/workbench/editor/createDocModal.ts) | Create-document dialog behavior |
| [`workbench/editor/createDocModel.ts`](../../apps/desktop/src/workbench/editor/createDocModel.ts) | Pure: create-document defaults, project-relative path labels |
| [`codemirrorKeystavePlugin.ts`](../../apps/desktop/src/codemirrorKeystavePlugin.ts) | Pure token scanner, live-preview pills, cursor node lookup, completion resolver |
| [`frontmatterParser.ts`](../../apps/desktop/src/frontmatterParser.ts) | Pure frontmatter split and lossless reassembly |
| [`styles/drawer-editor.css`](../../apps/desktop/src/styles/drawer-editor.css) | Drawer, grip, head, views, editor, pills, autocomplete, diff and source bar styles (tokens: [DESIGN.md](../../DESIGN.md)) |
