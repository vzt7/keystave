# Canvas Theme System

> **Status: P0 (defect fixes), P1 (HUD token extraction), P2 (single source, vault themes), P3 (style modules), P4a (the reviewed redesign: five built-ins, renamed ids with aliases, themed 2D canvas), P4b (branch palettes, tier and ink tokens, edge styles, OKLab transitions, theme saving and the settings panel) and P5 (module params, 3D floor palettes, the `backdrop2d` / `card` slots, motion and material tokens, editing, renaming and deleting vault themes) have landed.** §2.1–§2.3 are the audit from before P0 (2026-10-30) with fix notes; §2.4 describes the theme system as it is now; §3–§8 are the target design and its migration plan, with each part marked where it is implemented.

The canvas theme is the art direction of the 2D/3D graph canvas: ground, grid, territory slabs, node sculptures, edges, node cards and post effects. It is **not** the HUD chrome theme: sidebars, drawers, docks and modals keep the single Editorial Obsidian theme from [`DESIGN.md`](../../DESIGN.md).

## 1. Goals and Non-Goals

Goals:
1. One source of truth for every theme value, readable by the Rust renderer and the HUD.
2. Render code never branches on a theme id; it reads resolved tokens and calls the painters the theme selected.
3. Three customization tiers: tokens (users, YAML), module composition (users, YAML or settings UI), new modules (developers, bundled code).
4. The WebGL2 path and the Canvas2D fallback show the same art direction for a given theme.
5. Semantic colors (status, branch, tier) are validated so no theme can make `stale` and a what-if branch look alike.
6. Theme switching keeps the M3 gate (`<16ms` uniform apply) and the cross-dissolve.

Non-goals:
- Theming HUD chrome (`index.html` CSS variables stay single-theme).
- Loading theme code from the vault or URLs. Theme files are data; modules are bundled code, the same rule as [`plugin-kernel.md`](plugin-kernel.md).
- A light canvas theme in v1. The token model allows it later (§9).
- Layout algorithms. They are already pluggable through `canvas.layout`.

## 2. Audit and Current State

### 2.1 Where a theme lived before P1

A theme was the string id `maquette | glass | tabletop | terrain`, passed as a positional `theme: string` through about 20 render functions. Each consumer branched on it itself. P1 replaced every TS and HUD row below with `workbench/canvas/theme/` (§2.4); the Rust, vault and GLSL rows are unchanged until P2/P3.

| Layer | Site | What is hard-coded |
| :--- | :--- | :--- |
| Rust data | [`theme.rs:36`](../../crates/keystave-renderer/src/theme.rs) `VisualTheme::builtin`, `theme_code` (`:92`) | 4 palettes named after the HUD concepts (Deep Cosmos, Celestial Sky, ...) |
| Vault template | [`templates.rs:486`](../../crates/keystave-core/src/templates.rs) `THEME_*_YML`, written by `Vault::init` | 4 YAML files with **different names and colors** for the same ids (Plaster Maquette, Frosted Glass, ...) |
| Vault config | [`vault.rs:319`](../../crates/keystave-core/src/vault.rs) | `default_theme` whitelist of the 4 ids; anything else resets to `maquette` |
| Rust renderer | `renderer.rs:644` slab color, `:1033` node body (the offscreen renderer has since been deleted) | `match theme.id` per theme; node height/radius from English `node_type` strings (`:1024`) |
| GLSL | [`sdfStudioRenderer.ts`](../../apps/desktop/src/sdfStudioRenderer.ts) `evalBackdropForTheme` (`:179`), `evalSlabForTheme` (`:523`), `mapSculptureForTheme` (`:1070`), `getThemeNodeMaterials` (`:1138`), `themeToCode` (`:1486`) | 3 uber-shaders, 14 `theme == N` branches, all colors as literals |
| Canvas2D fallback meshes | [`meshes3d.ts:899`](../../apps/desktop/src/meshes3d.ts) `resolveThemeNodeMesh`, `:954` `resolveMeshMaterialPalette` | 4 mesh families for a different concept set (plaster, frosted glass, board game, contour) |
| Canvas2D props | [`sandboxProps3d.ts:47`](../../apps/desktop/src/workbench/canvas/sandboxProps3d.ts) `drawTerritorySceneProps3D`, `:269` island, `:405` node model | per-theme corner props, wall/deck colors |
| Canvas helpers | [`drawPrimitives.ts`](../../apps/desktop/src/workbench/canvas/drawPrimitives.ts) `stepThemeTransition` (`:31`), `getThemeFallbackBgHex` (`:70`), `statusAccentColor` (`:147`) | ground fallback, main-line accent per theme |
| Captions, cards | [`nodeCaption3d.ts:82`](../../apps/desktop/src/workbench/canvas/nodeCaption3d.ts), [`captions3d.ts:162`](../../apps/desktop/src/workbench/canvas/captions3d.ts), [`detailCardTokens.ts:49`](../../apps/desktop/src/workbench/canvas/detailCard/detailCardTokens.ts) | caption and plate surfaces per theme |
| 2D scene | [`nodeCards2d.ts`](../../apps/desktop/src/workbench/canvas/workflow2d/nodeCards2d.ts), [`territories2d.ts`](../../apps/desktop/src/workbench/canvas/workflow2d/territories2d.ts) | 56 color literals, theme-independent |
| Edges | [`edgeStyling.ts:606`](../../apps/desktop/src/workbench/canvas/edgeStyling.ts) `resolveEdgeEndpointColors` | negative/dimmed literals, theme accent via `statusAccentColor` |
| What-if branches | [`diffAndWhatIf.ts:399`](../../apps/desktop/src/diffAndWhatIf.ts) `WHAT_IF_BRANCH_PALETTES` | fixed 6-color palette for all themes |
| HUD wiring | [`viewControls.ts`](../../apps/desktop/src/workbench/toolbar/viewControls.ts) `cycleVisualTheme` order, [`toolbarUi.ts:72`](../../apps/desktop/src/workbench/toolbar/toolbarUi.ts) i18n keys, [`workspaceSync.ts:413`](../../apps/desktop/src/workbench/workspaceSync.ts) telemetry title, `index.html` `#theme-droplist-menu`, [`types.ts:3`](../../apps/desktop/src/types.ts) `VisualThemeId` | id lists repeated in 5 places |

Totals: 46 TS id comparisons in 8 files, 14 GLSL branches, 24 Rust id literals. Adding one theme touches at least 12 files in 3 languages.

### 2.2 Findings

| # | Finding | Evidence |
| :--- | :--- | :--- |
| F1 | No single source of truth: Rust, TS and GLSL each define the themes. *HUD side fixed in P1* (one registry); Rust and the vault files remain separate until P2. | §2.1, §2.4 |
| F2 | One id, two art directions. With WebGL2 the canvas shows cosmos/sky/cyber/oasis SDF sculptures; when WebGL2 is unavailable the Canvas2D fallback shows plaster/glass/board-game/contour meshes. `DESIGN.md` still describes the second set. | `sdfStudioRenderer.ts:685`, `meshes3d.ts:51`, `DESIGN.md` §"Known Gaps" |
| F3 | Vault customization has no visible effect. `.keystave/themes/*.yml` is read only by the Rust renderer, holds only ground and edge colors, and the snapshot carries only `active_theme_id`; the HUD reads no theme value from the host. Custom ids are also reset by the config whitelist. | `theme.rs:102`, `types.ts:13`, `vault.rs:319` |
| F4 | *Fixed in P1.* Theme leaked into render signatures: `theme: string` was threaded through scene, territory, edge, node and caption passes, and each pass branched. They now take a `FrameTheme`. | `render2d.ts`, `render3d.ts` |
| F5 | *Fixed in P0.* Theme was coupled to domain-mode vocabulary: sculpture archetypes came from English `node_type` strings, so Chinese node types (`决定`, `准则`, `事实`) fell back to the generic archetype. Both renderers now read the node's `mesh_shape` (§5.4). | `meshes3d.ts` `selectNodeMeshArchetype`, `renderer.rs` `sculpture_archetype` |
| F6 | *Fixed in P0.* Unknown ids fell back inconsistently (`statusAccentColor` to `glass`); every lookup now falls back to `maquette`. | `drawPrimitives.ts` `statusAccentColor` |
| F7 | Semantic color collisions. *What-if part fixed in P0:* "Warm Amber" (equal to `stale`), "Rose Magenta" (22° from `falsified`) and "Sunset Coral" (14° from `stale`) became Citron `#C5D11B`, Orchid `#D946EF` and Lavender `#C4B5FD`, and a test enforces §6.2. *Principle part fixed in P4a:* the principle territory label, tint and 3D caption dot moved from `#FBBF24` (ΔE_OK 0.08 from `stale`) to champagne gold `#D9C38C` (0.11), `TIER_PRINCIPLE_HEX` in `drawPrimitives.ts`. | `diffAndWhatIf.ts` `WHAT_IF_BRANCH_PALETTES`, `territories2d.ts:155` |
| F8 | *Fixed in P4a.* Themes were hard to tell apart: the 4 grounds were near-black navy (minimum pairwise ΔE_OK 0.013) and 3 of 4 accents cyan-family (`maquette` vs `tabletop`: ΔE_OK 0.057, 17° apart). The §7.2 values separate them by world, ground temperature and accent. | §7.4 |
| F9 | *Fixed in P4a.* The 2D mode barely followed the theme: hard-coded ground and card colors; only the accent changed. The 2D ground, grid, card body and header, and territory tints now read `canvas.ground`, `canvas.grid`, `surface.card` and `surface.cardRaised`. | `drawPrimitives.ts`, `nodeCards2d.ts`, `territories2d.ts` |

### 2.3 Defects found during the audit

All four were fixed in P0.

| # | Defect | Fix |
| :--- | :--- | :--- |
| D1 | In the desktop app the 3D world floor was never drawn. Under Tauri the HUD assumed a native wgpu underlay and cleared instead of running the SDF backdrop pass, but the host never presents wgpu to the window (`present_to_surface_view` has no caller, the window is opaque), so the canvas showed `.ks-graph-pane`'s flat `#070709` in every theme. | Both canvas passes always paint their ground; see [PIT-28](../engineering/pitfalls-playbook.md). Covered by a unit test; not yet checked by eye in the desktop window. |
| D2 | The theme choice was not persisted: `set_visual_theme` never wrote `config.toml`, so a restart returned to `default_theme`. | A changed theme is written to `[vault] default_theme` in the primary root (`Vault::write_default_theme_to_root`), outside the timed switch. |
| D3 | `applyVisualTheme` wrote `data-theme` / `data-world-profile` to `.keystave-obsidian-ide`, which `index.html` does not contain. | Writes removed; `#ks-graph-pane[data-world-sim]` stays. |
| D4 | F5 (Chinese node types lost their archetype) and the what-if part of F7 (palette collisions) were user-visible bugs. | See F5 and F7. |

### 2.4 Theme system after P5

**Host** ([`crates/keystave-core/src/canvas_theme.rs`](../../crates/keystave-core/src/canvas_theme.rs)): the built-in presets in [`crates/keystave-core/assets/canvas-themes/*.yml`](../../crates/keystave-core/assets/canvas-themes) (`cosmos`, the default; `sky`; `metropolis`; `oasis`; `studio`) are the single source of every built-in value; the ids from before P4a (`maquette`, `glass`, `tabletop`, `terrain`) are aliases (§4.4). `CanvasThemeCatalog::load` layers the primary root's `.keystave/themes/*.yml` over them (§4), validates them (§6.2), and never fails: a broken file becomes a diagnostic and the built-in it would have replaced stays. `WorkbenchController` holds the catalog, reloads it from `snapshot_state` when the folder's file signature changes, re-applies the active theme (or the default, if its file is gone or broken), and sends `canvas_theme_catalog` in every snapshot. `SceneView` reports the resolved `VisualTheme` (`VisualTheme::from_canvas_theme`) with zero GPU state on the host; nothing in Rust matches a theme id.

**HUD** ([`apps/desktop/src/workbench/canvas/theme/`](../../apps/desktop/src/workbench/canvas/theme)) is the only place the HUD names a theme:

| File | Owns |
| :--- | :--- |
| `themeTypes.ts` | `CanvasThemeManifest` (`id`, `name`, `i18n_key`, `aliases`, `source`, `tokens`, `modules`, `module_params`, `fx`, `branch_palette`, the same shape as `ResolvedCanvasTheme`), `CanvasThemeCatalogSnapshot`, `BUILTIN_TERRITORY_PROPS_IDS` |
| `builtinThemes.generated.ts` | The built-ins, generated from the presets by a `keystave-core` test that fails when the copy is stale; used until the first snapshot and by the browser build's mock IPC |
| `themeRegistry.ts` | `applyCanvasThemeCatalog(snapshot)` (once per revision), `getCanvasTheme(id)` (an id or a former id), `listCanvasThemes()`, `nextCanvasThemeId()`, `getCanvasThemeDiagnostics()`; module ids and params are re-checked against `styleRegistry.ts` / `moduleParams.ts` whenever the registry changes (an id this build lacks falls back to the default theme's and drops that slot's params; bad params are dropped or clamped; each adds a warning) |
| `styleRegistry.ts` | The style modules a theme can name, per slot (§5.2), the preset slots' field ranges (`PRESET_STYLE_FIELDS`), and `registerCanvasStyleModule` for `canvas.style` |
| `moduleParams.ts` | Each module's params with ranges and defaults (`listModuleParamSpecs`), `checkModuleParams`, and `resolveThemeModuleStyles(theme)`: the floor palette, slab style, material and the edge, 2D grid and card styles with the theme's params applied, cached per manifest (§5.6) |
| `frameTheme.ts` | `FrameTheme` (active + previous manifest + `mix`, plus the blended `edgeStyle`, `backdrop2d` and `cardStyle`), `stepFrameTheme` (the cross-dissolve, called once per frame by `frameLoop.ts`, lasting the target's `motion.transitionSec`), `blend(token)`, `number(token)`, `isModuleTransitioning`, `sdfStyleInputs` (which also carries the params) |
| `themeColor.ts` | `lerpHexColor` (re-exported by `drawPrimitives.ts`), `lerpHexColorOklab` (the theme cross-fade) and `hexToRgbaString` |
| `branchPalette.ts` | `themeBranchPalette(theme)`: the theme's resolved `branch_palette` as the branch palette specs `resolveWhatIfBranchVisualToken` takes |

How the HUD uses it:
- `applySnapshotToWorkspace` installs the catalog; when it changed and a file failed to load, a toast names the first error (`theme.loadError`). `computeSnapshotUiDigest` includes the catalog `revision`, so a theme file edit alone re-syncs the HUD.
- Tokens that cross-fade during a switch (`canvas.ground`, `canvas.grid`, `accent.primary`, the wall, deck and card surfaces) are read through `frame.blend(token)`; the others switch instantly through `frame.theme.tokens`.
- `modules` names one style module per slot (§5): `backdrop3d`, `territory3d` and `sculpture3d` feed `SdfStudioSceneInput.styles` (`sdfStyleInputs(frame)`, with the floor palette, slab style, material and `material.accentMix`), `mesh_family` picks the Canvas2D fallback meshes, `territory_props` the corner scenery, and `edge`, `backdrop2d` and `card` are read as `frame.edgeStyle`, `frame.backdrop2d` and `frame.cardStyle`. The registries in §5.2 own those vocabularies; render code never sees a theme id.
- `statusAccentColor(status, branchId, mainlineAccentHex, layerOrType?)` and `resolveEdgeEndpointColors({ mainlineAccentHex, ... })` take the accent color instead of a theme id.
- **Cognitive layer colors** ([`drawPrimitives.ts`](../../apps/desktop/src/workbench/canvas/drawPrimitives.ts)): `falsified`, `stale` and what-if branch colors still win, but an active mainline node whose scene builder passes its `layer` (or `node_type`) no longer takes `accent.primary` as is. `resolveCognitiveLayerAccentColor` gives each of the five layers its own hue, blended 18% toward the theme's `accent.primary`: Layer 1 fact `#10B981`, Layer 2 note `#38BDF8`, Layer 3 idea `#A78BFA`, Layer 4 decision `#818CF8`, and Layer 5 principle `#D9C38C`, blended 35% toward `tier.principle`. `normalizeCognitiveLayerRank` maps a layer number or an English type (`decision`, `adr`, `hypothesis`, `guideline`, ...) to a rank, and anything else to Layer 1. The 2D rest cards (`workflow2d/scene2d.ts`, `sceneStatic.ts`), the 3D scene (`sandbox3d/scene3d.ts`), node captions and sandbox props pass the layer; the timeline, plugin decorators and territory captions keep the plain accent.
- The toolbar label is the I18N string of a built-in or the vault theme's own `name`; vault themes get runtime rows in `#theme-droplist-custom` (built with `textContent`); the telemetry title is the escaped upper-case id; clicks on the droplist are delegated.

Adding a theme:
- **Vault theme** (no code): drop `.keystave/themes/<id>.yml` with `extends:` a built-in (§4.2); it appears within one 2 s snapshot poll, after the built-ins in the droplist and the cycle.
- **Built-in theme**: a preset YAML, its entry in `BUILTIN_THEME_FILES`, the regenerated HUD copy, a static `data-theme-opt` button in `index.html` ([PIT-02](../engineering/pitfalls-playbook.md)) and its `theme.<id>` I18N keys.

A new look can also recombine modules and set their params (no code) or add a module through a bundled plugin (`canvas.style`, §5.5). Users can also build one in Settings > General (§6.5), which saves an `extends` theme with new colors, modules and params, or updates a vault theme in place. What still needs code: a new module, and anything a module does not expose as a param; status colors are fixed on purpose (§4.3).

Guards: `workbench.test.ts` pins the built-ins to the values signed off in the P4 review (§7.2) and checks the former ids, checks the static droplist against them, and fails on a theme id string literal outside `canvas/theme/`; `keystave-core` tests cover parsing, `extends`, legacy files, every rejection, and the generated copy; `m3_acceptance.rs` loads, edits and breaks a vault theme between snapshots.

## 3. Target Architecture

```
crates/keystave-core/assets/canvas-themes/*.yml   (built-in presets, include_str!)
.keystave/themes/*.yml                            (user themes, `extends:` a preset)
                 \                     /
         keystave-core::canvas_theme    load · alias · legacy map · extends · validate · resolve
                         │ ResolvedCanvasTheme (pure data, serde)
              ┌──────────┴────────────┐
   keystave-renderer SceneView  snapshot.canvas_theme → HUD
   theme id, no GPU                   │
                         apps/desktop/src/workbench/canvas/theme/
                           themeRegistry.ts  manifests by id (P1: built-ins only)
                           styleRegistry.ts  style modules per slot (P3)
                           frameTheme.ts     per-frame FrameTheme: tokens, transition mix (P1), painters (P3)
                                      │
                   2D / 3D render passes take a FrameTheme, never a theme id
                                      │
                   plugin slot `canvas.style` → bundled plugins add modules
```

| Component | Location | Owns |
| :--- | :--- | :--- |
| Manifest schema, loader, validator (*P2*) | `crates/keystave-core/src/canvas_theme.rs` | parsing, `extends` merge, legacy v0 mapping, id aliases, validation, auto branch palette, `ResolvedCanvasTheme` |
| Built-in presets (*P2*) | `crates/keystave-core/assets/canvas-themes/*.yml` | the only place built-in values are written |
| Host bridge (*P2*) | `keystave-renderer::workbench` | resolve on open / switch / file change, persist the choice, put `canvas_theme_catalog` in the snapshot |
| Host scene state (*P2*) | `keystave-renderer::scene_view` / `theme` | consumes `ResolvedCanvasTheme` tokens (`VisualTheme::from_canvas_theme`, no GPU); no id matching |
| HUD theme runtime (*P1–P2*) | `apps/desktop/src/workbench/canvas/theme/` | transition, token lookup, painter selection, module-ref validation |
| Style modules (*P3*) | `apps/desktop/src/sdf/`, `canvas/theme/styleRegistry.ts`, `sandboxProps3d.ts` | GLSL chunks with params, props painters, registries (§5) |

Keystave-core gains no `wgpu` or `tauri` dependency: the manifest is plain data next to `mode.rs`.

## 4. Theme Manifest (schema v1)

### 4.1 Files and precedence

Implemented in P2:
1. Built-in presets, embedded in the binary (`include_str!`), in toolbar and cycle order.
2. Vault themes: `<primary root>/.keystave/themes/<id>.yml`. Sub-project vaults' `themes/` folders are not read, so every project shares one catalog, like `default_theme`. The file name must equal `id`.
3. A vault file whose `id` equals a built-in's replaces that built-in in place; with `extends: <same id>` it inherits from the built-in it replaces. Any other `extends` names a vault theme first, then a built-in.
4. The active id is stored in `[vault] default_theme` in `config.toml` (any id; an unknown one resolves to the default theme).

The HUD never reads theme files; it receives the resolved catalog in the snapshot. Its copy of the built-ins, `builtinThemes.generated.ts`, is regenerated with `KEYSTAVE_WRITE_GENERATED=1 cargo test -p keystave-core canvas_theme` and checked for drift by the same test.

The shared base of §7.1 is `SHARED_TOKEN_DEFAULTS` in `canvas_theme.rs` (`tier.principle`, the `ink.*` ladder, `branch.palette: auto`): every theme starts from it and a file or its `extends` chain may override it. *Changed from the original plan:* no abstract `base.dark` preset file, since a code table needs no loader rules for a theme that cannot be selected.

### 4.2 Example

A vault theme lists only what it changes (valid today):

```yaml
# <vault>/.keystave/themes/my-night.yml
schema: 1
id: my-night
extends: cosmos            # a former id such as `maquette` works too
name: { zh: 我的夜色, en: My Night }    # or a single string
tokens:
  accent.primary: "#7AA2F7"
  caption.pillStroke: "rgba(122, 162, 247, 0.30)"
modules:
  backdrop3d: basin         # starchart | cloudsea | motherboard | basin | dotgrid
  territory3d: carbon       # indigo | slate | carbon | sandstone | graphite
  sculpture3d: obelisk      # orrery | cloud | mainframe | obelisk | plaster
  mesh_family: frosted      # plaster | frosted | boardgame | contour
  territory_props: helipad  # astrolabe | bonsai | helipad | courtyard | none
  edge: ribbon              # filament | ribbon | packet | solid
  backdrop2d: lines         # dots | lines | plain
  card: { use: outline, params: { radius: 2 } }   # obsidian | outline; params per §5.6
  # or `sdf_world: oasis` for all three WebGL slots of one world
fx:
  bloom: 0.40               # validated and carried in the snapshot; no canvas pass reads it yet
```

The built-in presets in `crates/keystave-core/assets/canvas-themes/` are complete examples. Plugin modules are named the same way. P4a added `canvas.grid`, `surface.card` and `surface.cardRaised`; P4b grew the token set to the catalog below; P5 added the number tokens and module params: any `modules` entry may be `{ use: <module>, params: {...} }`, or `{ params: {...} }` to tune the module the theme inherits (§5.6).

### 4.3 Token catalog

Tokens marked **P1** or **P4a** exist today (`CanvasThemeTokens`, `TOKEN_KINDS` in `canvas_theme.rs`). The P4a tokens are filled from older tokens when a file and its `extends` chain leave them out (`DERIVED_TOKENS`: `canvas.grid` from `canvas.ground` 6% towards white, `surface.card` from `surface.plate3d`, `surface.cardRaised` from `surface.card` 4% towards white), so a file that was complete in P2 stays complete. Value grammar as implemented in P2:
- Hex tokens (everything that cross-fades, plus `accent.core` and `surface.plate3d`): `#RGB` or `#RRGGBB`, normalized to upper-case `#RRGGBB`.
- `caption.pillFill` / `caption.pillStroke`: also `#RRGGBBAA` or a numeric `rgb(r, g, b)` / `rgba(r, g, b, a)` (0–255 integer channels, 0–1 alpha), kept verbatim; `caption.pillStroke` may be `null`.

Nothing else is accepted, so a token can never carry CSS or markup. References (`{token.path}`, W3C Design Tokens style) arrive with the P4 tokens that default to other tokens.

| Token | Type | Replaces |
| :--- | :--- | :--- |
| `canvas.ground` **P1** | color | `getThemeFallbackBgHex`, 2D `#090B12` (**P4a**), Rust `background_color` |
| `canvas.grid` **P4a** | color, drawn opaque | 2D dot grid `rgba(255,255,255,0.055)`; Rust `grid_color` still derives from the accent |
| `accent.primary` **P1** | color | `statusAccentColor` main branch (and the 18% blend target of the cognitive layer colors, §2.4), mesh/GLSL accent tint, toolbar dot |
| `accent.core` **P1** | color | Canvas2D fallback mesh inner glow / crown |
| `status.falsified` / `status.stale` / `status.dimmed` | *not a token (decided in P4b)* | `#F43F5E`, `#F59E0B`, `#52525B` stay fixed: they mean the same thing in every theme, and every other rule is measured against them. A light theme (§9) would revisit this |
| `tier.principle` **P4b** | color, shared default `#D9C38C` | principle territory label, tint and 3D caption dot (formerly `#FBBF24`) |
| `edge.positive` / `edge.negative` / `edge.dimmed` | *not tokens* | positive edges follow their nodes' accents and negative / dimmed edges the fixed status colors; the edge *look* is the `edge` module (§5.1) |
| `branch.palette` **P4b** | `auto` (shared default) or 6 hex accents | `WHAT_IF_BRANCH_PALETTES` (now only the fallback). The host resolves it into `branch_palette` swatches `{ accent, text, surface_tint, header_tint }` (§6.3); text and tints always come from each accent's hue |
| `surface.card` / `surface.cardRaised` **P4a** | color | `nodeCards2d` body (`#12121A`), header band and emphasized body (`#191924` / `#181824`), `territories2d` fills and headers (with alpha) |
| `surface.cardSelected` | color | not split from `surface.cardRaised` yet |
| `surface.plate3d` **P1** | color | `detailCardPlateSurface3D` |
| `surface.territory` / `surface.territoryPrinciple` | color | `territories2d`, GLSL slab colors |
| `surface.wall` / `surface.wallPrinciple` / `surface.deck` / `surface.deckPrinciple` **P1** | color | Canvas2D fallback slab (`resolveWallHex` / `resolveDeckHex`) |
| `caption.pillFill` / `caption.pillStroke` **P1** | color, stroke nullable | resting 3D node caption pill |
| `ink.primary` / `ink.body` / `ink.muted` / `ink.faint` **P4b** | color, shared defaults `#FAF9F5 / #D4D2CA / #A09D96 / #6C6A64` | 2D card and territory text literals (the detail card keeps `DETAIL_CARD_COLORS`, which is the same ladder) |
| `material.accentMix` **P5** | number 0–1, shared default `0.38` | GLSL `mix(bodyAlbedo, statusCol, 0.38)`: how strongly a node's status color tints its WebGL sculpture (now the `u_accentMix` uniform) |
| `fx.bloom` / `fx.dof` | 0–1.5 / 0–1 | Rust `bloom_intensity`, `dof_aperture` |
| `motion.transitionSec` **P5** | number 0.1–2, shared default `0.44` | `stepFrameTheme` rate (`2.25/s`, about `0.444s`); a switch lasts the *target* theme's value |
| `motion.particleSpeed` | *dropped in P4b* | a per-theme speed makes every particle jump during a theme switch (the phase is `animTick × speed`), so `EDGE_PARTICLE_SPEED` stays shared |

Number tokens are written as YAML numbers or decimal strings and normalized to at most 3 decimals; the manifest carries them as strings. Module-specific looks (floor colors, slab pattern weight, deck opacity, card radius) are module `params` (§5.6), not global tokens.

### 4.4 Legacy files and id aliases

- **Legacy v0 files** (implemented): vaults created before P2 hold template files from older `Vault::init` versions (`maquette`, `glass`, `tabletop`, `terrain`, and the earlier `tva_timeline`, `blueprint_cad`, `outer_wilds_stars`; `LEGACY_V0_THEME_TEMPLATES`). A byte-identical copy of any shipped template is skipped; applied, it would have repainted the built-ins or added untouched default files as custom `VAULT` themes. An edited or custom legacy file is migrated in memory and keeps `background_color` → `canvas.ground`, `bloom_intensity` / `dof_aperture` → `fx`. A file with a built-in's id (or former id) `extends` that built-in; its edge colors were the old offscreen renderer's, so they are dropped rather than repainting the HUD accent. A file with its own id describes a whole theme: it `extends` the built-in with the nearest `canvas.ground` in OKLab (that built-in's modules paint the 3D world, which ignores `canvas.ground`), derives `canvas.grid` from its ground, and maps `positive_edge_color` → `accent.primary` (`accent.core` 40% towards white) when it passes the §6.2 accent rule; otherwise the parent's accent stays and the warning says why. `negative_edge_color` is always dropped, since negative edges use the `falsified` status color. A warning lists the mapping and asks for a schema 1 rewrite. `Vault::init` now creates `themes/` empty.
- **Id aliases** (implemented in P4a): the rename `maquette → cosmos`, `glass → sky`, `tabletop → metropolis`, `terrain → oasis` (`THEME_ID_ALIASES`) keeps every former id working. `canonical_canvas_theme_id` maps it wherever an id is read: `CanvasThemeCatalog::get` / `resolve_or_default` (so `[vault] default_theme` and `set_visual_theme`), `extends`, and a vault file's own `id` (a `glass.yml` still overrides `sky`, with a warning to rename it). `ResolvedCanvasTheme.aliases` lists the former ids, so the HUD's `getCanvasTheme` accepts them too. `set_visual_theme` replies with the current id, and `config.toml` keeps an old id until the next theme switch writes the current one. *Changed from the original plan:* no `requested_id` field; nothing needed it once the snapshot always carries the current id.

## 5. Style Modules

Implemented in P3. A theme names one module per slot in `modules`; an id the build lacks falls back to the default theme's module (§6.1).

### 5.1 Slots

| Slot | Backend | Built-in modules | Source |
| :--- | :--- | :--- | :--- |
| `backdrop3d` | WebGL2 (fallback: the flat `canvas.ground` fill) | `starchart`, `cloudsea`, `motherboard`, `basin`, `dotgrid` | [`src/sdf/backdropModules.ts`](../../apps/desktop/src/sdf/backdropModules.ts) |
| `territory3d` | WebGL2 (fallback: the Canvas2D island with the wall/deck tokens) | `indigo`, `slate`, `carbon`, `sandstone`, `graphite`: one `plinth` chunk with five `SlabStyle` presets | [`src/sdf/territoryModules.ts`](../../apps/desktop/src/sdf/territoryModules.ts) |
| `sculpture3d` | WebGL2 (fallback: `mesh_family`) | `orrery` (Space Base Kit), `cloud` (Emerald Gilded Runes & Medieval Japan Kits), `mainframe` (Chrome Arcology Transit Kit), `obelisk` (Rapa Nui & Chronos Hearth Kits), `plaster` (3D UI Kit in matte ceramic plaster): 5 dedicated Polyfork-derived multi-zone faceted SDF kits (25 miniatures across 5 archetypes, 6 semantic material zones `1.0..6.0`: `body`, `lens`, `fittings`, `frame`, `cowl`, `mount` via `composePolyforkZones`, CC BY 4.0 catalog in [`polyforkCatalog.ts`](../../apps/desktop/src/polyforkCatalog.ts)) | [`src/sdf/sculptureModules.ts`](../../apps/desktop/src/sdf/sculptureModules.ts) |
| `mesh_family` | Canvas2D, when WebGL2 is unavailable | `plaster`, `frosted`, `boardgame`, `contour` | [`meshes3d.ts`](../../apps/desktop/src/meshes3d.ts) |
| `territory_props` | Canvas2D | `astrolabe`, `bonsai`, `helipad`, `courtyard`, `none` | [`sandboxProps3d.ts`](../../apps/desktop/src/workbench/canvas/sandboxProps3d.ts) |
| `edge` (P4b) | 2D and 3D edge passes | `filament` (cosmos: thin gradient wire, comet), `ribbon` (sky: wide soft band, comet), `packet` (metropolis: finer wire, square packets), `solid` (oasis, studio: plain wire, nothing travelling). Data presets `{ ribbonWidth, ribbonAlpha, coreWidth, particle }`; negative and what-if edges keep their dashes in every style. A file without `edge` gets `filament` | [`edgeStyles.ts`](../../apps/desktop/src/workbench/canvas/edgeStyles.ts) |
| `backdrop2d` (P5) | 2D canvas ground | `dots` (every built-in: the world-locked dot matrix), `lines` (hairline grid at twice the pitch), `plain` (no grid). Data presets `{ pattern, spacing, size }`, drawn in `canvas.grid` on `canvas.ground`; the pitch doubles below 70% and again below 35% zoom. A file without it gets `dots` | [`backdrop2dStyles.ts`](../../apps/desktop/src/workbench/canvas/backdrop2dStyles.ts) |
| `card` (P5) | 2D node cards | `obsidian` (every built-in: solid card, raised category band), `outline` (see-through body, firmer border, no band). Data presets `{ radius, bodyAlpha, borderAlpha, headerBand }`; colors stay `surface.card*`. A file without it gets `obsidian` | [`cardStyles.ts`](../../apps/desktop/src/workbench/canvas/cardStyles.ts) |

The built-in themes use one world per theme (`cosmos`: `starchart` / `indigo` / `orrery`, `sky`: `cloudsea` / `slate` / `cloud`, `metropolis`: `motherboard` / `carbon` / `mainframe`, `oasis`: `basin` / `sandstone` / `obelisk`, `studio`: `dotgrid` / `graphite` / `plaster`), but the slots combine freely. In a theme file, `sdf_world: <cosmos | sky | metropolis | oasis | studio>` is shorthand for those three slots; explicit slot entries in the same file win. P4a recolored `cloudsea` (dusk slate, jade wind), `motherboard` (violet-black, violet / cyan packets; the magenta packets sat too close to `falsified`), `basin` (warm sandstone, then lagoon teal after P4b), `carbon` (violet trim) and `mainframe` (violet anodized) in place, so vault themes that name them get the new look too.

The three preset slots cross-fade during a switch (`styleBlend.ts`): `FrameTheme.edgeStyle`, `backdrop2d` and `cardStyle` blend their numbers and flip the particle kind or grid pattern halfway.

### 5.2 Contract

[`src/sdf/styleTypes.ts`](../../apps/desktop/src/sdf/styleTypes.ts) and [`src/canvasStyleTypes.ts`](../../apps/desktop/src/canvasStyleTypes.ts):

```ts
type SdfStyleModule =
  | { id; slot: "backdrop3d"; chunk: SdfShaderChunk; palette?: SdfPaletteEntry[] } // ≤ 10 colors, read as KS_PAL(i)
  | { id; slot: "territory3d"; chunk: SdfShaderChunk; style: SdfSlabStyle }        // 5 colors, 2 weights
  | { id; slot: "sculpture3d"; chunk: SdfShaderChunk; material: SdfSculptureMaterial }; // 4 colors, 3 scalars

interface SdfShaderChunk { key: string; glsl: string }  // defines KS_FN with the slot's signature

interface TerritoryPropsModule {
  id; slot: "territory_props";
  draw(args: TerritoryPropsPaintArgs): void;            // ctx (props alpha applied), rig, corner anchors, animTick
}

interface EdgeStyleModule {                             // P4b
  id; slot: "edge";
  style: { ribbonWidth; ribbonAlpha; coreWidth; particle: "comet" | "packet" | "none" };
}

interface Backdrop2dStyleModule {                       // P5
  id; slot: "backdrop2d";
  style: { pattern: "dots" | "lines" | "none"; spacing; size };
}

interface CardStyleModule {                             // P5
  id; slot: "card";
  style: { radius; bodyAlpha; borderAlpha; headerBand };
}

type CanvasStyleModule =
  SdfStyleModule | TerritoryPropsModule | EdgeStyleModule | Backdrop2dStyleModule | CardStyleModule;
```

The per-slot `KS_FN` signatures are documented on `SdfShaderChunk`. A chunk may bring helper functions; their names must be unique across modules (prefix them with the module id). Modules that share a chunk `key` share one compiled function, which is how the four plinth looks cost one function.

Registries: [`src/sdf/styleRegistry.ts`](../../apps/desktop/src/sdf/styleRegistry.ts) holds the SDF modules (built-ins first, then plugin modules, with a revision); [`canvas/theme/styleRegistry.ts`](../../apps/desktop/src/workbench/canvas/theme/styleRegistry.ts) is the HUD-wide view (`listCanvasStyleModuleIds(slot)`, `registerCanvasStyleModule`, plugin props painters). It imports no render pass, so the theme registry can use it without an import cycle.

### 5.3 GLSL composition

- `buildSdfFragmentShaders(modules)` fills each pass's template: every distinct chunk of the slot is inlined once with `KS_FN` renamed to `ks_<slot>_<code>`, followed by an `if (code == N)` dispatch. `u_backdropCode`, `u_slabCode` and `u_sculptureCode` select the module.
- Module params arrive as uniforms: `u_slabColors[10]` / `u_slabWeights` (the active and previous `SlabStyle`) and `u_sculptureColors[4]` / `u_sculptureSurface`. The four former theme branches of the slab and material code differed only in these constants.
- Cross-dissolve stays where it was: the backdrop and slab passes evaluate the previous and next module inside one draw and blend before tone mapping; the sculpture pass draws twice with `1 - mix` / `mix` alpha. Each slot dissolves only when its own module changed.
- *Changed from the original plan:* one program per pass generated over all registered modules, instead of one program per module blended as two draws. Blending two separately tone-mapped draws would have changed transition pixels, and pair programs for every module combination are not needed while a slot holds a handful of modules.
- Programs are rebuilt when the style registry revision changes; the existing idle prewarm (`dimensionPrewarm.ts`) compiles them before the first 3D frame. If a plugin chunk breaks compilation, the renderer rebuilds with the built-in modules only and reports it through `getShaderError()`, so one bad module never blanks the canvas.
- *P5:* the backdrop chunks read their colors as `KS_PAL(i)`, entry `i` of the module's `palette`, from `u_backdropPalette[20]` (the active module's 10 entries, then the previous module's); `evalBackdrop` points the global `ks_palBase` at the right half. A plugin backdrop may share a built-in chunk `key` and bring its own palette. `material.accentMix` is the node pass's `u_accentMix`. With the modules' own values every backdrop, slab and sculpture render is byte-identical to the build before P5 (19 cases: each module settled plus mid-switch blends, checked in a real WebGL2 context).

Verified in a real WebGL2 context (the built-in browser): for 4 worlds × settled / two mid-transitions, the backdrop, slab and sculpture passes are byte-identical before and after the split, a plugin chunk that copies `basin` draws `basin`'s exact pixels, and a broken plugin chunk falls back to the built-ins with the same pixels.

- *Perf P1 (`T1.7` / `T1.8`, [`canvas-performance.md`](../engineering/canvas-performance.md) §5.6):* the fixed-length scene uniform arrays (`u_slabBounds[16]`, `u_slabMeta[16]`, `u_nodePosType[96]`, `u_nodeColorFocus[96]`) and the 256-sculpture / 64-slab instance caps are gone. `slabInstanceData` and `nodeInstanceData` grow by powers of two (`nextPowerOfTwoCapacity`), uniform locations are cached once per compiled program in `SdfProgramSet`, the island clear zone is evaluated into a quarter-resolution `territory_field` texture (`RG16F` with `RGBA8` fallback, `gl.MIN` blending) sampled as `u_territoryFieldTex` in `BACKDROP_FRAGMENT_TEMPLATE`, and node contact AO is splatted into a half-resolution `ao_splat` texture (`R8` with `RGBA8` fallback, `gl.MAX` blending) sampled as `u_aoTex` in `SLAB_FRAGMENT_TEMPLATE`. `NODE_VERTEX_SHADER` / `NODE_FRAGMENT_TEMPLATE` apply screen-radius LOD (`v_screenRadius`, `computeSculptureLodStepLimit`: point impostor `< 1.5px`, disc impostor `< 4.0px`, and scaled raymarch step limit `clamp(int(v_screenRadius * 2.25), 10, 40)`).
- *Perf P2 (`T2.1`–`T2.9`, [`canvas-performance.md`](../engineering/canvas-performance.md) §5.7):* `sharedSdfStudioRenderer` binds directly to the screen WebGL2 context on `#bitemporal-graph-canvas` (`bindExternalGlContext` in `sdfStudioRenderer.ts`, `DEFAULT_CANVAS_RENDERER_MODE = "gl"` in `gl/glContext.ts`), eliminating the offscreen WebGL2 canvas and per-frame `drawImage` copy; 2D territories, cards, edges, particles, and 2D/3D captions draw as instanced WebGL2 passes in the same context, and 2D theme cross-dissolves + 2D ↔ 3D morphs composite through `fbo_scene_a` / `fbo_scene_b` in `gl/transitionPass.ts`.

### 5.4 Archetypes come from the mode

Sculpture and mesh modules implement the mode's 5 layer shapes plus a status override, instead of matching `node_type` strings (F5):

| `mesh_shape` (mode layer) | Archetype today | Notes |
| :--- | :--- | :--- |
| `sphere` (L1 record) | `fact_monolith` | |
| `octahedron` (L2 analysis) | `note_prism_gem` | |
| `capsule` (L3 spark, folded) | `note_prism_gem` | |
| `monolith` (L4 resolution) | `decision_citadel` | now applies to `决定`, `结果`, ... |
| `hex_prism` (L5 principle) | `principle_sanctuary` | |
| any, `status = falsified` | `falsified_relic` | status wins |

### 5.5 Plugin slot `canvas.style`

Bundled plugins register modules with `ctx.registerCanvasStyle(module)`, the 16th slot kind in `pluginContracts.ts` (key `<slot>:<id>`). The kernel records the slot entry, then hands the module to the host through `PluginHostEnvironment.registerCanvasStyle` (implemented in `pluginHostBootstrap.ts`); if the host rejects it (invalid, duplicate, or no canvas), the slot entry is undone and activation fails. Deactivation uninstalls the module. Theme module ids are re-checked whenever the registry changes, so a vault theme that names a plugin module falls back to the default theme's module while the plugin is off and picks it up when the plugin starts. Mesh families are not pluggable (their mesh assets have no plugin format yet).

### 5.6 Module params (implemented in P5)

A `modules` entry can carry params: `territory3d: { use: sandstone, params: { deckOpacity: 0.4, top: "#5A3A20" } }`, or `{ params: {...} }` to tune the inherited module.

- **Host** ([`canvas_theme/params.rs`](../../crates/keystave-core/src/canvas_theme/params.rs)) checks only the grammar: camelCase names (at most 32 characters, 24 per slot), values that are numbers (|v| ≤ 10,000) or `#RGB` / `#RRGGBB` colors (normalized to `#RRGGBB`). Along `extends`, a slot's params merge while it keeps the same module; a layer that switches the slot to another module starts its params over. `ResolvedCanvasTheme.module_params` holds the merged result (only slots that set any).
- **HUD** ([`moduleParams.ts`](../../apps/desktop/src/workbench/canvas/theme/moduleParams.ts)) owns the vocabulary, since the modules live there. `listModuleParamSpecs(slot, module)` gives each param's kind, label (`zh` / `en`), range, slider step and default (the module's own value). `checkModuleParams` drops unknown names and wrong kinds and clamps numbers, each with a warning in `getCanvasThemeDiagnostics()`.

| Slot | Params |
| :--- | :--- |
| `backdrop3d` | the module's `palette` entries, all colors: `floor`, `horizon`, then the world's own (`starchart`: `minorGrid`, `majorGrid`, `crosshair`, `pulse`, `starA`, `starB`; `cloudsea`: `shelfNear`, `shelfFar`, `contourCool`, `contourWarm`, `wind`, `starA`, `starB`; `motherboard`: `plateTint`, `subSeam`, `plateSeam`, `packetX`, `packetY`; `basin`: `joint`, `caustic`, `moteA`, `moteB`; `dotgrid`: `dot`) |
| `territory3d` | colors `top`, `topPrinciple`, `side`, `rim`, `rimPrinciple`; `patternWeight` 0–2, `deckOpacity` 0–1 |
| `sculpture3d` | colors `bodyIdle`, `bodyEmphasis`, `sky`, `ground`; `roughness`, `metallic`, `subsurface` 0–1 |
| `edge` | `ribbonWidth` 0–16, `ribbonAlpha` 0–1, `coreWidth` 0–3 |
| `backdrop2d` | `spacing` 8–96, `size` 0.5–3 |
| `card` | `radius` 0–14, `bodyAlpha` 0.3–1, `borderAlpha` 0–0.4, `headerBand` 0–1 |
| `mesh_family`, `territory_props` | none |

Shader colors (floor palettes, slabs, materials) are linear values before tone mapping, written as hex with each channel × 255. For the dark floors that is close to what the screen shows; brighter values come out lighter after the ACES curve. Where both themes of a switch use the same module (for `backdrop3d`, the same chunk), `sdfStyleInputs` blends the params and passes the blend on both sides; different modules dissolve in the shader, each with its own params.

## 6. Runtime

### 6.1 Resolution pipeline (keystave-core, implemented in P2)

1. Parse the built-in presets and the primary root's `.keystave/themes/*.yml` (`*.yaml` too, dotfiles skipped). Unknown top-level keys are errors; unknown tokens, module slots and fx keys are warnings.
2. Skip untouched legacy templates and migrate edited ones (§4.4).
3. Resolve the `extends` chain (at most 4 themes, cycles are errors) and merge `tokens`, `modules`, `fx`; `name` and `i18n_key` are not inherited (`i18n_key` is reserved for built-ins).
4. Validate (§6.2). Errors exclude the theme from the catalog with a diagnostic, and a replaced built-in stays; warnings are attached.
5. Emit the catalog (built-ins in order, then vault-only themes by id) with a content `revision` hash.

Module ids are checked in the HUD (`applyCanvasThemeCatalog`), where the modules live: an unknown id falls back to the default theme's module and adds a warning.

### 6.2 Validation rules

ΔE_OK is Euclidean distance in OKLab; hue rules apply only to colors with OKLCH chroma > 0.04. Thresholds are initial values, chosen so the §7 presets pass and every collision in F7 fails. P2 enforces the `accent.primary` rule (against the fixed `#F43F5E` / `#F59E0B`), the `name` rule, the token grammar (§4.3), the fx ranges (`bloom` 0–1.5, `dof` 0–1), id and file-name slugs, and completeness after `extends`. P4b adds the branch rules (for an explicit `branch.palette`; `auto` satisfies them by construction) and the two ink contrast rules on `surface.card`. `workbench.test.ts` still checks the fallback `WHAT_IF_BRANCH_PALETTES`.

| Rule | Threshold |
| :--- | :--- |
| `accent.primary` vs `status.falsified`, `status.stale` | ΔE_OK ≥ 0.15 and hue gap ≥ 30° |
| each branch accent vs status colors, `accent.primary`, `tier.principle` | ΔE_OK ≥ 0.07 and hue gap ≥ 30° |
| branch accents pairwise | ΔE_OK ≥ 0.05 |
| `ink.body` on `surface.card` | contrast ≥ 7:1 |
| `ink.muted` on `surface.card` | contrast ≥ 4.5:1 |
| numeric tokens | ranges in §4.3 |
| theme `name` | plain text, ≤ 40 chars; always rendered with `textContent` |

### 6.3 Auto branch palette (implemented in P4b)

Moved from P2 to P4: it changes the built-ins' branch colors, so it ships with the reviewed redesign rather than inside a refactor. Deterministic per theme: candidate hues every 2° at OKLCH `L 0.74, C 0.14`; drop hues within 30° of the status colors, `tier.principle` and (if chromatic) `accent.primary`; greedily pick 6 hues, each time the candidate farthest from every reserved hue *and* every hue already picked (ties → lower hue). `text`, `surfaceTint` and `headerTint` are derived at `L 0.92 / C 0.05`, `L 0.20 / C 0.03` and `L 0.24 / C 0.035`. Branch-to-entry assignment keeps the existing deterministic hash in `resolveWhatIfBranchVisualToken`. Implemented in `canvas_theme/color.rs` (`auto_branch_hues`, `oklch_hex` with channel clipping); the built-ins reproduce §7.3 exactly. The HUD expands the swatches with `themeBranchPalette(theme)`, and every branch color (dock, 2D, 3D, fallback meshes) comes from the active theme.

### 6.4 Transition and performance

- `frameTheme.ts` (`stepFrameTheme`) keeps the previous and active resolved themes and a mix that reaches 1 after the target theme's `motion.transitionSec` (P5; the fixed rate was `2.25/s`). Colors interpolate in OKLab (`lerpHexColorOklab`, P4b; P1 kept the sRGB smoothstep to stay pixel-identical), numbers linearly. The gain is even lightness: an sRGB midpoint dips darker (`metropolis` → `oasis` accents: OKLab L 0.687 instead of the endpoints' mean 0.705), the OKLab one does not. It is not more saturated in general.
- Painters cross-dissolve only for slots whose module differs between the two themes.
- `FrameTheme` is built once per frame; token lookups are plain property reads from a frozen object, with no per-node string parsing.
- M3 budget: the Rust `apply_theme` updates `SceneView`'s `VisualTheme` in memory (`<16ms` gate). HUD program compiles happen outside the frame loop (§5.3).

### 6.5 IPC, snapshot and persistence

| Change | Detail |
| :--- | :--- |
| Snapshot `canvas_theme_catalog` (*P2*) | `{ themes: ResolvedCanvasTheme[], diagnostics, revision }`; the full catalog, so the HUD can cross-fade from any previous theme and list vault themes. `computeSnapshotUiDigest` includes `revision` |
| `active_theme_id` (*P2*) | stays the active id; there is no separate `canvas_theme` field |
| `set_visual_theme { theme_id }` (*P0–P2*) | any catalog id; an unknown id is an error (the host logs it). A changed theme persists `default_theme` (P0) |
| Reload (*P2*) | `snapshot_state` compares `themes_dir_signature` (names, sizes, mtimes) and reloads only on change, so the HUD's 2 s poll picks up edits; the unused `VaultWatcher` is not involved |
| `save_canvas_theme { theme }` (P4b, P5) | `theme` is `CanvasThemeDraft { id, name, extends, tokens, modules, module_params }` (`canvas_theme/save.rs`). The host refuses former built-in alias ids and any built-in `id` whose `extends` differs from `id`, checks the file exactly as the loader will (warnings such as an unknown token are errors here), writes the parsed, normalized file through a staging file and a rename, reloads the catalog and switches to it. *P5:* a draft whose `extends` is its own id updates that theme in place (custom vault theme or an in-place override of a built-in preset, restorable via `delete_canvas_theme`): it is laid over the existing file, which keeps its own `extends`, tokens and fx (a slot switched to another module drops that slot's old params). A rejected draft writes nothing; the error reaches the panel through the `{ snapshot, error }` reply of `dispatch_ipc` and `callIpcResult` |
| `delete_canvas_theme { theme_id }` (P5) | Deletes the vault file (`canvas_theme/manage.rs`). A theme that other vault themes `extend` is refused; deleting a file that overrides a built-in brings the built-in back. If it was active, the remaining theme of that id or the default becomes active |
| `rename_canvas_theme { theme_id, new_id, name? }` (P5) | Moves the file to `<new_id>.yml`, optionally with a new `{ zh, en }` name, rewritten as schema 1 (a legacy file is upgraded; comments are not kept). Refuses a file that overrides a built-in, a built-in or taken `new_id`, and a theme other vault themes extend. The active theme follows the rename. The workbench force-reloads the catalog after each of these writes, since an emptied folder has the same fingerprint as a cleared one |
| Settings panel (P4b, P5) | Settings > General > `画布主题`: a gallery of every catalog theme (static cards for built-ins with a `已修改` / `Modified` tag when overridden, runtime cards with a `自定义` / `Custom` tag for custom vault themes, swatches from the tokens, plus a `+ 新建主题` action card `#theme-gallery-new-btn`), a compact current-theme action bar (`#canvas-theme-action-bar`: active theme name, preset/modified/custom badge, `编辑当前主题` toggle, `恢复默认` for modified built-ins, `新建主题`), and an on-demand customize panel (`#canvas-theme-customize`, collapsed by default) that separates editing the active theme in place (`panelState = "edit"`, hiding template/ID fields and saving directly to `base.id`) from creating a new theme (`panelState = "create"`, showing `新主题名称` and `复制初始参数自` while auto-generating the hidden file id via `suggestCustomThemeId`). Includes `accent.primary` / `canvas.ground` / `surface.card` colors, one select per module slot (8), sliders for `motion.transitionSec` and `material.accentMix`, and *P5* a collapsible group per slot whose rows are cloned from `#theme-param-row-template` for each param `listModuleParamSpecs` returns (a range for numbers, a color input for colors), so a new module or param needs no markup. A manage strip for custom vault themes changes the file id or deletes the file behind inline confirmations. `themeDraftModel.ts` turns the form into a draft with only what differs from the base (params of a newly chosen module: what differs from that module's own values). *Changed from the original plan:* static selects and per-slot groups in `index.html` instead of fields rendered from `PluginSettingFieldSpec` ([PIT-02](../engineering/pitfalls-playbook.md)) |

### 6.6 HUD markup and security

- Built-in theme options stay static in `index.html` (`#theme-droplist-menu [data-theme-opt]`), as [PIT-02](../engineering/pitfalls-playbook.md) requires; `workbench.test.ts` asserts that their ids equal the built-in catalog. Vault themes render into the static empty `#theme-droplist-custom` container (`display: contents`) at runtime (*P2*).
- Theme names from the vault are set via `textContent` (droplist rows, toolbar label, toasts), and the telemetry bar, which builds `innerHTML`, escapes the id (*P2*).
- Tokens are strictly parsed colors and numbers (§4.3), so a theme file cannot inject CSS or markup; module ids resolve only against bundled code.

## 7. Built-in Theme Redesign

### 7.1 Principles

1. **Reserved hues**: red (`status.falsified`, about 15° OKLCH) and amber (`status.stale`, about 70°) mean the same thing in every theme; no accent or branch color may sit near them (§6.2).
2. **Four identity axes**: ground temperature/luminance, `backdrop3d` world, `sculpture3d` family, and `edge` style. Each built-in differs from every other built-in on at least 2 axes. Near-black grounds are inherently close, so they are never the only difference.
3. **Accent is the 5th axis**: distinct per theme, but recognition comes from the world and sculptures.
4. **Shared base**: status colors, `status.dimmed`, `tier.principle`, the ink ladder (`#FAF9F5 / #D4D2CA / #A09D96 / #6C6A64`, from `DESIGN.md`), motion and card typography live in `base.dark`.
5. **Studio is the honest fallback**: the Canvas2D meshes become an explicit low-power theme rather than a hidden second art direction.

### 7.2 Themes

| Id (alias) | Name | Concept | `canvas.ground` | `accent.primary` | `surface.card` | backdrop3d / sculpture3d / props3d | edge | fx |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `cosmos` (`maquette`), default | 深空星图 Deep Cosmos | observatory star-chart table | `#070B17` cool indigo, dark | `#5AB8F5` sky, 240° | `#0F1320` | `sdf.starchart` / `sdf.orrery` / `props.astrolabe` | `edge.filament` + comet particles | bloom .50, dof .26 |
| `sky` (`glass`) | 天空浮岛 Celestial Sky | twilight cloud-sea terraces | `#142036` dusk slate, the lightest ground | `#5CCB8F` jade, 157° | `#1B2842` | `sdf.cloudsea` / `sdf.cloud` / `props.bonsai` | `edge.ribbon`, wide, low alpha, slow sway | bloom .42, dof .34 |
| `metropolis` (`tabletop`) | 赛博夜城 Cyber Metropolis | carbon motherboard at night | `#0D0718` violet-black | `#8F7CFF` electric violet, 287° | `#140E22` | `sdf.motherboard` / `sdf.mainframe` / `props.helipad` | `edge.packet`, square dash packets | bloom .70, dof .20 |
| `oasis` (`terrain`) | 纪念碑绿洲 Monument Oasis | night lagoon with sandstone causeways | `#09191A` deep lagoon teal, the only teal ground | `#2CC5B8` turquoise, 186° | `#251F19` sand stone | `sdf.basin` / `sdf.obelisk` / `props.courtyard` | `edge.solid` with stone-joint glow | bloom .28, dof .18 |
| `studio` (new) | 石墨工作台 Graphite Studio | flat workbench matching the HUD; low power, no WebGL2, screenshots | `#0E0E10` neutral graphite | `#E8E4DA` ivory, achromatic | `#151518` | `flat.dotgrid` / `mesh.plaster` / `props.none` | `edge.solid`, no particles | bloom 0, dof 0 |

Shared in `base.dark`: `status.falsified #F43F5E`, `status.stale #F59E0B`, `status.dimmed #52525B`, `tier.principle #D9C38C` (champagne gold, low chroma; ΔE_OK 0.11 from `stale`, previously 0.08), `branch.palette: auto`.

`mesh.frosted`, `mesh.boardgame` and `mesh.contour` stay available as optional modules for user themes. The ground, accent, card and module values were signed off in the P4 visual review (2026-10-31, rendered on a preview build) and shipped in P4a, together with per-theme `canvas.grid` and `surface.cardRaised`; module names in the table map to the P3 ids (`sdf.starchart` is `starchart`, `flat.dotgrid` is `dotgrid`, `mesh.plaster` is the `plaster` sculpture and mesh family). The `edge` column (as `filament` / `ribbon` / `packet` / `solid`, §5.1) and `branch.palette: auto` shipped in P4b. After P4b, `oasis` moved from a red-brown ground (`#1A130F`, cards `#231A15`) to the lagoon teal above, because the brown floor read as mud: the `basin` floor, its stone joints (now sand, with turquoise caustics) and the `sandstone` slabs (less red) changed with it.

### 7.3 Auto branch palettes (from §6.3)

| Theme | 6 branch accents |
| :--- | :--- |
| `cosmos` | `#95BA51` `#3BC693` `#00C4D0` `#90A3FF` `#C391EE` `#E685C3` |
| `sky` | `#9CB84B` `#00C1DE` `#41B6F8` `#81A7FF` `#B098FA` `#D48BDF` |
| `metropolis` | `#7DBF65` `#41C68F` `#00C6BB` `#00C1DE` `#41B6F8` `#DE88D2` |
| `oasis` | `#7DBF65` `#34B8F5` `#71ACFF` `#9D9EFF` `#C192F0` `#DC89D5` |
| `studio` | `#47C58C` `#00C5C8` `#2DB9F3` `#85A6FF` `#BE93F2` `#E486C6` |

### 7.4 Check of old and new values

| Metric | Before P0 | Proposed |
| :--- | :--- | :--- |
| what-if branch vs `stale`, minimum ΔE_OK | 0.000 (`#F59E0B` twice) | 0.077 |
| branch vs status/accent, minimum hue gap | 14° | 33° |
| principle label vs `stale`, ΔE_OK | 0.08 | 0.11 |
| accent vs status colors, minimum ΔE_OK | n/a | 0.208 |
| accents pairwise, minimum ΔE_OK | 0.054 | 0.067 |
| `ink.body` / `ink.muted` contrast on cards, minimum | not specified | 9.7:1 / 5.4:1 |
| themes sharing all 4 identity axes | GPU and fallback disagree (F2) | none |

Ground ΔE_OK stays small between the near-black themes (`cosmos` vs `metropolis` 0.020), which is why principle 2 rests identity on the world and sculpture modules.

## 8. Migration Plan

| Phase | Scope | Exit criteria |
| :--- | :--- | :--- |
| **P0 Defects** (independent) — *done* | D1: draw the SDF backdrop under Tauri (drop the `isNativeTauriWindow()` skips until a real wgpu surface exists). D2: persist `default_theme`. D3: remove dead `data-theme` writes. D4: archetype from `mesh_shape`; replace the 3 colliding what-if colors by hand; unify the unknown-id fallback to `maquette`. | All §4 verification gates in `AGENTS.md` green. Open: a visual check of D1 in the running desktop window |
| **P1 Token extraction** (no visual change) — *done* | Add `canvas/theme/` (`themeTypes.ts`, `builtinThemes.ts` with today's exact values, `themeRegistry.ts`, `frameTheme.ts`; the transition stepping lives in `frameTheme.ts`, so there is no separate `themeStore.ts`). Replace the 46 TS id comparisons and the `theme: string` parameters with `FrameTheme`. Toolbar, telemetry, cycle order and i18n keys read the registry. *Moved to P3:* turning GLSL color literals into uniforms. Nearly all of them are the internal look of one world rather than theme tokens, and P3 rewrites those shaders into chunks anyway. | Met: the no-literal guard and pinned-manifest tests pass, and a recording of every canvas call while rendering 4 themes × 2D/3D × settled/mid-switch × WebGL/fallback paths (258,523 calls) is identical before and after |
| **P2 Single source** — *done* | `keystave-core::canvas_theme` + preset YAML; legacy mapping, `extends`, validator; `canvas_theme_catalog` in the snapshot; reload on change from `snapshot_state`; vault theme rows in the droplist. Rust renderer drops `VisualTheme::builtin`, `theme_code` and `match theme.id`; the vault whitelist goes; `Vault::init` writes no theme files. `builtinThemes.ts` becomes the generated `builtinThemes.generated.ts`. *Moved to P4:* id aliases (they belong to the canonical rename), the auto branch palette (it changes built-in colors), and `save_canvas_theme` (its caller is the customize panel). | Met: `m3_acceptance.rs` adds, edits and breaks a vault theme between snapshots and the renderer follows; the M3 gate iterates the catalog; the built-ins' canvas trace is unchanged; `storage-and-schema.md` and `protocols-and-ipc.md` updated |
| **P3 Modules** — *done* | `src/sdf/` module files and registry; GLSL chunks extracted from `sdfStudioRenderer.ts`, with the slab and material constants as params; `sdf_world` split into `backdrop3d` / `territory3d` / `sculpture3d` (kept as shorthand); generated shaders rebuilt on registry changes, compiled by the existing prewarm, with a built-in fallback for broken plugin chunks; per-slot cross-dissolve; plugin props painters and `none`; `canvas.style` plugin slot. *Changed:* generated dispatch instead of one program per module (§5.3). *Moved to P4:* `edge` / `card` / `backdrop2d` slots (one implementation each today), inline module params in theme files, and the backdrop palettes as params. | Met: a theme that recombines modules needs no code change; the WebGL output is byte-identical before and after for 4 worlds × settled / mid-transition; the Canvas2D trace is unchanged; the M3 gate passes; `plugin-kernel.md` lists 16 slots |
| **P4a Redesign** — *done* | §7.2 values for the four renamed built-ins plus `studio`; canonical ids with aliases (§4.4); `canvas.grid`, `surface.card`, `surface.cardRaised` with derived defaults for older files; the 2D ground, grid, cards and territory tints follow the theme; principle marks in champagne gold; recolored `cloudsea` / `motherboard` / `basin` / `carbon` / `mainframe` and new `dotgrid` / `graphite` / `plaster` modules; `DESIGN.md` and i18n updated. | Met: visual review sign-off (2026-10-31) and a check of the shipped build in all five themes, 2D and 3D, with no shader error; every built-in passes the §6.2 accent rule (closest: `sky` vs `stale`, ΔE_OK 0.208); `keystave-core` and M3 tests cover the aliases, a former-id vault file and derived tokens |
| **P4b Branches, edges and customization** — *done* | Per-theme `branch.palette` (auto §6.3 or explicit, with the §6.2 branch rules); shared-base `tier.principle` and `ink.*` tokens with the contrast rules; the `edge` slot (`filament`, `ribbon`, `packet`, `solid`, plugin presets); OKLab color cross-fade; `save_canvas_theme`; the settings gallery and customize panel. *Changed:* status colors stay fixed constants, `motion.particleSpeed` was dropped (§4.3), selects are static markup rather than rendered from `PluginSettingFieldSpec`, and module params moved to P5. | Met: the built-ins reproduce §7.3 and pass the branch and contrast rules; `keystave-core` tests cover explicit palettes, rejected palettes and low-contrast ink, and saving, overwriting and refusing themes; the desktop bridge saves a theme over IPC; the edge looks and the panel were checked in the browser build |
| **P5 Params and more slots** — *done* | Inline module params in theme files and the panel (`territory3d: { use: sandstone, params: {...} }`, §5.6), the backdrop palettes as params (`KS_PAL`), `backdrop2d` / `card` slots, deleting and renaming vault themes from the panel, `motion.transitionSec` and `material.accentMix`. *Added:* updating a vault theme in place from the panel. *Changed:* the host checks only the param grammar and the HUD checks names and ranges, since the modules live in the HUD; `backdrop2d` and `card` are data presets like `edge` rather than painters. | Met: each param has a range and a default from its module; the panel renders them from `listModuleParamSpecs` with one static template; with default params the 3D passes are byte-identical to before (§5.3); `keystave-core` tests cover the param grammar, inheritance, in-place updates, deleting and renaming; the desktop bridge renames and deletes over IPC; the panel's payloads and a themed 2D / 3D scene were checked in the browser build |

P0 can ship on its own. P1 does most of the decoupling, and each later phase depends on the one before it.

## 9. Open Questions

1. **Native wgpu underlay**: *answered: retired.* The offscreen `wgpu` renderer was deleted; `keystave-renderer` keeps only `SceneView` (camera, theme id, scrubber, CPU scene counts) and depends on no GPU crate (M3 gate 4). The webview is the only renderer.
2. **Per-project override**: should a project be able to pin a theme? Today switching projects keeps the vault-wide theme ([`domain-modes.md`](domain-modes.md) §2, "Visual Theme Decoupling").
3. **Light canvas** (`paper`): needs a light ink ladder and contrast checks against the dark HUD frame.
4. **Alternate mesh families**: keep `mesh.frosted`, `mesh.boardgame` and `mesh.contour` as optional modules (proposed), or delete them to cut about 600 lines?
5. **Customize panel scope**: *answered in P4b and P5:* three color tokens, the two number tokens, one select per module slot, and every param the selected modules expose.
