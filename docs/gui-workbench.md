# Desktop Workbench & Spatial Canvas Specification

## 1. Layout & Interaction Domains

1. **Topbar (`.obsidian-topbar`)**:
   - Left: Project selector (`#project-switcher-select`), `#new-project-btn`.
   - Center: Stage toggle (`#stage-toggle-canvas` vs `#stage-toggle-preview` / `Cmd+\`), active document path (`#active-tab-filename` displaying `<active_project_id>/<rel_path>`).
   - Right: `#cmd-k-trigger-btn` (`Cmd+K`), `#undo-last-btn`.
2. **Far-Left Icon Ribbon (`#obsidian-ribbon`, `38px`) & Left Sidebar (`#obsidian-sidebar`, `180px–420px`, default `248px`)**:
   - Ribbon buttons (`[data-ribbon-tab="docs" | "entities" | "mutations"]`) switch 3 mutually exclusive full-height panels (never combine them into one list):
     - `#sidebar-panel-docs`: Header actions `#new-source-btn` (`+ 随写`) and `#new-case-btn` (`+ 卷宗`), followed by collapsible tree sections for `cases/*.md`, `sources/*.md`, and `principles/*.md`. Each item displays `<active_project_id>/<rel_path>` in `.tree-path` and shows full title on hover via `#ks-sidebar-tooltip`.
     - `#sidebar-panel-entities`: Cross-case `@entity` trajectory cards; clicking highlights the entity thread on canvas.
     - `#sidebar-panel-mutations`: `mutation_log` entries and `#sidebar-undo-latest-btn`.
   - Ribbon bottom: `#ribbon-settings-btn` opens `#ks-settings-modal`.
3. **Unified Document Creation Modal (`#create-doc-modal`)**:
   - Both `#new-source-btn` and `#new-case-btn` open `#create-doc-modal` (pre-selecting `source` or `case` tab).
   - Contains `.ks-doc-kind-switch` (with `.ks-doc-kind-slider`), `.ks-doc-source-collapse` (for source-only fields), and `.ks-input-affix-wrap` embedding `<active_project_id>/cases/` or `<active_project_id>/sources/` + `#new-doc-slug` + `.md`.
4. **Central Spatial Stage (`#unified-main-stage`)**:
   - **Combined Toolbar Buttons**:
     - `#view-mode-dropdown-wrap`: Hover opens `#view-mode-droplist-menu` (`2D`, `2.5D`, `3D Low`, `3D West`, `3D Top`); click on `#view-mode-cycle-btn` cycles presets sequentially.
     - `#layout-dropdown-wrap`: Hover opens `#layout-droplist-menu` (`dag`, `timeline`, `entity_gravity`, `matrix` + reset custom positions); click on `#layout-cycle-btn` cycles layouts.
   - **2D vs 2.5D/3D Rendering**:
     - `2D`: Workflow cards with `inPort` / `outPort` and horizontal-tangent cubic Bezier edges.
     - `2.5D / 3D`: Low-poly isometric buildings (`Fact`: radar tower, `Note`: geodesic observatory, `Decision`: command citadel, `Principle`: keystone temple, `Falsified`: ruined blocks with warning pylons).
   - **Doc Territory & Ground-Plane Transform**:
     - Territory base and border stay low-opacity by default and brighten via `territoryFocusAlphaMap` on hover/focus.
     - In `2D`, top header clips via `ctx.clip()` and truncates text with `truncateTextToWidth`.
     - In `2.5D / 3D`, island base, grid, and top header bar are drawn inside a single ground-plane affine transform `ctx.transform(ux, uy, vx, vy, pNW.x, pNW.y)`, while 3D building nameplates remain horizontal.
   - **Hover vs Selection Decoupling**:
     - `hoveredNodeId` lifts only the hovered node (`nodeHoverLiftMap`).
     - `focusedNodeId` (click) highlights the connected causal subgraph (`computeConnectedSubgraph`) and dims unrelated nodes.
5. **Right Document & Agent Drawer (`#obsidian-editor-pane`)**:
   - Width is stored in `--drawer-w` on `#unified-main-stage` (`560px` default, `300px–920px` drag range, max `72%` of stage; `100%` in `preview` stage mode).
   - Rail states (`closed: 18px`, `peek: 76px`, hover peek `280px`, `expanded`) animate strictly via `transform: translateX(calc(100% - Npx))` with no `width` transition.
   - Dragging `.drawer-edge-grip` updates `--drawer-w` live and snaps state at `360px` (expand), `300px` (`peek`), and `48px` (`closed`); `300px–360px` is a hysteresis dead zone.
   - **Dismissal (`data-drawer-dismiss="esc,canvas-background-click,cmd-k-toggle"`)**: `Esc` and a *canvas background* click (canvas stage mode only, never in full-bleed `preview`) collapse an expanded drawer to `peek`; node/territory clicks intentionally keep it open. `Cmd+K` / `⌘J` / `#cmd-k-trigger-btn` toggle the Agent panel (`Cmd+K` must never be open-only).
   - Top segmented toggle switches between **Document View** (Frontmatter property grid, `@source` provenance pills, CodeMirror 6 editor, and `sources/*.md` extract-to-case bar) and **Agent Panel** (`#agent-panel-view`: context chips, unified composer, 4-layer structured messages with interactive `.ap-ref` chips, and MCP activity feed `#agent-activity-view`).
6. **Bottom Bi-Temporal Scrubber Dock (`#aeon-scrubber-dock`)**:
   - Strictly zero CSS gradients. Pure solid dark background, `1px` tick marks, keyframe dots, and playback controls (`|<`, `Play/Pause`, `>|`, `1.0x/1.5x/2.0x`, `LIVE`).

---

## 2. Tauri IPC Contract (`src-tauri` <-> `src`)

All `rel_path` arguments are relative to the active project's Vault root (`cases/<slug>.md`, `sources/<slug>.md`, `principles/<slug>.md`).

| Command | Payload | Behavior |
| :--- | :--- | :--- |
| `snapshot_state` | `{}` | Returns projects, active project file tree (`cases`, `sources`, `principles`), nodes, edges, and scrubber state |
| `switch_project` | `{ project_id: string }` | Switches active project Vault |
| `create_project` | `{ project_id, name, mode, description }` | Creates an isolated `<project_id>/` Vault directory and seed files |
| `open_markdown_file` | `{ rel_path: string }` | Opens target `cases/*.md`, `sources/*.md`, or `principles/*.md` |
| `save_markdown_file` | `{ rel_path: string, content: string }` | Saves Markdown and syncs SQLite + layout in `<5ms` |
| `create_markdown_file`| `{ case_id: string, title: string }` | Creates `cases/<case_id>.md` in active project Vault |
| `create_source_file` | `{ source_id: string, title: string, source_type?: string }` | Creates `sources/<source_id>.md` in active project Vault |
| `extract_source_to_case` | `{ source_path: string, target_case_id: string, excerpt?: string }` | Extracts causal nodes from a source file into `cases/<target_case_id>.md` with `- @source:` citation |
| `set_viewport_dimension` | `{ dimension: '2d' \| '2.5d' \| '3d' }` | Updates viewport dimension state |
| `set_scrubber_timestamp` | `{ timestamp: string \| null }` | Sets historical scrubber timestamp (`null` = `LIVE`) |
| `highlight_entity_thread`| `{ entity_name: string \| null }` | Toggles `@entity` trajectory highlight |
| `set_visual_theme` | `{ theme_id: string }` | Switches world theme (`tva_timeline`, `blueprint_cad`, `outer_wilds_stars`) |
| `set_active_branch` | `{ branch_id: string, compare_with_main: boolean }` | Switches `main` or `what-if/*` branch |
| `submit_cmd_k_dump` | `{ case_id?: string, raw_text: string }` | Parses natural language and weaves structured nodes into `.md` |
| `distill_principle` | `{ title: string, content: string, linked_nodes?: string[] }` | Appends principle to `principles/core-principles.md` with `-> links:` edges |
| `create_what_if_branch` | `{ branch_slug: string, pivot_node_id: string, hypothesis_text: string, decision_text: string }` | Creates counterfactual branch in SQLite |
| `simulate_external_agent_trigger` | `{ agent_name: string, action_kind: string }` | Simulates external MCP write/invalidate/branch event |
| `undo_last_mutation` | `{ mutation_id?: string }` | Restores `previous_markdown` from `mutation_log` |
