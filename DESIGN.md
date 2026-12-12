---
version: alpha
name: keystave-editorial-obsidian
description: Dark workbench HUD for Keystave. Near-black chrome with 1px hairline borders and no left-border highlights, an ivory primary action, and semantic hues kept for document tiers, node status dots and the canvas. Values mirror apps/desktop/src/styles/tokens.css and the component CSS next to it.

colors:
  # Chrome variables (tokens.css): page, ribbon, sidebar, drawer, HUD text and hairlines
  bg-app: "#08080a"
  bg-sidebar: "#0b0b0e"
  bg-pane: "#0d0d11"
  bg-drawer: "#0d0d12"
  bg-hover: "rgba(255, 255, 255, 0.048)"
  text-primary: "#f4f4f6"
  text-secondary: "#a1a1aa"
  text-muted: "#71717a"
  text-faint: "#52525b"
  border-hairline: "rgba(255, 255, 255, 0.055)"
  border-strong: "rgba(255, 255, 255, 0.12)"
  # Dialog & popover family (tokens.css + modals-and-plugins.css, settings.css, agent.css, drawer-editor.css)
  dialog-surface: "#0b0b0e"
  dialog-border: "#1f1f27"
  dialog-divider: "#1c1c23"
  dialog-ink: "#f4f4f8"
  dialog-muted: "#9696a3"
  dialog-faint: "#70707c"
  dialog-hover: "#16161e"
  popover-surface: "#0d0d12"
  popover-border: "#23232c"
  well: "#060608"
  well-border: "#1e1e26"
  well-border-active: "#30303d"
  control-surface: "#111117"
  control-border: "#24242f"
  slider: "#14141a"
  slider-border: "#282833"
  # Ivory primary & legacy warm HUD accents (detail card ink, CodeMirror pills, toasts)
  primary: "#faf9f5"
  primary-active: "#e8e0d2"
  on-primary: "#141413"
  ink: "#faf9f5"
  body: "#d4d2ca"
  muted: "#a09d96"
  muted-soft: "#6c6a64"
  surface-input: "#060608"
  surface-dark: "#141413"
  surface-dark-elevated: "#1c1b19"
  surface-card: "#242320"
  hairline: "#262522"
  hairline-strong: "#363430"
  # Semantic hues
  tier-case: "#38bdf8"
  tier-principle: "#f59e0b"
  tier-source: "#818cf8"
  success: "#10b981"
  warning: "#f59e0b"
  error: "#f43f5e"
  coral: "#cc785c"

typography:
  display:
    fontFamily: "Plus Jakarta Sans, Inter, -apple-system, BlinkMacSystemFont, SF Pro Display, PingFang SC, sans-serif"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 1.32
    letterSpacing: -0.02em
  dialog-title:
    fontFamily: "Plus Jakarta Sans, Inter, -apple-system, BlinkMacSystemFont, SF Pro Display, PingFang SC, sans-serif"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: -0.2px
  dialog-subtitle:
    fontFamily: "Plus Jakarta Sans, Inter, -apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, Hiragino Sans GB, sans-serif"
    fontSize: 12.5px
    fontWeight: 400
    lineHeight: 1.5
  settings-title:
    fontFamily: "Plus Jakarta Sans, Inter, -apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, Hiragino Sans GB, sans-serif"
    fontSize: 13.5px
    fontWeight: 550
  body:
    fontFamily: "Plus Jakarta Sans, Inter, -apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, Hiragino Sans GB, sans-serif"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: -0.011em
  input:
    fontFamily: "Plus Jakarta Sans, Inter, -apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, Hiragino Sans GB, sans-serif"
    fontSize: 13.5px
    fontWeight: 400
  label:
    fontFamily: "Plus Jakarta Sans, Inter, -apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, Hiragino Sans GB, sans-serif"
    fontSize: 12px
    fontWeight: 500
  control:
    fontFamily: "Plus Jakarta Sans, Inter, -apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, Hiragino Sans GB, sans-serif"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.35
  button:
    fontFamily: "Plus Jakarta Sans, Inter, -apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, Hiragino Sans GB, sans-serif"
    fontSize: 12px
    fontWeight: 600
  section-header:
    fontFamily: "Plus Jakarta Sans, Inter, -apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, Hiragino Sans GB, sans-serif"
    fontSize: 11px
    fontWeight: 600
    letterSpacing: 0.05em
    textTransform: uppercase
  editor:
    fontFamily: "JetBrains Mono, SF Mono, ui-monospace, SFMono-Regular, Menlo, Monaco, monospace"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.74
  mono-pill:
    fontFamily: "JetBrains Mono, SF Mono, ui-monospace, SFMono-Regular, Menlo, Monaco, monospace"
    fontSize: 11px
    fontWeight: 400

rounded:
  xs: 4px
  tab: 5px
  sm: 6px
  md: 8px
  menu: 10px
  xl: 14px
  dot: 50%

spacing:
  modal-padding: 20px 22px
  modal-gap: 15px
  field-gap: 6px
  settings-gutter: 26px
  settings-group-gap: 26px

components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: 7px 15px
  button-primary-hover:
    backgroundColor: "{colors.primary-active}"
    textColor: "{colors.on-primary}"
  button-ghost:
    backgroundColor: transparent
    textColor: "{colors.dialog-muted}"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    padding: 7px 13px
  button-hud:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.text-secondary}"
    typography: "{typography.control}"
    rounded: "{rounded.sm}"
    padding: 4.5px 9px
  button-icon-close:
    backgroundColor: transparent
    textColor: "{colors.dialog-faint}"
    rounded: "{rounded.sm}"
    size: 28px
  sidebar-action-button:
    backgroundColor: transparent
    textColor: "{colors.text-secondary}"
    typography: "{typography.control}"
    rounded: "{rounded.sm}"
    padding: 5px 8px
    minHeight: 28px
  modal-card:
    backgroundColor: "{colors.dialog-surface}"
    textColor: "{colors.dialog-ink}"
    typography: "{typography.dialog-title}"
    rounded: "{rounded.xl}"
    padding: "{spacing.modal-padding}"
    width: min(560px, 94vw)
  settings-row:
    backgroundColor: transparent
    textColor: "{colors.dialog-ink}"
    typography: "{typography.settings-title}"
    padding: 9px 12px
  segmented-track:
    backgroundColor: "{colors.well}"
    rounded: "{rounded.md}"
    padding: 3px
  segmented-slider:
    backgroundColor: "{colors.slider}"
    rounded: "{rounded.sm}"
  segmented-tab:
    backgroundColor: transparent
    textColor: "{colors.dialog-muted}"
    rounded: "{rounded.sm}"
    padding: 7px 12px
  text-input:
    backgroundColor: "{colors.well}"
    textColor: "{colors.dialog-ink}"
    typography: "{typography.input}"
    rounded: "{rounded.md}"
    padding: 8.5px 11px
  text-input-focused:
    backgroundColor: "#0c0c10"
    textColor: "{colors.dialog-ink}"
  input-affix-group:
    backgroundColor: "{colors.well}"
    textColor: "{colors.dialog-ink}"
    rounded: "{rounded.md}"
  pill:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.text-secondary}"
    typography: "{typography.mono-pill}"
    rounded: "{rounded.xs}"
  settings-chip:
    backgroundColor: "#0e0e13"
    textColor: "#d4d4df"
    rounded: "{rounded.sm}"
    padding: 4px 9px
  menu:
    backgroundColor: "{colors.popover-surface}"
    rounded: "{rounded.menu}"
    padding: 5px
  menu-hover-pill:
    backgroundColor: "#181820"
    rounded: "{rounded.sm}"
  select-portal:
    backgroundColor: "#0d0d12"
    rounded: "{rounded.menu}"
    padding: 5px
  doc-drawer:
    backgroundColor: "{colors.bg-drawer}"
    textColor: "{colors.text-primary}"
    rounded: 0px
  timeline-dock:
    backgroundColor: "#08080b"
    height: 36px
    panelHeight: 66px
---

## Overview

Keystave's HUD (**Editorial Obsidian**) is a dark, low-contrast frame around the canvas: near-black chrome with 1px hairline borders, shadows reserved for floating surfaces, and color reserved for document tiers, node status, and the canvas (styled by canvas themes in [`schemas-and-modes.md`](docs/standards/schemas-and-modes.md), not CSS).

Owns [`apps/desktop/src/styles/`](apps/desktop/src/styles) ([`tokens.css`](apps/desktop/src/styles/tokens.css) + per-area sheets), [`src/components/ui/`](apps/desktop/src/components/ui), [`icon.tsx`](apps/desktop/src/components/icon.tsx), [`shadcnPrimitives.ts`](apps/desktop/src/shadcnPrimitives.ts), [`icons.ts`](apps/desktop/src/icons.ts), [`menuHoverPill.ts`](apps/desktop/src/lib/menuHoverPill.ts), and [`customSelect.ts`](apps/desktop/src/workbench/toolbar/customSelect.ts). Behavior lives in [`workbench-and-editor.md`](docs/modules/workbench-and-editor.md), [`timeline-and-what-if.md`](docs/modules/timeline-and-what-if.md), [`assistant.md`](docs/modules/assistant.md), and [`canvas-engine.md`](docs/modules/canvas-engine.md).

Key traits:
- Uniform 1px borders on all four sides; semantic state is a 4.5–6px circular dot, never a colored left edge.
- One ivory primary button (`#faf9f5` on `#141413` ink) per dialog; secondary actions are ghost buttons.
- Plus Jakarta Sans for UI and titles, JetBrains Mono for paths, ids, dates and Markdown; recessed segmented controls with a sliding pill instead of colored tabs.

## Colors

### Token ladders

[`tokens.css`](apps/desktop/src/styles/tokens.css) defines `:root` variables:

- **Chrome & floating surface variables** (`--bg-*`, `--text-*`, `--border-*`, `--surface-popover`, `--border-popover`, `--surface-well`, `--border-well`, `--surface-control`, `--border-control`, `--shadow-popover`, `--font-*`, `--fs-*`, `--ease-*`): cool near-blacks, zinc text, and white-alpha/slate hairlines for docked chrome, recessed wells, and all floating popovers/confirm cards ([PIT-49](docs/lessons/pitfalls.md)).
- **shadcn ladder** (`--background: #0b0b0e`, `--card: #0d0d12`, `--popover: #0d0d12`, `--secondary: #14141a`, `--muted: #060608`, `--accent: #181820`, `--border: #1f1f27`, `--input: #060608`, `--ring: #30303d`, `--primary: #faf9f5`, `--radius: 8px`): converged onto Cool Editorial Obsidian and mapped by `@theme inline` in [`react-islands.css`](apps/desktop/src/styles/react-islands.css).

Every `var(--name)` without a fallback must be defined (`workbench.test.ts` guards this). Component CSS follows the Cool Editorial Obsidian surface ladder (see front matter):
- **Dialog & popover family** (cool): `.ks-modal-card`, `DialogContent`, `PopoverContent`, `.source-extract-confirm-popover`, `#agent-quick-confirm-popover`, `.whatif-confirm-popover`, `.timeline-hover-popover`, `.ks-system-tray-popover`, `.canvas-help-popover`, settings, assistant, and full-stage overlays. Dialogs use `#0b0b0e` / `#1f1f27`; popovers use `--surface-popover` (`#0d0d12`) / `--border-popover` (`#23232c`) / `--shadow-popover`; wells use `--surface-well` (`#060608`) / `--border-well` (`#1e1e26`); text uses `#f4f4f8` / `#9696a3` / `#70707c`.
- **Cool workbench surfaces**: flat sidebar rows (`.tree-item`, `.entity-chip`, `.chronicle-node-item`, `.mutation-card`), overview cards, plugin dock/audit panels, and `.source-manuscript-bar` use `#0a0a0e`–`#0d0d12` / `#1e1e26` surfaces and `#181820` active elevation; folder create icons (`.tree-inline-action-btn`) stay monochrome at rest, while `#sidebar-batch-extract-btn` (always visible on `sources/` without a competing count) and single-file `.tree-extract-action-btn` share the `extractNodes` (`mgc_workflow_line`, `10.5px`) icon as borderless, softly tinted `sources/` indigo buttons (`#9aa7f5` → `#c7d2fe`).
- **Legacy warm accents**: inline CodeMirror AST pills (`.cm-ks-pill`), frontmatter tags (`.obs-status-badge`, `.obs-tag-pill`), and canvas card ink retain warm parchment-ivory contrast (`#faf9f5` / `#d4d2ca`).
- The ivory primary (`#faf9f5`, active `#e8e0d2`, ink `#141413`) is shared across all dialogs and confirm popovers.

### Semantic hues

- **Document tiers**: `cases/` sky `#38bdf8`, `principles/` amber `#f59e0b`, `sources/` indigo `#818cf8` (dots, tree icons, create-doc kind dot, active tree row tint).
- **Node status**: active emerald `#10b981`, stale amber `#f59e0b`, falsified rose `#f43f5e`. On canvas, stale/falsified are theme-invariant and active nodes take class colors ([`frontend-and-canvas.md`](docs/standards/frontend-and-canvas.md) §3.1).
- **Coral** `#cc785c` is used only on assistant suggestion-row icon hover.
- Hues never color structural borders; only active `.tree-item` rows use ~6% tier tint.

## Typography

### Font families

`--font-sans` / `--font-display` use Plus Jakarta Sans (with Inter / system fallbacks); `--font-mono` uses JetBrains Mono. Both load via Google Fonts in [`index.html`](apps/desktop/index.html) (allowed by CSP `font-src`). No serif is used. `body` sets `--font-sans`, `--fs-sm` (13px), line-height 1.5, letter-spacing `-0.011em`, `tabular-nums`, and antialiased smoothing.

### Scale

`--fs-2xs` 11px · `--fs-xs` 12px · `--fs-sm` 13px · `--fs-base` 14px · `--fs-md` 15px · `--fs-lg` 18px (dialogs also use 12.5px / 13.5px):

| Token | Size / weight | Use |
|---|---|---|
| `{typography.display}` | 18px / 600, `-0.02em` | Document title (`.obs-doc-title`) |
| `{typography.dialog-title}` | 16px / 600, `-0.2px` | `.ks-modal-title` |
| `{typography.dialog-subtitle}` | 12.5px / 400 | `.ks-modal-subtitle` |
| `{typography.settings-title}` | 13.5px / 550 | `.ks-settings-title` |
| `{typography.input}` | 13.5px / 400 | Dialog inputs and textareas |
| `{typography.label}` | 12px / 500 | `.ks-form-field` labels |
| `{typography.control}` | 12px / 500 | HUD buttons, menus, ghost buttons |
| `{typography.button}` | 12px / 600 | Primary button |
| `{typography.section-header}` | 11px / 600, uppercase | Sidebar section headers |
| `{typography.editor}` | 13px mono, 1.74 | CodeMirror editor |
| `{typography.mono-pill}` | 11px mono | Pills, hints, status/tag badges |

### Principles
- Titles use tight tracking; labels stay 12px muted without bilingual parentheticals (`文档标题`, not `文档标题 (Title)`).
- Mono is for paths, ids, dates, counts, code, and Markdown; dialog titles and prose stay sans.

## Layout

### Shell

- **Top bar** (`.ks-topbar`): 44px on `#08080a`; macOS traffic lights span x 18–78px with an 84px left inset starting the wordmark at 96px.
- **Ribbon** (`.ks-ribbon`): 44px column; 30px icon buttons, 6px radius, 15.5px glyphs.
- **Left sidebar** (`.ks-sidebar`): out-of-flow overlay (`--sidebar-width` 248px, 180–420px; [`workbench-and-editor.md`](docs/modules/workbench-and-editor.md) §2.2).
- **Right drawer** (`#ks-editor-pane`) & **Bottom dock** (`#aeon-scrubber-dock`): flex sibling drawer ([`workbench-and-editor.md`](docs/modules/workbench-and-editor.md) §4.1) and 36px/66px dock ([`timeline-and-what-if.md`](docs/modules/timeline-and-what-if.md) §2).

### Dialog sizes & density

| Dialog | Size | Padding |
|---|---|---|
| `.ks-modal-card` (default) | `min(560px, 94vw)` | `20px 22px`, 15px gap |
| `#create-project-modal` | `min(700px, 94vw)`, max `90vh` | `22px 26px 20px`, 18px gap |
| `#ks-settings-modal` | `min(880px, 94vw)` × `min(710px, 88vh)` | 26px shared gutter |

Labels sit 6px above inputs; dialog footers stay unboxed and right-aligned. Density comes from removing boxes (one recessed segmented control + one-line subtitle, no stacked bordered banners). No CSS width breakpoints exist beyond `prefers-reduced-motion`: drawer caps ([`workbench-and-editor.md`](docs/modules/workbench-and-editor.md) §4.1) and toolbar density ([`canvas-engine.md`](docs/modules/canvas-engine.md) §3) are measured in JS, and dialogs cap at `94vw` / `90vh`.

## Elevation & Depth

| Level | Treatment | Use |
|---|---|---|
| Canvas floor | Theme ground ([`schemas-and-modes.md`](docs/standards/schemas-and-modes.md)) | 2D / 2.5D / 3D canvas |
| Docked chrome | Flat fill, `--border-hairline` dividers | Top bar, ribbon, pinned sidebar, drawer, dock (`#08080b`) |
| Recessed well | `#060608` + 1px `#1e1e26` (`#1c1c23` tracks) | Inputs, affix wells, segmented tracks |
| Floating panel | Sidebar peek `20px 0 48px rgba(0,0,0,0.78), 4px 0 14px rgba(0,0,0,0.45)`; overview `0 24px 56px rgba(0,0,0,0.78), inset 0 -1px 0 rgba(255,255,255,0.05)`; dock `0 -14px 34px rgba(0,0,0,0.62)` | Peeking sidebar, overview drawer, open dock |
| Menu | `0 20px 52px rgba(0,0,0,0.85)` + `inset 0 1px 0 rgba(255,255,255,0.05)`; portal adds `0 4px 12px rgba(0,0,0,0.55)` | Toolbar droplists, select portal |
| Dialog | Backdrop `rgba(3,3,5,0.82)` + `blur(14px)`; card `0 36px 84px rgba(0,0,0,0.88), 0 12px 32px rgba(0,0,0,0.65), inset 0 1px 0 rgba(255,255,255,0.05)` | `.ks-modal-backdrop > .ks-modal-card` |

Z-index stack: canvas node detail host 25, zoom HUD 26, bottom dock 30, floating HUD pills 44, toolbar 65, dialogs 100, toolbar droplists 110, select portal 650, autocomplete menu 680, `#ks-react-portal` (`--z-react-portal`) 700, `#ks-hud-tooltip` 750.

## Shapes

| Token | Value | Use |
|---|---|---|
| `{rounded.xs}` | 4px | Inline pills and badges in the editor, toolbar and dock; `.kbd-hint` |
| `{rounded.tab}` | 5px | Tabs and sliders of the stage toggle, drawer view switch and dock; assistant refs |
| `{rounded.sm}` | 6px | HUD buttons, tree rows, menu items and hover pill, dialog tabs and sliders, settings chips |
| `{rounded.md}` | 8px | Dialog inputs and buttons, segmented tracks, scenario and result cards, toasts; shadcn `--radius` |
| `{rounded.menu}` | 10px | Toolbar droplists, select portal, assistant user bubble |
| `{rounded.xl}` | 14px | `.ks-modal-card` |
| `{rounded.dot}` | 50% | Status and tier dots, 4.5–6px |

The right drawer has square corners (`border-radius: 0`) in both stage modes. Text chips and badges never use `99px` or `999px` stadium shapes.

## Brand & Icons

### Wordmark and app icon

- The `KEYSTAVE` wordmark is Optima Bold outlines converted to SVG paths (`viewBox="0 0 501.5 73.3"`, `brandWordmark` in [`icons.ts`](apps/desktop/src/icons.ts)), shown in `#brand-logo` (`data-brand-wordmark="optima-flared-humanist"`) at 11.5px height in `#faf9f5` through `currentColor`. Exports: [`keystave-wordmark-dark.svg`](assets/brand/keystave-wordmark-dark.svg) (`#FAF9F5`) and [`keystave-wordmark-light.svg`](assets/brand/keystave-wordmark-light.svg) (`#141413`).
- The repository README hero banner ([`keystave-banner.svg`](assets/brand/keystave-banner.svg), `1200×184`) is a fixed Editorial Obsidian (`#08080A` / `1px #1F1F27` / `8px` radius) pure-vector SVG combining a left-side organic halftone wave ribbon (feathered cleanly away from all edges), the exact Optima Bold `KEYSTAVE` wordmark path, and an outlined single-line JetBrains Mono tagline (zero external font or raster dependency).
- The app, Dock and tray icons use a stacked two-line `KEY / STAVE` wordmark ([`key-stave-stacked.svg`](apps/desktop/src-tauri/icons/Keystave.icon/Assets/key-stave-stacked.svg)) in the Icon Composer document [`Keystave.icon`](apps/desktop/src-tauri/icons/Keystave.icon). [`build-macos-icon.py`](scripts/build-macos-icon.py) builds every platform icon in `src-tauri/icons/` and the tray mask and window icon in `brand_icon_bitmaps.rs`; how the host applies them is in [`system-and-host.md`](docs/arch/system-and-host.md).

### Icons

- [`icons.ts`](apps/desktop/src/icons.ts) holds the HUD's inline SVGs: MingCute glyphs (`data-mgc`) on a 24×24 viewBox, stroked in `currentColor` at 1.7–1.8px (2px for `send`, `close` and `check`), drawn at 11–15px. They inherit the text color; native OS and external-open app badges (`finder`, `explorer`, `linuxFileManager`, `obsidian`, `typora`, `ghostty`, `warp`, `iterm2`, `terminal`, `windowsTerminal`) use compact full-color brand SVGs for immediate app recognition.
- React components render them with `<Icon name>` ([`icon.tsx`](apps/desktop/src/components/icon.tsx)), never lucide, although `components.json` names lucide as the shadcn icon library.
- No emoji in UI chrome, dialog headers or buttons.

## Components

### Primitives

[`shadcnPrimitives.ts`](apps/desktop/src/shadcnPrimitives.ts) renders shadcn-style markup for legacy and plugin code: `renderShadcnBadgeHtml`, `renderShadcnButtonHtml`, `renderShadcnCardHtml`, `renderShadcnInputHtml` and `renderShadcnSwitchHtml`, each tagged with `data-slot` (`badge`, `badge-dot`, `button`, `card`, `input`, `switch`). Its `SHADCN_EDITORIAL_OBSIDIAN_TOKENS` object mirrors the shadcn ladder for tests. A primary button gets `.ks-modal-submit-btn`, other buttons `.ks-btn`.

Generated shadcn/ui components on Base UI (style `base-nova`) live in [`src/components/ui/`](apps/desktop/src/components/ui): `badge.tsx`, `button.tsx`, `dialog.tsx`, `dropdown-menu.tsx`, `input.tsx`, `popover.tsx`, `select.tsx`, `switch.tsx`, `tabs.tsx`, `textarea.tsx`, and `toast.tsx`, themed from the shadcn ladder. Their popups mount in `#ks-react-portal`. Islands and coexistence rules: [`frontend-and-canvas.md`](docs/standards/frontend-and-canvas.md) §2.

### Chips and badges

Every chip, tag, status badge, AST pill and count follows one rule: a uniform 1px border on all four sides, no tinted fill, and semantic state as a 4.5–5px circular dot (`::before`, or `<i data-slot="badge-dot" class="ks-ui-badge-dot">`).
- **HUD pills** (warm): `#141413` fill, `#262522` border, 4px radius, mono 11px, such as `.cm-ks-pill`, `.obs-status-badge`, `.obs-tag-pill`, `.kbd-hint`.
- **Sidebar flat rows** (`.entity-chip`, `.chronicle-node-item`, `.mutation-card`, `.sidebar-settings-trigger` on `--bg-sidebar`): transparent with a `1px solid transparent` frame and `--text-secondary` ink at rest (`.entity-chip-count`, `.chronicle-doc-pill`, and `.settings-trigger-summary` drop nested boxes; `.mut-undo-btn` stays a borderless ghost until hovered); `--bg-hover` and `--border-hairline` on hover; elevated `#181820` fill with a uniform 1px `rgba(255, 255, 255, 0.16)` border and `#faf9f5` highlight when active (`.active` / `.active-diff`).
- **Settings chips & gallery cards**: `.ks-blueprint-chip`, `.ks-ui-badge`, `.ks-model-chip` (`#0e0e13` fill, `#22222b` border, 6px radius, `4px 9px`, mono 11.5px; model chip borders turn `#30303d` on hover/active with an emerald dot). `.ks-theme-card` and `.ks-mode-lib-card` share the cool `#060608` / `#1e1e26` base with `#14141a` / `#4a4a5a` active/selected states; `.ks-mode-lib-source-pill` and `.ks-theme-mode-badge` use 4px radius.
- **Avatar picker tiles** (`.ks-avatar-tile`): cool low-contrast `#0d0d11` + `rgba(255, 255, 255, 0.055)` rest state inside the `#060608` grid, stepping to `#15151d` / `#30303d` on hover and `#181822` / `rgba(250, 249, 245, 0.72)` when `.active`.
- **Assistant chips** (context chips, refs, follow-ups, source chips, model pill): transparent with a 1px `#1c1c23` / `#22222b` border, 5–6px radius.
- **Single-line ellipsis chips & instant tooltip**: short-identifier chips and links (`.ap-ref`, `.ap-source-chip`, `.ap-ctx-chip`, `.ap-followup`, `.smb-source-chip`, `.smb-link-chip`, `.source-return-btn`, `.ks-nd-location-btn`, `.ks-onb-env-chip`, `.ks-plugin-kpi-label`) stay single-line `inline-flex` with `white-space: nowrap`, inner `text-overflow: ellipsis`, and `#ks-hud-tooltip` (`data-ks-tooltip`, `data-ks-tooltip-mode`, `data-ks-tooltip-mono`) on hover/focus, rendering structured `card` layouts (status/tier badge, `#id`/dir meta, clamped body, hairline footer rows) for node/document/citation refs and `compact` pills for overflowing short chips.
  - **Interactive card navigation**: cards with navigable document or `@source` rows set `data-interactive` (`pointer-events: auto`, `HUD_TOOLTIP_HIDE_DELAY_MS` hover bridge, `.ks-ht-meta-row.is-link` button rows with trailing chevron) so users can move into the tooltip and click directly to open that location.
- **Multi-line inline status & metadata rows**: full-sentence or multi-line items (`.ap-notice`, `.smb-badge`, `.ks-nd-meta-line`, `.ks-nd-origin-hint`, `.ks-plugin-reason-row`, `.ks-onb-pillar`, `.ks-onb-status-line`) use `block`/`inline-block` with inline `margin-right` icons/dots so wrapped lines continue beneath the leading icon.

### Buttons

- **`button-primary`** (`.ks-modal-submit-btn`): `#faf9f5` / `#141413`, 1px `rgba(255,255,255,0.15)`, `7px 15px`, 8px radius, 12px/600, shadow `0 2px 8px rgba(0,0,0,0.32)` (hover `#e8e0d2` + `0 4px 12px`; press `scale(0.985)`).
- **`button-ghost`** (`.ks-modal-cancel-btn`), **`button-hud`** (`.ks-btn`), **`button-icon-close`** (`.ks-modal-close-btn`, 28×28px 15px `×` — no boxed "Esc" button), and **`sidebar-action-button`** (`.ks-sidebar-action-btn`: `#new-source-btn`, `#sidebar-chronicle-toggle-btn`, borderless, hover `#1c1b19`/`#faf9f5`, no dots) follow the front-matter tokens.
- **Zoom readout** (`#canvas-zoom-label`, `.canvas-zoom-readout`, `data-hud-action="reset-view"`): borderless mono readout that resets/fits the view on click ([`canvas-engine.md`](docs/modules/canvas-engine.md) §4), brightening to `--text-primary` on hover with a 1px `--border-strong` `:focus-visible` outline.
- **Floating canvas HUD pills** (`#ks-jump-return-pill` top-left, `#ks-entity-filter-pill` top-right): `#0e0e13` / 1px `--border-hairline` / 6px-radius chip shell at `top: 48px` (`12px` edge inset), pairing a focus/back button, 1px divider, and `11px ×` clear button (`#ks-entity-filter-pill` syncs `#ribbon-entity-filter-dot`).

### Dialogs

**`modal-card` & Base UI `Dialog`** ([`dialog.tsx`](apps/desktop/src/components/ui/dialog.tsx), [`select.tsx`](apps/desktop/src/components/ui/select.tsx), [`input.tsx`](apps/desktop/src/components/ui/input.tsx)): cool obsidian shell (`#0b0b0e`, 1px `#1f1f27`, 14px radius, `rgba(3,3,5,0.78)` `blur(12px)` backdrop, `#060608`/`#1e1e26` inputs & triggers, `#0d0d12`/`#23232c` select portal, unboxed footers, `28px` close button). Avoid filler subtitles and native prompts.

**Settings (`#ks-settings-modal`)**: single-row `.ks-settings-header` (title left, 5-tab sliding `.ks-settings-nav-track` center with `5px` `.ks-settings-nav-dot` on `about` for updates, close right, zero divider). `.ks-settings-group` separates by 26px spacing; borderless `.ks-settings-row` rows illuminate on hover (`rgba(255,255,255,0.028)`) with a `216px` select column. Canvas Theme & Mode Library merge meta + actions in `.ks-settings-group-bar`; MCP uses 2-column `.ks-mcp-grid`. Behavior: [`workbench-and-editor.md`](docs/modules/workbench-and-editor.md) §3.

**Create-project (`#create-project-modal`)**: dashed clickable `#new-proj-folder-bar` well with inline dot status (`#new-proj-detect-banner`), side-by-side `.ks-proj-identity-grid`, 4-tab sliding `.ks-proj-theme-tabs`, `.ks-proj-mode-card` (`102px`, `#08080c`→`#14141a`/`#4a4a5a`, dot-only 5-layer chain), and unboxed footer with right-aligned Cancel + primary CTA.

### Assistant panel

[`agent.css`](apps/desktop/src/styles/agent.css) styles `#agent-panel-view` in the dialog family with a spacious reading scale (`15.5px` body/user bubbles/composer, `18.5px`/`16.5px` headings, `14px` inline code/tables, `13.5px` code blocks, `12.5–13px` traces/chips/buttons). Behavior is in [`assistant.md`](docs/modules/assistant.md).
- User turns are a filled bubble (`.ap-bubble`, `#16161e`, 10px radius, no border); agent turns have no box.
- Thinking and tool traces are disclosure lines whose bodies are borderless `#08080b` wells. A result card (`.ap-card`, 1px `#1e1e26`, 8px radius) is the only bordered box in a reply: its diff is a borderless well, its tone colors only the title icon, and its actions are `.ap-card-btn` (outline, `ghost`, or ivory `primary`).
- Status is a dot (`st-active`, `st-stale`, `st-falsified`) or an icon color. Empty-state suggestions are hairline rows. Selectors must match what `agentRender.ts`, `AgentLaunchpadIsland.tsx`, `AgentActivityAndMenuIsland.tsx`, and `AgentComposerChromeIsland.tsx` emit.

### Segmented controls

- **Dialog switches** (`.ks-settings-nav-track`, `.ks-proj-theme-tabs`, `.ks-byok-scope-switcher`, `.ks-byok-provider-cards`): `#060608` track (`1px #1c1c23`, 8px radius, 3px padding; 4px in `.ks-byok-provider-cards`), `#14141a` slider (`1px #282833`, 6px radius, `0 2px 8px rgba(0,0,0,0.5)`), and `7px 12px` tabs (`#9696a3` → hover `#d4d4df` → active `#f4f4f8`, never colored borders).
- **HUD switches**: `.stage-mode-segmented` uses a compact 28px recessed `#060608` track (`1px` `--border-hairline`) with a borderless `#181820` 5px-radius slider (22px tabs), while `#agent-quick-provider-row` and `#agent-hijack-tool-tabs` keep recessed tracks; tight docked chrome strips (`#drawer-view-seg` and `#agent-subview-seg` at 26px with `#181820` sliders, `#bottom-dock-tabs` at 24px with a `#121218` slider) sit frameless directly on the bar header so outer borders never crowd the strip hairlines.
- **Motion (`translate3d`, `cubic-bezier(0.22, 1, 0.36, 1)`, `0.24s`)**:
  - Equal-width tabs step by attribute: `data-byok-scope-view="project"` and `data-active-provider-preset` translate by `calc(100% + 4px)` / `calc(200% + 8px)`; `data-active-settings-tab`, `data-active-theme-tab`, `data-active-stage-tab`, and `data-active-quick-provider` step in multiples of `100%`.
  - Variable-width tabs measure active button geometry (`computeDrawerSegSliderStyle`, `syncDrawerViewSegSlider`, `syncAgentSubviewSlider`, `syncBottomDockTabSlider`) via `--seg-slider-x/w`, `--subview-slider-x/w`, and `--dock-slider-x/w`; dock panels enter via `@keyframes ksDockHorizontalSwitchIn` (`6px` → `0`, `0.2s`).

### Inputs

- **`text-input`** (`.ks-form-field > input / select / textarea`): `#060608`, `1px #1e1e26`, `#f4f4f8` 13.5px (placeholder `#6c6a64`), 8px radius, `8.5px 11px`; focus sets `#0c0c10`, `#30303d` border, and `3px rgba(244,244,248,0.06)` halo. Textareas are ≥ 76px tall (`line-height: 1.6`).
- **`input-affix-group`** (`.ks-input-affix-wrap`): unified well holding path prefix `#new-doc-path-prefix`, borderless `#new-doc-slug` (mono 12.5px), and `.md` suffix (mono 12px `#70707c` on 2% white wash, `1px #1c1c23` dividers; focus matches `text-input`, no floating path pill).

### Selects and menus

- **Native baseline** ([PIT-04](docs/lessons/pitfalls.md)): styled `<select>` uses `appearance: none`, SVG chevron 9–11px from right, `padding-right: 28–34px`.
- **`custom-select`** (`.ks-custom-select`, `.ks-custom-select-btn`, `.ks-custom-select-portal`): `initCustomSelectsAndMenuHoverTransitions` upgrades legacy `#project-select` via `upgradeSelectToCustomSelect` ([`customSelect.ts`](apps/desktop/src/workbench/toolbar/customSelect.ts)); migrated dialogs/settings use Base UI `Select` (`positionMethod="fixed"`, `align="start"`, `data-starting-style`/`data-ending-style` on `origin-[var(--transform-origin)]`). `#ks-custom-select-portal` renders on `document.body` (`fixed`, z-index 650, `#0d0d12`, `1px #23232c`, 10px radius, 5px padding, max 280px, `.ks-cs-chevron` 180° flip, emerald check; `.ks-cs-inline` is the 6px-radius topbar variant; call `refreshAllCustomSelects()` after programmatic updates).
- **`menu`** (`.ks-toolbar-droplist`, `#ks-tree-context-menu`, `.ap-conv-menu`, `#timeline-more-menu`, `.cm-ks-autocomplete-menu`): `#0d0d12` / `#0e0e13`, `1px #23232c`, 10px radius, 5px padding, 2px gap. Items (`.ks-droplist-item`, `.ks-cs-option`, Base UI `SelectItem`/`DropdownMenuItem`, `.ks-tree-ctx-item`) use `6.5px 8px`, 6px radius, `--text-secondary` → hover `#f4f4f8` (no shift); active items use `rgba(255,255,255,0.055)` wash, `rgba(255,255,255,0.11)` border, `#f4f4f8` 600, emerald `#10b981` dot/check.
- **`menu-hover-pill`** (`.ks-menu-hover-pill` / `[data-slot="menu-hover-pill"]`): `#181820` fill + `1px rgba(255,255,255,0.06)` border + 6px radius gliding under hovered/focused items across droplists, custom selects, Base UI `Select`/`DropdownMenu` ([`menuHoverPill.ts`](apps/desktop/src/lib/menuHoverPill.ts)), BYOK combobox, open-target menu, and Explorer context menu ([PIT-13](docs/lessons/pitfalls.md); `attachMenuHoverPill` / `attachSlidingMenuHoverPill` snap via `snapMenuHoverPillToItem` on open and glide in `0.18s`). Menus without a sliding pill use the same `#181820` + `rgba(255,255,255,0.06)` hover fill.

### Spatial workbench panels

**Node hover peek & adaptive inspector** (`#ks-canvas-node-detail-host`, [`node-detail.css`](apps/desktop/src/styles/node-detail.css), [`detailCardTokens.ts`](apps/desktop/src/workbench/canvas/detailCard/detailCardTokens.ts); layout in [`canvas-engine.md`](docs/modules/canvas-engine.md) §5):
- Frosted obsidian (`rgba(12,12,16,0.94)` `blur(18px)` `.ks-nd-inspector`, `rgba(13,13,18,0.93)` `blur(14px)` `.ks-nd-peek`), 4-sided `1px rgba(255,255,255,0.11)`, `9–10px` radius, `5.5px` dots, `border-right` column divider (zero `border-left`/gradients).
- `#FAF9F5`→`#6C6A64` ink, `13px/1.62` selectable body, `11px` mono meta, `26px` buttons (`6px` radius); reduced motion collapses `--ks-nd-*` custom properties.

**`doc-drawer`** (`#ks-editor-pane`): a `--bg-drawer` surface with square corners and no shadow, separated from the canvas by a 1px `--border-hairline` left edge that brightens to `rgba(255,255,255,0.14)` while the grip is hovered or dragged.
- The left-edge grip's 2px × 34px pill (`rgba(255,255,255,0.34)`) is invisible when closed, at 0.22 opacity while expanded, and at full opacity, 52px tall and `rgba(255,255,255,0.42)` on hover or drag. Widths, states and dismissal: [`workbench-and-editor.md`](docs/modules/workbench-and-editor.md) §4.1.
- The CodeMirror gutter (`.cm-gutters`) is opaque `var(--bg-drawer)` (never `transparent`) with a `rgba(255,255,255,0.04)` right hairline. It runs flush against the drawer's left edge: `.cm-scroller` has no left padding and the canvas-mode document view is `inset: 0`; preview mode puts its 14px of space inside the gutter ([PIT-11](docs/lessons/pitfalls.md)).
- `.ks-doc-header` shares `var(--bg-drawer)`, and `.source-manuscript-bar` uses cool `#0a0a0e` with a 1px `--border-hairline` frame while keeping internal buttons/chips (`.smb-return-btn`, `.smb-link-chip`, `.smb-source-chip`) transparent and borderless until hovered.

**Overview & plugin panels**:
- In `.project-overview-drawer`, `.proj-kpi-box` and `.proj-doc-card` use `#0d0d11` + `#1e1e26` at rest (with borderless `.proj-doc-kind-badge` and `.proj-doc-node-id`), elevating to `#13131a` + `#30303d` on hover and `#181820` + `rgba(255, 255, 255, 0.16)` when `.active` (keeping an identical 3-entry `box-shadow` list with `inset` per [PIT-07](docs/lessons/pitfalls.md)).
- In Risk Radar, `.ks-risk-dock-node-card` (gradient-free inside `#aeon-scrubber-dock`, 4px `.ks-risk-filter-count`) and `.ks-plugin-rank-item` sit transparent at rest, brighten on `--bg-hover`, and elevate to `#181820` + `rgba(255, 255, 255, 0.16)` when `.active` / `.selected`; inline `.ks-plugin-rank-detail.ks-plugin-audit-card` panels drop outer borders in favor of a single top `--border-hairline`.

**`timeline-dock`** (`#aeon-scrubber-dock`): solid `#08080b` with no gradients and no left-border highlights. The 36px header holds the tabs and summary; the 66px panel opens above it with a top hairline and an upward shadow. Layers and open / pin behavior: [`timeline-and-what-if.md`](docs/modules/timeline-and-what-if.md) §2.

**Document board** (`#ks-canvas-view-host`, `.ks-board-viewport`, `.ks-board-card`): styled in [`board-view.css`](apps/desktop/src/styles/board-view.css) with canvas ground `--ks-board-ground`, card surfaces `--ks-board-card` and `--ks-board-card-raised` (6px radius), uniform 4-sided 1px `--border-hairline` strokes, and 4.5px–5px circular dots (no `border-left` highlights or stadium pills). Falsified cards drop to 0.56 opacity with strikethrough body text.

**First-run fullscreen onboarding** (`#ks-first-run-onboarding` in [`onboarding.css`](apps/desktop/src/styles/onboarding.css)): full-viewport architectural split stage (`41%` `.ks-onb-aside` with reactive topology schematic divided by a 1px right hairline + frameless `.ks-onb-workspace` with pinned footer), 1px top progress bar, sliding stepper pill, and directional step choreography.

## Motion

### Easing and durations

| Curve | Value | Use |
|---|---|---|
| Spatial | `cubic-bezier(0.22, 1, 0.36, 1)` (literal) | Sliders, hover pill, menus and portal, field collapse, modal backdrop, drawer width |
| `--ease-spring` | `cubic-bezier(0.16, 1, 0.3, 1)` | Longer layout moves: sidebar slide, stage-mode margins, dock panel, zoom HUD lift; the modal card's entry uses the same curve as a literal |
| Fade | `ease` | Color, background and border changes |

Color and border fades take 0.12–0.16s; sliders, menus and popovers 0.16–0.26s. The modal card enters from `translateY(8px) scale(0.975)` over 0.22s while the backdrop fades in over 0.18s; the right drawer's width moves over 0.24s. Canvas motion (zoom spring, 2D ⇄ 3D morph) is in [`canvas-engine.md`](docs/modules/canvas-engine.md) §2.3 and §4, and the theme cross-fade in [`canvas-engine.md`](docs/modules/canvas-engine.md) §2.2.

### What to animate

1. Animate `transform` (`translate3d`, `scale`, `rotate`) and `opacity`. Menu items never shift on hover.
2. Collapse height via a single-child grid (`grid-template-rows: 0fr ⇄ 1fr` + opacity, child `min-height: 0; overflow: hidden`, e.g. `.aeon-dock-layer-content`).
3. The right drawer is the sole width transition (`0px ⇄ var(--drawer-w)` on `width`/`flex-basis`); `.drawer-head` and `.drawer-full-body` keep `min-width: var(--drawer-w)` so text never re-wraps mid-transition ([PIT-06](docs/lessons/pitfalls.md); canvas hold in [`workbench-and-editor.md`](docs/modules/workbench-and-editor.md) §4.1).

### Shadow transitions

Fading shadows must declare the same shadow list (count, order, `inset` positions) in both states with alpha `0` at rest; never transition to/from `box-shadow: none` when an `inset` entry is present ([PIT-07](docs/lessons/pitfalls.md), e.g. `.ks-sidebar`, `.project-overview-drawer`).

### Reduced motion

Under `prefers-reduced-motion: reduce`, [`agent.css`](apps/desktop/src/styles/agent.css) disables new-context-chip animation, `--ap-stream-pulse`, and composer height transitions; [`onboarding.css`](apps/desktop/src/styles/onboarding.css) collapses `--onb-motion-*`, `--onb-signal-anim`, and `--onb-pulse-anim`; and [`node-detail.css`](apps/desktop/src/styles/node-detail.css) collapses `--ks-nd-*` durations. Other HUD transitions do not check the preference.

## Do's and Don'ts

- **Do**: uniform 1px 4-sided borders + 4.5–5px dots on chips/badges/pills; one-line `.ks-modal-subtitle`; borderless hover-illuminated settings rows; one `button-primary` submit per dialog; tier dots (`cases` sky, `principles` amber, `sources` indigo); inline disk path in `input-affix-group`; opaque flush-left CodeMirror gutter.
- **Don't**: never use left-border highlights (`border-left` / `border-s`), nested bordered cards or boxed banners inside dialogs, `99px`/`999px` stadium pills, tinted chip fills/borders, semantic hues on structural borders, gradients in `#aeon-scrubber-dock`, emoji, or icons outside `icons.ts` (lucide included).

## Editing this spec

Update CSS first, then keep the YAML front matter valid and aligned (prefer [`tokens.css`](apps/desktop/src/styles/tokens.css) variables over new literals). CSS/font/theme debt and cross-cutting limits are tracked in [`watchlist.md`](docs/lessons/watchlist.md).
