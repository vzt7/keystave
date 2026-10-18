# Module: Spatial Workbench & HUD

> For IPC payloads, see [`docs/architecture/protocols-and-ipc.md`](../architecture/protocols-and-ipc.md). For motion curves and custom selects, see [`docs/design/motion-and-interactions.md`](../design/motion-and-interactions.md).

---

## 1. Five Interaction Domains

1. **Topbar (`.obsidian-topbar`)**:
   - Left: `#project-select`, `#new-project-btn`.
   - Center: Stage toggle (`#stage-toggle-canvas` vs `#stage-toggle-preview` / `Cmd+\`), active document label (`#active-tab-filename` showing `<active_project_id>/<rel_path>`).
   - Right: `#cmd-k-trigger-btn` (`Cmd+K`), `#undo-last-btn`.
2. **Far-Left Icon Ribbon (`#obsidian-ribbon`, `38px`) & Left Sidebar (`#obsidian-sidebar`, `180px–420px`, default `248px`)**:
   - `[data-ribbon-tab="docs" | "entities" | "mutations"]` switches 3 mutually exclusive full-height panels:
     - `#sidebar-panel-docs`: Header buttons `#new-source-btn` (`+ 随写`) and `#new-case-btn` (`+ 卷宗`), plus collapsible trees for `cases/*.md`, `sources/*.md`, and `principles/*.md`. Items display `<active_project_id>/<rel_path>` in `.tree-path` and show full title on hover via `#ks-sidebar-tooltip`.
     - `#sidebar-panel-entities`: Cross-case `@entity` trajectory cards; clicking highlights the entity thread on canvas.
     - `#sidebar-panel-mutations`: `mutation_log` entries and `#sidebar-undo-latest-btn`.
   - Ribbon bottom: `#ribbon-settings-btn` opens `#ks-settings-modal`.
3. **Unified Document Creation Modal (`#create-doc-modal`)**:
   - Opened by both `#new-source-btn` (`source` tab) and `#new-case-btn` (`case` tab).
   - Contains `.ks-doc-kind-switch` (with `.ks-doc-kind-slider`), `.ks-doc-source-collapse` (source-only fields), and `.ks-input-affix-wrap` embedding `<active_project_id>/cases|sources/` + `#new-doc-slug` + `.md`.
4. **Central Spatial Stage (`#unified-main-stage`)**:
   - **Combined Toolbar Buttons**:
     - `#view-mode-dropdown-wrap`: Hover opens `#view-mode-droplist-menu` (`2D`, `2.5D`, `3D Low`, `3D West`, `3D Top`); click on `#view-mode-cycle-btn` cycles presets sequentially.
     - `#layout-dropdown-wrap`: Hover opens `#layout-droplist-menu` (`dag`, `timeline`, `entity_gravity`, `matrix` + reset custom positions); click on `#layout-cycle-btn` cycles layouts.
      - `#theme-dropdown-wrap`: Placed directly on the canvas toolbar outside `#ks-settings-modal`; hover opens `#theme-droplist-menu` (`maquette` 白膜建筑模型（默认）, `glass` 玻璃光体, `tabletop` 桌游棋子, `terrain` 地形等高线) and click on `#theme-cycle-btn` cycles themes sequentially.
   - **2D vs 2.5D/3D Rendering**:
     - `2D`: Workflow cards with `inPort` / `outPort` and horizontal-tangent cubic Bezier edges.
     - `2.5D / 3D` (`data-3d-theme-models="maquette,glass,tabletop,terrain"`, `data-3d-node-meshes="prebuilt-indexed-polyhedra"`, `data-3d-edge-shadow="none"`):
       - **Theme-Specific 3D Indexed Polyhedral Node Meshes ([`meshes3d.ts`](../../apps/desktop/src/meshes3d.ts) & [`crates/keystone-renderer/src/renderer.rs`](../../crates/keystone-renderer/src/renderer.rs))**: Nodes render from 4 theme-distinct sculptural mesh families (`resolveThemeNodeMesh(theme, archetype)` / `push_sculptural_node_mesh`) with analytical 3D face normals, backface culling, painter's depth sorting, and hemisphere + bottom-up AO lighting — eliminating cluttered wireframe cages, antennas, and excessive orbital rings:
         - `maquette` (**白膜建筑模型 / Plaster Maquette** — Default): Architectural matte-white scale models (`fact` = slender square column on warm-grey base, `note` = sphere on cylinder pedestal, `decision` = 3-tier stepped tower, `principle` = sanctuary pedestal + levitating golden keystone, `falsified` = cleaved split column) with a single colored status accent per node.
         - `glass` (**玻璃光体 / Frosted Glass & Inner Light**): Translucent frosted-glass outer shells (`fact` = hexagonal crystal prism, `note` = glass sphere, `decision` = rounded capsule tower, `principle` = floating bipyramid gem, `falsified` = dimmed cracked shard) enclosing glowing colored inner cores on smoked-glass slabs.
         - `tabletop` (**桌游棋子 / Designer Board Game Pieces**): Lathed lacquered wood & enamel game pieces (`fact` = stacked tokens, `note` = turned pawn, `decision` = crenelated castle rook, `principle` = sovereign crown piece, `falsified` = toppled broken piece) on felt-inlaid wooden boards.
         - `terrain` (**地形等高线 / Topographic Relief & Survey Markers**): Stepped contour relief terraces topped by cartographic survey markers (`fact` = survey obelisk, `note` = stacked stone cairn, `decision` = flag pin marker, `principle` = lighthouse beacon, `falsified` = toppled survey post).
       - **Shadowless 3D Causal Light-Threads (`data-3d-edge-shadow="none"`)**: Edges cast zero ground shadows; each edge renders as an elevated 3D catenary spline between model emitter/receiver anchors with a soft atmospheric outer aura pass, a crisp theme-colored core filament (with animated dash flow on negative `falsifies` edges), emitter/receiver reticles + directional tangent chevron (`t = 0.82`), and a 3-sample graduated comet pulse trail.
   - **Doc Territory & Ground-Plane Transform**:
     - Territory base and border stay low-opacity by default and brighten via `territoryFocusAlphaMap` on hover/focus.
     - In `2D`, top header clips via `ctx.clip()` and truncates text with `truncateTextToWidth`.
     - In `2.5D / 3D`, island base (`Z = 0`), extruded side skirt (`Z = -20`), grid, theme engravings, and top header bar are projected through `KeystoneCameraRig3D`, while 3D building nameplates remain horizontal.
   - **Zoom (wheel / trackpad pinch, `#canvas-zoom-label`)**: critically-damped log-space spring (`ln(zoom)`) with a soft boundary cushion, cursor-anchored so the world point under the pointer never drifts. Range `10%–210%` (`ZOOM_MIN` / `ZOOM_MAX` in [`cameraRig3d.ts`](../../apps/desktop/src/cameraRig3d.ts)) — 10% is the whole-vault overview. `#canvas-fit-btn` resets to `92%`.
   - **Hover vs Selection Decoupling**:
     - `hoveredNodeId` lifts only the hovered node (`nodeHoverLiftMap`).
     - `focusedNodeId` (click) highlights the connected causal subgraph (`computeConnectedSubgraph`) and dims unrelated nodes.
5. **Right Document & Agent Drawer (`#obsidian-editor-pane`) & Scrubber (`#aeon-scrubber-dock`)**:
   - Drawer width is stored in `--drawer-w` on `#unified-main-stage` (`560px` default, `300px–920px` drag range, max `72%` of stage; `100%` in `preview` stage mode).
   - Rail states (`closed: 18px`, `peek: 76px`, hover peek `280px`, `expanded`) animate strictly via `transform: translateX(calc(100% - Npx))` with no `width` transition.
   - Dragging `.drawer-edge-grip` updates `--drawer-w` live and snaps state at `360px` (expand), `300px` (`peek`), and `48px` (`closed`); `300px–360px` is a hysteresis dead zone.
   - **Dismissal** (`data-drawer-dismiss="esc,canvas-background-click,cmd-k-toggle,grip-click"`): `Esc`, a canvas *background* click (canvas mode only), a click on the expanded left drag grip (`.drawer-edge-grip`, `8px` zone), and `Cmd+K` / `Cmd+J` toggles all collapse the drawer to `peek`. Node/territory clicks intentionally keep it open.
   - **Editor gutter alignment**: `.drawer-view-doc` runs flush with the container (`inset: 0`) and `.cm-scroller` keeps `padding-left: 0`, so `.cm-gutters` (`background: var(--bg-drawer)`) starts at the drawer border with no transparent gap.
   - Top segmented toggle switches between **Document View** (Frontmatter property grid, `@source` provenance pills, CodeMirror 6 editor, and `sources/*.md` extract-to-case bar) and **Agent Panel** (`#agent-panel-view`):
     - **MCP-First Positioning & Hijack Onboarding (`#agent-byok-hijack-view`)**: External Agent integration via `ks mcp` (`Claude Code`, `Cursor`, `Codex CLI`) is the recommended primary workflow; built-in BYOK is an optional fallback (`enabled = false` by default). When BYOK is unconfigured (`byok_configured = false`), `#agent-panel-view`, `[data-right-view-btn="agent"]`, and `#open-cmdk-btn` are dimmed (`data-byok-ready="false"`), the composer is disabled, and `#agent-byok-hijack-view` (`data-byok-hijack-view="mcp-first-onboarding"`) overlays the chat feed with 1-click MCP config copy buttons plus CTAs to `#ks-settings-modal` (`#agent-hijack-open-mcp-btn` and `#agent-hijack-open-byok-btn`).
     - **Unlocked Copilot & Multi-Model Switcher**: When `byok_configured = true` (`data-byok-ready="true"`), `#agent-panel-view` unlocks context chips, unified composer, `#agent-model-pill` + `#agent-model-switcher-popover` (1-click switching across `models[]` in `config.toml`), `@mariozechner/pi-web-ui` Light-DOM Custom Elements (`<pi-user-message>`, `<pi-assistant-message>`, `<pi-thinking-block>`, `<pi-tool-message>`), and `#agent-activity-view`.
   - **Settings Modal (`#ks-settings-modal`, `data-settings-size="large"`)**:
     - Large desktop preferences modal (`width: min(860px, 92vw); height: min(640px, 88vh);`) built on `shadcn/ui` Editorial Obsidian primitives (`data-ui-library="shadcn-editorial-obsidian"`, `data-zero-left-border-highlight="true"`), with flat hairline-divided rows directly on `.ks-modal-card` (`#1c1b19`), zero nested bordered card containers, and zero left-border highlights.
     - Segmented into 3 strictly ordered user-facing tabs (`data-active-settings-tab="workspace" | "mcp" | "byok"` with `.ks-settings-nav-slider`):
       1. `workspace` (**`通用`** / `General` — Tab 1): Grouped into `外观与语言` (`#lang-select`) and `画布与视图偏好` (`#settings-layout-select`, `#settings-edge-intensity-select`, `#settings-territory-padding-select`) with plain-language titles and descriptions — zero AI settings (`画布主题风格` is placed directly on the external canvas toolbar via `#theme-dropdown-wrap`).
       2. `mcp` (**`MCP 接入 (推荐)`** / `MCP Integration (Recommended)` — Tab 2): User-friendly onboarding header (`.ks-mcp-intro`), 1-click copy rows for Claude Code, Cursor / Windsurf, and Codex CLI (`data-copy-mcp`), and canvas auto-follow preference (`#settings-follow-select`) at the bottom.
       3. `byok` (**`内置模型 (BYOK)`** / `Built-in Model (BYOK)` — Tab 3, placed last): Master switch strip (`.ks-byok-effective-strip` with `#byok-enabled-toggle-btn`), 2-scope segmented track (`global` vs. `project`), single 3-provider card selector (`#byok-provider-preset-cards`: `openai-compatible` / `openai` / `anthropic`, with `#settings-byok-provider-select` kept `ks-sr-only`), side-by-side `Base URL` & `API Key` inputs, multi-model tag list (`#byok-models-chip-list`), and popular model quick-add (`#byok-catalog-model-select`).
   - `#aeon-scrubber-dock`: Pure solid background, zero CSS gradients, `1px` tick marks, keyframe dots, and playback controls (`|<`, `Play/Pause`, `>|`, `1.0x/1.5x/2.0x`, `LIVE`).
