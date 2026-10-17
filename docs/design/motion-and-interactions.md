# Motion & Interaction Supplement

> **Authority**: Static visual tokens (colors, typography, spacing, border radius, base components) are defined in [`DESIGN.md`](../../DESIGN.md). This document defines dynamic transitions, portal patterns, spring physics, and styling constraints.

---

## 1. Easing & Transition Tokens

- **GPU-only rule**: Animate `transform` (`translate3d`, `scale`, `rotate`) and `opacity`. Use `grid-template-rows: 0fr -> 1fr` for height collapse. Never animate `width` on containers holding wrapping text.
- **Standard curves**:
  - Spatial slide / popover: `cubic-bezier(0.22, 1, 0.36, 1)` (`180ms–260ms`)
  - Color / border / chevron fade: `ease` or `cubic-bezier(0.4, 0, 0.2, 1)` (`140ms–160ms`)
  - Drawer rail slide (`#obsidian-editor-pane`): `transform 240ms cubic-bezier(0.22, 1, 0.36, 1)`
  - Camera log-zoom spring: Critically damped 2nd-order ODE ($\zeta = 1.0, \omega_0 = 26\text{ rad/s}$) in [`apps/desktop/src/cameraRig3d.ts`](../../apps/desktop/src/cameraRig3d.ts)

---

## 2. Interaction Recipes

### 2.1 Segmented Tab Slider & Field Collapse (`#create-doc-modal`)
- **Tab slider (`.ks-doc-kind-slider`)**:
  - Positioned inside `.ks-doc-kind-switch` (`width: calc(50% - 3px)`).
  - Toggling `[data-active-kind="source"]` on `.ks-doc-kind-switch` translates `.ks-doc-kind-slider` via `transform: translate3d(100%, 0, 0)` (`0.26s cubic-bezier(0.22, 1, 0.36, 1)`).
  - Tier identity is indicated only by a `6px` dot (`.kind-dot.case` `#10b981`, `.kind-dot.source` `#818cf8`), never by colored tab borders.
- **Collapsible field (`.ks-doc-source-collapse`)**:
  - Structure: `.ks-doc-source-collapse > .ks-doc-source-collapse-inner` (`min-height: 0; overflow: hidden`).
  - Closed state: `display: grid; grid-template-rows: 0fr; opacity: 0; transform: translateY(-4px)`.
  - Open state (`.ks-doc-source-collapse.open`): `grid-template-rows: 1fr; opacity: 1; transform: translateY(0)`.

### 2.2 Custom Select & `document.body` Portal (`.ks-custom-select`)
- **Native `<select>` baseline**:
  - Every `select` (`.ks-select`, `.ks-settings-row select`, `.ks-form-field > select`) must set `-webkit-appearance: none; appearance: none;`, right SVG chevron at `background-position: right 10px center; background-size: 11px 11px;`, and `padding-right: 28px–34px`.
- **Progressive enhancement**:
  - `initCustomSelectsAndMenuHoverTransitions()` wraps each `<select>` with `.ks-custom-select` and renders options into a singleton `#ks-custom-select-portal` (`position: fixed; z-index: 650`) on `document.body`.
  - Open transition: `.ks-cs-chevron` rotates `180deg`; portal transitions `opacity: 0 -> 1` and `transform: translateY(-4px) scale(0.97) -> translateY(0) scale(1)` (`0.18s cubic-bezier(0.22, 1, 0.36, 1)`).
  - After programmatic changes to `<select>` options or value, call `refreshAllCustomSelects()`.

### 2.3 Menu Sliding Hover Pill (`.ks-menu-hover-pill`)
- Used in `#ks-custom-select-portal`, `#layout-droplist-menu`, and `#view-mode-droplist-menu`.
- `attachMenuHoverPill(menuEl, itemSelector)` inserts an absolute `.ks-menu-hover-pill` (`pointer-events: none; z-index: 0`) that glides to the hovered item's `offsetTop` and `offsetHeight` via `transform: translate3d(0, ${offsetTop}px, 0)` (`0.18s cubic-bezier(0.22, 1, 0.36, 1)`).

### 2.4 Critically-Damped Log-Zoom Spring (`stepLogZoomSpring`)
- Integrate zoom in logarithmic space $u = \ln(z)$, $u_{\text{target}} = \ln(z_{\text{target}})$ with $\zeta = 1.0, \omega_0 = 26\text{ rad/s}$ and `16ms` max substep.
- Compute $z_{\text{next}} = e^{u_{\text{next}}}$ first, then derive `panX / panY` from the locked cursor world anchor so the point under the cursor never drifts.

---

## 3. Styling Constraints

1. **Custom modals only**: Use `.ks-modal-backdrop > .ks-modal-card` for all creation/settings flows; never call `window.prompt`, `confirm`, or `alert`.
2. **Inline project path affix (`.ks-input-affix-wrap`)**: Display `<active_project_id>/cases/` or `<active_project_id>/sources/` inside `#new-doc-path-prefix` on the left of `#new-doc-slug` and `.md` on the right. Do not render floating path pills above inputs.
3. **Homologous `box-shadow` transitions**: Keep the exact same 4-shadow structure (2 outer + 2 `inset`) across rest and active states, setting outer shadow alpha to `0` at rest. Never transition from/to `box-shadow: none`.
4. **Zero emojis & zero timeline gradients**: Use monochrome SVG stroke icons in UI chrome; never use CSS gradients in `#aeon-scrubber-dock`.
5. **Sticky overlays stay opaque and flush**: Any `position: sticky` / pinned overlay that scrollable content passes beneath (CodeMirror `.cm-gutters` above `.cm-scroller` content) must paint an opaque surface (`var(--bg-drawer)` for the document drawer) **and own the container edge** — `.cm-scroller { padding-left: 0 }` plus `.drawer-view-doc { inset: 0 }` in canvas mode. Transparent *or* detached sticky columns leave a strip where scrolled text stays visible beside the line numbers; breathing room belongs inside the opaque overlay (`preview` uses `.cm-gutters { padding-left: 14px }`).
6. **Floating panels need an exit**: A panel that expands over the canvas must be dismissible by `Esc`, a canvas background click, a click on its left drag grip, and its own toggle shortcut — never open-only (`Cmd+K` toggles the Agent panel).
