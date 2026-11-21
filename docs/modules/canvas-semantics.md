# Canvas Semantics

- **Owns**: [`src/sdf/nodeForms.ts`](../../apps/desktop/src/sdf/nodeForms.ts), [`workbench/canvas/edgeStyling.ts`](../../apps/desktop/src/workbench/canvas/edgeStyling.ts), [`workbench/canvas/edgeBundling.ts`](../../apps/desktop/src/workbench/canvas/edgeBundling.ts), [`workbench/canvas/edgeBundleBadges.ts`](../../apps/desktop/src/workbench/canvas/edgeBundleBadges.ts), [`workbench/canvas/captionDecorations3d.ts`](../../apps/desktop/src/workbench/canvas/captionDecorations3d.ts) (`workbench/` = `apps/desktop/src/workbench/`, `src/` = `apps/desktop/src/`)
- **Tests**: [`canvasSemanticColors.test.ts`](../../apps/desktop/src/workbench/canvas/canvasSemanticColors.test.ts) (layer palette, edge status and relation rules, the legend, 3D caption decorators); the 3D caption decorator passes in [`canvasPerf.test.ts`](../../apps/desktop/src/workbench/canvas/canvasPerf.test.ts); [`canvasNodeForms.test.ts`](../../apps/desktop/src/workbench/canvas/canvasNodeForms.test.ts) (layer forms, status forms, fallback meshes); [`canvasEdgeBundling.test.ts`](../../apps/desktop/src/workbench/canvas/canvasEdgeBundling.test.ts) (document bundles); the risk radar marks in [`pluginSystem.test.ts`](../../apps/desktop/src/pluginSystem.test.ts)
- **Related**: [`canvas-themes.md`](canvas-themes.md) (what a theme may change: ground, material, pedestal, wire texture); [`canvas.md`](canvas.md) (render passes, highlight, LOD); [`domain-modes.md`](domain-modes.md) (each layer's `mesh_shape`); [`plugin-kernel.md`](plugin-kernel.md) (the risk radar)

A node's color and form and an edge's line mean the same in every theme and in both renderers: a canvas theme changes the ground, materials, pedestals and the texture of a wire, never what they say about a node's layer and status or the relation an edge stands for.

## 1. Node colors

- `statusAccentColor(status, branchId, mainlineAccentHex, layerOrType?)` ([`drawPrimitives.ts`](../../apps/desktop/src/workbench/canvas/drawPrimitives.ts)) and `resolveEdgeEndpointColors` take the accent color, never a theme id. `falsified`, `stale` and what-if branch colors win; a positive edge blends from its source node's accent to its target's.
- **Cognitive layer colors**: an active mainline node whose caller passes its `layer` (or `node_type`) gets its layer's fixed color, `COGNITIVE_LAYER_COLORS` through `resolveCognitiveLayerAccentColor`; no theme accent is mixed in, so the layers read the same in every theme. Layers 1–4 sit at OKLCH L ≈ 0.72, 50° of hue apart between the two status hues: fact `#45BF82` (158°), note `#2DBED7` (212°), decision `#6D9DF5` (262°), idea `#C487E8` (312°). Layer 5 principle is the ivory `#EDE8D9`, the HUD's primary-action ivory, so it never reads as the stale amber. `canvasSemanticColors.test.ts` keeps every pair ≥ 30° of hue apart and each layer ΔE_OK ≥ 0.15 and ≥ 30° from the status colors.
- **Legend**: the legend in `#canvas-help-popover` ([`canvas.md`](canvas.md) §2.4) shows these colors, the stale and falsified dots, a dashed mark for what-if branches (each takes its branch color) and one swatch per relation of §3.1; `canvasSemanticColors.test.ts` checks its colors against `COGNITIVE_LAYER_COLORS`, the status colors and `resolveEdgeRelationStyle`.
- `normalizeCognitiveLayerRank` clamps a number to 1–5 and maps English types (`principle`, `guardrail`, `rule`, ... to 5; `decision`, `adr`, `fix`, ... to 4; `idea`, `hypothesis`, `proposal`, ... to 3; `note`, `reference`, `context`, ... to 2); anything else is Layer 1.
- The 2D cards (`workflow2d/scene2d.ts`, `sceneStatic.ts`), the 3D scene (`sandbox3d/scene3d.ts`), node captions and fallback meshes pass the layer. Territory captions use the plain active accent; the timeline and plugin decorators pass no accent and get the default theme's `accent.primary`.

## 2. Node forms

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

## 3. Edges

The rules live in [`edgeStyling.ts`](../../apps/desktop/src/workbench/canvas/edgeStyling.ts), read by the 2D and 3D edge passes in both renderer modes ([`canvas.md`](canvas.md) §7.3):

### 3.1 Relations

`resolveEdgeRelationStyle` gives each relation its line; the GL pass draws the marks as sprites (kind 1 chevron, 4 cross, 5 bar), the Canvas2D path through `drawEdgeRelationMarkCpu`:

| Relation | Line (`widthScale`) | Mark | Color |
| :--- | :--- | :--- | :--- |
| `causes` | solid (1) | chevron at `EDGE_CHEVRON_T`, also at rest | endpoint gradient (§3.2) |
| `supports` | solid, thin (0.7) | chevron | endpoint gradient |
| `depends_on` | dots, period 4.2 (0.9) | chevron | endpoint gradient |
| `links` | solid, quiet at rest (§3.3) | chevron once highlighted | endpoint gradient |
| `falsifies` | long dashes, period 10 (1) | cross at `EDGE_RELATION_MARK_T` | falsified rose |
| `supersedes` | long dashes, period 10 (0.9) | bar at `EDGE_RELATION_MARK_T` | neutral `#A1A1AA` |

- `resolveEdgeWireDash` picks a wire's dash: a negative relation's dashes win, then the what-if branch's, then the `depends_on` dots; negative dashes march in 3D.
- A negative mark replaces the chevron. Resting chevrons draw at the full LOD tier; marks at every tier but minimal. `supersedes` replaces a node without falsifying it, so it never takes the rose.

### 3.2 Status hue

**Status hue stays at its node**: when exactly one endpoint of a positive edge is `stale` or `falsified`, `resolveEdgeEndpointColors` sets `colorHold` to ±`EDGE_STATUS_COLOR_HOLD` (0.3), so the status color covers only the nearest 30% of the wire and the rest takes the other endpoint's color (`edgeColorMixAt`; the edge shader reads the hold from the strip's fourth extra parameter). Both or neither endpoint carrying a status keeps the even gradient; negative, what-if and dimmed edges keep their single color.

### 3.3 Quiet links and packets

- **Associative links rest quietly**: `isAssociativeEdgeRelation` matches `links`. Unless the edge intensity is `full`, a resting link has no idle highlight and no particles, starts at alpha 0.14 instead of 0.26 and draws at half width (`widthScale`); hovering, spotlighting or selecting either endpoint brings it back to a normal edge. Links are mostly long cross-document arcs to principles and would otherwise outweigh the causal chains inside a document.
- **`packet` marches only when highlighted**: `packetStreamAlpha` fades the packet stream in between highlight 0.56 and 0.85, so a resting `packet` wire stays solid and never reads as the dashes of a negative relation or a what-if branch.

### 3.4 Document bundles

Positive mainline edges between the same two documents form a bundle once the pair has `EDGE_BUNDLE_MIN_SIZE` (2) of them (`groupEdgeBundles`, run by `getOrBuildSceneStatic`); negative relations and what-if edges always keep their own line. The rules live in [`edgeBundling.ts`](../../apps/desktop/src/workbench/canvas/edgeBundling.ts):

- **At rest a bundle shares one trunk** between the centroids of its members' ends in each document. `computeEdgeBundleControls` puts each member's control points a third of the way along the trunk and mirrors `EDGE_BUNDLE_PINCH` of its end's offset across the axis, so the members meet mid-trunk and fan out to their own nodes. A 2D member still leaves and enters its ports outward (`applyEdgeBundlePortReach2D`); a 3D trunk arches at least as high as its highest member (`resolveBundleTrunkArchLift3D`).
- **A count badge** sits where the visible resting members meet: a neutral pill ([`edgeBundleBadges.ts`](../../apps/desktop/src/workbench/canvas/edgeBundleBadges.ts)) with the number of members on the trunk, drawn from the reduced LOD tier up and only while two or more rest there.
- **Focus peels an edge out**: while either end is selected, hovered or spotlit (`isEdgeBundleFocus`), the edge eases back to its own route at the highlight's rate. The `full` edge intensity turns bundling off.
- **Only compact pairs bundle**: `finalizeEdgeBundleTrunk` fades a bundle out as a side's ends spread over 0.35–0.7 of the trunk's length or as the documents come within 160–60 units, where a trunk would bend edges more than it tidies them.
- The edge passes bend each routed edge onto its trunk after routing, so the Worker routes and the route memos never see a bundle.

## 4. Plugin marks

**Plugin marks keep the status hues for statuses**: the risk radar's `resolveRiskRadarNodeDecoration` colors a critical node with its own status color (`stale`, `falsified`) or a bright neutral `#E4E4E7` when it is active, and a hub badge in the neutral `#A1A1AA`; its rings are solid, since dashes mean negative relations and what-if branches on the canvas.

**In 3D a decorator marks the caption pill, never the sculpture**: a ring at a sculpture's base already means `stale` (§2), so `resolveCaption3DDecorations` ([`captionDecorations3d.ts`](../../apps/desktop/src/workbench/canvas/captionDecorations3d.ts)) turns the first decorator ring into the pill's border (solid even when `ring.dashed`; a what-if border wins) and up to `CAPTION_3D_MAX_DECORATOR_BADGES` (2) badges into small pills after the title, in their decorator's color. Like the 2D card's badges and ring border, they are full-tier details (`canvas.md` §9.5); the 3D node pass validates the decorator cache once with `createNodeDecoratorResolver` (PIT-27), on the GL and Canvas 2D paths alike.

**Plugin views keep the canvas semantics**: any view registered in `canvas.view` reads its colors and relation styles from `CanvasViewApi.getTokens()` (`buildCanvasViewTokens` in [`viewHost.ts`](../../apps/desktop/src/workbench/canvasView/viewHost.ts)) so cognitive layers (`layers` from `COGNITIVE_LAYER_COLORS`), status accents (`status`), edge relation tokens (`relations`), what-if branch swatches (`branches`), and theme surface/ink tokens (`theme`) mean the same across built-in and plugin views.
