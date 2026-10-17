# Recurring Pitfalls Playbook

Format for new entries: `### [PIT-XX] <Title>` followed by `- **Cause**: ...` and `- **Fix**: ...`.

---

### [PIT-01] Editing `apps/desktop/src/*` without rebuilding before `cargo test`
- **Cause**: [`apps/desktop/src-tauri/src/main.rs`](../../apps/desktop/src-tauri/src/main.rs) embeds `../../dist/workbench-bundle.js` at compile time via `include_str!`.
- **Fix**: Run `pnpm --filter @keystone/desktop run build` before `cargo test` or `cargo clippy`.

### [PIT-02] Out-of-sync DOM between `main.rs` and `WorkbenchHud.ts`
- **Cause**: Tauri runtime loads HTML/CSS from `main.rs`, whereas Vitest unit tests assert against `WorkbenchHud.ts`.
- **Fix**: Update both files synchronously when changing HUD containers, modals, or element IDs.

### [PIT-03] Dropdown menus clipped inside `.obsidian-topbar`
- **Cause**: `.obsidian-topbar` sets `overflow-x: auto; overflow-y: hidden`, clipping any absolute child menu.
- **Fix**: Render custom select menus inside singleton `#ks-custom-select-portal` (`position: fixed; z-index: 650`) mounted on `document.body`, positioned via `getBoundingClientRect()`.

### [PIT-04] Native `<select>` chevron cramping or text overlap
- **Cause**: Default OS select appearance places the arrow flush against the right border or under long text.
- **Fix**: Set `-webkit-appearance: none; appearance: none;`, right SVG background at `right 10px center`, `padding-right: 28px–34px`, and progressively enhance with `.ks-custom-select`.

### [PIT-05] Multi-project path mismatch between UI display and IPC `rel_path`
- **Cause**: Each project in [`crates/keystone-renderer/src/workbench.rs`](../../crates/keystone-renderer/src/workbench.rs) has its own isolated `<project_id>/` Vault directory. Backend IPC expects `rel_path` relative to the active project root (`cases/<slug>.md`), whereas bare `cases/<slug>.md` in the UI hides project isolation.
- **Fix**:
  - UI display (`#new-doc-path-prefix`, `#new-doc-path-preview`, `.tree-path`, overview cards, `#active-tab-filename`): prefix with `${SNAP.active_project_id}/${rel_path}`.
  - Backend IPC (`open_markdown_file`, `save_markdown_file`, `create_markdown_file`, `create_source_file`): pass relative `cases/<slug>.md` or `sources/<slug>.md` (stored in `data-doc-path`).

### [PIT-06] Right drawer text re-wrapping jitter during open/close transitions
- **Cause**: Animating `width` on `#obsidian-editor-pane` forces Markdown headings, property tables, and CodeMirror lines to re-wrap every frame.
- **Fix**: Store drawer width in `--drawer-w` (`560px` default, `300px–920px` drag range) on `#unified-main-stage`. Animate rail states (`closed: 18px`, `peek: 76px`, `expanded`) strictly via `transform: translateX(calc(100% - Npx))`. Never include `width` in `transition`. Only live pointer dragging on `.drawer-edge-grip` updates `--drawer-w` (snapping states at `360px` / `300px` / `48px` and swallowing trailing `click` if drag distance `> 3px`).

### [PIT-07] `box-shadow: none` transition jump with `inset` shadows
- **Cause**: CSS cannot interpolate between `none` and a shadow list containing `inset`.
- **Fix**: Declare the identical 4-part shadow list in both states, setting outer shadow `rgba` alpha to `0` at rest.

### [PIT-08] Canvas text jitter during zoom
- **Cause**: Computing `Math.round(fontSize * zoom)` in screen space triggers discrete glyph size jumps and CJK line re-wrapping.
- **Fix**: Transform canvas via `ctx.translate(panX, panY); ctx.scale(zoom, zoom)`, use fixed world-space font sizes/dimensions, and cache wrapped lines in `textWrapCache` keyed by `${text}::${logicalMaxWidth}::${maxLines}`.

### [PIT-09] 2.5D island top header detaching from tilted ground base
- **Cause**: Drawing the island base with isometric vertices while drawing its top title bar in horizontal screen space breaks perspective cohesion.
- **Fix**: Compute the affine matrix from projected corners `pNW`, `pNE`, `pSW`:
  $$u = \frac{p_{NE} - p_{NW}}{\text{localW}}, \quad v = \frac{p_{SW} - p_{NW}}{\text{localH}}$$
  Call `ctx.transform(u.x, u.y, v.x, v.y, pNW.x, pNW.y)` and draw base, grid, divider, title, and count badge in local `[0..localW, 0..localH]` coordinates. Keep Layer 3 3D building billboards horizontal outside this transform.

### [PIT-11] Empty strip beside the line-number gutter shows scrolled content
- **Cause**: `.cm-gutters` is `position: sticky; left: 0; z-index: 200` and only covers its own 34px column. Any horizontal space *left* of it — `.cm-scroller` left padding plus the `.drawer-view` left inset — stays inside the scroller's clip box, so horizontally scrolled lines keep rendering in that gap and the gutter looks transparent.
- **Fix**:
  - Keep `.cm-scroller { padding-left: 0 }` and run `.drawer-view-doc` flush with the container (`inset: 0` in canvas mode) so the gutter touches the drawer border: `.cm-gutters` left edge === `#obsidian-editor-pane` left edge + `1px` border.
  - Move any desired breathing room *inside* the opaque gutter (e.g. `preview` uses `.cm-gutters { padding-left: 14px }`) instead of into the scroller padding.
  - `.cm-gutters` stays opaque with `background: var(--bg-drawer) !important` (shared with `#obsidian-editor-pane`); never re-introduce `background: transparent`.

### [PIT-12] Floating drawer with no way out (click-away / shortcut dismissal)
- **Cause**: The expanded drawer could only be dismissed with `Esc`; `Cmd+K` always called `openAgentPanel()`, and clicking the canvas or the left drag grip kept it expanded.
- **Fix**: `data-drawer-dismiss="esc,canvas-background-click,cmd-k-toggle,grip-click"`:
  - `Cmd+K` toggles the agent panel (`toggleAgentPanel()`, mirroring `#cmd-k-trigger-btn`; `Cmd+J` stays the alternate).
  - A canvas *background* click collapses an expanded floating drawer to its `peek` rail (canvas stage mode only, never in full-bleed `preview`); node/territory hits still `return` early because those clicks mean "jump to this document".
  - A click within `DRAWER_GRIP_HIT_ZONE` (`8px`) of the expanded container's left edge collapses it (the trailing `click` of a width drag is swallowed, so dragging never collapses).

### [PIT-10] 2.5D node drag drift & zoom cursor drift
- **Cause**: Adding raw screen delta `(dx, dy)` to world `(wx, wy)` ignores isometric rotation/pitch; linear zoom interpolation shifts the cursor anchor.
- **Fix**:
  - Invert the $2 \times 2$ isometric Jacobian $\begin{bmatrix}\cos\theta & -\sin\theta\cdot 0.48 \\ \sin\theta\cdot 0.28\cdot\text{pitch} & \cos\theta\cdot\text{pitch}\end{bmatrix}$ to map `(dx, dy)` to `(dWx, dWy)` and persist to `localStorage` (`keystone_custom_node_positions_v1`).
  - Step zoom via `stepLogZoomSpring` first, then compute `panX = anchorScreenX - anchorWorldX * zoom`.

### [PIT-11] Transparent CodeMirror gutter letting scrolled text bleed through line numbers
- **Cause**: `.cm-gutters` is `position: sticky; left: 0; z-index: 200` while `.cm-scroller` scrolls horizontally beneath it. Forcing `background: transparent !important` on `.cm-gutters` exposes scrolled lines behind line numbers.
- **Fix**: Paint `.cm-gutters` with the opaque drawer surface token `background: var(--bg-drawer) !important` (shared with `#obsidian-editor-pane`).

### [PIT-12] Floating drawer with no click-away or shortcut exit
- **Cause**: Calling `openAgentPanel()` on `Cmd+K` made the shortcut open-only, and canvas background clicks ignored expanded drawer state.
- **Fix**:
  - Bind `Cmd+K` and `Cmd+J` to `toggleAgentPanel()` (matching `#cmd-k-trigger-btn`).
  - Collapse an expanded floating drawer back to `peek` on canvas background click (`canvas` stage mode only, after the `dragMoved` guard). Node/territory clicks return early and keep the drawer open.
