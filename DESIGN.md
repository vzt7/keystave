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
  # Dialog family (literals in modals-and-plugins.css, settings.css, agent.css)
  dialog-surface: "#0b0b0e"
  dialog-border: "#1f1f27"
  dialog-divider: "#1c1c23"
  dialog-ink: "#f4f4f8"
  dialog-muted: "#9696a3"
  dialog-faint: "#70707c"
  dialog-hover: "#16161e"
  well: "#060608"
  well-border: "#1e1e26"
  well-border-active: "#30303d"
  slider: "#14141a"
  slider-border: "#282833"
  # Warm family (shadcn variables in tokens.css, HUD pills, menus, toasts, detail card ink)
  primary: "#faf9f5"
  primary-active: "#e8e0d2"
  on-primary: "#141413"
  ink: "#faf9f5"
  body: "#d4d2ca"
  muted: "#a09d96"
  muted-soft: "#6c6a64"
  surface-input: "#0d0d0c"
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
  settings-gutter: 28px
  settings-group-gap: 20px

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
    padding: 13px 2px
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
    backgroundColor: "{colors.surface-dark}"
    rounded: "{rounded.menu}"
    padding: 5px
  menu-hover-pill:
    backgroundColor: "{colors.surface-card}"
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

Keystave's HUD (named **Editorial Obsidian** in the code) is a dark, low-contrast frame around the canvas. Chrome is flat near-black with 1px hairline borders; depth comes from shadows on things that float (menus, the peeking sidebar, dialogs). Color is kept for meaning: document tiers, node status, and the canvas, whose look comes from canvas themes ([`schemas-and-modes.md`](docs/standards/schemas-and-modes.md)), not from CSS.

This file specifies what the HUD looks like and how it moves. It owns [`apps/desktop/src/styles/`](apps/desktop/src/styles) (tokens in [`tokens.css`](apps/desktop/src/styles/tokens.css), then one file per area), [`src/components/ui/`](apps/desktop/src/components/ui), [`icon.tsx`](apps/desktop/src/components/icon.tsx), [`shadcnPrimitives.ts`](apps/desktop/src/shadcnPrimitives.ts) and [`icons.ts`](apps/desktop/src/icons.ts).

Behavior lives with its module: the shell, sidebar, settings modal and right drawer in [`workbench-and-editor.md`](docs/modules/workbench-and-editor.md), the bottom dock in [`timeline-and-what-if.md`](docs/modules/timeline-and-what-if.md), the assistant in [`assistant.md`](docs/modules/assistant.md), the canvas in [`canvas-engine.md`](docs/modules/canvas-engine.md).

Key traits:
- Uniform 1px borders on all four sides; semantic state is a 4.5–6px circular dot, never a colored left edge.
- One ivory primary button (`#faf9f5` on `#141413` ink) per dialog; secondary actions are ghost buttons.
- Plus Jakarta Sans for UI and titles, JetBrains Mono for paths, ids, dates and the Markdown editor.
- Recessed segmented controls with a sliding pill instead of colored tabs.

## Colors

### Token ladders

[`tokens.css`](apps/desktop/src/styles/tokens.css) defines `:root` variables:

- **Chrome variables** (`--bg-*`, `--text-*`, `--border-*`, `--font-*`, `--fs-*`, `--ease-*`): cool near-blacks, zinc text, and white-alpha hairlines for page/ribbon (`--bg-app`), sidebar (`--bg-sidebar`), drawer/editor gutter (`--bg-drawer`), body text (`--text-primary`..`--text-faint`), and hairlines (`--border-hairline`).
- **shadcn ladder** (`--background`, `--card`, `--popover`, `--primary`, `--secondary`, `--muted`, `--accent`, `--destructive`, `--border`, `--input`, `--ring`, `--radius: 8px`): read by React components via `@theme inline` in [`react-islands.css`](apps/desktop/src/styles/react-islands.css).

Every `var(--name)` without a fallback must be defined (`workbench.test.ts` guards this). Component CSS groups literal hex values into cool and warm Editorial Obsidian ladders (see front matter):
- **Dialog family** (cool): `.ks-modal-card`, settings, assistant, and full-stage overlays (`.ks-lw-card`, `.ks-empty-workspace-card`). Card `#0b0b0e` / `#1f1f27`, wells `#060608` / `#1e1e26` (`#30303d` hover/focus), dividers `#1c1c23`, text `#f4f4f8` / `#9696a3` / `#70707c`.
- **Cool workbench surfaces**: flat sidebar rows, overview cards, plugin dock/audit panels, and `.source-manuscript-bar` use `#0a0a0e`–`#0d0d12` / `#1e1e26` surfaces and `#181820` active elevation (details below).
- **Warm family**: legacy HUD chrome (`.tree-item`, menus, `.cm-ks-pill`, `.obs-status-badge`, `.obs-tag-pill`, toasts, tray popover) and canvas card ink (`#141413` / `#1c1b19` / `#242320`, borders `#262522` / `#363430`, ink `#faf9f5`).
- The ivory primary (`#faf9f5`, active `#e8e0d2`, ink `#141413`) is shared across all families.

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
- **Left sidebar** (`.ks-sidebar`): out-of-flow overlay (`--sidebar-width` 248px, range 180–420px; [`workbench-and-editor.md`](docs/modules/workbench-and-editor.md) §2.2).
- **Right drawer** (`#ks-editor-pane`): flex sibling of the canvas ([`workbench-and-editor.md`](docs/modules/workbench-and-editor.md) §4.1).
- **Bottom dock** (`#aeon-scrubber-dock`): 36px bar with 66px expandable panel ([`timeline-and-what-if.md`](docs/modules/timeline-and-what-if.md) §2).

### Dialog sizes

| Dialog | Size | Padding |
|---|---|---|
| `.ks-modal-card` (default) | `min(560px, 94vw)` | `20px 22px`, 15px gap |
| `#create-project-modal` | `min(780px, 94vw)`, max `90vh` | `22px 28px 20px`, 16px gap |
| `#ks-settings-modal` | `min(980px, 94vw)` × `min(740px, 90vh)` | 28px shared gutter |

Field labels sit 6px above inputs; `.ks-modal-footer` is right-aligned above a `#1c1c23` hairline.

### Density

Density comes from removing boxes: dialogs use one recessed segmented control and a one-line subtitle, avoiding stacked bordered banners.

### Responsive behavior

No width breakpoints exist except `prefers-reduced-motion` (Motion). Code caps drawer width ([`workbench-and-editor.md`](docs/modules/workbench-and-editor.md) §4.1) and toolbar density ([`canvas-engine.md`](docs/modules/canvas-engine.md) §3); dialogs cap at `94vw` / `90vh`.

## Elevation & Depth

| Level | Treatment | Use |
|---|---|---|
| Canvas floor | Theme ground ([`schemas-and-modes.md`](docs/standards/schemas-and-modes.md)) | 2D / 2.5D / 3D canvas |
| Docked chrome | Flat fill, `--border-hairline` dividers | Top bar, ribbon, pinned sidebar, drawer, dock (`#08080b`) |
| Recessed well | `#060608` + 1px `#1e1e26` (`#1c1c23` tracks) | Inputs, affix wells, segmented tracks |
| Floating panel | Sidebar peek `20px 0 48px rgba(0,0,0,0.78), 4px 0 14px rgba(0,0,0,0.45)`; overview `0 24px 56px rgba(0,0,0,0.78), inset 0 -1px 0 rgba(255,255,255,0.05)`; dock `0 -14px 34px rgba(0,0,0,0.62)` | Peeking sidebar, overview drawer, open dock |
| Menu | `0 20px 52px rgba(0,0,0,0.85)` + `inset 0 1px 0 rgba(255,255,255,0.05)`; portal adds `0 4px 12px rgba(0,0,0,0.55)` | Toolbar droplists, select portal |
| Dialog | Backdrop `rgba(3,3,5,0.82)` + `blur(14px)`; card `0 36px 84px rgba(0,0,0,0.88), 0 12px 32px rgba(0,0,0,0.65), inset 0 1px 0 rgba(255,255,255,0.05)` | `.ks-modal-backdrop > .ks-modal-card` |

Z-index stack: canvas node detail host 25, zoom HUD 26, bottom dock 30, floating HUD pills 44, toolbar 65, dialogs 100, toolbar droplists 110, select portal 650, autocomplete menu 680, `#ks-react-portal` (`--z-react-portal`) 700.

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

### Buttons

- **`button-primary`** (`.ks-modal-submit-btn`): `#faf9f5` fill, `#141413` text, 1px `rgba(255,255,255,0.15)` border, `7px 15px`, 8px radius, 12px / 600, shadow `0 2px 8px rgba(0,0,0,0.32)`. Hover fills `#e8e0d2` with a `0 4px 12px` shadow; press scales to `0.985`.
- **`button-ghost`** (`.ks-modal-cancel-btn`): transparent, `#9696a3`, `7px 13px`, 8px radius; hover fills `#16161e` with `#f4f4f8` text.
- **`button-hud`** (`.ks-btn`): `#141413` fill, `--border-hairline` border, `--text-secondary`, `4.5px 9px`, 6px radius.
- **`button-icon-close`** (`.ks-modal-close-btn`): 28×28px, 6px radius, a 15px stroke `×` in `#70707c`; hover fills `#16161e`. Dialogs never use a boxed "Esc" text button.
- **`sidebar-action-button`** (`.ks-sidebar-action-btn`: `#new-source-btn` + 随写, `#sidebar-chronicle-toggle-btn` 时间流): transparent, no visible border, `--text-secondary`, `5px 8px`, 28px minimum height, 6px radius; hover fills `#1c1b19` with `#faf9f5` text. No dots; tier dots live in the tree's scope pills and rows below.
- **Zoom readout** (`#canvas-zoom-label`, `.canvas-zoom-readout`): the zoom percentage is itself the reset button (`data-hud-action="reset-view"`), with no border, fill or separate reset icon. It inherits the zoom HUD's mono metrics with tabular numbers; hover turns the glyphs `--text-primary`, and `:focus-visible` draws a 1px `--border-strong` outline. A click resets and fits the view ([`canvas-engine.md`](docs/modules/canvas-engine.md) §4).
- **Floating canvas HUD pills** (`#ks-jump-return-pill` top-left, `#ks-entity-filter-pill` top-right): share one `#0e0e13` / 1px `--border-hairline` / 6px-radius chip shell at `top: 48px` (`12px` edge inset, matching `.pane-tab-bar`), each pairing a `--text-secondary` focus/back button, a 1px `--border-hairline` divider, and an `11px ×` clear button (`#ks-entity-filter-pill` also syncs `#ribbon-entity-filter-dot`).

### Dialogs

**`modal-card`** (`.ks-modal-backdrop > .ks-modal-card`): see Dialog sizes and Elevation. The header (`.ks-modal-header`) pairs the title and one-line subtitle on the left with the close button on the right. Dialogs never use native `window.prompt` / `confirm` / `alert`.

**`settings-row`** (`.ks-settings-row`): a flat row on the dialog surface, transparent, no outer border, a 1px `#1c1c23` bottom divider (none on the last row), `13px 2px` padding. Only the controls inside a row are recessed wells; row selects are at least 210px wide.

**Settings groups** (`.ks-settings-group-head` > `.ks-settings-group-title` + `.ks-settings-group-desc`): the one section header in every settings pane, a 12px / 600 `#9696a3` title with an optional 12px `#70707c` description and no box. Groups are separated by `.ks-settings-group + .ks-settings-group` (20px margin, 18px padding, `#1c1c23` hairline). Lists inside a pane are hairline-divided rows. The modal's tabs and their content are in [`workbench-and-editor.md`](docs/modules/workbench-and-editor.md) §3.

**Create-project form** (`#create-project-modal`): name and id side by side (`.ks-form-row`, the id in mono), the summary, a four-column scenario switch, scenario cards, then the import well. Scenario cards (`.ks-proj-mode-card`, unified 106px height, 1px `#1e1e26`, 8px radius; active `#14141a` with a `#4a4a5a` border; descriptions clamped at 2 lines with native title tooltip) carry the only border, and their layer chain is dot + text. The import well (`.ks-import-md-bar`) is a dashed line that turns solid with `.has-files`; its file list is flat rows with dot-only badges.

### Assistant panel

[`agent.css`](apps/desktop/src/styles/agent.css) styles `#agent-panel-view` in the dialog family with a spacious reading scale (`15.5px` body/user bubbles/composer, `18.5px`/`16.5px` headings, `14px` inline code/tables, `13.5px` code blocks, `12.5–13px` traces/chips/buttons). Behavior is in [`assistant.md`](docs/modules/assistant.md).
- User turns are a filled bubble (`.ap-bubble`, `#16161e`, 10px radius, no border); agent turns have no box.
- Thinking and tool traces are disclosure lines whose bodies are borderless `#08080b` wells. A result card (`.ap-card`, 1px `#1e1e26`, 8px radius) is the only bordered box in a reply: its diff is a borderless well, its tone colors only the title icon, and its actions are `.ap-card-btn` (outline, `ghost`, or ivory `primary`).
- Status is a dot (`st-active`, `st-stale`, `st-falsified`) or an icon color. Empty-state suggestions are hairline rows. Selectors must match what `agentRender.ts`, `AgentLaunchpadIsland.tsx`, `AgentActivityAndMenuIsland.tsx`, and `AgentComposerChromeIsland.tsx` emit.

### Segmented controls

**Dialog switches** (`segmented-track` + `segmented-slider` + `segmented-tab`): `.ks-settings-nav-track`, `.ks-proj-theme-tabs`, `.ks-byok-scope-switcher` and `.ks-byok-provider-cards` share one look.
- Track: `#060608`, 1px `#1c1c23`, 8px radius, 3px padding (`4px` in `.ks-byok-provider-cards`).
- Slider: `#14141a`, 1px `#282833`, 6px radius, shadow `0 2px 8px rgba(0,0,0,0.5)`.
- Tabs: `7px 12px`, 12–12.5px, `#9696a3`, hover `#d4d4df`, active `#f4f4f8` (600 in the settings and scenario tabs). Tier identity is never a colored tab border.

**HUD switches**: the stage toggle (`.stage-mode-segmented`), the drawer's view switch (`#drawer-view-seg`), the assistant subview (`#agent-subview-seg`), and the launchpad switches (`#agent-quick-provider-row`, `#agent-hijack-tool-tabs`) each sit inside one unified recessed track with a 5px-radius sliding pill; `#bottom-dock-tabs` sits directly on the dock header with a `#121218` slider.

**Motion.** Every slider moves with `transform: translate3d(...)` on `cubic-bezier(0.22, 1, 0.36, 1)` (0.24s):
- Equal-width tabs use a fixed step selected by an attribute: `data-byok-scope-view="project"` moves `.ks-byok-scope-slider` by `translate3d(calc(100% + 4px), 0, 0)`, and `data-active-provider-preset` moves `.ks-byok-provider-slider` by `translate3d(calc(100% + 4px), 0, 0)` / `translate3d(calc(200% + 8px), 0, 0)`; `data-active-settings-tab`, `data-active-theme-tab`, `data-active-stage-tab` and `data-active-quick-provider` step in multiples of `translate3d(100%, 0, 0)`.
- Variable-width tabs are measured: `computeDrawerSegSliderStyle` reads the active button's `offsetLeft` / `offsetWidth`, and `syncDrawerViewSegSlider` / `syncAgentSubviewSlider` / `syncBottomDockTabSlider` write `--seg-slider-x` / `--seg-slider-w`, `--subview-slider-x` / `--subview-slider-w` or `--dock-slider-x` / `--dock-slider-w`, which drive `translate3d` and `width`.
- The dock's active summary slot and panel enter with `@keyframes ksDockHorizontalSwitchIn` (from opacity 0 and `translate3d(6px, 0, 0)`, 0.2s).

### Inputs

**`text-input`** (`.ks-form-field > input / select / textarea`): `#060608`, 1px `#1e1e26`, `#f4f4f8` text, 13.5px, 8px radius, `8.5px 11px`; placeholders `#6c6a64`. Focus sets `#0c0c10`, a `#30303d` border and a 3px halo `rgba(244, 244, 248, 0.06)`. Textareas are at least 76px tall with line height 1.6.

**`input-affix-group`** (`.ks-input-affix-wrap`): one well holding the path prefix (`#new-doc-path-prefix`, `<projectLabel>/sources/[<parentDir>/]`), the borderless `#new-doc-slug` input (mono 12.5px) and the `.md` suffix. Prefix and suffix are mono 12px `#70707c` on a 2% white wash, split off by 1px `#1c1c23` dividers. The well takes the focus style of `text-input`. No colored path pill floats above the input.

### Selects and menus

**Native select baseline** ([PIT-04](docs/lessons/pitfalls.md)): every styled `<select>` sets `appearance: none`, an SVG chevron 9–11px from the right edge (12–13px), and `padding-right` of 28–34px.

**`custom-select`** (`.ks-custom-select`, `.ks-custom-select-btn`, `.ks-custom-select-portal`): `initCustomSelectsAndMenuHoverTransitions` upgrades remaining legacy `<select>` controls (such as `#project-select`) with `upgradeSelectToCustomSelect` ([`customSelect.ts`](apps/desktop/src/workbench/toolbar/customSelect.ts)); migrated dialogs and settings use Base UI `Select`. The native select stays in the DOM, visually hidden, and keeps the value.
- The trigger matches `text-input`; `.ks-cs-inline` (selects with `.ks-select`) is a compact 6px-radius variant, transparent in the top bar.
- Options render into one `#ks-custom-select-portal` on `document.body` (`position: fixed`, z-index 650, `#0d0d12`, 1px `#23232c`, 10px radius, 5px padding, at most 280px tall). It opens below the trigger, or above when there is no room.
- Opening rotates `.ks-cs-chevron` 180° (0.22s) and moves the portal from opacity 0, `translateY(-5px) scale(0.985)` to rest (opacity 0.16s, transform 0.18s). The selected option shows an emerald check.
- After changing a select's options or value from code, call `refreshAllCustomSelects()` so the trigger label follows.

**`menu`** (`.ks-toolbar-droplist`: `#scope-droplist-menu`, `#layout-droplist-menu`, `#view-mode-droplist-menu`, `#theme-droplist-menu`): `#141413`, 1px `#262522`, 10px radius, 5px padding, opening with the portal's motion.
- Items (`.ks-droplist-item`, `.ks-cs-option`): `6.5px 8px`, 6px radius, `--text-secondary`; hover changes only the text color to `--text-primary`, never a horizontal shift.
- The active / selected item has a white wash (4.5% droplist, 5.5% option), a `rgba(255,255,255,0.11)` border, ivory text (`#faf9f5` droplist, `#f4f4f8` option) and weight 600; an active droplist dot turns emerald.

**`menu-hover-pill`** (`.ks-menu-hover-pill`): one pill per menu slides under the hovered item ([PIT-13](docs/lessons/pitfalls.md)).
- Look: 6px radius, 1px `rgba(255,255,255,0.06)` border, no pointer events, under the items. The fill is `#242320` in toolbar droplists and `#181820` in the select portal and the BYOK model portal, to match the dialog surface.
- `attachMenuHoverPill(menu, itemSelector)` sets `data-has-hover-pill="true"` and finds or creates the pill on every hover, so a re-rendered menu keeps working. It glides with `translate3d(0, <offsetTop>px, 0)` and the item's height (0.18s on the spatial curve, opacity 0.14s) and fades out on mouse leave; `glideMenuHoverPillToItem` does the same for keyboard highlights.
- On open, `snapMenuHoverPillToItem` places the hidden pill on the active or selected item with transitions off, so the first hover slides from there instead of from the top.
- Menus without a pill fall back to a plain hover fill (`#242320`, or `#181820` in the portal).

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
2. Collapse height with a single-child grid: the container animates `grid-template-rows: 0fr ⇄ 1fr` with opacity, and its one child has `min-height: 0; overflow: hidden` (`.ks-doc-source-collapse`, `.aeon-dock-layer-content`).
3. The right drawer is the one width transition, `0px ⇄ var(--drawer-w)` on `width` and `flex-basis`. `.drawer-head` and `.drawer-full-body` keep `min-width: var(--drawer-w)`, so text never re-wraps mid-transition; only a deliberate width drag re-wraps live ([PIT-06](docs/lessons/pitfalls.md); the canvas hold is in [`workbench-and-editor.md`](docs/modules/workbench-and-editor.md) §4.1).

### Shadow transitions

A shadow that fades in or out keeps the same list in both states (count, order, `inset` positions), with alpha 0 at rest; never transition to or from `box-shadow: none` when the list has an `inset` entry ([PIT-07](docs/lessons/pitfalls.md)). Examples: `.ks-sidebar` (two outer shadows, visible while the collapsed sidebar peeks) and `.project-overview-drawer` (one outer plus one `inset`).

### Reduced motion

Under `prefers-reduced-motion: reduce`, the assistant panel turns off the new-context-chip animation, the streaming pulse (`--ap-stream-pulse`) and the composer's height transition, and [`onboarding.css`](apps/desktop/src/styles/onboarding.css) collapses `--onb-motion-*`, `--onb-signal-anim`, and `--onb-pulse-anim`. Other HUD transitions do not check the preference.

## Do's and Don'ts

### Do
- Give every chip, tag, badge and AST pill a uniform 1px border and show state with a 4.5–5px circular dot.
- Put a dialog's one-line description in `.ks-modal-subtitle` under the title.
- Use flat, hairline-divided rows inside `#ks-settings-modal`, so no bordered box sits inside another.
- Use `button-primary` for the one submit action of a dialog.
- Show document tiers with dots: cases sky, principles amber, sources indigo.
- Show the exact disk path inline in `input-affix-group`.
- Keep the CodeMirror gutter opaque and flush left (`doc-drawer`).

### Don't
- **Never use a left-border highlight** (`border-left: 2px solid ...` or a left-edge active bar) anywhere. The editor caret is a text cursor, not a highlight.
- Don't nest bordered cards inside dialogs, and don't use `99px` or `999px` stadium pills or tinted `rgba(...)` fills and borders for chips and badges.
- Don't color structural borders of segmented tabs, dialog cards or sidebar buttons with semantic hues.
- Don't stack a boxed hint banner or diagnostic footer inside a dialog.
- Don't use `linear-gradient` or `radial-gradient` in `#aeon-scrubber-dock`.
- Don't add emoji, or icons from outside `icons.ts` (lucide included).

## Editing this spec

Change the CSS first, then the YAML token and the component entry here (a variant is its own `components:` entry, such as `-hover`), and keep the front matter valid YAML. Prefer a variable in [`tokens.css`](apps/desktop/src/styles/tokens.css) to a new literal.

## Known gaps (tracked in [`watchlist.md`](docs/lessons/watchlist.md))

- Component CSS repeats most colors as literal hex values, so the two families above are a convention, not variables.
- Fonts load from Google Fonts at runtime; without a network the HUD renders in Inter or the system font.
- Canvas colors do not come from CSS: the canvas reads canvas theme tokens resolved by `keystave-core` ([`schemas-and-modes.md`](docs/standards/schemas-and-modes.md)).
