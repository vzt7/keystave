# Frontend Engineering Baseline & Canvas Visual Semantics

- **Entry points**:
  - React Islands baseline: [`workbench/hudRoot.tsx`](../../apps/desktop/src/workbench/hudRoot.tsx), `workbench/ui/`, `workbench/core/{hudStore,dialogStore,pluginModalStore,islands,hooks}.ts`, [`src/styles/react-islands.css`](../../apps/desktop/src/styles/react-islands.css)
  - Canvas semantics: [`src/sdf/nodeForms.ts`](../../apps/desktop/src/sdf/nodeForms.ts), `workbench/canvas/{edgeStyling,edgeBundling,edgeBundleBadges,captionDecorations3d,canvasLegendModel}.ts` (`src/` = `apps/desktop/src/`, `workbench/` = `apps/desktop/src/workbench/`)
- **Tests**: [`reactHouseRules.test.ts`](../../apps/desktop/src/reactHouseRules.test.ts), [`islandGuards.test.tsx`](../../apps/desktop/src/workbench/islandGuards.test.tsx), [`hudRoot.test.tsx`](../../apps/desktop/src/workbench/hudRoot.test.tsx), [`hudStore.test.tsx`](../../apps/desktop/src/workbench/core/hudStore.test.tsx), `workbench/ui/*.test.tsx`, [`canvasSemanticColors.test.ts`](../../apps/desktop/src/workbench/canvas/canvasSemanticColors.test.ts), [`canvasNodeForms.test.ts`](../../apps/desktop/src/workbench/canvas/canvasNodeForms.test.ts), [`canvasEdgeBundling.test.ts`](../../apps/desktop/src/workbench/canvas/canvasEdgeBundling.test.ts)
- **Related**: visual tokens, components & motion: [`DESIGN.md`](../../DESIGN.md); HUD panels & editor: [`workbench-and-editor.md`](../modules/workbench-and-editor.md); canvas render passes & themes: [`canvas-engine.md`](../modules/canvas-engine.md); theme schema: [`schemas-and-modes.md` §3](schemas-and-modes.md#3-canvas-theme-manifest-schema-1)

---

## 1. HUD Engineering Baseline

1. **Single markup source per subtree ([PIT-02](../lessons/pitfalls.md)).** [`apps/desktop/index.html`](../../apps/desktop/index.html) holds the shell frame, imperative canvas/editor/timeline/streaming-feed hosts, and empty `[data-react-island="<name>"]` containers; migrated panels and modals live only in their React components.
2. **Pure snapshot-derived attributes.** Runtime attributes (`data-byok-ready`, lightweight mode, etc.) derive from pure `.ts` model functions shared by runtime and tests.
3. **`.ts` never imports `.tsx`** (`#components/*` included), keeping every `.ts` module runnable under `node --test` (guarded by `reactHouseRules.test.ts`).
4. **State boundary (`wb` vs `hudStore`).** Cross-module mutable state and per-frame canvas state live exclusively on `wb` (`workbench/core/state.ts`, partitioned via `workbench/core/stateDomains.ts` into `host`, `editor`, `canvasFrame`, `hudUi`, `agent`) so animation frames never trigger React renders. `hudStore` (`zustand/vanilla`) and leaf `*Store.ts` modules hold immutable snapshot/UI references for React components (`useHudStore`).
   - [Snapshot publication](../../apps/desktop/src/workbench/core/ipcSnapshots.ts) merges full and partial host replies and publishes `wb.SNAP` and the React snapshot together. Only installed host data advances `wb.lastSyncedRevisions`. Local theme and editor previews replace the published snapshot without advancing revisions or running host hooks. Scrubber previews and camera telemetry update only the imperative view. [IPC response handling](ipc-and-mcp-contracts.md#1-tauri-commands) validates omitted domains before reusing their references.
   - Actions that can outlive a snapshot capture their [write origin](ipc-and-mcp-contracts.md#project-write-isolation) when opened. A project, root or branch change invalidates pending confirmations. Failed writes cannot update the visible card as if the host accepted them.
5. **Acyclic module graph.** Lower layers (pure models → state → core → canvas → panels → orchestration) never import upward; upward calls route through [`workbench/core/hooks.ts`](../../apps/desktop/src/workbench/core/hooks.ts), guarded across `.ts` and `.tsx` by `reactHouseRules.test.ts`.
6. **UI, localization & date baseline.**
   - Base UI `Dialog` in `#ks-react-portal` (never `window.alert`/`confirm`/`prompt`); no inline `on*=` or `eval` ([PIT-24](../lessons/pitfalls.md)); no emoji; uniform 4-sided `1px` borders, no dots beside text and no left-border highlights ([`DESIGN.md`](../../DESIGN.md)).
   - Every visible string is localized across `i18nZh.ts` and `i18nEn.ts`; every HUD-generated date uses `localDateString()` (`src/lib/localDate.ts`), never UTC `toISOString()`; runtime code never falls back to starter-sample IDs ([PIT-35, PIT-37](../lessons/pitfalls.md)).

---

## 2. React Islands & Tailwind v4 Coexistence

`<HudRoot>` ([`hudRoot.tsx`](../../apps/desktop/src/workbench/hudRoot.tsx), the authoritative mount inventory) mounts synchronously via `flushSync` into `#ks-react-root` before legacy panel wiring (`data-hud-mounted="true"`), splitting React UI across two surfaces:
- **Overlay portal (`#ks-react-portal`, `hudPortalContainer()` in `src/lib/portal.ts`)**: hosts all Base UI dialogs (zero modals remain in `index.html`, coordinated via `dialogStore.ts`), `<Toaster>`, `<PluginModalHost>`, context/open-target/conversation menus, and confirmation popovers.
  The stage and dock sync their presence flags (`data-canvas-stage`, `data-bottom-dock-open`) on the portal. This keeps toasts above the canvas controls without document-wide style recalculation on editor changes.
- **Panel & overlay islands (`[data-react-island]`)**: mounted via leaf `.ts` stores (`sidebarStore.ts`, `dockStore.ts`, `drawerStore.ts`, `agentStore.ts`, `nodeDetailStore.ts`, etc.) across sidebar panels, stage/canvas overlays, dock/drawer chrome, and assistant surfaces. `<PluginSlot>` exposes an empty `data-plugin-host` ref to `PluginDomMounter` so plugins stay DOM-based.

### 2.1 Tailwind v4 Next to Legacy CSS

`pnpm --filter @keystave/desktop run build` compiles `src/styles/index.css` into `dist/workbench-bundle.css`. Unlayered legacy stylesheets naturally outrank layered Tailwind utilities:
1. **No global Preflight; `.tsx`-only scanning.** `index.css` loads Tailwind with `source(none)` and scans `@source "../**/*.tsx"` (excluding tests). `reactHouseRules.test.ts` checks selectors inside `@layer utilities` for collisions with legacy class names. Nested media and container rules in unlayered HUD styles remain legacy CSS.
2. **Scoped Preflight.** Reset rules scope strictly under `[data-react-island]` and `#ks-react-portal`, excluding `[data-plugin-host]`.
3. **Dark-only mapped tokens.** `tokens.css` defines shadcn variables mapped under `@theme inline` in `react-islands.css` with Base UI style `base-nova` and `package.json#imports` aliases (`#components/*`, `#lib/*`, `#hooks/*`).
   - The [design token generator](../../DESIGN.md#engineering-references) reads shared defaults only from `tokens.css`. Component overrides stay local. [Desktop tests](../../scripts/sync-design.test.mjs) check YAML synchronization and reject errors or warnings from the Google CLI.

### 2.2 Coexistence & House Rules

1. **Strict DOM ownership.** Legacy walkers (`applyLanguage`, `customSelect.ts`, `core/modals.ts`) skip React subtrees via `isReactOwned()` (`REACT_OWNED_SELECTOR`, guarded by `islandGuards.test.tsx`). Legacy mutations that React reads call `patchSnapshot`.
2. **Escape & outside-click layering.** Base UI popups stop `Escape` propagation (`ev.defaultPrevented`); `wireGlobalShortcuts` exits early on handled events and blocks non-Escape shortcuts while `isModalOpen()`. Outside-click dismissal for floating menus/popovers checks each popup's own root/trigger (never returning early on docked `[data-react-island]` panels), while docked surfaces (`#aeon-scrubber-dock`, temporary `#ks-editor-pane`) exempt `#ks-react-portal` (`isInReactPortal`) so clicking toasts or dialogs never dismisses them.
   - [IME composition](../../apps/desktop/src/workbench/core/keyboard.ts) owns keystrokes while `isComposing` is true or the key code is 229. Inline file edits, document and conversation search, model pickers, and global shortcuts leave candidate selection and dismissal to the input method.
3. **Guarded component rules (`reactHouseRules.test.ts`).** `dangerouslySetInnerHTML` is allowlisted solely on `<Icon>` (`src/components/icon.tsx` rendering trusted `icons.ts` strokes; `lucide-react` is forbidden). `src/components/ui/*.tsx` components default portal containers to `hudPortalContainer()` and forbid `border-l`/`border-s`, gradients, emoji, and native prompts. Static guards also enforce `[data-slot="tab-slider"]` on every `role="tablist"`, `data-has-hover-pill="true"` on every floating `role="menu"`/`role="listbox"`, canonical motion/reduced-motion tokens in `tokens.css`, and `PIT-07` resting inset shadows on persistent list rows ([`DESIGN.md`](../../DESIGN.md)).
4. **Copy actions.** Follow the [shared copy pattern](../../DESIGN.md#copy-feedback). Changing the target must invalidate pending results and reset the feedback.

---

## 3. Canvas Visual Semantics

Node colors, 3D silhouettes, and edge line styles carry identical meaning across every canvas theme and across WebGL2 and Canvas 2D; themes change only ground, materials, pedestals, and wire texture.

Scene nodes carry `is_folded` even when a status makes a folded node visible. Sandbox nodes supply their own `entities` because the entity ribbons describe main. The inspector resolves edits by branch and ID, requiring a local step for sandbox edits. Branch-local edge candidates take precedence over same-ID mainline nodes in either scene order. The inspector sends only changed metadata and explicit edge changes ([IPC](ipc-and-mcp-contracts.md)). Hidden nodes and filtered edges make the rendered scene insufficient for assigning IDs or replacing all relations.

The floating inspector, hover previews, tooltips and relation rows share a lazy node ID index keyed by the published node array. File-only snapshots can reuse positions. A replacement array gets a new index even at the same size. The inspector and tooltips resolve each ID against the requested branch, active branch, main and then the first available match. Causal links follow their own branch before main and the first available match. Changes to the snapshot or language refresh the displayed rows. See [inspector tests](../../apps/desktop/src/workbench/ui/CanvasNodeDetailIsland.test.tsx).

### 3.1 Semantic Class Colors & 2D Badges

[`drawPrimitives.ts`](../../apps/desktop/src/workbench/canvas/drawPrimitives.ts) supplies the same semantic colors to the 2D badges, 3D models, selection backlights, legend and positive edge endpoints across themes. Status accents (`falsified` rose `#F43F5E`, `stale` amber `#F59E0B`) take priority over what-if branch accents, then active mainline colors.

2D cards use colored class text. The legend pairs each label with its semantic icon, including a clock for stale nodes and a broken link for falsified nodes.

| Class | Accent | Legend icon |
| --- | --- | --- |
| `evidence` | Warm grey `#A29F9B` | Document |
| `claim` | Cyan `#53BFD3` | Speech bubble |
| `question` | Lavender `#BC91EC` | Search |
| `option` / `outcome` | Blue `#729ADB` | Layers / activity |
| `decision` | Pale steel `#C1CFE0` | Checklist |
| `principle` / `goal` | Ivory `#F3E6BD` | Scales / target |

`maturity: "draft"` softens 2D card alpha while keeping solid borders (dashes remain exclusive to negative edges and what-if). `#canvas-help-popover` switches `Legend` and `Controls & Keys` tabs with a sliding underline indicator and derives its legend directly from `NODE_CLASS_COLORS` and `resolveEdgeRelationStyle` (`canvasLegendModel.ts`).

### 3.2 Node Forms

[`nodeForms.ts`](../../apps/desktop/src/sdf/nodeForms.ts) preserves mode and legacy shape IDs. Each object has its own size and routing height under the 32-unit roof. The WebGL2 signed distance fields and the simpler Canvas2D extrusions share placement and silhouettes.

| Class | `mesh_shape` | Object | Falsified |
| :--- | :--- | :--- | :--- |
| `evidence` (`unclassified`) | `fact_ashlar` | Puzzle piece | Diagonal through the center |
| `claim` | `note_prism` | Speech bubble | Split between the second and third dots |
| `question` | `idea_capsule` | Question mark | Upper arc slips along the diagonal, rotated 12° clockwise from the original cut. The dot stays fixed |
| `option` | `option_frame` | Forked arrows | Vertical tear through the stem |
| `decision` | `decision_stave` | Short mallet | Snapped handle |
| `outcome` | `outcome_plinth` | Parcel | Split through the ribbon and lid |
| `principle` | `principle_keystone` | Open book | Split binding |
| `goal` | `goal_beacon` | Concentric target | Diagonal break through the rings |

- `stale` adds an amber base ring. `falsified` desaturates the class pigment and seals each cut with opaque rose. Selection lights the background behind the silhouette. Falsified backlight intensity is 50% of normal, with unchanged cut color. Below 4px projected radius the renderer uses class glyphs with a status seam, then points below 1.5px. During [dense camera motion](../modules/canvas-engine.md) the glyph threshold rises to 7px for nodes with at most 8% emphasis. The point threshold and full sculpture forms stay fixed.
- The [WebGL2 material](../../apps/desktop/src/sdfStudioRenderer.ts) applies a custom `sculpture3d.bodyEmphasis` tint relative to the module's default color. The tint follows the backlight activation curve on hover or selection. Resting node weights up to 8% leave the pigment unchanged. The [pixel test](../../tests/project-e2e/node-forms.mjs) compares all eight forms with and without an override.
- The [Canvas2D fallback](../../apps/desktop/src/meshes3d.ts) uses the what-if branch accent on the active book's pages. Mainline paper, bronze details and status colors remain unchanged.
- Node and edge status colors use the selected [timeline slice](../modules/timeline-and-what-if.md). The live point uses indexed status.

### 3.3 Edge Relations, Status Hue & Document Bundling

Defined in [`edgeStyling.ts`](../../apps/desktop/src/workbench/canvas/edgeStyling.ts):

| Relation | Line | Mark | Color |
| :--- | :--- | :--- | :--- |
| `causes` | solid (normal) | chevron | endpoint gradient |
| `supports` | solid (thin) | chevron | endpoint gradient |
| `depends_on` | dotted | chevron | endpoint gradient |
| `links` | solid (quiet at rest, no idle particles) | chevron when highlighted | endpoint gradient |
| `falsifies` | long-dashed | cross | falsified rose `#F43F5E` |
| `supersedes` | long-dashed | bar | neutral `#A1A1AA` |

- **Resting restraint & focus ignition**: In default `focus_reactive` mode, resting positive mainline wires render as calm neutral hairlines with zero idle bloom/particles, igniting into semantic endpoint gradients and optical pulses when hovered, selected, spotlit, or energized by a causal wave.
- **Dash priority & status hue hold**: Negative dashes > what-if dashes > `depends_on` dots (`packet` streams packets only when highlighted). When only one endpoint of a positive edge is `stale` or `falsified`, status hue stays confined to the nearest 30% of the wire.
- **Cross-document bundling (`edgeBundling.ts`, `edgeBundleBadges.ts`)**: Multiple positive mainline edges between document pairs share a centroid trunk with a borderless count pill; focusing either endpoint or hovering the badge fans individual routes back out (`full` edge intensity disables bundling). Compact scenes with at most 200 renderable edges keep resting wires and endpoint fades slightly brighter so the complete topology remains readable. Both bundle badges and highlighted relation labels draw as borderless theme-matched knockout pills with overlap culling.

### 3.4 Plugin Marks & View Token Parity

- Plugin `canvas.decorator` rings are always solid (dashes mean negative relations or what-if) and reserve status hues for actual node statuses. In 3D, decorators style only the caption pill border and up to 2 badges (`captionDecorations3d.ts`), never the sculpture base (which denotes `stale`), validated once per pass ([PIT-27](../lessons/pitfalls.md)).
- Custom `canvas.view` plugins consume `CanvasViewApi.getTokens()`, keeping class colors, status accents, relation styles, branch palettes, and theme ink identical across built-in and plugin views.
