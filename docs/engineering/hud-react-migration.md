# HUD Migration to React

> **Status: Proposed (draft, 2026-11-02; D2 revised the same day to the latest shadcn/ui on Base UI with Tailwind v4).** Nothing in this document is in effect. Until Phase 0 lands, [`AGENTS.md`](../../AGENTS.md) §1 and [PIT-02](pitfalls-playbook.md) still govern the HUD: `index.html` is the only HUD markup.

This plan moves the HUD panels of `apps/desktop` (sidebars, drawer chrome, docks, modals, agent panel) from hand-written DOM code to React components built on shadcn/ui, one panel at a time, while the canvas renderer, CodeMirror and the plugin contract stay as they are.

## 1. Why

The HUD began as a 10k-line HTML string inside the Rust host (`3b5438f`), served by a hand-rolled HTTP server with no JS build step. The Tauri v2 move (`55c4090`) lifted that string into `index.html` and kept the paradigm. No document records a decision against a framework; the current shape is path dependency.

Costs visible in the code today (baseline, non-test TS under `apps/desktop/src`):

| Symptom | Evidence |
| :--- | :--- |
| Hand-written reconciliation | `workspaceSync.ts` pushes every snapshot into every panel and compares `lastRendered{ProjSelect,VaultFileList,EntityList,MutationList}Html` strings to avoid rebuilding DOM (lost focus and scroll). |
| Injection surface | 78 `innerHTML =` assignments, 256 `escapeHtml` call sites. One missed escape is an XSS in a webview that can write the vault and call `byok_proxy_request`. |
| Stringly-typed markup binding | 622 `getElementById` / `querySelector` calls; PIT-02 records a write to `.keystave-obsidian-ide`, which `index.html` does not contain, that type checking cannot catch. |
| Shared mutable state | `wb` (`workbench/core/state.ts`) holds HUD and per-frame canvas state side by side; upward calls need `core/hooks.ts`; `bootWorkbench()` depends on listener registration order. |
| Hand-built primitives | Custom select portal (PIT-03/04), modals (`core/modals.ts`), singleton tooltips, menu hover pill (PIT-13), toasts, each without focus trapping or full keyboard support. `shadcnPrimitives.ts` copies shadcn/ui's class conventions as HTML-string renderers but none of its components. |

## 2. Scope and Non-Goals

**In scope**: the DOM panels in `workbench/{agent,dock,drawer,editor,sidebar,overview,toolbar,settings,tray,project,core}` and `workspaceSync.ts` (about 15.6k lines), the modals in `index.html`, and the host elements for plugin slots.

**Not in scope**:

- Canvas rendering (`workbench/canvas`, `workbench/layout`, `src/sdf`, `cameraRig3d.ts`, `meshes3d.ts`, `sdfStudioRenderer.ts`, about 20k lines) stays imperative. `#ks-graph-pane` stays in `index.html`; only its overlay controls may become components in Phase 7.
- CodeMirror stays; a component mounts it once through a ref.
- The public plugin contract ([`plugin-kernel.md`](../modules/plugin-kernel.md) §3) does not change.
- The Rust host, IPC commands and snapshot shape do not change.
- The visual design does not change: [`DESIGN.md`](../../DESIGN.md) tokens and `src/styles/*.css` stay, and shadcn/ui components are themed from the same tokens (D8).

## 3. Decisions

| # | Decision | Reason |
| :--- | :--- | :--- |
| D1 | **React 19** (`react`, `react-dom`). | shadcn/ui is React-only, and React has the largest set of accessible primitives and test tooling. Bundle size is not a constraint: the UI loads from `tauri://localhost` and the unminified bundle is already 3.8 MB. |
| D2 | **Latest shadcn/ui (CLI `shadcn` 4.x) on Base UI** (`@base-ui/react`). Components are generated into the repo with `shadcn add` and owned by the repo. Installed manually: `shadcn init` only knows the `next`, `vite`, `start`, `react-router`, `laravel` and `astro` templates, and it would write its own palette over `tokens.css`. The `renderShadcn*Html` renderers and `cn()` in `shadcnPrimitives.ts` give way to the generated components and the `cn` package. | Base UI has been shadcn/ui's default and recommended component library for new projects since July 2026 (`shadcn init -b base`, the default; `-b radix` and `-b aria` are opt-in). Radix stays supported, but components that exist only for Base UI never reach Radix. Base UI composes with a `render` prop instead of Radix's `asChild`. |
| D3 | **One external store** for HUD state (`zustand/vanilla` `createStore`, read in React through `useStore` with selectors; legacy modules use `getState()` / `setState()`). Updates replace objects, never mutate them. Per-frame canvas fields (`panX`, `zoom`, hover and mix maps, morph state) stay plain fields on `wb` and never enter the store. | React needs a subscribable source; legacy code needs synchronous reads. Keeping per-frame state out prevents a render per animation frame. |
| D4 | **One React root** (`#ks-react-root`) rendering `<HudRoot>`, which portals each migrated panel into its container in `index.html`. The root renders inside `mountPanels()` with `flushSync`, so panels exist before `wireHudControls()` runs. Base UI popups (dialogs, selects, tooltips) portal into one container, `#ks-react-portal`, which sits above the legacy overlays; the z-index scale goes into `tokens.css`. | One root shares the store, language and portal container, and commits once per update. `flushSync` keeps the boot listener order deterministic. Legacy overlays use z-index 100–660 today (`#ks-custom-select-portal` is 650), so popups need an explicit layer; Base UI's own guidance is to isolate the app root's stacking context (`isolation: isolate`). |
| D5 | **Two test runners.** Pure logic stays in `.ts` modules tested by `node --test`, the existing pattern (`byokModel.ts`, `trayModel.ts`). Components are tested in `src/**/*.test.tsx` with Vitest, happy-dom and `@testing-library/react`. `pnpm test` runs both. | Node 24 type stripping cannot load `.tsx`. |
| D6 | **Plugin slots stay DOM-based.** A `<PluginSlot slot="...">` component renders an empty host element that React never fills and hands it to `PluginDomMounter` through a ref. | Plugins keep `render(ctx) => teardown` and sanitized HTML fragments. A React-native slot API is optional later work (§8). |
| D7 | **Build.** JavaScript stays on esbuild, which compiles TSX and takes the automatic JSX runtime from `tsconfig.json` (`"jsx": "react-jsx"` is already set); add `--define:process.env.NODE_ENV='"production"'` to `build` (`"development"` in `dev`). CSS leaves esbuild for `@tailwindcss/cli`: `tailwindcss -i src/styles/index.css -o dist/workbench-bundle.css`, with `--watch` in `scripts/dev.mjs`. | esbuild only defaults `NODE_ENV` to production when minifying, and `build` does not minify. esbuild has no official Tailwind v4 integration; the CLI also inlines the legacy `@import`s. |
| D8 | **Tailwind v4 next to the legacy CSS** (details in §3.1). | shadcn/ui components are written in Tailwind v4 utilities. The legacy CSS must keep rendering exactly as before. |
| D9 | **Aliases through `package.json#imports`**: `#components/*` → `./src/components/*.tsx`, `#lib/*` → `./src/lib/*.ts`, `#hooks/*` → `./src/hooks/*.ts`. `tsconfig.json` moves to `"module": "ESNext"`, `"moduleResolution": "bundler"`, `"resolvePackageJsonImports": true`. | shadcn/ui's aliases need either tsconfig `paths` or `package.json#imports`, and only `imports` also resolves at runtime under `node --test` and esbuild. shadcn's manual setup asks for bundler resolution with `imports`. |

### 3.1 Tailwind v4 next to the legacy CSS

Checked against `tailwindcss` 4.3.3 in a scratch build on 2026-11-02.

1. **No Preflight, Tailwind sees only `.tsx`.** `src/styles/index.css` becomes:

   ```css
   @layer theme, base, components, utilities;
   @import "tailwindcss/theme.css" layer(theme);
   @import "tailwindcss/utilities.css" layer(utilities) source(none);
   @source "../**/*.tsx";
   @import "tw-animate-css";
   @import "shadcn/tailwind.css";
   /* @theme inline mapping (item 4), scoped base rules (item 3), then the legacy imports as today */
   ```

   With automatic detection, Tailwind would also generate utilities for class names found in legacy `.ts` files (`flex`, `hidden`, `border`, ...) and restyle legacy markup. `source(none)` plus the `.tsx` glob generates nothing from them.
2. **The legacy universal reset moves into `@layer base`.** `tokens.css:61` (`* { box-sizing: border-box; margin: 0; padding: 0 }`) is unlayered today, and unlayered rules beat every layer whatever their specificity, so it would cancel every `p-*` and `m-*` utility inside shadcn/ui components. Legacy markup renders the same either way: its class rules already beat `*`, and a layered reset still beats browser defaults. No other bare element selector exists in the legacy CSS besides `select.ks-select` and `body.<state>` rules.
3. **A scoped subset of Preflight** in `@layer base`, applied only under `[data-react-island]` and `#ks-react-portal`: form controls inherit font and color with a transparent background, and the default border color is `var(--border)` (shadcn/ui's global `border-border` rule, scoped). Borders themselves need no reset: v4's `border` utility sets `border-style: var(--tw-border-style)`, which starts as `solid`.
4. **Tokens are mapped, not changed.** `tokens.css` already defines shadcn/ui's variable names (`--background`, `--foreground`, `--card`, `--popover`, `--primary`, `--secondary`, `--muted`, `--accent`, `--destructive`, `--border`, `--input`, `--ring`, `--radius` and the `-foreground` pairs). An `@theme inline` block points `--color-*` and the radius scale at them. Legacy `:root` variables are unlayered, so they also win over Tailwind's same-named theme variables (`--font-sans`, `--font-mono`) and the HUD fonts stay.
5. **Dark only.** `<html>` gets `class="dark"`, so shadcn/ui's `dark:` variants apply.
6. **`components.json`**: `"style": "base-nova"`, `"rsc": false`, `"tsx": true`, `tailwind.config: ""` (v4), `tailwind.css: "src/styles/index.css"`, `"cssVariables": true`, `"baseColor": "neutral"` (it only seeds generation; colors come from `tokens.css`), `aliases` on the `#` imports from D9.

### 3.2 File layout

The module graph stays acyclic ([`spatial-workbench.md`](../modules/spatial-workbench.md) §3):

| Path | Contents | May import |
| :--- | :--- | :--- |
| `src/components/ui/*.tsx` | Components generated by `shadcn add`, adjusted to the house rules (§4.8) | `#lib/*`, `@base-ui/react` |
| `src/lib/utils.ts` | `export { cn } from "cn"` | |
| `workbench/core/hudStore.ts` | Store, actions, selectors | `core/*` |
| `workbench/ui/*.tsx` | Project-only pieces: `Icon` (wraps `icons.ts`), `PluginSlot`, the portal container | `core/*`, `#components/ui/*` |
| `workbench/<domain>/*.tsx` | Panel components (`ExportProjectDialog.tsx`, ...) | `#components/ui/*`, `workbench/ui/*`, `core/*`, that domain's `.ts` models |
| `workbench/hudRoot.tsx` | `<HudRoot>` and the portal map | domain components |

## 4. Coexistence Rules (Phase 0 through Phase 7)

1. **One owner per subtree.** A React-owned container carries `data-react-island="<name>"`. Legacy code never queries inside it or inside `#ks-react-portal`; React code never queries outside its island and uses refs and the store instead. This keeps the PIT-02 rule in spirit: each piece of markup still has exactly one source.
2. **Document-wide legacy walkers skip islands and the portal container**: `applyLanguage` (`language.ts:23`, `[data-i18n]` walk), `initCustomSelectsAndMenuHoverTransitions` (`toolbar/customSelect.ts:218`) and `wireModalBackdrops` (`core/modals.ts:23`). Components never use `data-i18n`; they render `t()` output and subscribe to `lang` in the store.
3. **Cross-boundary calls go through store actions**, never through DOM. Example: the legacy opener of the export dialog becomes `hudStore.getState().openDialog("export")`.
4. **Escape and outside click.** Base UI popups handle their own. The `Escape` branch in `globalInput.ts` returns early while the store reports an open popup, so one key press closes only the topmost layer. Drawer dismissal (`Esc`, canvas click, grip click, `Cmd+K` / `Cmd+J`) keeps working when no popup is open.
5. **`dangerouslySetInnerHTML` only on an allowlist**: sanitized plugin fragments (`sanitizePluginHtmlFragment`), sanitized agent markdown, and the trusted SVG constants in `icons.ts` (inside `<Icon>` only). A test greps `.tsx` files for other uses.
6. **[`AGENTS.md`](../../AGENTS.md) §1.5 invariants carry over unchanged** (custom dialogs only, no emoji, no left-border highlights, no gradients in `#aeon-scrubber-dock`, three separate sidebar panels, `--drawer-w` with transform-only rail transitions, opaque `.cm-gutters`, BYOK dimming via `data-byok-ready`). Each migrated panel gets component tests for the invariants that apply to it.
7. **CSP is unaffected.** React event props are delegated listeners, not inline `on*=` attributes (PIT-24). Tailwind output is a static stylesheet. Base UI positioning writes inline `style`, which `style-src 'unsafe-inline'` allows. Never use `javascript:` URLs.
8. **Generated components follow the house rules.** shadcn/ui's code is a starting point the repo owns. A test scans `src/components/ui/` for left-edge indicators (`border-l`, `border-s`), gradient utilities (`bg-linear-*`, `bg-radial-*`, `bg-conic-*`), emoji and `window.alert` / `confirm` / `prompt`. Icons keep a 1.5–1.8px stroke (lucide defaults to 2px). Before updating a component from upstream, review `shadcn add <name> --diff`.

## 5. Phases

Each phase is one or more independent PRs. After every PR the app runs and all [`AGENTS.md`](../../AGENTS.md) §4 gates pass, so the migration can stop after any phase and leave a consistent app.

### Phase 0: Infrastructure (no visible change)

- Dependencies (latest on npm, 2026-11-02): `react` / `react-dom` 19.3.1, `@base-ui/react` 1.9.0, `shadcn` 4.23.0, `tailwindcss` and `@tailwindcss/cli` 4.3.3, `class-variance-authority` 0.7.1, `cn` 0.5.2, `lucide-react` 1.66.0, `tw-animate-css` 1.4.0, `zustand` 5.0.16; dev: `@types/react`, `@types/react-dom`, `vitest` 5.0.5, `happy-dom` 21.0.4, `@testing-library/react` 16.3.3.
- CSS restructure (§3.1), `components.json`, `tsconfig.json` and `package.json#imports` (D9), and the build split (D7). Then `shadcn add button dialog` as the first generated components.
- Add `hudStore.ts`, `hudRoot.tsx`, `#ks-react-portal`, `<Icon>` and `<PluginSlot>`. `hooks.onSnapshotApplied` writes the snapshot into the store; `callIpcResult` already skips it for `snapshot_state` polls whose `computeSnapshotUiDigest` is unchanged, so polling every 2 s does not cause renders. `applyLanguage` writes `lang`.
- `mountPanels()` creates the root with `flushSync`; add the island guards from §4.2, the house-rule scan from §4.8, the Vitest config, and extend `pnpm test`.
- Docs in the same PR: [`AGENTS.md`](../../AGENTS.md) §1 (the markup-source rule becomes "`index.html` is the shell and the not-yet-migrated panels; a migrated panel's markup lives only in its component"; the module boundary for `apps/desktop` adds `src/components/ui/`), [PIT-02](pitfalls-playbook.md), [`spatial-workbench.md`](../modules/spatial-workbench.md) §3, [`DESIGN.md`](../../DESIGN.md) (shadcn/ui on Base UI as the component base), and register this document in the §2 Intent Router.
- **Done when** an empty `<HudRoot>` renders in the desktop window; screenshots of the main views (canvas, drawer, settings, dock) match before and after the CSS restructure; a component test renders a shadcn `Button` inside an island with its padding intact; and a test proves that a snapshot differing only in `latest_frame` causes zero renders.

### Phase 1: Pilot, the export-project dialog

- Chosen because only `project/exportProjectModal.ts` references its 13 element ids, and it still covers a dialog, a radio group (`#export-scope-cards`), option toggles and an `innerHTML` list (`#export-file-list-preview`).
- Move `index.html` lines 1329–1393 into `project/ExportProjectDialog.tsx` on shadcn `Dialog`, `RadioGroup` and `Checkbox`. `projectExport.ts` stays a pure model under `node --test`. Remove the dialog's `wire*` call.
- Record the deltas: lines, `escapeHtml` and DOM-query counts, and behavior (focus trap, `Esc`, focus returned to the opener).
- **Exit: go/no-go review by the owner** before Phase 2. Rollback is reverting one PR.

### Phase 2: Remaining standalone dialogs

Create-doc (`editor/createDocModal.ts`), what-if create and step (`dock/whatIfModals.ts`, `dock/whatIfControls.ts`), AI-convert overwrite and confirm popover, create-project. Adds shadcn `Select` (its popup portals into `#ks-react-portal`, which keeps the PIT-03 / PIT-04 fixes without `#ks-custom-select-portal`), `Tabs` and `Popover`. `wireModalBackdrops` stops handling migrated dialogs.

### Phase 3: Left sidebar and ribbon

Keyed lists replace the `lastRendered*Html` string comparisons in `workspaceSync.ts`. The `docs`, `entities` and `mutations` panels stay three separate full-height panels. Plugin sidebar tabs mount through `<PluginSlot>`. shadcn `Tooltip` replaces the `#ks-sidebar-tooltip` singleton. shadcn's `Sidebar` block is not used: its layout does not match the ribbon and three-panel model.

### Phase 4: Settings modal

The settings ids (`index.html` lines 584–1032) are referenced from about 16 modules, among them `byokSettings.ts`, `themeSettings.ts`, `customSelect.ts`, `agentInteractions.ts` and `systemTray.ts`. First move those external reads and writes onto store selectors and actions, then move the markup. `data-byok-ready` and the key placeholder still come from the pure functions in `byokModel.ts`. Plugin settings render in React straight from the declarative `manifest.settingsSchema`.

### Phase 5: Bottom dock

Timeline and what-if dock (1,957 lines, 107 DOM queries). Keep the single-child `0fr -> 1fr` grid collapse ([`motion-and-interactions.md`](../design/motion-and-interactions.md)) and the no-gradient rule. The playhead moves every frame during playback, so it stays imperative behind a ref and its position never enters the store.

### Phase 6: Agent panel

2,664 lines. The feed becomes a keyed list; a streaming token updates one message, not the list. Tool card renderers registered through `registerToolRenderer` keep returning sanitized HTML for now. `#agent-byok-hijack-view` and the `data-byok-ready` dimming keep their behavior.

### Phase 7: Drawer shell, toolbar, overview, tray, then cleanup

- Right drawer: width stays in `--drawer-w`, rail transitions stay transform-only (PIT-06), CodeMirror mounts once through a ref, the gutter stays opaque (PIT-11).
- shadcn `Toast` replaces `#ks-toast-container`.
- Cleanup: delete the `wire*` functions of migrated panels, `shadcnPrimitives.ts`, the `lastRendered*Html` caches and the island guards once no legacy walker remains. `index.html` shrinks to the shell, `#ks-graph-pane`, `#ks-react-root` and `#ks-react-portal`.

## 6. Risks

| Risk | Mitigation |
| :--- | :--- |
| React commits after legacy wiring has run, breaking listener order | `flushSync` in `mountPanels()` (D4); migrated panels own their own listeners. |
| Legacy walkers rewrite React-owned DOM (React's view then goes stale) | Island guards (§4.2) plus one test per walker on a fixture that contains an island. |
| Unlayered legacy CSS overrides Tailwind utilities inside components | Universal reset moved into `@layer base` (§3.1 item 2); the Phase 0 padding test; no other bare element selectors exist today. |
| Tailwind restyles legacy markup | `source(none)` plus the `.tsx` glob (§3.1 item 1), checked in the scratch build; the Phase 0 screenshot comparison. |
| Generated components break house rules or drift from upstream | §4.8 scan in `pnpm test`; review `shadcn add --diff` before updates. |
| Bundler resolution stops rejecting extensionless relative imports that `node --test` cannot load | Keep explicit `.ts` extensions in `.ts` files; the `node --test` run fails on any miss. |
| `Esc` handled by both Base UI and `globalInput.ts` | §4.4 and a test with a dialog open over an expanded drawer. |
| Render churn from the 2 s snapshot poll | Digest gate before the store write; selectors with shallow equality; the zero-render test from Phase 0. |
| Per-frame canvas state leaking into React | D3; review checklist item on every migration PR. |
| A long period with two paradigms | Independent PRs with a consistent app after each; explicit go/no-go after Phase 1. |
| Two test runners | Accepted; pure models stay on `node --test`, which remains the bulk of the suite. |

## 7. Success Metrics

| Metric | Baseline (2026-11-02) | Target after Phase 7 |
| :--- | :--- | :--- |
| `index.html` | 1,550 lines, 321 ids | Shell, `#ks-graph-pane`, root and portal container only |
| `innerHTML =` (non-test TS) | 78 | Only `PluginDomMounter` and sanitized fragments |
| `escapeHtml` call sites | 256 | Under 30 |
| `getElementById` / `querySelector` | 622 | 0 in migrated panel folders |
| `workbench.test.ts` tests reading `INDEX_HTML` | 12 of 35 | Only shell and canvas assertions |

Phase 1 reports the same metrics for the pilot dialog so the go/no-go rests on numbers.

## 8. Open Questions for the Owner

Decided 2026-11-02: the latest shadcn/ui on Base UI, with Tailwind v4 (D2, D8).

1. **Icons**: lucide (shadcn/ui's default `iconLibrary`, stroke set to 1.75px) for generated components, or the existing set in `icons.ts` everywhere?
2. **Store (D3)**: `zustand` (recommended), or a hand-written store of about 40 lines on `useSyncExternalStore`?
3. **Plugins (D6)**: should plugins later get a React slot API next to the DOM one?
