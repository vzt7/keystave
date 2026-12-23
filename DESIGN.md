# Editorial Obsidian — Design System

- **Entry points**: `apps/desktop/src/styles/` ([`tokens.css`](apps/desktop/src/styles/tokens.css) + per-area sheets), `apps/desktop/src/components/ui/`, [`icon.tsx`](apps/desktop/src/components/icon.tsx), [`shadcnPrimitives.ts`](apps/desktop/src/shadcnPrimitives.ts), [`icons.ts`](apps/desktop/src/icons.ts), [`menuHoverPill.ts`](apps/desktop/src/lib/menuHoverPill.ts), [`slidingIndicator.ts`](apps/desktop/src/lib/slidingIndicator.ts), `apps/desktop/src/hooks/`, [`customSelect.ts`](apps/desktop/src/workbench/toolbar/customSelect.ts), `assets/brand/`
- **Related**: React Islands & Tailwind coexistence: [`frontend-and-canvas.md`](docs/standards/frontend-and-canvas.md); canvas theme manifests: [`schemas-and-modes.md` §3](docs/standards/schemas-and-modes.md#3-canvas-theme-manifest-schema-1); workbench shell: [`workbench-and-editor.md`](docs/modules/workbench-and-editor.md); dock: [`timeline-and-what-if.md`](docs/modules/timeline-and-what-if.md); assistant: [`assistant.md`](docs/modules/assistant.md); CSS debt: [`watchlist.md`](docs/lessons/watchlist.md)

## Overview

Keystave's HUD (**Editorial Obsidian**) is a dark, low-contrast frame around the canvas: near-black chrome with `1px` hairline borders, shadows reserved strictly for floating surfaces, and color reserved for document tiers, node status, and the canvas (styled by canvas theme manifests, not HUD CSS). Exact token values live in [`tokens.css`](apps/desktop/src/styles/tokens.css) and its sibling stylesheets—this spec defines the visual rules those stylesheets obey.

Core traits:
- Uniform `1px` borders on all four sides; semantic state is a `4.5–6px` circular dot, never a colored left edge.
- Each dialog has one ivory primary button with dark text. Secondary actions use ghost buttons.
- Plus Jakarta Sans for UI and titles, JetBrains Mono for paths, IDs, dates, counts, and Markdown; recessed segmented controls with a sliding pill instead of colored tabs.

## Colors

### Token ladders

[`tokens.css`](apps/desktop/src/styles/tokens.css) is the single source of truth for HUD CSS variables (every `var(--name)` used without a fallback must be defined, guarded by `workbench.test.ts`):
- **Cool Editorial Obsidian chrome & floating surfaces**: near-black chrome (`--bg-*`, `--text-*`, `--border-*`) plus canonical floating popover/confirm tokens (`--surface-popover`, `--border-popover`, `--surface-well`, `--border-well`, `--surface-control`, `--border-control`, `--shadow-popover`, [PIT-49](docs/lessons/pitfalls.md)). All dialogs, popovers, confirmation cards, sidebar flat rows, and settings panels share this cool surface ladder.
- **Converged shadcn ladder**: `--background`, `--card`, `--popover`, `--border`, `--input`, `--ring`, `--primary`, and `--radius` map to Cool Editorial Obsidian via `@theme inline` in [`react-islands.css`](apps/desktop/src/styles/react-islands.css).
- **Ivory primary & legacy warm accents.** Use `--primary-foreground` on `--primary` for the main action. Warm parchment ink remains on inline CodeMirror AST pills, frontmatter badges and canvas detail card text.

### Semantic hues

- **Document tiers**: `cases/` sky `#38bdf8`, `principles/` amber `#f59e0b`, `sources/` indigo `#818cf8`.
- **Node status**: active emerald `#10b981`, stale amber `#f59e0b`, falsified rose `#f43f5e` (on the canvas, `stale`/`falsified` stay theme-invariant while active nodes take semantic class colors in [`frontend-and-canvas.md` §3.1](docs/standards/frontend-and-canvas.md#31-semantic-class-colors--2d-badges)).
- Semantic hues never color structural borders (only active `.tree-item` rows use a subtle tier tint).

## Typography

- **Families**: `--font-sans` / `--font-display` use Plus Jakarta Sans (Inter / system fallbacks, `tabular-nums`, antialiased); `--font-mono` uses JetBrains Mono. Both load via [`index.html`](apps/desktop/index.html) under CSP `font-src`. No serif is used.
- **Hierarchy**: Tight tracking on titles; muted labels without bilingual parentheticals (`文档标题`, not `文档标题 (Title)`). Mono is strictly for paths, IDs, dates, counts, code, and Markdown; dialog titles and prose stay sans.

## Layout, Elevation & Shapes

- **Shell & Dialogs**: Out-of-flow left sidebar overlay (`--sidebar-width`), real-width flex-sibling right drawer (`#ks-editor-pane`), and floating 2-layer `#aeon-scrubber-dock`. Dialogs cap by viewport percentages (`vw`/`vh`) with unboxed right-aligned footers and no stacked bordered banners. No CSS width media queries exist beyond `prefers-reduced-motion`: drawer caps ([`workbench-and-editor.md` §4.1](docs/modules/workbench-and-editor.md#41-layout-width-cap--state-machine)) and toolbar density ([`canvas-engine.md` §3](docs/modules/canvas-engine.md#3-toolbar-views-layouts--territories)) are measured in JS.
- **Elevation**: Docked chrome stays flat with hairline dividers; inputs and segmented tracks sit in recessed wells (`--surface-well`); drop shadows belong strictly to floating surfaces (peeking sidebar, open dock, menus, popovers, dialogs). Z-index layering keeps `#ks-react-portal` (`--z-react-portal`) above menus/autocomplete and `#ks-hud-tooltip` topmost.
- **Shapes & Scrollbars**: Discrete small-radius scale—`4px` micro-pills/badges, `5px` segmented tabs/sliders, `6px` HUD buttons/cards/menu items/chips, `8px` dialog inputs/buttons/tracks, `10px` menus/user bubbles, `14px` dialogs, `50%` circular dots (`4.5–6px`), and `0` square corners on `#ks-editor-pane`. Text chips and badges never use `99px` or `999px` stadium pills. Scrollable containers use flush edge-hugging `4px` `*::-webkit-scrollbar*` thumbs in [`tokens.css`](apps/desktop/src/styles/tokens.css), with standard `scrollbar-width`/`scrollbar-color` gated strictly inside `@supports not selector(::-webkit-scrollbar)` ([PIT-51](docs/lessons/pitfalls.md)).

## Brand & Icons

- **Wordmark & App Icons**:
  - `KEYSTAVE` wordmark uses Optima Bold SVG path outlines (`brandWordmark` in [`icons.ts`](apps/desktop/src/icons.ts), rendered in `#brand-logo` via `currentColor`; exports in [`keystave-wordmark-dark.svg`](assets/brand/keystave-wordmark-dark.svg) and [`keystave-wordmark-light.svg`](assets/brand/keystave-wordmark-light.svg)).
  - README hero banner ([`keystave-banner.svg`](assets/brand/keystave-banner.svg)) is a pure-vector Editorial Obsidian SVG with zero external font or raster dependencies.
  - App, Dock, and tray icons use the stacked `KEY / STAVE` mark ([`Keystave.icon`](apps/desktop/src-tauri/icons/Keystave.icon)), generated across platforms by [`build-macos-icon.py`](scripts/build-macos-icon.py) into `src-tauri/icons/` and `brand_icon_bitmaps.rs`.
- **Icons**: Monochrome MingCute stroke SVGs in [`icons.ts`](apps/desktop/src/icons.ts) rendered in React exclusively via `<Icon>` ([`icon.tsx`](apps/desktop/src/components/icon.tsx))—never `lucide-react` and never emoji. Compact full-color flat-vector brand SVGs are reserved strictly for native OS / external-open app targets and the unified AI agent & model-provider brand registry ([`sync-brand-logos.mjs`](apps/desktop/scripts/sync-brand-logos.mjs) → [`brandLogos.generated.ts`](apps/desktop/src/workbench/ui/brandLogos.generated.ts) → [`AgentBrandLogo.tsx`](apps/desktop/src/workbench/ui/AgentBrandLogo.tsx), synced from `@lobehub/icons-static-svg` with instance-scoped SVG `<defs>` IDs and zero HTML injection).

## Components

### Primitives

- Migrated React surfaces use Base UI primitives (`style: base-nova`) in [`apps/desktop/src/components/ui/`](apps/desktop/src/components/ui), themed from `tokens.css` with all popups portaled into `#ks-react-portal` ([`frontend-and-canvas.md` §2](docs/standards/frontend-and-canvas.md#2-react-islands--tailwind-v4-coexistence)).
- Legacy/plugin DOM helpers live in [`shadcnPrimitives.ts`](apps/desktop/src/shadcnPrimitives.ts) (`data-slot` markup mirroring the same token ladder).

### Chips, badges & flat rows

- Every chip, tag, status badge, and AST pill uses a uniform `1px` 4-sided border, no tinted fill, and a `4.5–5px` circular dot for status.
- Flat sidebar rows (`.entity-chip`, `.chronicle-node-item`, `.mutation-card`) sit transparent at rest and elevate cleanly on hover/active without nested sub-boxes. Sidebar extraction controls (`#sidebar-batch-extract-btn` without duplicate counts, `.tree-extract-action-btn`) use the borderless `extractNodes` (`mgc_workflow_line`) icon with restrained indigo hover tint ([PIT-49](docs/lessons/pitfalls.md)).
- Short-identifier chips stay single-line with `text-overflow: ellipsis` paired with `#ks-hud-tooltip` (structured `card` tooltips support `data-interactive` hover-bridge navigation to documents and `@source` citations). Multi-line status/metadata rows flow as inline-block text with leading inline icons.

### Buttons, dialogs & segmented controls

- **Buttons**: One ivory primary CTA (`.ks-modal-submit-btn`) per dialog, ghost secondary, borderless `×` close (no boxed "Esc" button), borderless zoom readout (`#canvas-zoom-label`), and minimal top canvas HUD pills (`#ks-jump-return-pill`, `#ks-entity-filter-pill`).
- **Button hover.** Ivory buttons darken from `--primary` to `--primary-hover`. Neutral dark buttons brighten to `--surface-control-hover`. Use the same tokens in Base UI and legacy CSS.
- **Agent confirmations.** The [quick confirmation](apps/desktop/src/workbench/ui/AgentLaunchpadIsland.tsx) uses a fixed Base UI positioner anchored to the invoking button. It follows the button during resize, leaves 12px at viewport edges and scrolls vertically when space is tight.
- **Dialogs**: Cool obsidian Base UI `Dialog` shell with unboxed footers, zero filler subtitles, and never native `alert`/`confirm`/`prompt`. Settings uses a fluid left-rail navigation shell (`clamp()`-scaled across screen sizes) with a vertical sliding indicator, borderless hover-illuminated rows with right-aligned controls (including the zoom stepper), ghost inline actions, compact horizontal theme swatches, progressive disclosure for Mode Library & plugin capabilities, single-client MCP tabs, and a row-aligned Models tab with an inline master switch and unified combobox well; Create Project pairs a clickable folder-inspection well with a 4-tab scenario grid.
  - The standard dialog overlay blurs the workspace by 10px. The legacy plugin fallback (`.ks-modal-backdrop`) uses 12px.
- **Segmented controls & tabs**: Recessed wells (or frameless docked chrome strips `#drawer-view-seg` and `#bottom-dock-tabs` so borders never crowd bar hairlines) with a `translate3d` sliding pill (`[data-slot="tab-slider"]` / `.ks-tab-slider`). Dynamic, vertical, and wrapping tablists (`role="tablist"`) share [`slidingIndicator.ts`](apps/desktop/src/lib/slidingIndicator.ts) (`attachSlidingTabIndicator` / `useSlidingTabIndicator`, also built into [`tabs.tsx`](apps/desktop/src/components/ui/tabs.tsx)), snapping silently on first reveal and re-measuring via `ResizeObserver`; guarded by `reactHouseRules.test.ts`.

### Assistant panel

[`agent.css`](apps/desktop/src/styles/agent.css) styles `#agent-panel-view` in the cool dialog family with a spacious reading scale: filled borderless user bubbles (`.ap-bubble`), boxless assistant replies, borderless wells for thinking and tool traces, bordered `.ap-card` reserved solely for action/result cards, circular status dots, and empty-state welcome content with single-column hairline suggestion rows inside a centered `max-width: 680px` reading column across both docked and full-stage views.

### Inputs

Dialog inputs and textareas sit in recessed `--surface-well` / `--border-well` controls; path-prefixed inputs use a unified `.ks-input-affix-wrap` well instead of separate floating path pills.

### Selects and menus

- **Native baseline ([PIT-04](docs/lessons/pitfalls.md))**: Styled `<select>` uses `appearance: none`, an inset SVG chevron, and right padding clearing the glyph.
- **Custom & Base UI selects**: Migrated dialogs/settings use Base UI `Select`; legacy `#project-select` upgrades via [`customSelect.ts`](apps/desktop/src/workbench/toolbar/customSelect.ts) into `#ks-custom-select-portal` on `document.body` (call `refreshAllCustomSelects()` after programmatic option updates).
- **Menus & hover pill ([PIT-13](docs/lessons/pitfalls.md))**: Floating menus and listboxes (`role="menu"` / `role="listbox"`, excluding `data-hover-pill="exempt"` card grids) share `--surface-popover` / `--border-popover` (`10px` radius) with `6px` items that never shift on hover. [`menuHoverPill.ts`](apps/desktop/src/lib/menuHoverPill.ts) (`useMenuHoverPill`) is the single engine across Base UI `Select`/`DropdownMenu`, toolbar droplists (including `#scope-droplist-menu` doc lists), `#project-select`, conversation/model/composer/CodeMirror/timeline/context menus—snapping on open and re-entry from hidden, gliding across dividers and clamped scroll viewports, syncing keyboard highlight/focus, and morphing `[data-tone="danger"]` (`reactHouseRules.test.ts`).

### Spatial workbench panels

- **Node hover peek & floating inspector (`#ks-canvas-node-detail-host`, [`node-detail.css`](apps/desktop/src/styles/node-detail.css))**: Frosted obsidian cards with uniform 4-sided borders, `border-right` column divider (zero `border-left`/gradients), selectable body copy, and mono metadata.
- **Document drawer (`#ks-editor-pane`)**: Flat `--bg-drawer` surface with square corners, subtle resize-grip pill, opaque flush-left `.cm-gutters` ([PIT-11](docs/lessons/pitfalls.md)), and borderless-at-rest provenance chips in `.source-manuscript-bar`.
- **Dock, board & onboarding**: Flat cool surfaces in Risk Radar; solid gradient-free `#aeon-scrubber-dock`; Causal Board ([`board-view.css`](apps/desktop/src/styles/board-view.css)) with sliding tab/filter pills, frosted command strip, column jump rail, inline DnD drop banners & drag guide, multi-select floating bar, `6px` cards, 4-sided hairlines, and dimmed strikethrough falsified cards; fullscreen architectural split onboarding ([`onboarding.css`](apps/desktop/src/styles/onboarding.css)).

## Motion

### Easing and durations

- [`tokens.css`](apps/desktop/src/styles/tokens.css) owns the canonical HUD motion and indicator tokens: `--ease-spatial` (`cubic-bezier(0.22, 1, 0.36, 1)`) for sliders (`--dur-tab-slider: 220ms`), hover pills (`--dur-hover-pill: 180ms`), menus, modals, and drawer width; `--ease-spring` (`cubic-bezier(0.16, 1, 0.3, 1)`) for larger layout moves (sidebar, stage margins, dock); `--dur-interactive` (`140ms ease`) for per-row color/border/shadow fades (`--surface-hover-pill`, `--border-hover-pill`, `--surface-active-wash`, `--border-active-wash`). Canvas motion lives in [`canvas-engine.md`](docs/modules/canvas-engine.md) §2 & §4.
- **3-tier interactive transition boundary**: (1) mutually exclusive `role="tablist"` / segmented / rail controls use `[data-slot="tab-slider"]`; (2) floating `role="menu"` / `role="listbox"` overlays use `[data-has-hover-pill="true"]` + `[data-slot="menu-hover-pill"]`; (3) persistent long lists, trees, settings rows, and card grids skip hover pills and use uniform `--dur-interactive` per-row transitions with transparent resting inset shadows ([PIT-07](docs/lessons/pitfalls.md)).

### What to animate

1. Animate `transform` (`translate3d`, `scale`, `rotate`) and `opacity` only; menu items never shift on hover.
2. Collapse vertical space via a single-child CSS grid (`grid-template-rows: 0fr ⇄ 1fr` + opacity, `min-height: 0; overflow: hidden`).
3. `#ks-editor-pane` is the sole width transition (`0px ⇄ var(--drawer-w) ⇄ preview`, staying right-anchored with `flex: 0 0 auto` and `margin-left: 0`); its `.drawer-head` and `.drawer-full-body` use `width: 100%; min-width: calc(var(--drawer-w, 560px) - 1px);` (accounting for the `1px` `border-left`) so prose never re-wraps mid-transition, stage switches never flash or leave gaps, and right-edge scrollbars stay unclipped ([PIT-06](docs/lessons/pitfalls.md), [PIT-51](docs/lessons/pitfalls.md), [PIT-52](docs/lessons/pitfalls.md)).

The first onboarding step groups the three choices in one list with detected external clients below. Hover fades the background, icon and ring without moving text. Selection fades the raised surface between rows and [scatters the radio dot](apps/desktop/src/workbench/ui/useOnboardingTrackMotion.ts) into particles that converge on the new selection. Quick changes redirect the moving particles. Reduced motion switches rows immediately.

The onboarding summary uses a [dot wave](apps/desktop/src/workbench/ui/onboardingWave.ts) between the logos. A single sweep settles into a slow ripple. The wave is continuous and mint when [all selected connections are verified](docs/modules/assistant.md). Otherwise it is gray with a gap in the middle. Leaving the summary or hiding the document stops playback. Reduced motion shows a still frame.

The [empty canvas guide](apps/desktop/src/workbench/ui/CanvasEmptyIsland.tsx) centers a lavender dot wave in the visible space between panels. Staggered columns lift by 3px and brighten over a 5.1s loop using CSS transforms and opacity. Reduced motion leaves the dots static.

### Copy feedback

- In a persistent button, use [CopyFeedback and useCopyFeedback](apps/desktop/src/workbench/ui/CopyFeedback.tsx) with a stable key for the current target. Use `CopyMark` alone when the ID must stay visible. The label and check inherit the button’s current text color. Keep its background and border colors unchanged. The check draws in place over 310ms and resets after 1.6s. Reduced motion switches instantly.
- Show success only after [writeClipboardText](apps/desktop/src/workbench/core/clipboard.ts) succeeds. On failure select the source or show the attempted text in `CopyFallback`. Keep the action available for retry. Reserve toasts for menus that close.

### Shadow transitions

Fading shadows must declare the exact same shadow list (count, order, `inset` positions) in both states with alpha `0` at rest; never transition to/from `box-shadow: none` when an `inset` entry is present ([PIT-07](docs/lessons/pitfalls.md)).

### Reduced motion

`prefers-reduced-motion: reduce` globally zeroes `--dur-hover-pill` / `--dur-tab-slider` and disables transitions on `[data-slot="tab-slider"]`, `[data-slot="menu-hover-pill"]`, `.ks-tab-slider`, and `.ks-menu-hover-pill` in [`tokens.css`](apps/desktop/src/styles/tokens.css), alongside panel/decorative animation overrides in [`agent.css`](apps/desktop/src/styles/agent.css), [`onboarding.css`](apps/desktop/src/styles/onboarding.css), [`node-detail.css`](apps/desktop/src/styles/node-detail.css), [`board-view.css`](apps/desktop/src/styles/board-view.css), [`settings.css`](apps/desktop/src/styles/settings.css), and [`modals-and-plugins.css`](apps/desktop/src/styles/modals-and-plugins.css).

## Do's and Don'ts

- **Do**: uniform `1px` 4-sided borders + `4.5–5px` dots on chips/badges/pills; prefer [`tokens.css`](apps/desktop/src/styles/tokens.css) variables over literal hex colors; one ivory primary CTA per dialog; borderless hover-illuminated settings rows; tier dots (`cases` sky, `principles` amber, `sources` indigo); opaque flush-left CodeMirror gutter.
- **Don't**: never use left-border highlights (`border-left` / `border-s`), nested bordered cards or boxed banners inside dialogs, `99px`/`999px` stadium pills, tinted chip fills, semantic hues on structural borders, gradients in `#aeon-scrubber-dock`, emoji, native prompts, or icons outside [`icons.ts`](apps/desktop/src/icons.ts) (`lucide-react` included).
