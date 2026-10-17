# Regression Gates & Recurring Pitfalls

## 1. Permanent Regression Gates

| Gate | Test Target | Required Invariants |
| :--- | :--- | :--- |
| **M1 Storage & Recall** | [`crates/keystone-core/tests/m1_acceptance.rs`](../crates/keystone-core/tests/m1_acceptance.rs) | Byte-exact `.md` round-trip after `upsert` + `undo`; single-file sync `<5ms`; 1,000-node hybrid recall `<3ms`; deterministic `ks rebuild` hash |
| **MCP E2E** | [`crates/ks/tests/mcp_e2e.rs`](../crates/ks/tests/mcp_e2e.rs) | `ks mcp` stdio JSON-RPC for `recall`, `upsert`, `invalidate`, `branch_what_if`, `overview` |
| **M2 Bi-Temporal & Modes** | [`crates/keystone-core/tests/m2_acceptance.rs`](../crates/keystone-core/tests/m2_acceptance.rs) | Non-destructive `falsified` status + recursive downstream `stale` cascade; `as_of_time` snapshot accuracy; 500-node layout `<3ms` |
| **M3 Renderer** | [`crates/keystone-renderer/tests/m3_acceptance.rs`](../crates/keystone-renderer/tests/m3_acceptance.rs) | 300 nodes + 500 edges frame time `<8.3ms` (120fps) across camera morph, scrubber, and 3 themes |
| **Desktop & HUD** | [`apps/desktop/src-tauri/src/lib.rs`](../apps/desktop/src-tauri/src/lib.rs)<br>[`apps/desktop/src/workbench.test.ts`](../apps/desktop/src/workbench.test.ts) | YAML frontmatter split/join, CodeMirror 6 token scan, IPC contract coverage, HUD DOM invariants |

---

## 2. Recurring Pitfalls & Standard Fixes

### 1. Editing `apps/desktop/src/*` without rebuilding before `cargo test`
- **Cause**: [`apps/desktop/src-tauri/src/main.rs`](../apps/desktop/src-tauri/src/main.rs) embeds `../../dist/workbench-bundle.js` via `include_str!`.
- **Fix**: Always run `pnpm --filter @keystone/desktop run build` before `cargo test` or `cargo clippy`.

### 2. Out-of-sync DOM between `main.rs` and `WorkbenchHud.ts`
- **Cause**: Runtime Tauri loads HTML/CSS from `main.rs`, while Vitest unit tests assert against `WorkbenchHud.ts`.
- **Fix**: Update both files synchronously when changing HUD containers, modals, or IDs.

### 3. Dropdown menus clipped inside `.obsidian-topbar`
- **Cause**: `.obsidian-topbar` sets `overflow-x: auto; overflow-y: hidden`, creating a clipping boundary for absolute children.
- **Fix**: Render custom select menus into `#ks-custom-select-portal` (`position: fixed; z-index: 650`) mounted on `document.body`, positioned via `getBoundingClientRect()`.

### 4. Native `<select>` chevron cramping or text overlap
- **Cause**: Default OS select appearance places the arrow flush against the border or under long text.
- **Fix**: Set `-webkit-appearance: none; appearance: none;`, right SVG background at `right 10px center`, `padding-right: 28px–34px`, and progressively enhance with `.ks-custom-select`.

### 5. Multi-project path mismatch between UI display and IPC `rel_path`
- **Cause**: Each project in [`crates/keystone-renderer/src/workbench.rs`](../crates/keystone-renderer/src/workbench.rs) has its own isolated `<project_id>/` Vault directory. Backend IPC expects `rel_path` relative to the active project root (`cases/<slug>.md`), whereas displaying bare `cases/<slug>.md` in the UI hides project isolation.
- **Fix**:
  - UI display (`#new-doc-path-prefix`, `#new-doc-path-preview`, `.tree-path`, overview cards, `#active-tab-filename`): prefix with `${SNAP.active_project_id}/${rel_path}`.
  - Backend IPC (`open_markdown_file`, `save_markdown_file`, `create_markdown_file`, `create_source_file`): pass relative `cases/<slug>.md` or `sources/<slug>.md` (stored in `data-doc-path`).

### 6. Right drawer text re-wrapping jitter during open/close transitions
- **Cause**: Animating `width` on `#obsidian-editor-pane` forces Markdown headings, property tables, and CodeMirror lines to re-wrap every frame.
- **Fix**: Store drawer width in `--drawer-w` (`560px` default, `300px–920px` drag range) on `#unified-main-stage`. Animate rail states (`closed: 18px`, `peek: 76px`, `expanded`) strictly via `transform: translateX(calc(100% - Npx))`. Never include `width` in `transition`. Only live pointer dragging on `.drawer-edge-grip` updates `--drawer-w` (snapping states at `360px` / `300px` / `48px` and swallowing trailing `click` if drag distance `> 3px`).

### 7. `box-shadow: none` transition jump with `inset` shadows
- **Cause**: CSS cannot interpolate between `none` and a shadow list containing `inset`.
- **Fix**: Declare the identical 4-part shadow list in both states, setting outer shadow `rgba` alpha to `0` at rest.

### 8. Canvas text jitter during zoom
- **Cause**: Computing `Math.round(fontSize * zoom)` in screen space triggers discrete glyph size jumps and CJK line re-wrapping.
- **Fix**: Transform canvas via `ctx.translate(panX, panY); ctx.scale(zoom, zoom)`, use fixed world-space font sizes/dimensions, and cache wrapped lines in `textWrapCache` keyed by `${text}::${logicalMaxWidth}::${maxLines}`.

### 9. 2.5D island top header detaching from tilted ground base
- **Cause**: Drawing the island base with isometric vertices while drawing its top title bar in horizontal screen space breaks perspective cohesion.
- **Fix**: Compute the affine matrix from projected corners `pNW`, `pNE`, `pSW`:
  $$u = \frac{p_{NE} - p_{NW}}{\text{localW}}, \quad v = \frac{p_{SW} - p_{NW}}{\text{localH}}$$
  Call `ctx.transform(u.x, u.y, v.x, v.y, pNW.x, pNW.y)` and draw base, grid, divider, title, and count badge in local `[0..localW, 0..localH]` coordinates. Keep Layer 3 3D building billboards horizontal outside this transform.

### 10. 2.5D node drag drift & zoom cursor drift
- **Cause**: Adding raw screen delta `(dx, dy)` to world `(wx, wy)` ignores isometric rotation/pitch; linear zoom interpolation shifts the cursor anchor.
- **Fix**:
  - Invert the $2 \times 2$ isometric Jacobian $\begin{bmatrix}\cos\theta & -\sin\theta\cdot 0.48 \\ \sin\theta\cdot 0.28\cdot\text{pitch} & \cos\theta\cdot\text{pitch}\end{bmatrix}$ to map `(dx, dy)` to `(dWx, dWy)` and persist to `localStorage` (`keystone_custom_node_positions_v1`).
  - Step zoom via `stepLogZoomSpring` first, then compute `panX = anchorScreenX - anchorWorldX * zoom`.

### 11. Transparent CodeMirror gutter letting scrolled text bleed through the line numbers
- **Cause**: `.cm-gutters` stays `position: sticky; left: 0; z-index: 200` while `.cm-scroller` scrolls horizontally, so the content box physically slides *underneath* the pinned gutter column. The drawer CSS forced `background: transparent !important`, which removed CodeMirror's own opaque dark-theme gutter and let long lines render over/through the line numbers during horizontal scrolling.
- **Fix**: Keep the gutter opaque with the drawer surface token — `background: var(--bg-drawer) !important` (token declared once in `:root`, reused by `#obsidian-editor-pane`). Never re-introduce a transparent gutter; a transparent sticky column is only safe if nothing scrolls beneath it.

### 12. Floating drawer with no way out (click-away / shortcut dismissal)
- **Cause**: The drawer's expanded state could only be dismissed via `Esc`; `Cmd+K` always called `openAgentPanel()` so the panel re-opened on every press, and clicking the canvas kept the drawer expanded.
- **Fix**:
  - `Cmd+K` toggles the agent panel (`toggleAgentPanel()`, mirroring `#cmd-k-trigger-btn`); `⌘J` stays the alternate toggle.
  - A canvas *background* click (`canvas.addEventListener("click")` after the `dragMoved` guard, in the "empty space" branch) collapses an expanded floating drawer back to its `peek` rail — canvas stage mode only, never in full-bleed `preview`.
  - Node / territory hits still `return` early on purpose: those clicks mean "jump to this document" and must keep the drawer open.
