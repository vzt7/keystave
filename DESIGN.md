---
version: alpha
name: keystave-editorial-obsidian
description: An editorial dark-obsidian workbench interface synthesizing Anthropic Claude's warm humanist typography, parchment-tinted ink hierarchy, and warm terracotta/ivory accents with Keystave's 120fps bi-temporal spatial canvas. Chrome surfaces stay warm-charcoal and quiet while semantic color is reserved strictly for causal graph nodes, AST pills, and 6px status dots.

colors:
  primary: "#faf9f5"
  primary-active: "#e8e0d2"
  primary-disabled: "#2a2926"
  brand-coral: "#cc785c"
  brand-coral-active: "#a9583e"
  ink: "#faf9f5"
  body: "#d4d2ca"
  body-strong: "#f4f3ee"
  muted: "#a09d96"
  muted-soft: "#6c6a64"
  hairline: "#262522"
  hairline-soft: "#1e1d1a"
  hairline-strong: "#363430"
  canvas: "#08080a"
  surface-dark: "#141413"
  surface-dark-elevated: "#1c1b19"
  surface-dark-soft: "#0f0f0e"
  surface-card: "#242320"
  surface-input: "#0d0d0c"
  on-primary: "#141413"
  on-coral: "#ffffff"
  on-dark: "#faf9f5"
  on-dark-soft: "#a09d96"
  accent-indigo: "#818cf8"
  accent-sky: "#38bdf8"
  accent-amber: "#f59e0b"
  success: "#10b981"
  warning: "#f59e0b"
  error: "#f43f5e"

typography:
  display-lg:
    fontFamily: "Copernicus, Tiempos Headline, Songti SC, Georgia, serif"
    fontSize: 24px
    fontWeight: 400
    lineHeight: 1.2
    letterSpacing: -0.4px
  display-md:
    fontFamily: "Copernicus, Tiempos Headline, Songti SC, Georgia, serif"
    fontSize: 18px
    fontWeight: 500
    lineHeight: 1.28
    letterSpacing: -0.3px
  title-lg:
    fontFamily: "StyreneB, Inter, PingFang SC, -apple-system, sans-serif"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 1.32
    letterSpacing: -0.2px
  title-md:
    fontFamily: "StyreneB, Inter, PingFang SC, -apple-system, sans-serif"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: -0.2px
  title-sm:
    fontFamily: "StyreneB, Inter, PingFang SC, -apple-system, sans-serif"
    fontSize: 13px
    fontWeight: 550
    lineHeight: 1.4
    letterSpacing: 0
  body-md:
    fontFamily: "StyreneB, Inter, PingFang SC, -apple-system, sans-serif"
    fontSize: 13.5px
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: 0
  body-sm:
    fontFamily: "StyreneB, Inter, PingFang SC, -apple-system, sans-serif"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 0
  caption:
    fontFamily: "StyreneB, Inter, PingFang SC, -apple-system, sans-serif"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: 0
  caption-uppercase:
    fontFamily: "JetBrains Mono, SF Mono, ui-monospace, monospace"
    fontSize: 10.5px
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: 0.8px
  code:
    fontFamily: "JetBrains Mono, SF Mono, ui-monospace, monospace"
    fontSize: 12.5px
    fontWeight: 400
    lineHeight: 1.65
    letterSpacing: 0
  button:
    fontFamily: "StyreneB, Inter, PingFang SC, -apple-system, sans-serif"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 1
    letterSpacing: 0
  nav-link:
    fontFamily: "StyreneB, Inter, PingFang SC, -apple-system, sans-serif"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.35
    letterSpacing: 0

rounded:
  xs: 4px
  sm: 6px
  md: 8px
  lg: 12px
  xl: 14px
  pill: 9999px
  full: 9999px

spacing:
  xxs: 4px
  xs: 8px
  sm: 12px
  md: 16px
  lg: 20px
  xl: 24px
  xxl: 32px
  section: 48px

components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: 7px 15px
    height: 32px
  button-primary-active:
    backgroundColor: "{colors.primary-active}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.md}"
  button-primary-disabled:
    backgroundColor: "{colors.primary-disabled}"
    textColor: "{colors.muted-soft}"
    rounded: "{rounded.md}"
  button-coral:
    backgroundColor: "{colors.brand-coral}"
    textColor: "{colors.on-coral}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: 7px 15px
    height: 32px
  button-coral-active:
    backgroundColor: "{colors.brand-coral-active}"
    textColor: "{colors.on-coral}"
    rounded: "{rounded.md}"
  button-secondary-on-dark:
    backgroundColor: "{colors.surface-dark-elevated}"
    textColor: "{colors.on-dark}"
    typography: "{typography.nav-link}"
    rounded: "{rounded.sm}"
    padding: 5px 10px
    height: 28px
  button-ghost:
    backgroundColor: transparent
    textColor: "{colors.muted}"
    typography: "{typography.nav-link}"
    rounded: "{rounded.md}"
    padding: 7px 13px
  button-icon-close:
    backgroundColor: transparent
    textColor: "{colors.muted-soft}"
    rounded: "{rounded.sm}"
    size: 28px
  sidebar-action-button:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.on-dark-soft}"
    typography: "{typography.caption}"
    rounded: "{rounded.sm}"
    padding: 3px 8px
  modal-card:
    backgroundColor: "{colors.surface-dark-elevated}"
    textColor: "{colors.on-dark}"
    typography: "{typography.title-md}"
    rounded: "{rounded.xl}"
    padding: 20px 22px
  settings-row-card:
    backgroundColor: transparent
    textColor: "{colors.on-dark}"
    typography: "{typography.title-sm}"
    rounded: 0px
    padding: 10px 2px
  segmented-track:
    backgroundColor: "{colors.surface-input}"
    textColor: "{colors.muted}"
    rounded: "{rounded.md}"
    padding: 3px
  segmented-tab:
    backgroundColor: transparent
    textColor: "{colors.muted}"
    typography: "{typography.nav-link}"
    rounded: "{rounded.sm}"
    padding: 7px 12px
  segmented-tab-active:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.on-dark}"
    typography: "{typography.nav-link}"
    rounded: "{rounded.sm}"
    padding: 7px 12px
  text-input:
    backgroundColor: "{colors.surface-input}"
    textColor: "{colors.on-dark}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: 8.5px 11px
    height: 36px
  text-input-focused:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.on-dark}"
    rounded: "{rounded.md}"
  input-affix-group:
    backgroundColor: "{colors.surface-input}"
    textColor: "{colors.on-dark}"
    typography: "{typography.code}"
    rounded: "{rounded.md}"
    height: 36px
  blueprint-chip:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.on-dark-soft}"
    typography: "{typography.caption}"
    rounded: "{rounded.xs}"
    padding: 2px 7px
  badge-pill:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.on-dark-soft}"
    typography: "{typography.caption}"
    rounded: "{rounded.xs}"
    padding: 2px 7px
  doc-drawer:
    backgroundColor: "{colors.surface-dark-soft}"
    textColor: "{colors.on-dark}"
    typography: "{typography.body-md}"
    rounded: "{rounded.lg}"
    widthDefault: 560px
    widthRange: 300px–920px
  timeline-dock:
    backgroundColor: "{colors.surface-dark-soft}"
    textColor: "{colors.on-dark}"
    typography: "{typography.code}"
    height: 36px
    drawerHeight: 66px
---

## Overview

Keystave's interface (**Editorial Obsidian**) merges the warm, literary intelligence of Anthropic's **Claude** design system with the high-density precision of a dark-obsidian spatial workbench. Whereas typical developer and graph tools rely on cold cyan/purple neon borders and sterile pure-black (`#000000`) chrome, Keystave anchors its UI chrome on Claude's warm charcoal-obsidian surfaces (`{colors.surface-dark}` — `#141413` and `{colors.surface-dark-elevated}` — `#1c1b19`) paired with parchment-tinted warm-ivory typography (`{colors.on-dark}` — `#faf9f5`).

The system enforces a strict separation between **Chromatic Data** and **Quiet Chrome**:
1. **Void Canvas Floor** (`{colors.canvas}` — `#08080a`) — the deep spatial floor for 2D/2.5D/3D causal territories and entity light-threads.
2. **Warm Obsidian Chrome & Cards** (`{colors.surface-dark}` / `{colors.surface-dark-elevated}`) — sidebars, pure document drawers, and floating modal dialogs that frame the work without competing with the graph.
3. **Warm Ivory & Terracotta Voltage** (`{colors.primary}` — `#faf9f5` / `{colors.brand-coral}` — `#cc785c`) — high-contrast warm ivory for primary dialog CTAs and warm coral for editorial AI weave accents.

**Key Characteristics:**
- Warm parchment-ivory text (`{colors.on-dark}` — `#faf9f5`) on warm charcoal-obsidian surfaces (`{colors.surface-dark-elevated}` — `#1c1b19`), eliminating harsh blue-light eye strain.
- High-contrast Warm Ivory primary CTA (`{colors.primary}` — `#faf9f5` with `{colors.on-primary}` — `#141413` ink) inside dark modals, paired with borderless ghost secondary buttons.
- Editorial typography pairing: literary serif/humanist display headers (`{typography.display-md}`, `{typography.title-md}`) with clean humanist sans (`StyreneB` / `Inter`) for controls and `JetBrains Mono` (`{typography.code}`) for bi-temporal timestamps, slugs, and AST tokens.
- Recessed neutral segmented controls (`{component.segmented-track}`) where semantic identity is communicated via a single `6px` status dot (`{colors.accent-sky}` for Cases / 核心文档, `{colors.accent-indigo}` for Sources / 随写与来源) rather than neon glowing borders.
- Unified inline prefix/suffix path wells (`{component.input-affix-group}`) that embed `cases/` or `sources/` and `.md` directly into the input geometry instead of floating redundant colored badges above inputs.
- Border radius hierarchy: `{rounded.sm}` (`6px`) for compact toolbar/sidebar buttons and segmented tabs, `{rounded.md}` (`8px`) for inputs and primary dialog CTAs, `{rounded.xl}` (`14px`) for modal dialog cards.

## Colors

### Brand & Accent
- **Primary Ivory** (`{colors.primary}` — `#faf9f5`): Warm parchment ivory used as the primary high-contrast CTA fill on dark modal surfaces.
- **Primary Ivory Active** (`{colors.primary-active}` — `#e8e0d2`): Warm cream press/active state for primary CTA buttons.
- **Primary Disabled** (`{colors.primary-disabled}` — `#2a2926`): Desaturated warm-ash disabled button fill.
- **Brand Coral** (`{colors.brand-coral}` — `#cc785c`): Anthropic-inspired warm terracotta accent reserved for AI copilot weave indicators and featured editorial callouts.
- **Brand Coral Active** (`{colors.brand-coral-active}` — `#a9583e`): Pressed variant of the terracotta accent.
- **Accent Indigo** (`{colors.accent-indigo}` — `#818cf8`): Semantic marker for `sources/*.md` free-writing manuscripts and `@source` provenance citations.
- **Accent Sky** (`{colors.accent-sky}` — `#38bdf8`): Semantic marker for `cases/*.md` core structured documents (`核心文档`), `what-if/*` counterfactual branches, and `@entity` tags.
- **Accent Amber** (`{colors.accent-amber}` — `#f59e0b`): Semantic marker for `principles/*.md`, historical time-slice playback, and `stale` cascade warnings.

### Surface
- **Canvas** (`{colors.canvas}` — `#08080a`): Deep void floor for the central 2D/2.5D/3D spatial workbench.
- **Surface Input** (`{colors.surface-input}` — `#0d0d0c`): Recessed well for text inputs, selects, textareas, and segmented control tracks.
- **Surface Dark Soft** (`{colors.surface-dark-soft}` — `#0f0f0e`): Docked left sidebar, right pure-document drawer (`560px` default, drag-resizable `300px–920px`), and settings row containers.
- **Surface Dark** (`{colors.surface-dark}` — `#141413`): Top bar, sidebar action buttons, and focused input background.
- **Surface Dark Elevated** (`{colors.surface-dark-elevated}` — `#1c1b19`): Floating modal dialogs (`#create-doc-modal`, `#create-project-modal`, `#ks-settings-modal`), command popovers, and hover tooltips.
- **Surface Card** (`{colors.surface-card}` — `#242320`): Active segmented tab pill and elevated interactive chips inside modals.
- **Hairline** (`{colors.hairline}` — `#262522`): Standard `1px` structural border across panels, inputs, and modal cards.
- **Hairline Soft** (`{colors.hairline-soft}` — `#1e1d1a`): Subtle internal divider inside settings rows and input affix wells.
- **Hairline Strong** (`{colors.hairline-strong}` — `#363430`): Focused input border and active card edge highlight.

### Text
- **Ink / On Dark** (`{colors.on-dark}` — `#faf9f5`): Primary titles, modal headers, active tab labels, and input values. Warm cream-white, never harsh `#ffffff`.
- **Body Strong** (`{colors.body-strong}` — `#f4f3ee`): Lead document titles and emphasized prose.
- **Body** (`{colors.body}` — `#d4d2ca`): Default Markdown editor running text and AI copilot responses.
- **Muted / On Dark Soft** (`{colors.on-dark-soft}` — `#a09d96`): Form field labels, inactive segmented tabs, and secondary descriptions.
- **Muted Soft** (`{colors.muted-soft}` — `#6c6a64`): Modal subtitles, input placeholders, inline path prefixes (`cases/`, `.md`), and keyboard hints.
- **On Primary** (`{colors.on-primary}` — `#141413`): Warm dark ink used on `{colors.primary}` ivory CTA buttons.
- **On Coral** (`{colors.on-coral}` — `#ffffff`): Crisp white text on `{colors.brand-coral}` elements.

### Semantic
- **Success / Active Fact** (`{colors.success}` — `#10b981`): Active status dots in the HUD, `cases/*.md` indicator dots, and the Layer 1 (fact) node hue. On the canvas, active mainline nodes take one hue per cognitive layer and positive edges follow their nodes' accents ([`canvas-themes.md`](docs/modules/canvas-themes.md) §2.4).
- **Warning / Stale** (`{colors.warning}` — `#f59e0b`): Downstream nodes marked `stale` after upstream invalidation, and historical scrubber state.
- **Error / Falsified** (`{colors.error}` — `#f43f5e`): Non-destructively invalidated nodes (`falsified`) and negative polarity edges (`! falsifies`).

## Typography

### Font Family
The system pairs an editorial serif/humanist display voice (`Copernicus`, `Tiempos Headline`, `Songti SC`) for document titles with a clean humanist sans (`StyreneB`, `Inter`, `PingFang SC`) for UI chrome, form labels, and prose, plus `JetBrains Mono` for bi-temporal anchors (`@2026-06-17`), node IDs (`#f-101`), and file slugs.

### Hierarchy

| Token | Size | Weight | Line Height | Letter Spacing | Use |
|---|---|---|---|---|---|
| `{typography.display-lg}` | 24px | 400 | 1.20 | -0.4px | Full-bleed document preview h1 title |
| `{typography.display-md}` | 18px | 500 | 1.28 | -0.3px | Right document drawer header title (`.obs-doc-title`) |
| `{typography.title-lg}` | 16px | 600 | 1.32 | -0.2px | Major panel titles and overview headers |
| `{typography.title-md}` | 15px | 600 | 1.35 | -0.2px | Modal dialog titles (`.ks-modal-title`) |
| `{typography.title-sm}` | 13px | 550 | 1.40 | 0 | Settings row titles and sidebar tree item titles |
| `{typography.body-md}` | 13.5px | 400 | 1.60 | 0 | CodeMirror 6 prose, AI chat feed, and text inputs |
| `{typography.body-sm}` | 12px | 400 | 1.50 | 0 | Modal subtitles (`.ks-modal-subtitle`) and helper descriptions |
| `{typography.caption}` | 12px | 500 | 1.40 | 0 | Form field labels, segmented tabs, and badge pills |
| `{typography.caption-uppercase}` | 10.5px | 600 | 1.35 | 0.8px | Sidebar section headers (`CASES`, `SOURCES`, `PRINCIPLES`) |
| `{typography.code}` | 12.5px | 400 | 1.65 | 0 | File slugs, `@source` citations, node IDs, and YAML frontmatter |
| `{typography.button}` | 12px | 600 | 1.00 | 0 | Primary and secondary modal action buttons |
| `{typography.nav-link}` | 12px | 500 | 1.35 | 0 | Top bar controls, cancel buttons, and segmented switch items |

### Principles
- Modal and panel titles use negative letter-spacing (`-0.2px` to `-0.4px`) and warm ivory (`{colors.on-dark}`) so headers feel composed and editorial rather than mechanical.
- Form labels stay compact (`12px`, weight `500`, `{colors.on-dark-soft}`) without redundant bilingual parentheticals (`文档标题` instead of `文档标题 (Title)`).
- Monospace (`{typography.code}`) is strictly reserved for paths, IDs, dates, and code—never used for prose descriptions or dialog titles.

### Note on Font Substitutes
When `Copernicus` / `Tiempos Headline` or `StyreneB` are not locally installed, the stack falls back to `Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif` for UI/body and `"JetBrains Mono", "SF Mono", ui-monospace, monospace` for code and temporal anchors.

## Layout

### Spacing System
- **Base unit:** `4px`.
- **Tokens:** `{spacing.xxs}` `4px` · `{spacing.xs}` `8px` · `{spacing.sm}` `12px` · `{spacing.md}` `16px` · `{spacing.lg}` `20px` · `{spacing.xl}` `24px` · `{spacing.xxl}` `32px` · `{spacing.section}` `48px`.
- **Modal internal padding:** `20px 22px` (`{spacing.lg}`) with `15px` vertical rhythm between header, segmented switch, form fields, and footer.
- **Field label-to-input gap:** `6px` (`1.5×` base unit).

### Grid & Container
- **Workbench 3-column shell:** `44px` far-left icon ribbon + resizable `180px–420px` out-of-flow floating left sidebar (`248px` default) + `1fr` unified main stage.
- **Right pure-document drawer:** Real-width flex sibling (`0px` when closed, drag-resizable `300px–920px` in Canvas mode, `560px` default, grabbed by the left edge grip). The shown width is capped at `72%` of the stage and always leaves `280px` of canvas beside the pinned sidebar, without changing the dragged width. Expanded width lives in the `--drawer-w` custom property while `.drawer-head` and `.drawer-full-body` lock `min-width: var(--drawer-w)` so open/close transitions never re-wrap Markdown; `100%` full-bleed in Document Preview mode.
- **Modal widths:** `560px` max-width (`94vw` on narrow viewports) for `#create-doc-modal`; `780px` for `#create-project-modal` (padding `22px 28px 20px`, scrolls past `90vh`); `980px` × `740px` (`94vw` × `90vh`) for `#ks-settings-modal`, whose header, tab bar and body share the same `28px` side gutter.

### Whitespace Philosophy
Information density in a workbench comes from eliminating redundant boxes, not from cramming elements together. Instead of stacking a bordered banner box under a bordered tab bar above a bordered path pill, Keystave uses a single recessed segmented control and a quiet 1-line subtitle (`{typography.body-sm}`) directly beneath the dialog title.

## Elevation & Depth

| Level | Treatment | Use |
|---|---|---|
| Void Floor (`Z0`) | `{colors.canvas}` (`#08080a`) — flat | Spatial 2D/2.5D/3D graph canvas and chronograph ruler well |
| Recessed Well (`Z-1`) | `{colors.surface-input}` (`#0d0d0c`) + `1px` `{colors.hairline}` | Text inputs, inline path affix wells, segmented control tracks |
| Docked Chrome (`Z1`) | `{colors.surface-dark-soft}` (`#0f0f0e`) + `1px` `{colors.hairline}` | Left sidebar, top bar (on macOS also the window title bar: the traffic lights sit centered in its left `78px`, and the wordmark starts at `96px`), right document drawer (`560px` default, drag-resizable `300px–920px`), timeline dock |
| Active Pill (`Z2`) | `{colors.surface-card}` (`#242320`) + `0 2px 6px rgba(0,0,0,0.35)` | Active segmented tab, selected file tree row |
| Floating Modal (`Z3`) | `{colors.surface-dark-elevated}` (`#1c1b19`) + `backdrop-filter: blur(10px)` scrim + `0 32px 72px rgba(0,0,0,0.78)` + `inset 0 1px 0 rgba(255,255,255,0.06)` | Creation dialogs, settings modal, command popovers |

### Decorative Depth
- Top-edge specular highlight (`inset 0 1px 0 rgba(255, 255, 255, 0.06)`) on floating modals and elevated tabs gives dark surfaces a milled-anodized tactile edge without bright borders.
- Backdrop scrim (`rgba(5, 5, 8, 0.68)` with `blur(10px)`) optically separates modal dialogs from dense 2D/3D canvas geometry underneath.

## Shapes

### Border Radius Scale

| Token | Value | Use |
|---|---|---|
| `{rounded.xs}` | 4px | Unified Blueprint Chips (`.cm-ks-pill`, `.entity-chip`, `.obs-status-badge`, `.obs-tag-pill`, `.ap-ctx-chip`, `.ap-ref`, `.ap-source-chip`, `.ap-model-pill`, `.ks-trigger-badge`, `.tl-metric-pill`), keyboard hints (`.kbd-hint`), count badges |
| `{rounded.sm}` | 6px | Sidebar action buttons (`.ks-sidebar-action-btn`), segmented tabs, close icon button |
| `{rounded.md}` | 8px | Text inputs, `.ks-input-affix-wrap`, primary/cancel modal buttons, segmented control tracks |
| `{rounded.lg}` | 12px | Docked right drawer left corners, overview cards |
| `{rounded.xl}` | 14px | Modal dialog cards (`.ks-modal-card`) |
| `{rounded.pill}` / `{rounded.full}` | 9999px / 50% | Strictly reserved for `5px–6px` circular semantic indicator dots (`.kind-dot`, `.ks-sidebar-action-dot`); never used for text chips or badges |

### Brand Identity, Spatial Canvas & Iconography
- **Brand Wordmark (`KEYSTAVE` — Flared Humanist Vector Outlines)**: Official wordmark uses Hermann Zapf's **`Optima Bold`** flared humanist uppercase outlines (`viewBox="0 0 501.5 73.3"`, custom optical kerning across `E–Y` and `T–A–V`, converted to pure `<svg>` vector paths with zero external font dependency). Rendered in `#brand-logo` (`height: 11.5px`, Warm Ivory `#faf9f5` / `currentColor`, `data-brand-wordmark="optima-flared-humanist"`) and shipped as theme-adaptive SVG assets in [`docs/design/keystave-wordmark-dark.svg`](docs/design/keystave-wordmark-dark.svg) (`#faf9f5`) and [`docs/design/keystave-wordmark-light.svg`](docs/design/keystave-wordmark-light.svg) (`#141413`).
- **Two-Line Stacked App & System Tray Wordmark (`KEY / STAVE` — Apple Icon Composer macOS Pipeline)**: Desktop application and OS Menu Bar tray icons replace monogram initials with a centered two-line **`Optima Bold`** stacked wordmark (`KEY` over `STAVE`, equal cap-height with custom optical pair kerning, pure Bezier vector outlines in [`apps/desktop/src-tauri/icons/Keystave.icon/Assets/key-stave-stacked.svg`](apps/desktop/src-tauri/icons/Keystave.icon/Assets/key-stave-stacked.svg)). Authored in Apple **`Icon Composer.app`** ([`apps/desktop/src-tauri/icons/Keystave.icon`](apps/desktop/src-tauri/icons/Keystave.icon)) and compiled via [`scripts/build-macos-icon.py`](scripts/build-macos-icon.py) (`ictool` + `xcrun actool` + `IconServices` + `iconutil`) into `Assets.car` (macOS Tahoe Liquid Glass `Default` / `Dark` / `Clear` / `Tinted` appearances), 10-slot Retina `icon.icns` (`824/1024` Apple HIG continuous-curvature squircle + Liquid Glass rim bevel + Dock drop shadow), `icon.png`, `128x128@2x.png`, `128x128.png`, `64x64.png`, `32x32.png`, `icon.ico`, `icon.svg`, and `KEYSTAVE_WINDOW_ICON_RGBA_64`. On macOS, `macos_dock_icon::apply_to_nsapplication` injects `icon.icns` into `NSApplication.setApplicationIconImage:` at startup and tray wakeup so unbundled `cargo run` / `pnpm dev` sessions display the native macOS Dock & `Cmd+Tab` icon; the OS Menu Bar tray icon renders a `64×36` (`32pt×18pt @2x` Retina) 64×-supersampled template alpha mask (`KEYSTAVE_TRAY_STACKED_ALPHA_64X36`).
- Icons use `1.75px–1.8px` stroke monochrome MingCute vector geometry (`13px–15px`), inheriting current text color.
- Zero emojis are permitted in UI chrome, modal headers, or buttons.

## Components (`shadcn/ui` Editorial Obsidian Base System)

Keystave adopts a customized **`shadcn/ui`** primitive architecture ([`apps/desktop/src/shadcnPrimitives.ts`](apps/desktop/src/shadcnPrimitives.ts)) adapted to the **Editorial Obsidian** token ladder (`--background: #0f0f0e`, `--foreground: #faf9f5`, `--card: #141413`, `--popover: #1c1b19`, `--primary: #faf9f5`, `--secondary: #1c1b19`, `--muted: #242320`, `--accent: #242320`, `--border: #262522`, `--input: #0d0d0c`, `--ring: #363430`, `--radius: 6px`), with semantic `data-slot` attributes (`dialog`, `tabs-list`, `tabs-trigger`, `tabs-content`, `badge`, `badge-dot`, `segmented-control`, `select`, `input`, `button`).

Panels migrated to React use the real shadcn/ui components on Base UI instead ([`apps/desktop/src/components/ui/`](apps/desktop/src/components/ui), style `base-nova`), themed from the same tokens: [`react-islands.css`](apps/desktop/src/styles/react-islands.css) maps `--color-*` and the radius scale onto the variables above through `@theme inline`, so no color changes. Their icons come from `icons.ts` through `<Icon>`, never lucide, and their popups render in the `#ks-react-portal` layer (`--z-react-portal: 700`, above every legacy overlay). See [`hud-react-migration.md`](docs/engineering/hud-react-migration.md).

### Blueprint Chips & Badges (`blueprint-chip` / `data-slot="badge"`)

All chips, tags, status badges, AST pills, entity filters, context tokens, and metric counters across the workbench follow a single **Blueprint Chip** (`shadcnBadgeVariants`) specification inspired by Linear, Raycast, and Anthropic Claude:
- **Geometry:** Architectural `{rounded.xs}` (`4px`–`5px`) corner radius (`3px` for micro inline counters), compact `2px 7px` (`3px 8px` for interactive filter chips) padding, and `JetBrains Mono` (`{typography.code}` / `10.5px–11.5px`) or `{typography.caption}` typography. Never use `999px` stadium/capsule pills for text badges.
- **Quiet Obsidian Surface & Uniform 4-Sided Border:** Warm charcoal-obsidian fill (`{colors.surface-dark}` `#141413` on `#0f0f0e` panels, or `{colors.surface-input}` `#0d0d0c` when recessed inside `#141413` / `#1c1b19` headers) with a uniform 4-sided `1px solid {colors.hairline}` (`#262522`) structural border that shifts to `{colors.hairline-strong}` (`#363430`) on hover or active selection. Never use cold-blue `#12121A` / `#15151E` fills, translucent `rgba(...)` neon backgrounds/borders, or **any left-border highlight (`border-left: 2px solid ...`)**.
- **Semantic Encoding (Circular Dot Only — Zero Left-Border Highlights):** Semantic identity (`active` `#10b981`, `stale` `#f59e0b`, `falsified` `#f43f5e`, `source` `#818cf8`, `entity` `#38bdf8`, `coral` `#cc785c`) is communicated strictly via a `4.5px–5px` circular status dot (`::before` or `<i data-slot="badge-dot" class="ks-ui-badge-dot">`) inside a uniform 4-sided `1px solid #262522` border. Left-border accent bars are strictly forbidden across all UI components.

### Top Navigation & Sidebar Actions

**`sidebar-action-button`** (`.ks-sidebar-action-btn`) — Used for `+ 随写` (`#new-source-btn`), `+ 文档` (`#new-case-btn`), and `时间流` (`#sidebar-chronicle-toggle-btn`) in the left sidebar header. All three buttons share the same dot-free quiet surface (`{colors.surface-dark}`, `1px` `{colors.hairline}` border, `{colors.on-dark-soft}` label, `{rounded.sm}` `6px` radius), while document-tier dots (`cases/` `#38bdf8`, `principles/` `#f59e0b`, `sources/` `#818cf8`) live in `.tree-scope-pills` and `.tree-item` rows below.

### Buttons

**`button-primary`** (`.ks-modal-submit-btn`) — High-contrast Warm Ivory primary CTA inside dialogs. Background `{colors.primary}` (`#faf9f5`), text `{colors.on-primary}` (`#141413`), type `{typography.button}` (`12px` / `600`), padding `7px 15px`, rounded `{rounded.md}` (`8px`). Active state `button-primary-active` shifts to `{colors.primary-active}` (`#e8e0d2`) with `scale(0.985)`.

**`button-coral`** — Editorial terracotta CTA (`{colors.brand-coral}` — `#cc785c`, text `{colors.on-coral}`) reserved for AI weave/extract primary highlights when warm brand voltage is needed.

**`button-ghost`** (`.ks-modal-cancel-btn`) — Borderless secondary dialog button. Transparent background, `{colors.muted}` text, padding `7px 13px`, rounded `{rounded.md}`.

**`button-icon-close`** (`.ks-modal-close-btn`) — `28px × 28px` borderless icon button in the top-right corner of modals carrying a `15px` `×` SVG stroke icon. Replaces boxed `"Esc"` text buttons.

**`zoom-readout`** (`#canvas-zoom-label` / `.canvas-zoom-readout`) — the zoom percentage rendered as a **value-as-button**: no border, no fill, inherited `{typography.code}` metrics with `font-variant-numeric: tabular-nums`, so the HUD stays a single quiet readout. Hover lifts only the glyph colour to `{colors.on-dark}` (no background, no border), `:focus-visible` draws a `1px` outline, and clicking resets the camera view to `92%` (`data-hud-action="reset-view"`). Replaces the former standalone reset icon button — there is **no** separate reset glyph in the HUD.

### Modals & Dialogs

**`modal-card`** (`.ks-modal-card`) — Floating dialog container over a blurred scrim (`.ks-modal-backdrop`). Background `{colors.surface-dark-elevated}`, `1px` border in `{colors.hairline}`, rounded `{rounded.xl}` (`14px`), padding `20px 22px`. Header (`.ks-modal-header`) pairs `.ks-modal-title` (`{typography.title-md}`) and a single-line `.ks-modal-subtitle` (`{typography.body-sm}`) on the left with `{component.button-icon-close}` on the right.

**`settings-row-card`** (`.ks-settings-row`) — Flat horizontal preference row inside `#ks-settings-modal`. Sits directly on the `{colors.surface-dark-elevated}` (`#1c1b19`) modal surface with `background: transparent`, zero outer card borders, and a `1px solid {colors.hairline-soft}` (`#242320`) bottom hairline divider (`padding: 10px 2px`). Only interactive controls inside the row (selects, text inputs, segmented tracks, and code wells) have recessed `{colors.surface-input}` (`#0d0d0c`) borders. `#ks-settings-modal` organizes preferences into 4 top-level tabs (`通用` `workspace` with zero AI settings, `MCP 接入 (推荐)` `mcp`, `内置模型 (BYOK)` `byok` with 3 providers `openai-compatible` / `openai` / `anthropic`, and `扩展插件` `plugins`).

**`settings-group-head`** (`.ks-settings-group-head` > `.ks-settings-group-title` + `.ks-settings-group-desc`) — The one section header used by every settings pane (tray, MCP connections, plugins) and matched by the field labels of `#create-project-modal`: `12px / 600` muted title with an optional `12px` faint one-line description, no box. Sections are separated by `.ks-settings-group + .ks-settings-group` (`20px` gap + hairline), never by bordered strips. Lists inside a pane (MCP clients, plugin registry, theme module parameters) are hairline-divided rows; parameter groups are `<details>` rows with a rotating chevron, not stacked boxes.

**`create-project-form`** (`#create-project-modal`) — Name and ID sit side by side (`.ks-form-row`, ID in mono), then summary, scenario tabs and cards, then the optional import well. Scenario cards carry the only border; the entity hint is plain faint mono text and the 5-layer chain is dot + text with no pill boxes. The import well is a quiet dashed line that turns solid once files are selected; its file list is one well with flat rows and dot-only badges (`.ks-import-file-list .ks-file-badge`).

**`assistant-panel`** (`#agent-panel-view`, [`agent.css`](apps/desktop/src/styles/agent.css)) — Uses the same palette and rules as the dialogs. User turns are a filled bubble (`.ap-bubble`, no border); agent turns have no box at all. Thinking and tool traces are quiet disclosure lines whose bodies are borderless wells. A result card (`.ap-card`) is the only bordered box in a response: its diff is a borderless well, its tone colors only the title icon, and its actions are `.ap-card-btn` (outline / `ghost` / ivory `primary`). Context chips, inline refs, follow-ups and source chips are `1px` outline chips with no fill; status is a dot (`st-active` / `st-stale` / `st-falsified`) or an icon color. Empty-state suggestions and activity entries are hairline rows. Composer status (intent hint, model scope) is icon or dot + text, never a box inside the model pill. Selectors must match what `agentRender.ts`, `agentComposer.ts` and `renderComposerModelSwitcherPopover` emit.

### Segmented Controls & Tabs

**`segmented-track`** + **`segmented-tab`** + **`segmented-tab-active`** (`.ks-doc-kind-switch` / `.ks-doc-kind-slider` / `.ks-doc-kind-tab`, `.ks-settings-nav`, `.ks-proj-theme-tabs`, `.ks-byok-scope-Tabs`) — Recessed multi-column switch inside modals. Track uses `{colors.surface-input}` (`#0d0d0c`) with `3px` padding and `{rounded.md}` (`8px`). An underlying GPU-accelerated indicator pill (`.ks-doc-kind-slider`, `.ks-settings-nav-slider`, `.ks-byok-scope-slider`, `{colors.surface-card}` `#242320` with `1px` `{colors.hairline-strong}` border and subtle drop shadow) smoothly glides across tabs via `transform: translate3d(...)` (`0.26s cubic-bezier(0.22, 1, 0.36, 1)`). `.ks-settings-nav` and `.ks-proj-theme-tabs` use identical track, slider and tab type (`12.5px`, `7px 12px` padding, icons in `currentColor`) so both dialogs read as one system, while conditional fields (`.ks-doc-source-collapse`) smoothly expand/collapse via `grid-template-rows: 0fr -> 1fr` and `opacity`.

### Inputs, Custom Selects & Menus

**`text-input`** + **`text-input-focused`** — Standard form input inside `.ks-form-field`. Background `{colors.surface-input}`, `1px` border in `{colors.hairline}`, text `{colors.on-dark}`, type `{typography.body-md}`, rounded `{rounded.md}` (`8px`), padding `8.5px 11px`. Focus state `text-input-focused` shifts background to `{colors.surface-dark}` and border to `{colors.hairline-strong}` with a `3px` warm-ivory halo (`rgba(250, 249, 245, 0.06)`).

**`custom-select`** (`.ks-custom-select` / `.ks-custom-select-btn` / `.ks-custom-select-portal`) — All `<select>` controls use `appearance: none` with consistent right chevron spacing (`right 10px center`, `padding-right: 30px`) and are progressively enhanced with a custom trigger button (`.ks-cs-chevron` rotating `180deg` on open) and a `position: fixed` floating portal menu (`#ks-custom-select-portal`). Both the custom select portal and toolbar droplists (`.ks-toolbar-droplist`) feature a shared sliding hover highlight pill (`.ks-menu-hover-pill`) that smoothly glides from item to item (`transform 0.18s cubic-bezier(0.22, 1, 0.36, 1)`).

**`input-affix-group`** (`.ks-input-affix-wrap`) — Unified file-slug input well that embeds the active project's isolated vault directory prefix (`#new-doc-path-prefix`: `<project_id>/cases/` or `<project_id>/sources/`) on the left and `.md` suffix on the right in `{typography.code}` (`{colors.muted-soft}`) with `1px` `{colors.hairline-soft}` dividers, while the inner `#new-doc-slug` input remains borderless.

### Spatial Workbench Panels

**`node-detail-card`** (canvas-drawn, `canvas/detailCard/*`) — The 2D/3D node detail card, `288px` logical width under the zoom-compensating card scale. Tokens live in `detailCardTokens.ts`: type scale `11px` minimum (`DETAIL_CARD_MIN_FONT_PX`) — header type `12px / 500`, status `12px`, body `13px` on a `20px` line, section titles and meta `11px`, buttons `12px / 500`; ink ladder `{colors.ink}` (prose, labels) → `{colors.body}` (row text) → `{colors.muted}` (status, meta, section titles) → `{colors.muted-soft}` (`+N`); status tones only for `stale` (amber) and `falsified` (rose); hairline dividers `rgba(250, 249, 245, 0.08)`; rows highlight on hover with a `rgba(250, 249, 245, 0.06)` wash; buttons are `26px` tall, `1px` outlined, `6px` radius, with a `5px` status dot; badges are `1px` outlined tags with no tinted fill; icons are `1.5px` stroke glyphs. The plate surface keeps each theme's hue (`detailCardPlateSurface3D`).

**`doc-drawer`** (`#ks-editor-pane`) — Right-hand document and assistant flex sibling, drag-resizable `300px–920px` in Canvas mode (`560px` default; `0px` when closed, with `temporary` and `pinned` expand modes) and `100%` width in Preview mode. The left edge carries an `8px` `col-resize` grip whose `2px` pill only surfaces — faded (`opacity: 0.28`) — while the drawer is expanded, brightening on grip hover or during an active width drag.

**`timeline-dock`** (`#aeon-scrubber-dock`) — Bottom two-layer zero-gradient dock on `{colors.surface-dark-soft}`: a permanent `36px` Layer 1 header bar (`timeline` / `what-if` tabs + summary strip) and a `66px` slide-up Layer 2 content drawer (`.aeon-dock-sheet`).

## Do's and Don'ts

### Do
- Anchor all floating dialogs on `{colors.surface-dark-elevated}` (`#1c1b19`) with parchment-ivory text (`{colors.on-dark}` — `#faf9f5`) and a `1px` top inner highlight.
- Use flat hairline-divided rows (`.ks-settings-row`, `border-bottom: 1px solid #242320`) inside `#ks-settings-modal` so settings panes never nest bordered boxes inside bordered boxes.
- Style every chip, tag, badge, and AST pill according to `{component.blueprint-chip}` (`4px`–`5px` radius, `#141413` / `#0d0d0c` warm obsidian surface, uniform 4-sided `1px solid #262522` border, semantic `4.5px–5px` circular status dot).
- Use `{component.button-primary}` (warm ivory `#faf9f5` fill with `#141413` ink) for primary modal submit actions so the CTA is unmistakable without relying on neon colors.
- Keep UI chrome quiet and neutral; express document-tier semantics (`case` vs `source`) through `5px–6px` indicator dots (`{colors.success}` vs `{colors.accent-indigo}`).
- Embed path prefixes (`cases/`, `sources/`) and extensions (`.md`) inside `{component.input-affix-group}` so users see the exact disk path inline where they type.
- Keep `#ks-editor-pane` expanded width in the `--drawer-w` custom property and lock `.drawer-head` and `.drawer-full-body` to `min-width: var(--drawer-w)` so opening and closing the drawer (`0px ⇄ var(--drawer-w)`) never animates a Markdown re-wrap; only a deliberate width drag may re-wrap text live.
- Keep the CodeMirror gutter opaque with `var(--bg-drawer)` (never `transparent`): it is a sticky, `z-index: 200` column that horizontally scrolled lines pass beneath. It must also run flush against the drawer's left border (`padding-left: 0` on `.cm-scroller`, `.drawer-view-doc { inset: 0 }`), because any strip left of the gutter keeps showing scrolled lines.
- Give temporary panels a way out: in `temporary` expand mode, `Esc`, a canvas background click, a click on the expanded left drag grip, and `Cmd+K` / `⌘J` toggles close the drawer (`0px`), whereas `pinned` mode keeps it open until `#toggle-right-drawer-btn` is clicked.

### Don't
- **Never use left-border highlights (`border-left: 2px solid ...` or left-edge active indicator bars) anywhere in the UI**; always use uniform 4-sided `1px solid` borders paired with circular indicator dots or subtle surface/border shifts.
- Don't nest bordered card containers inside modal dialogs or use `999px` neon-tinted pill capsules (`rgba(...)` colored backgrounds/borders) for chips and badges.
- Don't apply neon green, purple, or cyan borders to segmented tabs, modal cards, or sidebar action buttons.
- Don't stack a separate boxed hint banner (`.ks-doc-kind-banner`) or diagnostic footer (`.ks-settings-diag`) inside modals; place the 1-line description inside `.ks-modal-subtitle` in the dialog header.
- Don't mix AI/Agent settings into the `通用` (`General`) settings tab; keep `#settings-follow-select` strictly inside the `MCP 接入 (推荐)` tab.
- Don't float colored path-preview pills above inputs when `{component.input-affix-group}` already displays the folder prefix and `.md` suffix inline.
- Don't use boxed `"Esc"` text buttons in modal headers; always use `{component.button-icon-close}` (`28×28px` `×` SVG icon button).
- Don't use `linear-gradient` or `radial-gradient` anywhere in the bottom bi-temporal timeline dock (`#aeon-scrubber-dock`).
- Don't repeat bilingual parentheticals on obvious form labels (write `文档标题`, not `文档标题 (Title)`).

## Responsive Behavior

### Breakpoints

| Name | Width | Key Changes |
|---|---|---|
| Compact Window | < 960px | Left sidebar collapses to out-of-flow hover overlay (`data-sidebar-state="collapsed"`); right document drawer defaults to `closed` (`0px`) or caps at `72%` width while leaving at least `280px` of canvas; modals cap at `92vw` |
| Standard Desktop | 960–1440px | Pinned `248px` left sidebar + fluid central WebGL2 canvas + drag-resizable (`560px` default, up to `920px`) right document drawer |
| Wide Studio | > 1440px | Full 3-column workbench with generous canvas breathing room; left sidebar resizable up to `420px` |

### Touch & Pointer Targets
- `{component.button-primary}` and `{component.button-ghost}` maintain `32px–36px` height with comfortable horizontal padding (`13px–15px`).
- `{component.button-icon-close}` is `28 × 28px` with `7px` hit padding.
- `{component.text-input}` and `{component.input-affix-group}` are `36px` tall.

### Collapsing Strategy
- Left sidebar (`#ks-sidebar`) collapses into the `44px` icon ribbon (`#ks-ribbon`) and peeks out-of-flow on ribbon hover without resizing the central canvas.
- Right document drawer (`#ks-editor-pane`) transitions its flex width (`0px ⇄ var(--drawer-w)`, `560px` default, `300px–920px`) while `.drawer-head` and `.drawer-full-body` maintain `min-width: var(--drawer-w)` to prevent text reflow. Clicking `#toggle-right-drawer-btn` cycles `closed → temporary → pinned → closed`, and dragging `.drawer-edge-grip` resizes `--drawer-w` live.

## Iteration Guide

1. Focus on ONE component at a time and reference its YAML key (`{component.modal-card}`, `{component.input-affix-group}`, `{component.button-primary}`).
2. Variants of an existing component (`-active`, `-disabled`, `-focused`) live as separate entries in `components:`.
3. Use `{token.refs}` across specifications rather than ad-hoc hex values.
4. Keep chrome surfaces strictly in the warm charcoal-obsidian ladder (`#08080a` → `#0d0d0c` → `#0f0f0e` → `#141413` → `#1c1b19` → `#242320`).
5. Reserve semantic hues (`{colors.success}`, `{colors.accent-indigo}`, `{colors.warning}`, `{colors.error}`) for graph data, inline AST tokens, and `6px` status dots—never for structural borders.

## Known Gaps

- `Copernicus` and `StyreneB` are proprietary Anthropic typefaces; on macOS/Windows/Linux desktops without those licenses, the system relies on the documented fallback stack (`Tiempos Headline` / `Songti SC` / `Georgia` for serif display and `Inter` / `PingFang SC` / `-apple-system` for humanist sans).
- Canvas colors do not come from CSS variables: the 2D/3D canvas reads canvas theme tokens (`canvas.ground`, `canvas.grid`, `accent.primary`, `surface.card`, ...) resolved by `keystave-core` from the five built-in presets in `crates/keystave-core/assets/canvas-themes/*.yml` (`cosmos` 深空星图, the default; `sky` 天空浮岛; `metropolis` 赛博夜城; `oasis` 纪念碑绿洲; `studio` 石墨工作台) and the vault's `.keystave/themes/*.yml` ([`docs/modules/canvas-themes.md`](docs/modules/canvas-themes.md)). Each 3D world floor keeps its procedural palette inside its style module (`apps/desktop/src/sdf/`). Status hues are the same in every theme (`stale` amber `#F59E0B`, `falsified` rose `#F43F5E`); the principle tier (`tier.principle`, champagne gold `#D9C38C`), the 2D card ink ladder (`ink.*`, the warm ladder above) and the what-if branch colors (`branch.palette: auto`) come from the theme, with shared defaults. Edges take the theme's `edge` style (`filament`, `ribbon`, `packet`, `solid`), the 2D grid its `backdrop2d` style (`dots`, `lines`, `plain`) and the 2D node cards its `card` style (`obsidian`, `outline`); each module's look can be tuned with module params. Users pick and customize canvas themes in Settings > General (`#settings-canvas-theme-group`).
