# Frontend Engineering Baseline & Canvas Visual Semantics

- **Owns**:
  - Canvas semantics: [`src/sdf/nodeForms.ts`](../../apps/desktop/src/sdf/nodeForms.ts), [`workbench/canvas/edgeStyling.ts`](../../apps/desktop/src/workbench/canvas/edgeStyling.ts), [`workbench/canvas/edgeBundling.ts`](../../apps/desktop/src/workbench/canvas/edgeBundling.ts), [`workbench/canvas/edgeBundleBadges.ts`](../../apps/desktop/src/workbench/canvas/edgeBundleBadges.ts), [`workbench/canvas/captionDecorations3d.ts`](../../apps/desktop/src/workbench/canvas/captionDecorations3d.ts), [`workbench/canvas/canvasLegendModel.ts`](../../apps/desktop/src/workbench/canvas/canvasLegendModel.ts)
  - React Islands baseline: [`workbench/hudRoot.tsx`](../../apps/desktop/src/workbench/hudRoot.tsx), [`workbench/ui/`](../../apps/desktop/src/workbench/ui), [`workbench/core/hudStore.ts`](../../apps/desktop/src/workbench/core/hudStore.ts), [`workbench/core/dialogStore.ts`](../../apps/desktop/src/workbench/core/dialogStore.ts), [`workbench/core/pluginModalStore.ts`](../../apps/desktop/src/workbench/core/pluginModalStore.ts), [`workbench/core/islands.ts`](../../apps/desktop/src/workbench/core/islands.ts), [`src/styles/react-islands.css`](../../apps/desktop/src/styles/react-islands.css)
- **Tests**:
  - React Islands: [`reactHouseRules.test.ts`](../../apps/desktop/src/reactHouseRules.test.ts), [`islandGuards.test.tsx`](../../apps/desktop/src/workbench/islandGuards.test.tsx), [`hudRoot.test.tsx`](../../apps/desktop/src/workbench/hudRoot.test.tsx), [`hudStore.test.tsx`](../../apps/desktop/src/workbench/core/hudStore.test.tsx), [`PluginSlot.test.tsx`](../../apps/desktop/src/workbench/ui/PluginSlot.test.tsx), [`PluginModalHost.test.tsx`](../../apps/desktop/src/workbench/ui/PluginModalHost.test.tsx), [`primitives.test.tsx`](../../apps/desktop/src/components/ui/primitives.test.tsx)
  - Migrated dialogs: [`ActionConfirmDialog.test.tsx`](../../apps/desktop/src/workbench/ui/ActionConfirmDialog.test.tsx), [`createDocModal.test.tsx`](../../apps/desktop/src/workbench/editor/createDocModal.test.tsx), [`WhatIfDialogs.test.tsx`](../../apps/desktop/src/workbench/ui/WhatIfDialogs.test.tsx), [`createProjectModal.test.tsx`](../../apps/desktop/src/workbench/project/createProjectModal.test.tsx), [`NodeInspectorDialog.test.tsx`](../../apps/desktop/src/workbench/ui/NodeInspectorDialog.test.tsx), [`SettingsDialog.test.tsx`](../../apps/desktop/src/workbench/ui/SettingsDialog.test.tsx)
  - Migrated overlay & chrome islands: [`ProjectOverviewIsland.test.tsx`](../../apps/desktop/src/workbench/ui/ProjectOverviewIsland.test.tsx), [`firstRunOnboarding.test.tsx`](../../apps/desktop/src/workbench/agent/firstRunOnboarding.test.tsx), [`WorkspaceOverlaysIsland.test.tsx`](../../apps/desktop/src/workbench/ui/WorkspaceOverlaysIsland.test.tsx), [`OpenTargetMenuIsland.test.tsx`](../../apps/desktop/src/workbench/ui/OpenTargetMenuIsland.test.tsx), [`CanvasHelpPopoverIsland.test.tsx`](../../apps/desktop/src/workbench/ui/CanvasHelpPopoverIsland.test.tsx), [`CanvasNodeDetailIsland.test.tsx`](../../apps/desktop/src/workbench/ui/CanvasNodeDetailIsland.test.tsx)
  - Migrated sidebar islands: [`sidebarExplorerDom.test.tsx`](../../apps/desktop/src/workbench/sidebar/sidebarExplorerDom.test.tsx), [`SidebarEntitiesIsland.test.tsx`](../../apps/desktop/src/workbench/ui/SidebarEntitiesIsland.test.tsx), [`SidebarMutationsIsland.test.tsx`](../../apps/desktop/src/workbench/ui/SidebarMutationsIsland.test.tsx)
  - Migrated dock islands: [`WhatIfDockIsland.test.tsx`](../../apps/desktop/src/workbench/ui/WhatIfDockIsland.test.tsx), [`timelineTransport.test.tsx`](../../apps/desktop/src/workbench/dock/timelineTransport.test.tsx)
  - Migrated drawer & agent islands: [`DocMutationDiffIsland.test.tsx`](../../apps/desktop/src/workbench/ui/DocMutationDiffIsland.test.tsx), [`DocHeaderPropertiesIsland.test.tsx`](../../apps/desktop/src/workbench/ui/DocHeaderPropertiesIsland.test.tsx), [`AgentLaunchpadIsland.test.tsx`](../../apps/desktop/src/workbench/ui/AgentLaunchpadIsland.test.tsx), [`AgentActivityAndMenuIsland.test.tsx`](../../apps/desktop/src/workbench/ui/AgentActivityAndMenuIsland.test.tsx), [`AgentComposerChromeIsland.test.tsx`](../../apps/desktop/src/workbench/ui/AgentComposerChromeIsland.test.tsx)
  - Migrated settings islands: [`SettingsCanvasThemeIsland.test.tsx`](../../apps/desktop/src/workbench/ui/SettingsCanvasThemeIsland.test.tsx), [`SettingsModeLibraryIsland.test.tsx`](../../apps/desktop/src/workbench/ui/SettingsModeLibraryIsland.test.tsx), [`SettingsAppUpdateIsland.test.tsx`](../../apps/desktop/src/workbench/ui/SettingsAppUpdateIsland.test.tsx), [`SettingsMcpIsland.test.tsx`](../../apps/desktop/src/workbench/ui/SettingsMcpIsland.test.tsx), [`SettingsByokIsland.test.tsx`](../../apps/desktop/src/workbench/ui/SettingsByokIsland.test.tsx), [`SettingsPluginsIsland.test.tsx`](../../apps/desktop/src/workbench/ui/SettingsPluginsIsland.test.tsx)
  - Canvas semantics: [`canvasSemanticColors.test.ts`](../../apps/desktop/src/workbench/canvas/canvasSemanticColors.test.ts), [`canvasNodeForms.test.ts`](../../apps/desktop/src/workbench/canvas/canvasNodeForms.test.ts), [`canvasEdgeBundling.test.ts`](../../apps/desktop/src/workbench/canvas/canvasEdgeBundling.test.ts)
- **Related**: visual tokens, components & motion: [`DESIGN.md`](../../DESIGN.md); HUD panels & editor: [`workbench-and-editor.md`](../modules/workbench-and-editor.md); canvas render passes & themes: [`canvas-engine.md`](../modules/canvas-engine.md); theme schema: [`schemas-and-modes.md` §3](schemas-and-modes.md#3-canvas-theme-manifest-schema-1)

---

## 1. HUD Engineering Baseline

1. **Single markup source per subtree ([PIT-02](../lessons/pitfalls.md)).** [`apps/desktop/index.html`](../../apps/desktop/index.html) holds the shell frame, imperative canvas/editor/timeline/streaming-feed hosts, and empty `[data-react-island="<name>"]` containers; migrated panels and modals live only in their React components. `workbench.test.ts` asserts `INDEX_HTML` directly, and `*.test.tsx` (Vitest) asserts migrated components.
2. **Pure snapshot-derived attributes.** Runtime attributes (`data-byok-ready` from `byokModel.ts`, lightweight mode from `trayModel.ts`) come from pure functions shared by runtime and tests.
3. **`.ts` never imports `.tsx`** (`#components/*` included), keeping every `.ts` module runnable under `node --test` (guarded by `reactHouseRules.test.ts`).
4. **State boundary (`wb` vs `hudStore`).** Cross-module mutable state lives on `wb` (`workbench/core/state.ts`), partitioned exhaustively into five non-enumerable live domain views (`wb.host`, `wb.editor`, `wb.canvasFrame`, `wb.hudUi`, `wb.agent` defined via `WORKBENCH_STATE_DOMAIN_KEYS` in [`workbench/core/stateDomains.ts`](../../apps/desktop/src/workbench/core/stateDomains.ts)); `hudStore` (`workbench/core/hudStore.ts`, `zustand/vanilla`) holds immutable `snapshot` and `lang` references for React components (`useHudStore(selector)`). Per-frame canvas state (`panX`, `zoom`, hover/mix maps, `latest_frame`) stays exclusively on `wb` / `wb.canvasFrame` so animation frames never trigger React renders.
5. **Acyclic module graph.** Lower layers (pure models → state → core → canvas → panels → orchestration) never import upward; upward calls route through `workbench/core/hooks.ts` (`onSnapshotApplied`, `syncWorkspaceUi`, `renderAgentPanel`, `renderAgentContextBar`, `mountHudRoot`, `syncCanvasViewState`, `runAgentNavigation`, `extractSourceViaAgent`, `openNodeInspector`, `closeHostPopups`, `openFirstRunOnboarding`, `dismissFirstRunOnboarding`, `renderFirstRunOnboardingUi`), guarded across `.ts` and `.tsx` by `reactHouseRules.test.ts`.
6. **UI, localization & date baseline.**
   - Base UI `Dialog` (`dialog.tsx` in `#ks-react-portal`, with `.ks-modal-backdrop > .ks-modal-card` retained only for legacy/plugin fallback) — never `window.alert` / `confirm` / `prompt`; no inline `on*=` or `eval` ([PIT-24](../lessons/pitfalls.md)); no emoji; uniform 4-sided `1px` borders with `4.5–5px` status dots and zero left-border highlights ([`DESIGN.md`](../../DESIGN.md)).
   - Every visible string is localized (`data-i18n*` on legacy DOM, `t()` / `tf()` in runtime & React components), guarded across `i18nZh.ts` and `i18nEn.ts`.
   - Every HUD-generated date uses `localDateString()` (`src/lib/localDate.ts`), never UTC `toISOString()`, and runtime code never references starter-sample IDs (`#f-101`, `2025-w-partnership`; [PIT-35, PIT-37](../lessons/pitfalls.md)).

---

## 2. React Islands & Tailwind v4 Coexistence

`<HudRoot>` (`mountHudRoot()` in [`hudRoot.tsx`](../../apps/desktop/src/workbench/hudRoot.tsx)) mounts synchronously via `flushSync` into hidden `#ks-react-root` before legacy panel wiring (`data-hud-mounted="true"`):

- **Overlay portal (`#ks-react-portal`, `hudPortalContainer()` in `src/lib/portal.ts`, `--z-react-portal: 700`, `isolation: isolate`)**:
  - Hosts `<Toaster>`, `<PluginModalHost>` (`pluginModalStore.ts`), `#ks-open-target-portal` (`<OpenTargetMenuIsland>`, `openTargetsStore.ts`), `#ks-tree-context-menu`, `#source-extract-confirm-popover`, `#project-rules-confirm-popover`, and `#agent-conversation-menu`.
  - Hosts `<SettingsDialog>` (inline-composing `<SettingsCanvasThemeIsland>`, `<SettingsModeLibraryIsland>`, `<SettingsAppUpdateIsland>`, `<SettingsMcpIsland>`, `<SettingsByokIsland>`, `<SettingsPluginsIsland>`) and all Base UI business dialogs (`<CreateDocDialog>`, `<CreateWhatIfDialog>`, `<WhatIfStepDialog>`, `<CreateProjectDialog>`, `<RelocateProjectDialog>`, `<NodeInspectorDialog>`, `<EntityAvatarPickerDialog>`, `<ActionConfirmDialog>`, coordinated by `dialogStore.ts`). Zero modals remain in `index.html`.
- **Panel & fullscreen islands (`[data-react-island]`)**:
  - Left sidebar: `<SidebarDocsIsland>`, `<SidebarEntitiesIsland>` (also portals `#ks-entity-filter-pill` / `canvas-entity-filter`), `<SidebarMutationsIsland>` (`sidebarStore.ts`).
  - Stage overlays & canvas chrome: `<WorkspaceOverlaysIsland>` (`#ks-lightweight-mcp-hud`, `#ks-empty-workspace-overlay`), `<CanvasHelpPopoverIsland>` (`#canvas-help-popover`, `canvasLegendModel.ts`), `<CanvasNodeDetailIsland>` (`#ks-canvas-node-detail-host`, `nodeDetailStore.ts`), `<ProjectOverviewIsland>`, and `<FirstRunOnboardingIsland>`.
  - Bottom dock, right drawer & assistant: `<WhatIfDockIsland>`, `<TimelineOverlaysIsland>` (`dockStore.ts`), `<DocMutationDiffIsland>`, `<DocHeaderPropertiesIsland>` (`drawerStore.ts`), `<AgentLaunchpadIsland>`, `<AgentActivityAndMenuIsland>`, and `<AgentComposerChromeIsland>` (`agentStore.ts`). `<PluginSlot>` renders an empty `data-plugin-host` element handed to `PluginDomMounter` via ref so plugins remain DOM-based.

### 2.1 Tailwind v4 Next to Legacy CSS

`pnpm --filter @keystave/desktop run build` compiles `src/styles/index.css` via Tailwind CLI into `dist/workbench-bundle.css`. Unlayered legacy stylesheets beat layered Tailwind rules and keep rendering unchanged:

1. **No global Preflight; `.tsx`-only scanning.** `index.css` declares `@layer theme, base, components, utilities`, imports Tailwind with `source(none)`, and scans `@source "../**/*.tsx"` plus `@source not "../**/*.test.tsx"`. `reactHouseRules.test.ts` fails if any generated utility collides with a class in `index.html`, legacy CSS, or `.ts` modules.
2. **Layered reset & scoped Preflight.** The universal `*` reset sits in `@layer base` (`tokens.css`); `react-islands.css` scopes Preflight rules under `[data-react-island]` and `#ks-react-portal` while excluding `[data-plugin-host]`.
3. **Mapped tokens, dark only.** `tokens.css` defines shadcn variables (`--background`, `--primary`, `--border`, `--ring`, `--radius`); `@theme inline` in `react-islands.css` maps `--color-*` and radius scales under `<html class="dark">`. `components.json` uses Base UI style `base-nova` with `package.json#imports` aliases (`#components/*`, `#lib/*`, `#hooks/*`).

### 2.2 Coexistence & House Rules

1. **Strict DOM ownership.** Legacy walkers (`applyLanguage`, `customSelect.ts`, `core/modals.ts`) skip `REACT_OWNED_SELECTOR` (`[data-react-island]`, `#ks-react-root`, `#ks-react-portal`) via `isReactOwned()` (`islandGuards.test.tsx`). Legacy mutations that React reads call `patchSnapshot`.
2. **Escape & outside-click layering.** Base UI popups `preventDefault()` + `stopPropagation()` on `Escape`, and `wireGlobalShortcuts` exits early on `ev.defaultPrevented` and blocks non-Escape global/plugin shortcuts while `isModalOpen()` is true (`dialog.test.tsx`, `drawerInput.test.tsx`, `islandGuards.test.tsx`). Outside-mousedown listeners treat `#ks-react-portal` and `[data-react-island]` as inside (`toast.test.tsx`).
3. **Guarded component rules (`reactHouseRules.test.ts`).** `dangerouslySetInnerHTML` is allowlisted solely on `<Icon>` (`src/components/icon.tsx`, rendering trusted `icons.ts` strokes; `lucide-react` is forbidden in `src/components/` and `package.json`). Generated `src/components/ui/*.tsx` components default portal `container` to `hudPortalContainer()` and forbid `border-l` / `border-s`, gradients, emoji, and native prompts.

---

## 3. Canvas Visual Semantics

Node colors, 3D silhouettes, and edge line styles carry identical meaning across every canvas theme and across both WebGL2 and Canvas 2D renderers; themes change only ground, materials, pedestals, and wire texture.

### 3.1 Semantic Class Colors & 2D Badge Differentiation

- `statusAccentColor(status, branchId, mainlineAccentHex, classOrKind?, inkMutedHex?)` ([`drawPrimitives.ts`](../../apps/desktop/src/workbench/canvas/drawPrimitives.ts)) and `resolveEdgeEndpointColors` never branch on theme ID: `falsified` (`#F43F5E`), `stale` (`#F59E0B`), and what-if branch swatches win; active mainline nodes use fixed Morandi architectural `NODE_CLASS_COLORS` across 5 semantic hue families (`SEMANTIC_HUE_FAMILIES`, `resolveNodeClassAccentColor`, `normalizeNodeClass`, restrained chroma `C ≈ 0.085–0.109` so resting graphs stay calm while alerts and focused chains pop):
  - `observe` `#6AA87F` (154°): `evidence` (solid badge) · `outcome` (bullseye badge)
  - `reason` `#4F9FB6` (219°): `claim` (solid badge)
  - `inquire` `#AE84C2` (315°): `question` (inner-dot ring badge)
  - `act` `#758ED4` (268°): `option` (hollow ring badge) · `decision` (solid badge)
  - `guide` `#EDE8D9` (warm architectural ivory, never resembling `stale` amber): `principle` (solid badge) · `goal` (bullseye badge)
  - `neutral` `ink.muted` (`#9A9892` default, never `#52525B`): `unclassified` (hollow ring badge)
- `maturity: "draft"` softens 2D card alpha (`0.84×`) with a solid border (dashes remain exclusive to negative edges and what-if).
- `#canvas-help-popover` (`<CanvasHelpPopoverIsland>`, driven by `canvasLegendModel.ts`) derives its 8-class and 6-relation legend directly from `NODE_CLASS_COLORS` and `resolveEdgeRelationStyle`, checked by `canvasSemanticColors.test.ts` and `CanvasHelpPopoverIsland.test.tsx`.

### 3.2 Node Forms

`selectNodeMeshArchetype` ([`nodeForms.ts`](../../apps/desktop/src/sdf/nodeForms.ts)) maps `mesh_shape` or `NodeClass` across a strictly ascending 3-tier architectural skyline (`NODE_FORM_TOP_Z`: grounded foundation `9.5..14.5`, midground actions/outcomes `18.5..23.5`, towering landmarks `28.0..31.0`, all under caption roof `wz + 32 * scale`, mirrored between WebGL2 `ksLayerForm` and Canvas 2D `NODE_FORM_MESHES`). Resting healthy figurines keep 85–95% pure theme architectural PBR material with calm satin accents; only alerts (`stale`/`falsified`) and focused/hovered sculptures ignite emissive radiance and HDR bloom:

| Class | `mesh_shape` | Shader Archetype (`arch`) | Everyday-Object Figurine & Skyline Top Z |
| :--- | :--- | :--- | :--- |
| `evidence` (`unclassified`) | `fact_ashlar` (`sphere`) | `fact_ashlar` (0) | Grounded staggered archive book stack + bookmark (`9.5`) |
| `claim` | `note_prism` (`octahedron`) | `note_prism` (1) | Compact studio lightbulb with threaded socket (`12.5`) |
| `question` | `idea_capsule` (`capsule`) | `idea_capsule` (2) | Compact sculpted 3D question mark (`?`) + jewel dot (`14.5`) |
| `option` | `option_frame` (`frame`) | `option_frame` (3) | Midground forked wayfinding signpost with opposing arrows (`18.5`) |
| `decision` | `decision_stave` (`monolith`) | `decision_stave` (4) | Midground tilted judge's gavel over circular sound block (`21.0`) |
| `outcome` | `outcome_plinth` (`plinth`) | `outcome_plinth` (5) | Midground three-pillar architectural hourglass with sand cone (`23.5`) |
| `principle` | `principle_keystone` (`hex_prism`) | `principle_keystone` (6) | Towering fluted Doric landmark pillar with crowned capital (`28.0`) |
| `goal` | `goal_beacon` (`beacon`) | `goal_beacon` (7) | Commanding maritime lighthouse with gallery, lantern & dome (`31.0`) |

- **Status forms (`ksStatusForm`, `encodeSculptureCode = arch + KS_ARCH_COUNT × statusForm`, `KS_ARCH_COUNT = 8`)**: `stale` adds a base ring (`drawStatusBaseRing` in Canvas 2D); `falsified` cleaves the upper part along a tilted plane at `FALSIFIED_CLEAVE_HEIGHT` (60%), lighting cut faces in rose and desaturating the body (`buildFalsifiedMeshVariant` on `NODE_FORM_MESHES`). Under 4px screen radius sculptures draw flat class glyphs (`ksLayerGlyph`); under 1.5px a point.

### 3.3 Edge Relations, Status Hue & Document Bundling

`resolveEdgeRelationStyle` ([`edgeStyling.ts`](../../apps/desktop/src/workbench/canvas/edgeStyling.ts)):

| Relation | Line (`widthScale`) | Mark | Color |
| :--- | :--- | :--- | :--- |
| `causes` | solid (`1.0`) | chevron at `EDGE_CHEVRON_T` (also at rest) | endpoint gradient |
| `supports` | solid, thin (`0.7`) | chevron | endpoint gradient |
| `depends_on` | dots, period `4.2` (`0.9`) | chevron | endpoint gradient |
| `links` | solid, quiet at rest (`0.5×` width, alpha `0.24`, no idle particles via `isAssociativeEdgeRelation`) | chevron when highlighted | endpoint gradient |
| `falsifies` | long dashes, period `10` (`1.0`) | cross at `EDGE_RELATION_MARK_T` | falsified rose `#F43F5E` |
| `supersedes` | long dashes, period `10` (`0.9`) | bar at `EDGE_RELATION_MARK_T` | neutral `#A1A1AA` |

- **Resting edge restraint & focus ignition (`applyRestingEdgeColorRestraint`, `RESTING_NEUTRAL_EDGE_HEX`)**: at rest in default `focus_reactive` mode, positive mainline wires draw as legible neutral architectural silver hairlines (`#D2D5DA` tint, zero idle aura, particles, terminals, or HDR bloom; `stale`/`falsified` endpoints retain a stronger joint tint and dashed negative/what-if wires compensate resting alpha), then smoothly ignite to full semantic endpoint gradients and optical pulses when hovered, selected, spotlit, or energized by a causal wave while unrelated background wires recede sharply.
- **Dash priority (`resolveEdgeWireDash`)**: negative relation dashes > what-if branch dashes > `depends_on` dots; `packet` style streams packets only when highlighted (`packetStreamAlpha` in `0.56..0.85`) so resting `packet` wires stay solid.
- **Endpoint status hue hold**: when exactly one endpoint of a positive edge is `stale` or `falsified`, `EDGE_STATUS_COLOR_HOLD` (`0.3` via `edgeColorMixAt`) confines the status hue to the nearest 30% of the wire.
- **Cross-document bundling (`groupEdgeBundles` in [`edgeBundling.ts`](../../apps/desktop/src/workbench/canvas/edgeBundling.ts), [`edgeBundleBadges.ts`](../../apps/desktop/src/workbench/canvas/edgeBundleBadges.ts))**: ≥ `EDGE_BUNDLE_MIN_SIZE` (`2`) positive mainline edges between compact document pairs share a centroid trunk (`computeEdgeBundleControls`, `EDGE_BUNDLE_PINCH`, `applyEdgeBundlePortReach2D`, `resolveBundleTrunkArchLift3D`, `finalizeEdgeBundleTrunk`) with a count pill at ≥ reduced LOD. Focusing either endpoint (`isEdgeBundleFocus`) or hovering the badge (`hoveredEdgeBundleKey`, anchored while members fan out) peels edges back onto individual routes; `full` intensity disables bundling.
- **Borderless centered edge pills**: both bundle count badges and highlighted localized relation labels (`formatEdgeRelationDisplayLabel`, keeping `supersedes` neutral instead of falsified rose) draw through `computeCenteredEdgePillLayout` and `resolveEdgePillThemeColors` as `EDGE_PILL_RADIUS` (`4px`) theme-matched knockout pills with `0` border at rest (showing a subtle `1px` hairline only on hovered bundle badges), mild zoom readability scaling (`resolveEdgePillWorldScale`), and priority overlap culling (`selectNonOverlappingEdgeRelationLabels`, yielding to active bundle badges).

### 3.4 Plugin Marks & View Token Parity

- Plugin `canvas.decorator` rings are always solid (dashes mean negative relations or what-if) and reserve status hues for actual node statuses (`resolveRiskRadarNodeDecoration`). In 3D, decorators style the caption pill border and up to `CAPTION_3D_MAX_DECORATOR_BADGES` (`2`) badges (`resolveCaption3DDecorations` in [`captionDecorations3d.ts`](../../apps/desktop/src/workbench/canvas/captionDecorations3d.ts)), never the sculpture base (which means `stale`), validated once per pass via `createNodeDecoratorResolver` ([PIT-27](../lessons/pitfalls.md)).
- Custom `canvas.view` plugins consume `CanvasViewApi.getTokens()` (`buildCanvasViewTokens` in `viewHost.ts`), keeping semantic `classes` colors, status accents, relation styles, branch palettes, and theme ink identical across built-in and plugin views.
