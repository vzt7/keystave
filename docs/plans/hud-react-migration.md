# HUD Migration to React

> **Status: Accepted; Phase 0 implemented (2026-11-02, branch `feat/hud-react-phase0`).** Drafted and revised on 2026-11-02 (D2 moved to the latest shadcn/ui on Base UI with Tailwind v4; review findings added as D10, §4.4, §4.9, §4.10, the second Phase 1 pilot and §5 sizing; the owner's answers recorded in §8). With Phase 0, [`AGENTS.md`](../../AGENTS.md) §1 and [PIT-02](../engineering/pitfalls-playbook.md) carry the D10 rule. Phases 1–7 have not started.

This plan moves the HUD panels of `apps/desktop` (sidebars, drawer chrome, docks, modals, agent panel) from hand-written DOM code to React components built on shadcn/ui, one panel at a time, while the canvas renderer, CodeMirror and the plugin contract stay as they are.

## 1. Why

The HUD began as a 10k-line HTML string inside the Rust host (`3b5438f`), served by a hand-rolled HTTP server with no JS build step. The Tauri v2 move (`55c4090`) lifted that string into `index.html` and kept the paradigm. No document records a decision against a framework; the current shape is path dependency.

Costs visible in the code today (baseline, non-test TS under `apps/desktop/src`):

| Symptom | Evidence |
| :--- | :--- |
| Hand-written reconciliation | `workspaceSync.ts` pushes every snapshot into every panel and compares `lastRendered{ProjSelect,VaultFileList,EntityList,MutationList}Html` strings to avoid rebuilding DOM (lost focus and scroll). |
| Injection surface | 78 `innerHTML =` assignments, 256 `escapeHtml` call sites. One missed escape is an XSS in a webview that can write the vault and call `byok_proxy_stream`. |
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
| D6 | **Plugin slots stay DOM-based.** A `<PluginSlot slot="...">` component renders an empty host element that React never fills and hands it to `PluginDomMounter` through a ref. | Plugins keep `render(ctx) => teardown` and sanitized HTML fragments. Whether to add a React slot API is decided after Phase 7 (§8). |
| D7 | **Build.** JavaScript stays on esbuild, which compiles TSX and takes the automatic JSX runtime from `tsconfig.json` (`"jsx": "react-jsx"` is already set); add `--define:process.env.NODE_ENV='"production"'` to `build` (`"development"` in `dev`). CSS leaves esbuild for `@tailwindcss/cli`: `tailwindcss -i src/styles/index.css -o dist/workbench-bundle.css`, with `--watch` in `scripts/dev.mjs`. | esbuild only defaults `NODE_ENV` to production when minifying, and `build` does not minify. esbuild has no official Tailwind v4 integration; the CLI also inlines the legacy `@import`s. |
| D8 | **Tailwind v4 next to the legacy CSS** (details in §3.1). | shadcn/ui components are written in Tailwind v4 utilities. The legacy CSS must keep rendering exactly as before. |
| D9 | **Aliases through `package.json#imports`**: `#components/*` → `./src/components/*.tsx`, `#lib/*` → `./src/lib/*.ts`, `#hooks/*` → `./src/hooks/*.ts`. `tsconfig.json` moves to `"module": "ESNext"`, `"moduleResolution": "bundler"`, `"resolvePackageJsonImports": true`. | shadcn/ui's aliases need either tsconfig `paths` or `package.json#imports`, and only `imports` also resolves at runtime under `node --test` and esbuild. shadcn's manual setup asks for bundler resolution with `imports`. |
| D10 | **`index.html` stops being the only HUD markup source.** This changes written rules; the owner approved it on 2026-11-02 (§8), and the documents change in the Phase 0 PR: [`AGENTS.md`](../../AGENTS.md) §1 ("HUD markup has one source: `index.html`. Never add a second (TS-rendered) copy") becomes "each piece of HUD markup has one source: `index.html` for the shell, the canvas and the panels not yet migrated, the component for a migrated panel"; §1 adds `src/components/ui/` to the `apps/desktop` layout; §1.5 points chips, badges and cards of migrated panels at `src/components/ui/` instead of `shadcnPrimitives.ts`; §4 notes that `build` runs the Tailwind CLI and `pnpm test` runs Vitest. [PIT-02](../engineering/pitfalls-playbook.md) gains the component side: a migrated panel's markup is asserted by its component tests, and runtime-derived attributes still come from pure functions. | The rule exists so that tests and runtime never read different copies of the markup (PIT-02). §4.1 keeps that: each subtree still has exactly one source, which may now be a component. Stating the change as a decision lets the owner approve it on its own, instead of finding it in a Phase 0 documentation bullet. |

### 3.1 Tailwind v4 next to the legacy CSS

Checked against `tailwindcss` 4.3.3 in a scratch build on 2026-11-02.

1. **No Preflight, Tailwind sees only `.tsx`.** `src/styles/index.css` becomes:

   ```css
   @layer theme, base, components, utilities;
   @import "tailwindcss/theme.css" layer(theme);
   @import "tailwindcss/utilities.css" layer(utilities) source(none);
   @source "../**/*.tsx";
   @source not "../**/*.test.tsx";
   @import "tw-animate-css";
   @import "shadcn/tailwind.css";
   /* @theme inline mapping (item 4), scoped base rules (item 3), then the legacy imports as today */
   ```

   With automatic detection, Tailwind would also generate utilities for class names found in legacy `.ts` files (`flex`, `hidden`, `border`, ...) and restyle legacy markup. `source(none)` plus the `.tsx` glob generates nothing from them; test files are excluded too, because their prose (`container.hidden`) would otherwise emit `.container` and `.hidden`. Tailwind still matches words anywhere in a component file, so `reactHouseRules.test.ts` compiles the CSS and fails when a generated utility has the name of a class that `index.html`, the legacy CSS or a `.ts` class string uses.
2. **The legacy universal reset moves into `@layer base`.** `tokens.css:61` (`* { box-sizing: border-box; margin: 0; padding: 0 }`) is unlayered today, and unlayered rules beat every layer whatever their specificity, so it would cancel every `p-*` and `m-*` utility inside shadcn/ui components. Legacy markup renders the same either way: its class rules already beat `*`, and a layered reset still beats browser defaults. The only other unlayered rules whose subject is `*` are three drag-state rules that set `cursor` and `user-select` (`body.ks-canvas-dragging *`, `body.ks-drawer-resizing *`, `.ks-workspace[data-sidebar-resizing="true"] *`), and no unlayered rule targets a bare element globally; `reactHouseRules.test.ts` keeps it that way. About 80 legacy rules do target a tag inside a legacy container (`.ap-body p`, `.ks-form-field > input`, `.ribbon-icon svg`). They reach an island only when it sits inside that container, so the phase that migrates a container removes or scopes that container's rules.
3. **A scoped subset of Preflight** in `@layer base`, applied only under `[data-react-island]` and `#ks-react-portal`: form controls inherit font and color with a transparent background, and the default border color is `var(--border)` (shadcn/ui's global `border-border` rule, scoped). Borders themselves need no reset: v4's `border` utility sets `border-style: var(--tw-border-style)`, which starts as `solid`.
4. **Tokens are mapped, not changed.** `tokens.css` already defines shadcn/ui's variable names (`--background`, `--foreground`, `--card`, `--popover`, `--primary`, `--secondary`, `--muted`, `--accent`, `--destructive`, `--border`, `--input`, `--ring`, `--radius` and the `-foreground` pairs). An `@theme inline` block points `--color-*` and the radius scale at them. Legacy `:root` variables are unlayered, so they also win over Tailwind's same-named theme variables (`--font-sans`, `--font-mono`) and the HUD fonts stay.
5. **Dark only.** `<html>` gets `class="dark"`, so shadcn/ui's `dark:` variants apply.
6. **`components.json`**: `"style": "base-nova"`, `"rsc": false`, `"tsx": true`, `tailwind.config: ""` (v4), `tailwind.css: "src/styles/index.css"`, `"cssVariables": true`, `"baseColor": "neutral"` (it only seeds generation; colors come from `tokens.css`), `aliases` on the `#` imports from D9.

### 3.2 File layout

The module graph stays acyclic ([`spatial-workbench.md`](../modules/spatial-workbench.md) §3):

| Path | Contents | May import |
| :--- | :--- | :--- |
| `src/components/ui/*.tsx` | Components generated by `shadcn add`, adjusted to the house rules (§4.8) | `#lib/*`, `#components/icon`, `@base-ui/react` |
| `src/lib/portal.ts` | `hudPortalContainer()`, the default `container` of every generated portal (D4) | |
| `workbench/core/hudStore.ts` | Store, actions, selectors | `core/*` |
| `workbench/core/islands.ts` | `isReactOwned()`, the guard legacy walkers use (§4.1, §4.2) | |
| `src/components/icon.tsx` | `<Icon>`, which renders the SVG constants of `icons.ts`; generated components import it instead of `lucide-react` (§8) | `../icons.ts` |
| `workbench/ui/*` | Project-only pieces: `useHudStore.ts`, `PluginSlot.tsx`, `PluginModalHost.tsx` (Phase 2, §4.10) | `core/*`, `#components/*` |
| `workbench/<domain>/*.tsx` | Panel components (`ExportProjectDialog.tsx`, ...) | `#components/ui/*`, `workbench/ui/*`, `core/*`, that domain's `.ts` models |
| `workbench/hudRoot.tsx` | `<HudRoot>`, the portal map and `mountHudRoot()` | domain components |
| `src/main.tsx` | Bundle entry: loads `browserEntry.ts`, installs `mountHudRoot` as a hook, because `browserEntry.ts` must stay loadable by `node --test` | `browserEntry.ts`, `workbench/hudRoot.tsx` |

Generated components import `cn` from the `cn` package directly, so there is no `src/lib/utils.ts`.

## 4. Coexistence Rules (Phase 0 through Phase 7)

1. **One owner per subtree.** A React-owned container carries `data-react-island="<name>"`. Legacy code never queries inside it or inside `#ks-react-portal`; React code never queries outside its island and uses refs and the store instead. This keeps the PIT-02 rule in spirit: each piece of markup still has exactly one source.
2. **Document-wide legacy walkers skip islands and the portal container**: `applyLanguage` (`language.ts:23`, `[data-i18n]` walk), `initCustomSelectsAndMenuHoverTransitions` (`toolbar/customSelect.ts:218`) and `wireModalBackdrops` (`core/modals.ts:23`). Components never use `data-i18n`; they render `t()` output and subscribe to `lang` in the store.
3. **Cross-boundary calls go through store actions**, never through DOM. Example: the legacy opener of the export dialog becomes `hudStore.getState().openDialog("export")`. The store keeps its own copy of the snapshot, so legacy code that writes `wb.SNAP` fields in place (`latest_frame` on every poll) never mutates it; a legacy write that React panels must see also calls `patchSnapshot` (today `active_theme_id` in `toolbar/viewControls.ts` and `active_file_content` in `pluginHostBootstrap.ts`).
4. **Escape and outside click.** Base UI listens for `keydown` on `document` (bubble phase). When Escape closes a popup it calls `preventDefault()` and `stopPropagation()`, and among nested dialogs only the topmost reacts (checked in `@base-ui/react` 1.9.0, `floating-ui-react/hooks/useDismiss.js` and `dialog/root/useDialogRoot.js`). `globalInput.ts` listens on `window`, so it never sees that key press, and one press closes only the topmost layer. As a second guard, which needs no store flag, the `Escape` branch starts with `if (ev.defaultPrevented) return;`. Components never call `eventDetails.allowPropagation()` for Escape. Caveat: CodeMirror also calls `preventDefault()` when its keymap handles Escape (for example `simplifySelection` with a selection in the editor), and today the drawer chain still runs after it, so the guard would change that; Phase 1a decides with a test whether to accept it or to check for an open popup instead. For outside clicks, the legacy dismissal checks treat `#ks-react-portal` as inside: the drawer's exclusion list (`editor/documentDrawer.ts:203`, which already lists `#ks-custom-select-portal` and `.ks-modal-backdrop`) and the dock and what-if checks in `wireOutsideClickDismissal` (`globalInput.ts:29`). Otherwise a click inside a Base UI popup would close the drawer or dock behind it. Drawer dismissal (`Esc`, canvas click, grip click, `Cmd+K` / `Cmd+J`) keeps working when no popup is open.
5. **`dangerouslySetInnerHTML` only on an allowlist**: sanitized plugin fragments (`sanitizePluginHtmlFragment`), sanitized agent markdown, and the trusted SVG constants in `icons.ts` (inside `<Icon>` only). A test greps `.tsx` files for other uses.
6. **[`AGENTS.md`](../../AGENTS.md) §1.5 invariants carry over unchanged** (custom dialogs only, no emoji, no left-border highlights, no gradients in `#aeon-scrubber-dock`, three separate sidebar panels, `--drawer-w` with transform-only rail transitions, opaque `.cm-gutters`, BYOK dimming via `data-byok-ready`). Each migrated panel gets component tests for the invariants that apply to it.
7. **CSP is unaffected.** React event props are delegated listeners, not inline `on*=` attributes (PIT-24). Tailwind output is a static stylesheet. Base UI positioning writes inline `style`, which `style-src 'unsafe-inline'` allows. Never use `javascript:` URLs.
8. **Generated components follow the house rules.** shadcn/ui's code is a starting point the repo owns. A test scans `src/components/ui/` for left-edge indicators (`border-l`, `border-s`), gradient utilities (`bg-linear-*`, `bg-radial-*`, `bg-conic-*`), emoji, `window.alert` / `confirm` / `prompt`, and `lucide-react` imports. `shadcn add` writes lucide imports and adds `lucide-react` to `package.json`; replace them with `<Icon>`, remove the dependency, and add any missing glyph to `icons.ts` at a 1.5–1.8px stroke. Generated portals default their `container` to `hudPortalContainer()` (D4). Generated files keep upstream formatting so that `shadcn add <name> --diff` stays readable; review that diff before updating a component from upstream.
9. **No global shortcuts behind a modal.** While a modal dialog is open (a Base UI `Dialog` or a legacy `.ks-modal-backdrop.open`), `globalInput.ts` ignores `Cmd+K`, `Cmd+J`, `Cmd+\`, `Cmd+0` and plugin shortcuts. One helper, `isModalOpen()` in `core/modals.ts`, checks the store's open-dialog count and the legacy class. Today these shortcuts toggle the drawer and canvas behind a legacy modal; behind a Base UI dialog, its focus trap and backdrop would then keep the user from reaching what just opened. Non-modal popups (`Popover`, `Select`, `Tooltip`) do not block shortcuts. This also changes the legacy modals, which the owner accepted (§8); it ships in Phase 1 with a test.
10. **Plugin modals.** `ctx.ui.openModal` (`openPluginCustomModal`, `plugins/pluginDomMounter.ts:1118`) appends a `.ks-modal-backdrop` (z-index 100) to `document.body` and listens for Escape on `document`. Next to an open Base UI modal dialog it would sit under `#ks-react-portal` and that dialog's internal backdrop, so it could not be clicked, and the focus trap would keep the keyboard out of it. One Escape would also close both, because both listeners are on `document` and `stopPropagation()` does not stop other listeners on the same node. A plugin can open a modal while a dialog is open, through a shortcut or after an `await`.
   - Phase 1: `openPluginCustomModal` first closes the open React popups through a new `PluginHostEnvironment` callback, `closeHostPopups`, wired in `workbench/pluginHostBootstrap.ts`, so `src/plugins/` never imports the store.
   - Phase 2: plugin modals render through `<PluginModalHost>` as Base UI `Dialog`s from a store entry, so they stack with other dialogs and share the focus trap and the Escape order. The body is still `sanitizePluginHtmlFragment` output (on the §4.5 allowlist), and `onConfirm` still receives the modal element. The `ctx.ui.openModal` contract does not change.

## 5. Phases

Each phase is one or more independent PRs. After every PR the app runs and all [`AGENTS.md`](../../AGENTS.md) §4 gates pass, so the migration can stop after any phase and leave a consistent app.

Sizes are rough estimates for one engineer who knows the code, measured on 2026-11-02. "Legacy TS" counts the non-test lines the phase rewrites or deletes. After Phase 1, re-estimate the later phases from the pilots' actual time per line.

| Phase | Legacy TS | `index.html` lines | PRs | Effort |
| :--- | :--- | :--- | :--- | :--- |
| 0 Infrastructure | none (build, CSS, store) | a few | 1–2 | 3–5 days |
| 1 Pilots | ~210 (`exportProjectModal.ts` 144, `workspaceSync.ts` mutations block 64) | ~75 | 2 | 2–4 days |
| 2 Standalone dialogs | ~1,040 (create-project 295, AI-convert 311, create-doc 236, what-if modals 197) plus part of `whatIfControls.ts` and plugin modals | ~440 | 3–4 | 1.5–2 weeks |
| 3 Sidebar and ribbon | ~870 (`sidebar/` 334, `workspaceSync.ts` 539) | ~60 | 1–2 | 1 week |
| 4 Settings | ~1,425 (`settings/`) plus reads and writes in about 16 other modules | ~450 | 2–3 | 2–3 weeks |
| 5 Bottom dock | ~1,760 (`dock/` without the what-if modals) | ~95 | 2 | 2 weeks |
| 6 Agent panel | ~2,660 (`agent/`) | ~70 | 2–3 | 2–3 weeks |
| 7 Drawer, toolbar, overview, tray, cleanup | ~4,000 (`drawer/` 943, `editor/` without create-doc 908, `toolbar/` 1,109, `overview/` 398, `tray/` 619) plus parts of `core/` (1,997) | ~290 | 3–5 | 3–4 weeks |

In total about 13–17 engineer-weeks, spread over independent PRs.

### Phase 0: Infrastructure (no visible change)

**Done on 2026-11-02** (branch `feat/hud-react-phase0`). What differs from the plan below: the store write sits in `callIpcResult` next to `wb.SNAP` rather than in `hooks.onSnapshotApplied`, and stores a copy (§4.3); the bundle entry is a new `src/main.tsx`; the padding check is a static guard plus a real-browser check, because happy-dom does not compute the cascade. `components.json` keeps `aliases.utils`, which the CLI requires, although base-nova components import `cn` from the `cn` package.

- Dependencies (latest on npm, 2026-11-02): `react` / `react-dom` 19.3.1, `@base-ui/react` 1.9.0, `shadcn` 4.23.0, `tailwindcss` and `@tailwindcss/cli` 4.3.3, `class-variance-authority` 0.7.1, `cn` 0.5.2, `tw-animate-css` 1.4.0, `zustand` 5.0.16; dev: `@types/react` / `@types/react-dom` 19.3.0, `vitest` 5.0.5, `happy-dom` 21.0.4, `@testing-library/react` 16.3.3 with its peer `@testing-library/dom` 10.4.2. Build-only packages (`shadcn`, `tailwindcss`, `@tailwindcss/cli`, `tw-animate-css`) are devDependencies.
- CSS restructure (§3.1), `components.json`, `tsconfig.json` and `package.json#imports` (D9), and the build split (D7). Then `shadcn add button dialog` as the first generated components, with their icons switched to `<Icon>` (§4.8).
- Add `hudStore.ts`, `hudRoot.tsx`, `#ks-react-portal`, `<Icon>` and `<PluginSlot>`. `callIpcResult` writes the snapshot into the store next to `wb.SNAP`, after the `computeSnapshotUiDigest` check that already skips unchanged `snapshot_state` polls, so polling every 2 s does not cause renders. `applyLanguage` writes `lang`.
- `mountPanels()` creates the root with `flushSync`; add the island guards from §4.2, the house-rule scan from §4.8, the Vitest config, and extend `pnpm test`.
- Docs in the same PR: the [`AGENTS.md`](../../AGENTS.md) and [PIT-02](../engineering/pitfalls-playbook.md) changes listed in D10, [`spatial-workbench.md`](../modules/spatial-workbench.md) §3, [`DESIGN.md`](../../DESIGN.md) (shadcn/ui on Base UI as the component base), and register this document in the §2 Intent Router.
- **Done when** an empty `<HudRoot>` renders in the desktop window; screenshots of the main views (canvas, drawer, settings, dock) match before and after the CSS restructure; a component test renders a shadcn `Button` inside an island with its padding intact; and a test proves that a snapshot differing only in `latest_frame` causes zero renders.
- **Results**:
  - `<HudRoot>` mounts synchronously in a browser build of `dist/` (`#ks-react-root[data-hud-mounted]`, boot completes) and in `hudRoot.test.tsx`. Not yet checked in the Tauri window.
  - Instead of screenshots, the computed styles and boxes of every legacy element were compared with the pre-change build: 0 differences across 1,905 elements in the default view. Swapping the old and new stylesheets on one page, with all seven modals, the dock and the overview open, changed nothing across 1,906 elements.
  - Padding: `reactHouseRules.test.ts` fails on any unlayered universal or global element rule that could override utilities (it fails when the reset is moved back out of the layer); rules scoped to a legacy container are left to the phase that migrates it (§3.1 item 2). In a real browser, a default `Button` inside an island keeps `padding: 0 10px`, `height: 32px`, the 8px radius and the `--primary` background.
  - `hudStore.test.tsx` drives `callIpc("snapshot_state")`: a reply that differs only in `latest_frame` renders nothing, while `wb.SNAP.latest_frame` still updates and the store's copy does not. `hudRoot.test.tsx` fails if the root stops committing synchronously.
  - `dialog.test.tsx` checks that popups render in `#ks-react-portal` and that Escape closes a dialog with `preventDefault()` and never reaches a `window` listener (§4.4).
  - Bundle sizes (unminified, as before): JS 3.80 MB → 4.50 MB, CSS 197 KB → 223 KB.

### Phase 1: Two pilots, the export-project dialog and the mutations panel

The pilots test different halves of the plan, one PR each. The dialog tests shadcn/ui components, the Escape order and the focus trap, but it never receives a snapshot. The mutations panel tests the snapshot path and the coexistence rules against live legacy neighbors.

**1a. Export-project dialog**

- Chosen because only `project/exportProjectModal.ts` references its 13 element ids, and it still covers a dialog, a radio group (`#export-scope-cards`), option toggles and an `innerHTML` list (`#export-file-list-preview`).
- Move `index.html` lines 1329–1391 into `project/ExportProjectDialog.tsx` on shadcn `Dialog`, `RadioGroup` and `Checkbox`. `projectExport.ts` stays a pure model under `node --test`. Remove the dialog's `wire*` call.
- Ships the Escape and outside-click guards (§4.4), the shortcut rule (§4.9) and the plugin-modal guard (§4.10, Phase 1 step), before the first popup is used. Test: the dialog open over an expanded drawer; the first Escape closes only the dialog, the second closes the drawer.

**1b. Mutations panel** (`[data-tab-panel="mutations"]`, `index.html` lines 122–132, rendered by `workspaceSync.ts:437–500`)

- The `<section>` stays in `index.html`, because the ribbon toggles its `hidden` attribute; its contents become the `mutations` island. The header label renders `t()` instead of `data-i18n`.
- The list reads `recent_mutations` from the store and renders keyed rows. `lastRenderedMutationListHtml` goes away.
- Its legacy neighbors move to the §4 rules:
  - `drawer/mutationDiff.ts` toggles `.active-diff` on the cards (lines 17 and 95); instead, `activeDiffMutationId` moves from `wb` into the store, and the component derives the class.
  - `editor/documentDrawer.ts:207` matches `#sidebar-mutation-list .mutation-card` in its outside-click check; it switches to a `data-mutation-card` attribute that the component keeps.
  - `sidebar/sidebarControls.ts:53` attaches a scroll listener to the list; the component calls `markSidebarScrolling()` from its own `onScroll`.
  - Undo (`callIpc("undo_last_mutation")`) and `openMutationDiffInDrawer` are plain function calls from event handlers and need no DOM.
- Tests: unchanged rows keep their DOM nodes across a snapshot that adds a mutation; scroll position and the active diff survive a poll; a snapshot that changes only `latest_frame` renders nothing.

**Both pilots**

- Record the deltas: lines, `escapeHtml` and DOM-query counts, and behavior (focus trap, `Esc`, focus returned to the opener, re-renders per poll).
- **Exit: go/no-go review by the owner** before Phase 2, with the §5 estimates recalibrated. Rollback is reverting one PR per pilot.

### Phase 2: Remaining standalone dialogs

Create-doc (`editor/createDocModal.ts`), what-if create and step (`dock/whatIfModals.ts`, `dock/whatIfControls.ts`), AI-convert overwrite and confirm popover, create-project. Adds shadcn `Select` (its popup portals into `#ks-react-portal`, which keeps the PIT-03 / PIT-04 fixes without `#ks-custom-select-portal`), `Tabs` and `Popover`. `wireModalBackdrops` stops handling migrated dialogs. Plugin modals move to `<PluginModalHost>` (§4.10).

### Phase 3: Left sidebar and ribbon

Keyed lists replace the remaining `lastRendered*Html` string comparisons in `workspaceSync.ts`, following the Phase 1b pattern. The `docs`, `entities` and `mutations` panels stay three separate full-height panels. Plugin sidebar tabs mount through `<PluginSlot>`. shadcn `Tooltip` replaces the `#ks-sidebar-tooltip` singleton. shadcn's `Sidebar` block is not used: its layout does not match the ribbon and three-panel model.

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
| `Esc` handled by both Base UI and `globalInput.ts` | Base UI stops the key press on `document` before it reaches `window`; `defaultPrevented` guard as a backstop (§4.4); the Phase 1a test with a dialog open over an expanded drawer. |
| A click inside a Base UI popup closes the drawer or dock behind it | `#ks-react-portal` added to the legacy outside-click exclusions (§4.4). |
| Global shortcuts act on panels hidden behind a modal | `isModalOpen()` guard in `globalInput.ts` (§4.9). |
| A plugin modal opens under a Base UI dialog and cannot be reached | Phase 1 closes host popups first; Phase 2 renders plugin modals as Base UI dialogs (§4.10). |
| The dialog pilot passes but the snapshot path fails later | Second pilot on the mutations panel (Phase 1b) before the go/no-go. |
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

Phase 1 reports the same metrics for both pilots, plus the time each one took, so the go/no-go and the re-estimate of later phases rest on numbers.

## 8. Owner Decisions

Decided 2026-11-02:

1. **Components**: the latest shadcn/ui on Base UI, with Tailwind v4 (D2, D8).
2. **Icons**: the existing set in `icons.ts` everywhere, rendered through `<Icon>`. Generated components drop `lucide-react` (§3.2, §4.8), and glyphs they need that `icons.ts` lacks (chevrons, for example) are added there.
3. **Store (D3)**: `zustand` (`zustand/vanilla` plus `useStore`).
4. **Plugins (D6)**: plugin slots stay DOM-only during the migration; whether to add a React slot API is decided after Phase 7.
5. **Shortcuts behind a modal (§4.9)**: ignored while any modal is open, legacy modals included.
6. **Markup-source rule (D10)**: approved; the `AGENTS.md` and PIT-02 changes land with Phase 0.

No questions are open. Phase 0 (foundation) is complete; Phase 1 (the two pilot islands) has not started, so no panel carries `data-react-island` yet. See Status at top of file.
