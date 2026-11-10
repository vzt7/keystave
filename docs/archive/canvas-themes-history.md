# Canvas Themes: Audit and Migration History

> Archived from [`canvas-themes.md`](../modules/canvas-themes.md) on 2026-11-09. This records how the theme system got to its current state: the pre-P1 audit (§1), the P0–P5 migration plan, all done (§2), and the phase notes, design-change notes, verification records and answered questions taken out of the spec when it became a current-state spec (§3). It is not a spec: names here may no longer exist. For the current system read [`canvas-themes.md`](../modules/canvas-themes.md).

## 1. Audit (before P1)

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

## 2. Migration plan (P0–P5, done)


| Phase | Scope | Exit criteria |
| :--- | :--- | :--- |
| **P0 Defects** (independent) — *done* | D1: draw the SDF backdrop under Tauri (drop the `isNativeTauriWindow()` skips until a real wgpu surface exists). D2: persist `default_theme`. D3: remove dead `data-theme` writes. D4: archetype from `mesh_shape`; replace the 3 colliding what-if colors by hand; unify the unknown-id fallback to `maquette`. | All §4 verification gates in `AGENTS.md` green. Open: a visual check of D1 in the running desktop window |
| **P1 Token extraction** (no visual change) — *done* | Add `canvas/theme/` (`themeTypes.ts`, `builtinThemes.ts` with today's exact values, `themeRegistry.ts`, `frameTheme.ts`; the transition stepping lives in `frameTheme.ts`, so there is no separate `themeStore.ts`). Replace the 46 TS id comparisons and the `theme: string` parameters with `FrameTheme`. Toolbar, telemetry, cycle order and i18n keys read the registry. *Moved to P3:* turning GLSL color literals into uniforms. Nearly all of them are the internal look of one world rather than theme tokens, and P3 rewrites those shaders into chunks anyway. | Met: the no-literal guard and pinned-manifest tests pass, and a recording of every canvas call while rendering 4 themes × 2D/3D × settled/mid-switch × WebGL/fallback paths (258,523 calls) is identical before and after |
| **P2 Single source** — *done* | `keystave-core::canvas_theme` + preset YAML; legacy mapping, `extends`, validator; `canvas_theme_catalog` in the snapshot; reload on change from `snapshot_state`; vault theme rows in the droplist. Rust renderer drops `VisualTheme::builtin`, `theme_code` and `match theme.id`; the vault whitelist goes; `Vault::init` writes no theme files. `builtinThemes.ts` becomes the generated `builtinThemes.generated.ts`. *Moved to P4:* id aliases (they belong to the canonical rename), the auto branch palette (it changes built-in colors), and `save_canvas_theme` (its caller is the customize panel). | Met: `m3_acceptance.rs` adds, edits and breaks a vault theme between snapshots and the renderer follows; the M3 gate iterates the catalog; the built-ins' canvas trace is unchanged; `storage-and-schema.md` and `host-and-ipc.md` updated |
| **P3 Modules** — *done* | `src/sdf/` module files and registry; GLSL chunks extracted from `sdfStudioRenderer.ts`, with the slab and material constants as params; `sdf_world` split into `backdrop3d` / `territory3d` / `sculpture3d` (kept as shorthand); generated shaders rebuilt on registry changes, compiled by the existing prewarm, with a built-in fallback for broken plugin chunks; per-slot cross-dissolve; plugin props painters and `none`; `canvas.style` plugin slot. *Changed:* generated dispatch instead of one program per module (§5.3). *Moved to P4:* `edge` / `card` / `backdrop2d` slots (one implementation each today), inline module params in theme files, and the backdrop palettes as params. | Met: a theme that recombines modules needs no code change; the WebGL output is byte-identical before and after for 4 worlds × settled / mid-transition; the Canvas2D trace is unchanged; the M3 gate passes; `plugin-kernel.md` lists 16 slots |
| **P4a Redesign** — *done* | §7.2 values for the four renamed built-ins plus `studio`; canonical ids with aliases (§4.4); `canvas.grid`, `surface.card`, `surface.cardRaised` with derived defaults for older files; the 2D ground, grid, cards and territory tints follow the theme; principle marks in champagne gold; recolored `cloudsea` / `motherboard` / `basin` / `carbon` / `mainframe` and new `dotgrid` / `graphite` / `plaster` modules; `DESIGN.md` and i18n updated. | Met: visual review sign-off (2026-10-31) and a check of the shipped build in all five themes, 2D and 3D, with no shader error; every built-in passes the §6.2 accent rule (closest: `sky` vs `stale`, ΔE_OK 0.208); `keystave-core` and M3 tests cover the aliases, a former-id vault file and derived tokens |
| **P4b Branches, edges and customization** — *done* | Per-theme `branch.palette` (auto §6.3 or explicit, with the §6.2 branch rules); shared-base `tier.principle` and `ink.*` tokens with the contrast rules; the `edge` slot (`filament`, `ribbon`, `packet`, `solid`, plugin presets); OKLab color cross-fade; `save_canvas_theme`; the settings gallery and customize panel. *Changed:* status colors stay fixed constants, `motion.particleSpeed` was dropped (§4.3), selects are static markup rather than rendered from `PluginSettingFieldSpec`, and module params moved to P5. | Met: the built-ins reproduce §7.3 and pass the branch and contrast rules; `keystave-core` tests cover explicit palettes, rejected palettes and low-contrast ink, and saving, overwriting and refusing themes; the desktop bridge saves a theme over IPC; the edge looks and the panel were checked in the browser build |
| **P5 Params and more slots** — *done* | Inline module params in theme files and the panel (`territory3d: { use: sandstone, params: {...} }`, §5.6), the backdrop palettes as params (`KS_PAL`), `backdrop2d` / `card` slots, deleting and renaming vault themes from the panel, `motion.transitionSec` and `material.accentMix`. *Added:* updating a vault theme in place from the panel. *Changed:* the host checks only the param grammar and the HUD checks names and ranges, since the modules live in the HUD; `backdrop2d` and `card` are data presets like `edge` rather than painters. | Met: each param has a range and a default from its module; the panel renders them from `listModuleParamSpecs` with one static template; with default params the 3D passes are byte-identical to before (§5.3); `keystave-core` tests cover the param grammar, inheritance, in-place updates, deleting and renaming; the desktop bridge renames and deletes over IPC; the panel's payloads and a themed 2D / 3D scene were checked in the browser build |

P0 can ship on its own. P1 does most of the decoupling, and each later phase depends on the one before it.

## 3. Notes removed from the spec (2026-11-09)

Taken verbatim from `canvas-themes.md` when it was rewritten as a current-state spec. Section numbers inside refer to that older layout.

### 3.1 Status line and goals

> **Status: P0 (defect fixes), P1 (HUD token extraction), P2 (single source, vault themes), P3 (style modules), P4a (the reviewed redesign: five built-ins, renamed ids with aliases, themed 2D canvas), P4b (branch palettes, tier and ink tokens, edge styles, OKLab transitions, theme saving and the settings panel) and P5 (module params, 3D floor palettes, the `backdrop2d` / `card` slots, motion and material tokens, editing, renaming and deleting vault themes) have landed.** §2.1–§2.3 are the audit from before P0 (2026-10-30) with fix notes; §2.4 describes the theme system as it is now; §3–§8 are the target design and its migration plan, with each part marked where it is implemented.

**1. Goals and Non-Goals** (old §1)

Goals:
1. One source of truth for every theme value, readable by the Rust renderer and the HUD.
2. Render code never branches on a theme id; it reads resolved tokens and calls the painters the theme selected.
3. Three customization tiers: tokens (users, YAML), module composition (users, YAML or settings UI), new modules (developers, bundled code).
4. The WebGL2 path and the Canvas2D fallback show the same art direction for a given theme.
5. Semantic colors (status, branch, tier) are validated so no theme can make `stale` and a what-if branch look alike.
6. Theme switching keeps the M3 gate (`<16ms` uniform apply) and the cross-dissolve.

Non-goals:
- Theming HUD chrome (`index.html` CSS variables stay single-theme).
- Loading theme code from the vault or URLs. Theme files are data; modules are bundled code, the same rule as [`plugin-kernel.md`](../modules/plugin-kernel.md).
- A light canvas theme in v1. The token model allows it later (§9).
- Layout algorithms. They are already pluggable through `canvas.layout`.

### 3.2 Target architecture (phase-labelled)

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

### 3.3 Manifest and token notes

The shared base of §7.1 is `SHARED_TOKEN_DEFAULTS` in `canvas_theme.rs` (`tier.principle`, the `ink.*` ladder, `branch.palette: auto`): every theme starts from it and a file or its `extends` chain may override it. *Changed from the original plan:* no abstract `base.dark` preset file, since a code table needs no loader rules for a theme that cannot be selected.

The built-in presets in `crates/keystave-core/assets/canvas-themes/` are complete examples. Plugin modules are named the same way. P4a added `canvas.grid`, `surface.card` and `surface.cardRaised`; P4b grew the token set to the catalog below; P5 added the number tokens and module params: any `modules` entry may be `{ use: <module>, params: {...} }`, or `{ params: {...} }` to tune the module the theme inherits (§5.6).

Tokens marked **P1** or **P4a** exist today (`CanvasThemeTokens`, `TOKEN_KINDS` in `canvas_theme.rs`). The P4a tokens are filled from older tokens when a file and its `extends` chain leave them out (`DERIVED_TOKENS`: `canvas.grid` from `canvas.ground` 6% towards white, `surface.card` from `surface.plate3d`, `surface.cardRaised` from `surface.card` 4% towards white), so a file that was complete in P2 stays complete. Value grammar as implemented in P2:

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

- **Id aliases** (implemented in P4a): the rename `maquette → cosmos`, `glass → sky`, `tabletop → metropolis`, `terrain → oasis` (`THEME_ID_ALIASES`) keeps every former id working. `canonical_canvas_theme_id` maps it wherever an id is read: `CanvasThemeCatalog::get` / `resolve_or_default` (so `[vault] default_theme` and `set_visual_theme`), `extends`, and a vault file's own `id` (a vault `themes/glass.yml` still overrides `sky`, with a warning to rename it). `ResolvedCanvasTheme.aliases` lists the former ids, so the HUD's `getCanvasTheme` accepts them too. `set_visual_theme` replies with the current id, and `config.toml` keeps an old id until the next theme switch writes the current one. *Changed from the original plan:* no `requested_id` field; nothing needed it once the snapshot always carries the current id.

### 3.4 Style module notes

The built-in themes use one world per theme (`cosmos`: `starchart` / `indigo` / `orrery`, `sky`: `cloudsea` / `slate` / `cloud`, `metropolis`: `motherboard` / `carbon` / `mainframe`, `oasis`: `basin` / `sandstone` / `obelisk`, `studio`: `dotgrid` / `graphite` / `plaster`), but the slots combine freely. In a theme file, `sdf_world: <cosmos | sky | metropolis | oasis | studio>` is shorthand for those three slots; explicit slot entries in the same file win. P4a recolored `cloudsea` (dusk slate, jade wind), `motherboard` (violet-black, violet / cyan packets; the magenta packets sat too close to `falsified`), `basin` (warm sandstone, then lagoon teal after P4b), `carbon` (violet trim) and `mainframe` (violet anodized) in place, so vault themes that name them get the new look too.

- *Changed from the original plan:* one program per pass generated over all registered modules, instead of one program per module blended as two draws. Blending two separately tone-mapped draws would have changed transition pixels, and pair programs for every module combination are not needed while a slot holds a handful of modules.
- *P5:* the backdrop chunks read their colors as `KS_PAL(i)`, entry `i` of the module's `palette`, from `u_backdropPalette[20]` (the active module's 10 entries, then the previous module's); `evalBackdrop` points the global `ks_palBase` at the right half. A plugin backdrop may share a built-in chunk `key` and bring its own palette. `material.accentMix` is the node pass's `u_accentMix`. With the modules' own values every backdrop, slab and sculpture render is byte-identical to the build before P5 (19 cases: each module settled plus mid-switch blends, checked in a real WebGL2 context).

Verified in a real WebGL2 context (the built-in browser): for 4 worlds × settled / two mid-transitions, the backdrop, slab and sculpture passes are byte-identical before and after the split, a plugin chunk that copies `basin` draws `basin`'s exact pixels, and a broken plugin chunk falls back to the built-ins with the same pixels.

- *Perf P1 (`T1.7` / `T1.8`, [`canvas-performance-design.md`](canvas-performance-design.md), now [`canvas.md`](../modules/canvas.md)):* the fixed-length scene uniform arrays (`u_slabBounds[16]`, `u_slabMeta[16]`, `u_nodePosType[96]`, `u_nodeColorFocus[96]`) and the 256-sculpture / 64-slab instance caps are gone. `slabInstanceData` and `nodeInstanceData` grow by powers of two (`nextPowerOfTwoCapacity`), uniform locations are cached once per compiled program in `SdfProgramSet`, the island clear zone is evaluated into a quarter-resolution `territory_field` texture (`RG16F` with `RGBA8` fallback, `gl.MIN` blending) sampled as `u_territoryFieldTex` in `BACKDROP_FRAGMENT_TEMPLATE`, and node contact AO is splatted into a half-resolution `ao_splat` texture (`R8` with `RGBA8` fallback, `gl.MAX` blending) sampled as `u_aoTex` in `SLAB_FRAGMENT_TEMPLATE`. `NODE_VERTEX_SHADER` / `NODE_FRAGMENT_TEMPLATE` apply screen-radius LOD (`v_screenRadius`, `computeSculptureLodStepLimit`: point impostor `< 1.5px`, disc impostor `< 4.0px`, and scaled raymarch step limit `clamp(int(v_screenRadius * 2.25), 10, 40)`).
- *Perf P2 (`T2.1`–`T2.9`, [`canvas-performance-design.md`](canvas-performance-design.md), now [`canvas.md`](../modules/canvas.md)):* `sharedSdfStudioRenderer` binds directly to the screen WebGL2 context on `#bitemporal-graph-canvas` (`bindExternalGlContext` in `sdfStudioRenderer.ts`, `DEFAULT_CANVAS_RENDERER_MODE = "gl"` in `gl/glContext.ts`), eliminating the offscreen WebGL2 canvas and per-frame `drawImage` copy; 2D territories, cards, edges, particles, and 2D/3D captions draw as instanced WebGL2 passes in the same context, and 2D theme cross-dissolves + 2D ↔ 3D morphs composite through `fbo_scene_a` / `fbo_scene_b` in `gl/transitionPass.ts`.

### 3.5 Runtime notes

ΔE_OK is Euclidean distance in OKLab; hue rules apply only to colors with OKLCH chroma > 0.04. Thresholds are initial values, chosen so the §7 presets pass and every collision in F7 fails. P2 enforces the `accent.primary` rule (against the fixed `#F43F5E` / `#F59E0B`), the `name` rule, the token grammar (§4.3), the fx ranges (`bloom` 0–1.5, `dof` 0–1), id and file-name slugs, and completeness after `extends`. P4b adds the branch rules (for an explicit `branch.palette`; `auto` satisfies them by construction) and the two ink contrast rules on `surface.card`. `workbench.test.ts` still checks the fallback `WHAT_IF_BRANCH_PALETTES`.

Moved from P2 to P4: it changes the built-ins' branch colors, so it ships with the reviewed redesign rather than inside a refactor. Deterministic per theme: candidate hues every 2° at OKLCH `L 0.74, C 0.14`; drop hues within 30° of the status colors, `tier.principle` and (if chromatic) `accent.primary`; greedily pick 6 hues, each time the candidate farthest from every reserved hue *and* every hue already picked (ties → lower hue). `text`, `surfaceTint` and `headerTint` are derived at `L 0.92 / C 0.05`, `L 0.20 / C 0.03` and `L 0.24 / C 0.035`. Branch-to-entry assignment keeps the existing deterministic hash in `resolveWhatIfBranchVisualToken`. Implemented in `canvas_theme/color.rs` (`auto_branch_hues`, `oklch_hex` with channel clipping); the built-ins reproduce §7.3 exactly. The HUD expands the swatches with `themeBranchPalette(theme)`, and every branch color (dock, 2D, 3D, fallback meshes) comes from the active theme.

- `frameTheme.ts` (`stepFrameTheme`) keeps the previous and active resolved themes and a mix that reaches 1 after the target theme's `motion.transitionSec` (P5; the fixed rate was `2.25/s`). Colors interpolate in OKLab (`lerpHexColorOklab`, P4b; P1 kept the sRGB smoothstep to stay pixel-identical), numbers linearly. The gain is even lightness: an sRGB midpoint dips darker (`metropolis` → `oasis` accents: OKLab L 0.687 instead of the endpoints' mean 0.705), the OKLab one does not. It is not more saturated in general.

| Change | Detail |
| :--- | :--- |
| Settings panel (P4b, P5) | Settings > General > `画布主题`: a gallery of every catalog theme (static cards for built-ins with a `已修改` / `Modified` tag when overridden, runtime cards with a `自定义` / `Custom` tag for custom vault themes, swatches from the tokens, plus a `+ 新建主题` action card `#theme-gallery-new-btn`), a compact current-theme action bar (`#canvas-theme-action-bar`: active theme name, preset/modified/custom badge, `编辑当前主题` toggle, `恢复默认` for modified built-ins, `新建主题`), and an on-demand customize panel (`#canvas-theme-customize`, collapsed by default) that separates editing the active theme in place (`panelState = "edit"`, hiding template/ID fields and saving directly to `base.id`) from creating a new theme (`panelState = "create"`, showing `新主题名称` and `复制初始参数自` while auto-generating the hidden file id via `suggestCustomThemeId`). Includes `accent.primary` / `canvas.ground` / `surface.card` colors, one select per module slot (8), sliders for `motion.transitionSec` and `material.accentMix`, and *P5* a collapsible group per slot whose rows are cloned from `#theme-param-row-template` for each param `listModuleParamSpecs` returns (a range for numbers, a color input for colors), so a new module or param needs no markup. A manage strip for custom vault themes changes the file id or deletes the file behind inline confirmations. `themeDraftModel.ts` turns the form into a draft with only what differs from the base (params of a newly chosen module: what differs from that module's own values). *Changed from the original plan:* static selects and per-slot groups in `index.html` instead of fields rendered from `PluginSettingFieldSpec` ([PIT-02](../engineering/pitfalls-playbook.md)) |

### 3.6 Built-in redesign review

`mesh.frosted`, `mesh.boardgame` and `mesh.contour` stay available as optional modules for user themes. The ground, accent, card and module values were signed off in the P4 visual review (2026-10-31, rendered on a preview build) and shipped in P4a, together with per-theme `canvas.grid` and `surface.cardRaised`; module names in the table map to the P3 ids (`sdf.starchart` is `starchart`, `flat.dotgrid` is `dotgrid`, `mesh.plaster` is the `plaster` sculpture and mesh family). The `edge` column (as `filament` / `ribbon` / `packet` / `solid`, §5.1) and `branch.palette: auto` shipped in P4b. After P4b, `oasis` moved from a red-brown ground (`#1A130F`, cards `#231A15`) to the lagoon teal above, because the brown floor read as mud: the `basin` floor, its stone joints (now sand, with turquoise caustics) and the `sandstone` slabs (less red) changed with it.

**7.4 Check of old and new values** (old §7.4)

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

### 3.7 Answered open questions

1. **Native wgpu underlay**: *answered: retired.* The offscreen `wgpu` renderer was deleted; `keystave-renderer` keeps only `SceneView` (camera, theme id, scrubber, CPU scene counts) and depends on no GPU crate (M3 gate 4). The webview is the only renderer.
5. **Customize panel scope**: *answered in P4b and P5:* three color tokens, the two number tokens, one select per module slot, and every param the selected modules expose.
