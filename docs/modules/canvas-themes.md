# Canvas Theme System

- **Owns**: `crates/keystave-core/src/canvas_theme.rs` and [`canvas_theme/`](../../crates/keystave-core/src/canvas_theme), [`crates/keystave-core/assets/canvas-themes/`](../../crates/keystave-core/assets/canvas-themes), [`workbench/canvas/theme/`](../../apps/desktop/src/workbench/canvas/theme), [`src/sdf/`](../../apps/desktop/src/sdf), `src/canvasStyleTypes.ts`, `workbench/settings/themeDraftModel.ts`, `themeSettings.ts`
- **Tests**: the `canvas_theme` unit tests in `keystave-core`; [`m3_acceptance.rs`](../../crates/keystave-renderer/tests/m3_acceptance.rs) (switch time, persistence, former ids, live vault themes); the canvas theme, theme settings and style module tests in [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts); [`canvasSemanticColors.test.ts`](../../apps/desktop/src/workbench/canvas/canvasSemanticColors.test.ts) (layer palette, edge status and relation rules, slab decks); [`canvasNodeForms.test.ts`](../../apps/desktop/src/workbench/canvas/canvasNodeForms.test.ts) (layer forms, status forms, fallback meshes)
- **Related**: [`host-and-ipc.md`](../architecture/host-and-ipc.md) §3 (theme command payloads); [`plugin-kernel.md`](plugin-kernel.md) (`canvas.style` slot); [`domain-modes.md`](domain-modes.md) (layer `mesh_shape`); [`timeline-and-what-if.md`](timeline-and-what-if.md) §5.1 (branch colors); [`DESIGN.md`](../../DESIGN.md) (HUD chrome); [`canvas.md`](canvas.md) (the render passes that read a `FrameTheme`)

A canvas theme is the art direction of the 2D / 3D graph canvas: ground, grid, territory slabs, node sculptures, edges, node cards and what-if branch colors. Themes are data files (five built-ins plus the vault's `.keystave/themes/*.yml`) that the host resolves into a catalog; the HUD reads colors from the resolved theme and draws with the bundled style modules it names.

## 1. Rules

1. Built-in values are written only in `crates/keystave-core/assets/canvas-themes/*.yml`. The HUD copy `builtinThemes.generated.ts` is generated from them (`KEYSTAVE_WRITE_GENERATED=1 cargo test -p keystave-core canvas_theme`); the same test fails when it is stale.
2. Never branch on a theme id in render code: passes read a `FrameTheme`, other HUD code uses `themeRegistry.ts`, Rust converts with `VisualTheme::from_canvas_theme`. `workbench.test.ts` fails on a theme id literal (`cosmos`, `metropolis`, `oasis` or a former id) outside `workbench/canvas/theme/`.
3. Theme files are data: tokens are strictly parsed colors and numbers, so a file cannot carry CSS or markup, and module ids resolve only against bundled modules. Never load theme or module code from the vault or a URL.
4. Status colors are fixed, not tokens: `falsified` `#F43F5E`, `stale` `#F59E0B`, dimmed `#52525B`. Accent and branch colors are validated against them (§6.2), so no theme can make a stale node and a what-if branch look alike.
5. Loading never fails: a broken file becomes a diagnostic and the built-in it would replace stays. The HUD maps an unknown theme id to the default theme (`cosmos`) and an unknown module id to the default theme's module.
6. Themes cover the canvas only; sidebars, drawers, docks and modals keep the single Editorial Obsidian theme of `DESIGN.md`.
7. Built-in options are static markup in `index.html` (toolbar `[data-theme-opt]`, settings gallery `[data-theme-card]`), checked against the catalog by `workbench.test.ts` ([PIT-02](../engineering/pitfalls-playbook.md)). Vault themes render at runtime into `#theme-droplist-custom` / `#canvas-theme-gallery-custom` through `textContent`; the telemetry title escapes the id.
8. A switch stays inside the M3 gate: `set_visual_theme` applies the theme to `SceneView` in `<16ms` (`m3_exit_gate_3_realtime_theme_switching_under_16ms`); shader programs compile outside the frame loop (§5.3).

## 2. Architecture

### 2.1 Host

`CanvasThemeCatalog::load` layers the primary root's `.keystave/themes/*.yml` over the built-ins (§4.1), validates every theme (§6.2) and returns `{ themes, diagnostics, revision }`. `WorkbenchController` holds the catalog and, on every `snapshot_revisions` / `snapshot_state` call, compares the folder fingerprint (`themes_dir_signature`: names, sizes, mtimes); on a change it reloads and re-applies the active theme, or the default if that file is gone or broken. The vault watcher reports only Markdown documents, so it plays no part.

`SceneView` holds the active theme as `VisualTheme` (ground, accent-derived colors, `surface.deck`, `mesh_family`, `fx`), with no GPU state.

### 2.2 HUD runtime

[`workbench/canvas/theme/`](../../apps/desktop/src/workbench/canvas/theme) is the only HUD folder that names a theme:
- `applySnapshotToWorkspace` installs the snapshot's catalog through `applyCanvasThemeCatalog` (once per `revision`) and, when a file failed to load, toasts the first error (`theme.loadError`). `computeSnapshotUiDigest` includes the `revision`, so a theme file edit alone re-syncs the HUD. Before the first snapshot the generated built-ins stand in.
- Whenever the catalog or the style registry changes, module ids and params are re-checked: an id this build lacks falls back to the default theme's module (else the slot's first) and drops that slot's params; bad params are dropped or clamped (§5.6). Each adds a warning to `getCanvasThemeDiagnostics()`.
- `getCanvasTheme(id)` accepts a current or former id; `listCanvasThemes()` / `nextCanvasThemeId()` give the toolbar and cycle order (built-ins, then vault-only themes by id).

### 2.3 How the canvas reads a theme

`frameLoop.ts` calls `stepFrameTheme(active_theme_id, dt)` once per frame and passes the `FrameTheme` to every pass (§6.4):
- Tokens that cross-fade (`canvas.ground`, `canvas.grid`, `accent.primary`, the wall, deck and card surfaces) are read through `frame.blend(token)`, number tokens through `frame.number(token)`; the rest switch at once through `frame.theme.tokens`.
- `backdrop3d`, `territory3d` and `sculpture3d` reach the WebGL2 renderer through `sdfStyleInputs(frame)` (module ids, palette, slab style, material, `material.accentMix`, for the active and the previous theme). `mesh_family` picks the Canvas2D fallback meshes, `territory_props` the corner scenery, and `edge`, `backdrop2d`, `card` arrive as `frame.edgeStyle`, `frame.backdrop2d`, `frame.cardStyle`.

`#theme-cycle-btn` and `#theme-droplist-menu` call `applyVisualTheme`, which sets the snapshot's `active_theme_id` at once (the dissolve starts before the host replies), sends `set_visual_theme` and toasts the name: the I18N string `theme.<id>` of a built-in, else the vault theme's `name`.

### 2.4 Node accent colors

- `statusAccentColor(status, branchId, mainlineAccentHex, layerOrType?)` ([`drawPrimitives.ts`](../../apps/desktop/src/workbench/canvas/drawPrimitives.ts)) and `resolveEdgeEndpointColors` take the accent color, never a theme id. `falsified`, `stale` and what-if branch colors win; a positive edge blends from its source node's accent to its target's.
- **Cognitive layer colors**: an active mainline node whose caller passes its `layer` (or `node_type`) gets its layer's fixed color, `COGNITIVE_LAYER_COLORS` through `resolveCognitiveLayerAccentColor`; no theme accent is mixed in, so the layers read the same in every theme. Layers 1–4 sit at OKLCH L ≈ 0.72, 50° of hue apart between the two status hues: fact `#45BF82` (158°), note `#2DBED7` (212°), decision `#6D9DF5` (262°), idea `#C487E8` (312°). Layer 5 principle is the ivory `#EDE8D9`, the HUD's primary-action ivory, so it never reads as the stale amber. `canvasSemanticColors.test.ts` keeps every pair ≥ 30° of hue apart and each layer ΔE_OK ≥ 0.15 and ≥ 30° from the status colors.
- **Legend**: the legend in `#canvas-help-popover` ([`canvas.md`](canvas.md) §2.4) shows these colors, the stale and falsified dots, a dashed mark for what-if branches (each takes its branch color) and the edge kinds of §2.5; `canvasSemanticColors.test.ts` checks its dots against `COGNITIVE_LAYER_COLORS` and the status colors.
- `normalizeCognitiveLayerRank` clamps a number to 1–5 and maps English types (`principle`, `guardrail`, `rule`, ... to 5; `decision`, `adr`, `fix`, ... to 4; `idea`, `hypothesis`, `proposal`, ... to 3; `note`, `reference`, `context`, ... to 2); anything else is Layer 1.
- The 2D cards (`workflow2d/scene2d.ts`, `sceneStatic.ts`), the 3D scene (`sandbox3d/scene3d.ts`), node captions and fallback meshes pass the layer. Territory captions use the plain active accent; the timeline and plugin decorators pass no accent and get the default theme's `accent.primary`.

### 2.5 Status and relations on edges, plugin marks

The rules live in [`edgeStyling.ts`](../../apps/desktop/src/workbench/canvas/edgeStyling.ts), read by the 2D and 3D edge passes in both renderer modes ([`canvas.md`](canvas.md) §7.3):
- **Status hue stays at its node**: when exactly one endpoint of a positive edge is `stale` or `falsified`, `resolveEdgeEndpointColors` sets `colorHold` to ±`EDGE_STATUS_COLOR_HOLD` (0.3), so the status color covers only the nearest 30% of the wire and the rest takes the other endpoint's color (`edgeColorMixAt`; the edge shader reads the hold from the strip's fourth extra parameter). Both or neither endpoint carrying a status keeps the even gradient; negative, what-if and dimmed edges keep their single color.
- **Associative links rest quietly**: `isAssociativeEdgeRelation` matches `links`. Unless the edge intensity is `full`, a resting link has no idle highlight and no particles, starts at alpha 0.14 instead of 0.26 and draws at half width (`widthScale`); hovering, spotlighting or selecting either endpoint brings it back to a normal edge. Links are mostly long cross-document arcs to principles and would otherwise outweigh the causal chains inside a document.
- **`packet` marches only when highlighted**: `packetStreamAlpha` fades the packet stream in between highlight 0.56 and 0.85, so a resting `packet` wire stays solid and never reads as the dashes of a negative relation or a what-if branch.
- **Plugin marks keep the status hues for statuses**: the risk radar's `resolveRiskRadarNodeDecoration` colors a critical node with its own status color (`stale`, `falsified`) or a bright neutral `#E4E4E7` when it is active, and a hub badge in the neutral `#A1A1AA`; its rings are solid, since dashes mean negative relations and what-if branches on the canvas.

## 3. Adding a theme

- **Vault theme** (no code): drop `<primary root>/.keystave/themes/<id>.yml` that `extends:` a built-in (§4.2); it appears within one 2 s snapshot poll, after the built-ins. Recombining modules and setting their params (§5.6) needs no code either.
- **Settings panel**: Settings > 通用 (General) > 画布主题 (Canvas Theme) saves an `extends` theme or updates the active theme in place (§6.5).
- **Built-in theme**: a preset YAML, its `BUILTIN_THEME_FILES` entry (toolbar and cycle order), the regenerated HUD copy, a static `data-theme-opt` button and `data-theme-card` card in `index.html`, `theme.<id>` keys in `i18nZh.ts` and `i18nEn.ts`, and rows in §7.2 / §7.3 (`scripts/check-docs.py` compares the ids with the code).
- **New module**: bundled code in its slot's registry (§5.1) or a bundled plugin (§5.5). Anything a module does not expose as a param needs code.

## 4. Theme Manifest (schema 1)

### 4.1 Files and precedence

1. Built-in presets, embedded with `include_str!`, in `BUILTIN_THEME_FILES` order: `cosmos` (`DEFAULT_CANVAS_THEME_ID`), `sky`, `metropolis`, `oasis`, `studio`.
2. Vault themes: `<primary root>/.keystave/themes/<id>.yml` (or `.yaml`; dotfiles skipped), file name equal to `id`. Sub-project vaults' `themes/` folders are not read, so all projects share one catalog; `Vault::init` creates the folder empty.
3. A vault file with a built-in's id replaces that built-in in place (`source: vault`); with `extends: <same id>` it inherits from it. Any other `extends` names a vault theme first, then a built-in.
4. The active id is `[vault] default_theme` in the primary root's `config.toml`; an unknown id resolves to the default theme.

Every theme starts from `SHARED_TOKEN_DEFAULTS` (`tier.principle`, the `ink.*` ladder, `branch.palette: auto`, `motion.transitionSec`, `material.accentMix`), which a file or its `extends` chain may override. The HUD never reads theme files.

### 4.2 Example

A vault theme lists only what it changes; the built-in presets are complete examples:

```yaml
# <vault>/.keystave/themes/my-night.yml
schema: 1
id: my-night
extends: cosmos            # a former id such as `maquette` works too
name: { zh: 我的夜色, en: My Night }    # or a single string
tokens:
  accent.primary: "#7AA2F7"
  caption.pillStroke: "rgba(122, 162, 247, 0.30)"
modules:                   # module ids per slot: §5.1
  backdrop3d: basin
  territory3d: carbon
  edge: ribbon
  card: { use: outline, params: { radius: 2 } }   # params: §5.6
  # `sdf_world: oasis` sets backdrop3d / territory3d / sculpture3d to that world's modules
fx:
  bloom: 0.40
```

An entry may also be `{ params: {...} }` to tune the module the theme inherits. Plugin modules are named the same way.

### 4.3 Token catalog

`TOKEN_KINDS` lists the 21 tokens. **hex**: `#RGB` / `#RRGGBB`, stored as upper-case `#RRGGBB`. **color**: hex (also `#RRGGBBAA`) or a numeric `rgb()` / `rgba()` (0–255 channels, 0–1 alpha). **number**: in range, stored as a string with at most 3 decimals.

| Token | Kind, shared default | Read by |
| :--- | :--- | :--- |
| `canvas.ground` | hex | 2D ground; 3D ground behind the WebGL2 floor (the whole ground without WebGL2); host `background_color` |
| `canvas.grid` | hex; derived: ground 6% toward white | 2D grid, drawn opaque (the host's `grid_color` derives from the accent) |
| `accent.primary` | hex | mainline node accents (§2.4), positive edges, territory dots, toolbar dot |
| `accent.core` | hex | glow and crown of the Canvas2D fallback meshes |
| `surface.wall` / `surface.wallPrinciple` / `surface.deck` / `surface.deckPrinciple` | hex | Canvas2D fallback territory slab; host slab color (`surface.deck`) |
| `surface.plate3d` | hex | plate behind the expanded 3D detail card |
| `surface.card` | hex; derived: `surface.plate3d` | 2D card body, 2D territory fills |
| `surface.cardRaised` | hex; derived: card 4% toward white | 2D card header band and emphasized body, 2D territory headers |
| `caption.pillFill` / `caption.pillStroke` | color; stroke may be `null` | resting 3D caption pill (`null`: the weight-scaled white hairline) |
| `tier.principle` | hex, `#EDE8D9` | principle territory label and tint, 3D principle caption dot |
| `ink.primary` / `ink.body` / `ink.muted` / `ink.faint` | hex, `#FAF9F5` / `#D4D2CA` / `#A09D96` / `#6C6A64` | 2D card and territory text (the detail card's `DETAIL_CARD_COLORS` is the same ladder) |
| `branch.palette` | `auto`, or 6 hex colors | host resolves it into `branch_palette` (§6.3) |
| `motion.transitionSec` | number 0.1–2, `0.44` | duration of a switch to this theme (§6.4) |
| `material.accentMix` | number 0–1, `0.38` | share of the status color in the WebGL sculpture body (`u_accentMix`) |

`DERIVED_TOKENS` fills a derived token a file leaves out. Not tokens: the status colors (rule 4); edge colors (positive edges follow their nodes, negative and dimmed ones the status colors; the look is the `edge` module); the particle speed (`EDGE_PARTICLE_SPEED`, shared so particles do not jump during a switch). Module-specific looks are module params (§5.6).

`fx` (`bloom` 0–1.5, `dof` 0–1) is validated and carried in the snapshot and `VisualTheme`, but no canvas pass draws bloom or depth of field.

### 4.4 Legacy files and id aliases

- **Legacy files** (schema-less, from older `Vault::init` versions): a byte-identical copy of a `LEGACY_V0_THEME_TEMPLATES` entry is skipped. An edited one is migrated in memory with a warning: `background_color` → `canvas.ground`, `bloom_intensity` / `dof_aperture` → `fx`, edge colors dropped. With a built-in's id it `extends` that built-in; with its own id it `extends` the built-in with the nearest ground in OKLab and takes `positive_edge_color` as `accent.primary` if that passes §6.2.
- **Id aliases** (`THEME_ID_ALIASES`): `maquette` → `cosmos`, `glass` → `sky`, `tabletop` → `metropolis`, `terrain` → `oasis`. `canonical_canvas_theme_id` maps them wherever an id is read: catalog lookup (so `default_theme` and `set_visual_theme`), `extends`, and a vault file's own `id` (with a rename warning).
- `ResolvedCanvasTheme.aliases` lets the HUD's `getCanvasTheme` accept them too. `set_visual_theme` replies with the current id; `config.toml` keeps a former id until the next switch.

## 5. Style Modules

A theme names one module per slot; slots combine freely. A file without `edge`, `backdrop2d` or `card` gets `filament`, `dots` or `obsidian` (`MODULE_DEFAULTS`).

### 5.1 Slots

| Slot | Drawn by (fallback) | Built-in modules | Source |
| :--- | :--- | :--- | :--- |
| `backdrop3d` | WebGL2 world floor (flat `canvas.ground`) | `starchart`, `cloudsea`, `motherboard`, `basin`, `dotgrid` | [`backdropModules.ts`](../../apps/desktop/src/sdf/backdropModules.ts) |
| `territory3d` | WebGL2 slab (Canvas2D island in `surface.wall*` / `surface.deck*`) | `indigo`, `slate`, `carbon`, `sandstone`, `graphite`: one `territory.plinth` chunk, five `SdfSlabStyle`s | `territoryModules.ts` |
| `sculpture3d` | WebGL2 node sculptures (`mesh_family`) | `orrery`, `cloud`, `mainframe`, `obelisk`, `plaster` | `sculptureModules.ts` |
| `mesh_family` | Canvas2D meshes without WebGL2 | `plaster`, `frosted`, `boardgame`, `contour` | [`meshes3d.ts`](../../apps/desktop/src/meshes3d.ts) |
| `territory_props` | 3D corner scenery (GL card pass, else Canvas2D) | `astrolabe`, `bonsai`, `helipad`, `courtyard`, `none` | `sandboxProps3d.ts` |
| `edge` | 2D and 3D edges | `filament` `{0, 0, 1, comet}`, `ribbon` `{6, 0.14, 0.85, comet}`, `packet` `{0, 0, 0.8, packet}` (packets only on highlighted edges, §2.5), `solid` `{0, 0, 1.1, none}` as `{ ribbonWidth, ribbonAlpha, coreWidth, particle }` | `edgeStyles.ts` |
| `backdrop2d` | 2D ground | `dots` `{dots, 22, 1.2}`, `lines` `{lines, 44, 0.8}`, `plain` `{none, 22, 1.2}` as `{ pattern, spacing, size }` | `backdrop2dStyles.ts` |
| `card` | 2D node cards | `obsidian` `{7.5, 1, 0.11, 1}`, `outline` `{4, 0.55, 0.22, 0}` as `{ radius, bodyAlpha, borderAlpha, headerBand }` | `cardStyles.ts` |

- Every built-in sculpture module draws the shared layer forms of §5.4 (`ksLayerForm`) on its own pedestal, and differs from the others only in that pedestal and its material; zones are `1` body, `2` lens (layer or status color), `3` fittings, `4` frame, `5` cowl, `6` mount. Every `mesh_family` draws the same fallback forms and only picks materials.
- `edge` changes the positive wire, its translucent band and what travels along it; negative and what-if edges keep their dashes in every style. `backdrop2d` draws in `canvas.grid` on `canvas.ground`, world-locked, with the pitch doubled below 70% zoom and again below 35%. `card` takes its colors from `surface.card*`.
- `sdf_world: <built-in id>` is shorthand for that world's three WebGL slots (`SDF_WORLD_PRESETS`, §7.2); explicit slot entries in the same file win.

### 5.2 Contract

[`src/sdf/styleTypes.ts`](../../apps/desktop/src/sdf/styleTypes.ts) and [`src/canvasStyleTypes.ts`](../../apps/desktop/src/canvasStyleTypes.ts):

```ts
type SdfStyleModule =
  | { id; slot: "backdrop3d"; chunk: SdfShaderChunk; palette?: SdfPaletteEntry[] } // ≤ 10 colors, read as KS_PAL(i)
  | { id; slot: "territory3d"; chunk: SdfShaderChunk; style: SdfSlabStyle }        // 5 colors, 2 weights
  | { id; slot: "sculpture3d"; chunk: SdfShaderChunk; material: SdfSculptureMaterial }; // 4 colors, 3 scalars
interface SdfShaderChunk { key: string; glsl: string }  // defines KS_FN with the slot's signature
interface TerritoryPropsModule { id; slot: "territory_props"; draw(args: TerritoryPropsPaintArgs): void }
// edge / backdrop2d / card: { id; slot; style } with the fields of §5.1
```

The `KS_FN` signatures are documented on `SdfShaderChunk`; backdrop chunks receive `islandClearMask`, so floor patterns stay out of the territory islands. Helper functions in a chunk need module-unique names (prefix them with the module id); modules sharing a chunk `key` share one compiled function, so the five plinth looks cost one.

[`src/sdf/styleRegistry.ts`](../../apps/desktop/src/sdf/styleRegistry.ts) holds the SDF modules with a revision; [`canvas/theme/styleRegistry.ts`](../../apps/desktop/src/workbench/canvas/theme/styleRegistry.ts) is the HUD-wide view (`listCanvasStyleModuleIds(slot)`, `registerCanvasStyleModule`, `PRESET_STYLE_FIELDS`) and imports no render pass, so the theme registry can use it without a cycle.

### 5.3 GLSL composition

- `buildSdfFragmentShaders(modules)` inlines every distinct chunk of a slot once, with `KS_FN` renamed per slot and chunk number (`SLOT_FUNCTION_PREFIX`), plus an `if (code == n)` dispatch; `u_backdropCode`, `u_slabCode` and `u_sculptureCode` select the chunk.
- Module values arrive as uniforms: `u_backdropPalette[20]` (active then previous palette; `KS_PAL(i)` reads the right half through `ks_palBase`), `u_slabColors[10]` / `u_slabWeights`, `u_sculptureColors[4]` / `u_sculptureSurface`, and `u_accentMix`.
- During a switch the backdrop and slab passes evaluate both modules in one draw and blend before tone mapping; the sculpture pass draws twice with `1 - mix` / `mix` alpha. A slot dissolves only when its module changed.
- Programs rebuild when the SDF registry revision changes, and the idle prewarm (`dimensionPrewarm.ts`) compiles them before the first 3D frame. If a plugin chunk breaks compilation, the renderer falls back to the built-in modules and reports `getShaderError()`.

### 5.4 Node forms: one silhouette per layer

A node's form says its layer in every theme and both renderers; a theme changes only material and pedestal. [`nodeForms.ts`](../../apps/desktop/src/sdf/nodeForms.ts) holds the grammar: `selectNodeMeshArchetype` picks the archetype from the layer's `mesh_shape` ([`domain-modes.md`](domain-modes.md)), never from `node_type` strings, and `NODE_FORM_TOP_Z` the heights, which grow with the layer and stay under the edge and caption roof at `wz + 32 * scale`:

| `mesh_shape` (`universal_core` layer) | Archetype (shader `arch`) | Form, top |
| :--- | :--- | :--- |
| `sphere` (L1) | `fact_ashlar` (0) | low, wide block girded by a lens band, 12 |
| `octahedron` (L2) | `note_prism` (1) | hexagonal shaft with a crystal tip, 21 |
| `capsule` (L3) | `idea_capsule` (2) | glowing capsule floating over a socket and a ring, 23 |
| `monolith` (L4) | `decision_stave` (3) | tall slab with a vertical inlay, 27 |
| `hex_prism` (L5) | `principle_keystone` (4) | keystone wedge on a column under a crown band, 29 |

An unknown shape falls back by layer: 5 and up principle, then decision, idea, note, else fact.

- **Status forms** wrap whichever module draws (`ksStatusForm`): a `stale` node wears a ring at its base; a `falsified` node is cleaved along a tilted plane at `FALSIFIED_CLEAVE_HEIGHT` (60%) of its height, the upper part slid off, the cut faces lit in the status color and the body desaturated. What-if nodes keep their form in their branch color. The instance code is `encodeSculptureCode`: `arch + 5 × status form`.
- **Small sizes**: under a 4px screen radius a sculpture becomes a flat glyph of its form (wide bar, diamond, circle, tall bar, trapezoid; a crack for falsified), under 1.5px a point.
- **Canvas2D fallback** (`NODE_FORM_MESHES` in `meshes3d.ts`): the same forms as regular lofts, so the stave is a square pillar and the keystone a square frustum; `buildFalsifiedMeshVariant` cuts and slides the upper half, and `drawStatusBaseRing` draws the stale ring.

### 5.5 Plugin modules (`canvas.style`)

Bundled plugins add modules with `ctx.registerCanvasStyle(module)`; [`plugin-kernel.md`](plugin-kernel.md) owns the slot. `registerCanvasStyleModule` throws on a duplicate or invalid module (a non-slug id, an SDF chunk without `KS_FN`, a bad palette, a preset field outside `PRESET_STYLE_FIELDS`). A theme naming a plugin module uses the default theme's module while the plugin is off. Mesh families are not pluggable; no bundled plugin registers a style module.

### 5.6 Module params

A `modules` entry can carry params: `territory3d: { use: sandstone, params: { deckOpacity: 0.4, top: "#5A3A20" } }`.
- **Host** ([`canvas_theme/params.rs`](../../crates/keystave-core/src/canvas_theme/params.rs)) checks the grammar only: camelCase names (≤ 32 characters, ≤ 24 per slot), numbers (\|v\| ≤ 10,000) or `#RGB` / `#RRGGBB` colors (normalized). Along `extends` a slot's params merge while it keeps its module; a layer that switches the module starts them over. `ResolvedCanvasTheme.module_params` holds slots that set any.
- **HUD** ([`moduleParams.ts`](../../apps/desktop/src/workbench/canvas/theme/moduleParams.ts)) owns the vocabulary: `listModuleParamSpecs(slot, module)` gives kind, `zh` / `en` label, range, slider step and default (the module's own value); `checkModuleParams` drops unknown names and wrong kinds and clamps numbers, each with a warning; `resolveThemeModuleStyles(theme)` applies them, cached per manifest.

| Slot | Params |
| :--- | :--- |
| `backdrop3d` | palette colors: `floor`, `horizon`, then `starchart`: `minorGrid`, `majorGrid`, `crosshair`, `pulse`, `starA`, `starB`; `cloudsea`: `shelfNear`, `shelfFar`, `contourCool`, `contourWarm`, `wind`, `starA`, `starB`; `motherboard`: `plateTint`, `subSeam`, `plateSeam`, `packetX`, `packetY`; `basin`: `joint`, `caustic`, `moteA`, `moteB`; `dotgrid`: `dot` |
| `territory3d` | colors `top`, `topPrinciple`, `side`, `rim`, `rimPrinciple`; `patternWeight` 0–2, `deckOpacity` 0–1 |
| `sculpture3d` | colors `bodyIdle`, `bodyEmphasis`, `sky`, `ground`; `roughness`, `metallic`, `subsurface` 0–1 |
| `edge` | `ribbonWidth` 0–16, `ribbonAlpha` 0–1, `coreWidth` 0–3 |
| `backdrop2d` | `spacing` 8–96, `size` 0.5–3 |
| `card` | `radius` 0–14, `bodyAlpha` 0.3–1, `borderAlpha` 0–0.4, `headerBand` 0–1 |
| `mesh_family`, `territory_props` | none |

Shader colors are linear values before tone mapping, written as hex with each channel × 255; brighter values come out lighter after the ACES curve. When both themes of a switch use the same module (for `backdrop3d`, the same chunk), `sdfStyleInputs` blends the params and passes the blend on both sides.

## 6. Runtime

### 6.1 Resolution pipeline

1. Parse the presets and vault files. Errors: unknown top-level keys, a second file with the same id, a non-slug module id, bad params. Warnings: unknown tokens, slots and fx keys, an `i18n_key` in a vault file.
2. Skip untouched legacy templates, migrate edited ones (§4.4).
3. Resolve `extends` (at most 4 steps; a cycle or a missing parent is an error), merge tokens, modules, params and fx, then fill `MODULE_DEFAULTS`, `SHARED_TOKEN_DEFAULTS` and `DERIVED_TOKENS`. `name` and `i18n_key` are not inherited; a theme without `name` is named by its id.
4. Validate (§6.2). An error drops the theme with a diagnostic (a replaced built-in stays).
5. Emit built-ins in order (each possibly replaced), then vault-only themes by id, with a content `revision` hash.

### 6.2 Validation rules

ΔE_OK is Euclidean distance in OKLab; hue rules apply only when both colors have OKLCH chroma above 0.04.

| Rule | Threshold |
| :--- | :--- |
| `accent.primary`, `tier.principle` vs `falsified`, `stale` | ΔE_OK ≥ 0.15 and hue gap ≥ 30° |
| each explicit `branch.palette` color vs the status colors, `accent.primary`, `tier.principle` | ΔE_OK ≥ 0.07 and hue gap ≥ 30° |
| explicit branch colors pairwise | ΔE_OK ≥ 0.05 |
| `ink.body` / `ink.muted` on `surface.card` | WCAG contrast ≥ 7:1 / ≥ 4.5:1 |
| number tokens, `fx` | the ranges in §4.3 |
| `id`; `name` (`zh`, `en`) | lower-case slug of letters, digits, `-`, `_`, ≤ 40 characters, equal to the file name; plain text, ≤ 40 characters |
| completeness | every token, slot and fx key present after `extends`; only `caption.pillStroke` may be `null` |

`branch.palette: auto` meets the branch rules by construction; `workbench.test.ts` checks the HUD fallback `WHAT_IF_BRANCH_PALETTES` the same way.

### 6.3 Auto branch palette

`auto_branch_hues` (`canvas_theme/color.rs`): candidate hues every 2° at OKLCH `L 0.74, C 0.14`, minus those within 45° of the status colors (`AUTO_BRANCH_STATUS_HUE_GAP`, wider than the 30° minimum so no olive or pink branch reads as a status) and within 30° of `tier.principle` and `accent.primary` (each only if it has a hue; the ivory principle has none); then 6 picks, each the candidate farthest from every reserved and picked hue (ties to the lower hue), sorted. Every swatch derives `text`, `surface_tint` and `header_tint` from its accent's hue at `L 0.92 / C 0.05`, `L 0.20 / C 0.03`, `L 0.24 / C 0.035`. The built-ins give §7.3.

The HUD expands swatches with `themeBranchPalette(theme)`, so every branch color (dock, 2D, 3D, fallback meshes) follows the active theme; `WHAT_IF_BRANCH_PALETTES` stands in for a theme without one. A branch takes the swatch at its position in the ordered branch list, with a hash of its id only as a fallback ([`timeline-and-what-if.md`](timeline-and-what-if.md) §5.1).

### 6.4 Transition

- `stepFrameTheme` ([`frameTheme.ts`](../../apps/desktop/src/workbench/canvas/theme/frameTheme.ts)) keeps the previous and the active theme and a mix that reaches 1 after the target's `motion.transitionSec`. A new target restarts the mix; past halfway the dissolve starts from the old target, else from the old origin.
- Colors interpolate in OKLab with a smoothstep (`lerpHexColorOklab`), numbers with the same smoothstep; preset styles flip their particle kind or grid pattern halfway (`styleBlend.ts`). OKLab keeps lightness even (`metropolis` → `oasis` accents: the sRGB midpoint has L 0.687, the endpoints' mean is 0.705).
- Module slots dissolve only when the modules differ (`isModuleTransitioning`); with the same module the params blend.
- The host's `apply_theme` only swaps `SceneView`'s `VisualTheme`.

### 6.5 IPC, persistence and the settings panel

[`host-and-ipc.md`](../architecture/host-and-ipc.md) §3 owns payloads and replies; a rejected write reaches the panel as the `error` of `callIpcResult`.

| Command | Theme behavior |
| :--- | :--- |
| `set_visual_theme` | Switches to any catalog id (a former id selects its renamed theme; unknown is an error) and writes a change to the primary root's `[vault] default_theme`, so it survives restarts and project switches |
| `save_canvas_theme` | `CanvasThemeDraft { id, name, extends, tokens, modules, module_params }` ([`save.rs`](../../crates/keystave-core/src/canvas_theme/save.rs)). Refuses former ids, and a built-in id unless `extends` is that id. `extends` equal to `id` updates in place: laid over the existing file, which keeps its `extends`, tokens and fx (a slot switched to another module drops its old params); for a built-in without a file it writes an override. Checked as the loader will (warnings are errors), written normalized through a staging file and a rename, then reloaded and activated. A rejected draft writes nothing |
| `delete_canvas_theme` | Deletes the vault file ([`manage.rs`](../../crates/keystave-core/src/canvas_theme/manage.rs)); refuses a vault-only theme others extend. Deleting a built-in's override brings the built-in back; if the active theme is gone, the default becomes active |
| `rename_canvas_theme` | Moves the file to `<new_id>.yml`, optionally with a new `{ zh, en }` name, rewritten as schema 1 (comments are lost). Refuses a built-in's override, a built-in, former or taken `new_id`, and a theme others extend. The active theme follows |

After each write the catalog reloads at once. Snapshots carry `active_theme_id` and the full `canvas_theme_catalog`, so the HUD can dissolve from any theme.

**Settings panel** ([`themeSettings.ts`](../../apps/desktop/src/workbench/settings/themeSettings.ts); pure model [`themeDraftModel.ts`](../../apps/desktop/src/workbench/settings/themeDraftModel.ts)): Settings > 通用 (General) > 画布主题 (Canvas Theme). Markup is static in `index.html`; runtime cards, options and rows use `textContent`.
- **Gallery** `#canvas-theme-gallery`: built-in cards (tag `已修改` / `Modified` when overridden), vault-only cards in `#canvas-theme-gallery-custom` (tag `自定义` / `Custom`), swatches from ground, card and accent, and `#theme-gallery-new-btn` (`新建主题` / `New Theme`). A click switches the theme.
- **Action bar** `#canvas-theme-action-bar`: active name, a badge (`内置预设`, `内置预设 · 已修改` or `自定义主题`), `恢复默认` / `Restore default` (overridden built-in only: confirms through `#ks-action-confirm-modal`, then deletes the override), `编辑当前主题` / `Edit current theme`, `新建主题`.
- **Customize panel** `#canvas-theme-customize`, hidden until opened. Edit mode fills the active theme and saves to its own id. Create mode shows `新主题名称` / `New theme name` and `复制初始参数自` / `Copy initial settings from`, and fills the hidden file id with `suggestCustomThemeId` (ASCII slug of the name, else `<base>-custom`; `-2`, `-3`, ... when taken).
- **Fields**: colors `accent.primary`, `canvas.ground`, `surface.card`; a select per slot (8); sliders for the two number tokens; a group per slot with rows cloned from `#theme-param-row-template` for each `listModuleParamSpecs` entry, so a new param needs no markup. A custom vault theme in edit mode also gets `#theme-custom-manage` (rename the file id or delete, each behind an inline confirmation).
- **Save**: `buildCanvasThemeDraft` checks the name (1–40 characters) and id (`THEME_ID`), refuses other built-in ids and former ids, and keeps only what differs from the base (for a newly chosen module, what differs from its own values). Host errors show in `#theme-custom-status`.

## 7. Built-in Themes

### 7.1 Principles

1. **Reserved hues**: red (`falsified`, about 16° OKLCH) and amber (`stale`, about 70°) mean the same in every theme; no accent, principle, layer, branch or plugin color sits near them (§2.4, §2.5).
2. **Identity axes**: ground, `backdrop3d` world, `sculpture3d` material and pedestal, `edge` style. Each built-in differs from every other on at least two; the near-black grounds are close (`cosmos` vs `metropolis` ΔE_OK 0.020), so the ground is never the only difference.
3. **Accent** is distinct per theme, but recognition comes from the world and the sculptures.
4. **Shared base**: status colors, `tier.principle`, the `DESIGN.md` ink ladder, the branch rule, switch duration and accent mix (§4.1).

### 7.2 Themes

| Id (former) | Name | `canvas.ground` | `accent.primary` | `surface.card` | backdrop3d / territory3d / sculpture3d | mesh / props | edge | fx |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `cosmos` (`maquette`), default | 深空星图 Deep Cosmos | `#070B17` cool indigo | `#5AB8F5` sky blue, 240° | `#0F1320` | `starchart` / `indigo` / `orrery` | `plaster` / `astrolabe` | `filament` | 0.50, 0.26 |
| `sky` (`glass`) | 天空浮岛 Celestial Sky | `#142036` dusk slate, lightest | `#5CCB8F` jade, 157° | `#1B2842` | `cloudsea` / `slate` / `cloud` | `frosted` / `bonsai` | `ribbon` | 0.42, 0.34 |
| `metropolis` (`tabletop`) | 赛博夜城 Cyber Metropolis | `#0D0718` violet-black | `#8F7CFF` violet, 287° | `#140E22` | `motherboard` / `carbon` / `mainframe` | `boardgame` / `helipad` | `packet` | 0.70, 0.20 |
| `oasis` (`terrain`) | 纪念碑绿洲 Monument Oasis | `#09191A` lagoon teal | `#2CC5B8` turquoise, 186° | `#251F19` sandstone | `basin` / `sandstone` / `obelisk` | `contour` / `courtyard` | `solid` | 0.28, 0.18 |
| `studio` | 石墨工作台 Graphite Studio | `#0E0E10` graphite | `#E8E4DA` ivory, achromatic | `#151518` | `dotgrid` / `graphite` / `plaster` | `plaster` / `none` | `solid` | 0, 0 |

Every built-in uses `backdrop2d: dots` and `card: obsidian`, sets no params and takes the shared base. The 3D worlds (floor patterns show only outside the islands; every theme draws the §5.4 forms):
- **`cosmos`**: indigo star-chart table with fine and major grids, crosshairs, pulses along the grid and pinpoint stars; indigo plinths (deck 0.45), cyan trim (ivory on principle territories, as in every slab module). Brushed-titanium forms on an octagonal instrument plate inside a dial ring.
- **`sky`**: dusk-slate cloud sea of contour terraces with teal and gold rims, jade breeze filaments and motes; slate plinths with jade trim, a calmer deck pattern (0.28) and firmer deck (0.44). Celadon-jade forms on a soft cloud-stone cushion.
- **`metropolis`**: violet-black motherboard plates and seams, violet and cyan packets on the buses, breathing vias; violet-carbon plinths with the same calmer pattern. Slate-violet ceramic forms on a square circuit plate with a trace frame.
- **`oasis`**: night lagoon over submerged stone tiles, turquoise caustics on the joints, gold and teal motes; pale sandstone plinths (deck 0.5, so the warm stone reads over the teal floor) with jade trim. Sandstone forms on a two-step plinth.
- **`studio`**: flat graphite floor with a dot grid and graphite plinths, closest to the HUD chrome; no corner props. Matte plaster forms on a plain round plate.

### 7.3 Auto branch palettes

`branch.palette: auto` (§6.3) per built-in, pinned by `builtin_branch_palettes_follow_the_auto_rule`:

| Theme | 6 branch accents |
| :--- | :--- |
| `cosmos` | `#A7B541` `#58C481` `#00C5C8` `#90A3FF` `#C391EE` `#DC89D5` |
| `sky` | `#A7B541` `#00C1DE` `#41B6F8` `#81A7FF` `#B098FA` `#D48BDF` |
| `metropolis` | `#99B94E` `#62C37A` `#00C7AB` `#00C3D3` `#2DB9F3` `#DC89D5` |
| `oasis` | `#91BB54` `#52C585` `#34B8F5` `#71ACFF` `#9D9EFF` `#DC89D5` |
| `studio` | `#A7B541` `#67C377` `#00C6B8` `#00BCEC` `#79A9FF` `#B995F6` |

## 8. Open Questions

1. **Per-project override**: should a project be able to pin a theme? Switching projects keeps the vault-wide theme ([`domain-modes.md`](domain-modes.md) §2, "Visual Theme Decoupling").
2. **Light canvas** (`paper`): needs a light ink ladder and contrast checks against the dark HUD frame, and would revisit fixed status colors.

The audit, migration plan, design-change notes and answered questions are archived in [`canvas-themes-history.md`](../archive/canvas-themes-history.md).

## 9. Code map

| File / folder | Responsibility |
| :--- | :--- |
| [`canvas_theme.rs`](../../crates/keystave-core/src/canvas_theme.rs) | Parsing, legacy migration, aliases, `extends`, validation, branch palette, `CanvasThemeCatalog`, `themes_dir_signature` |
| `canvas_theme/color.rs`, `params.rs` | OKLab math, contrast, `auto_branch_hues`; module param grammar |
| `canvas_theme/save.rs`, `manage.rs` | `save_vault_theme`, `delete_vault_theme`, `rename_vault_theme` |
| `assets/canvas-themes/*.yml` | The five built-in presets |
| `canvas/theme/themeTypes.ts`, `builtinThemes.generated.ts` | `CanvasThemeManifest` (shape of `ResolvedCanvasTheme`), snapshot types; the generated built-ins |
| `canvas/theme/themeRegistry.ts` | Catalog install, lookup, cycle order, module and param re-checks, diagnostics |
| `canvas/theme/styleRegistry.ts`, `moduleParams.ts` | Module ids per slot, preset ranges, registration; param specs, checks, resolved styles |
| `canvas/theme/frameTheme.ts`, `themeColor.ts`, `branchPalette.ts` | `FrameTheme` and the dissolve; color blends; branch palette specs |
| `src/sdf/`, `src/canvasStyleTypes.ts` | SDF module contracts, registry and built-in modules; the `CanvasStyleModule` union and preset types |
| `settings/themeSettings.ts`, `themeDraftModel.ts` | Settings gallery and customize panel; the pure form-to-draft model |
