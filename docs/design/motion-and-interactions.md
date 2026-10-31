# Motion & Interaction Supplement

> **Authority**: Static visual tokens (colors, typography, spacing, border radius, base components) are defined in [`DESIGN.md`](../../DESIGN.md). This document defines dynamic transitions, portal patterns, spring physics, and CSS interpolation constraints.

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

### 2.1 Segmented Tab Slider & Field Collapse (`#create-doc-modal`, `#drawer-view-seg`, `#bottom-dock-tabs`)
- **Tab sliders (`.ks-doc-kind-slider`, `.drawer-seg-slider`, `.aeon-dock-tab-slider`)**:
  - Positioned inside `.ks-doc-kind-switch`, `.drawer-view-seg`, and `.aeon-dock-tabs` (`#bottom-dock-tabs`, using solid `#121218` with zero CSS gradients inside `#aeon-scrubber-dock`).
  - Dynamic button-metric sliders (`syncDrawerViewSegSlider` and `syncBottomDockTabSlider` via `computeDrawerSegSliderStyle`) measure the active tab button's `offsetLeft` and `offsetWidth` and glide horizontally via `transform: translate3d(var(--*-slider-x, 0px), 0, 0)` and `width: var(--*-slider-w)` (`0.24s cubic-bezier(0.22, 1, 0.36, 1)`), while active `.aeon-dock-summary-slot` and `.aeon-dock-panel` enter with `@keyframes ksDockHorizontalSwitchIn`.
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

### 2.3 Menu Sliding Hover Pill (`.ks-menu-hover-pill`) & Unified Item Hover
- Used identically across `#ks-custom-select-portal`, `#layout-droplist-menu`, and `#view-mode-droplist-menu`.
- `attachMenuHoverPill(menuEl, itemSelector)` resolves `:scope > .ks-menu-hover-pill` (`pointer-events: none; z-index: 0; background: #242320; border: 1px solid rgba(255, 255, 255, 0.06)`) dynamically via `ensureMenuHoverPill(menuEl)` on each hover event and glides to `offsetTop` / `offsetHeight` via `transform: translate3d(0, ${offsetTop}px, 0)` (`0.18s cubic-bezier(0.22, 1, 0.36, 1)`).
- Pre-position the hidden pill (`opacity: 0; transition: none`) onto the `.active` / `.selected` item via `snapMenuHoverPillToItem` when opening so the first hover slides from the active item without jumping from `top: 0`.
- Both `.ks-droplist-item` and `.ks-cs-option` use `:hover { color: var(--text-primary); }` (never indent/shift horizontally via `translateX`) and `.active / .selected` (`background: rgba(255, 255, 255, 0.045); border-color: rgba(255, 255, 255, 0.11); color: #faf9f5; font-weight: 600;`).

### 2.4 Critically-Damped Log-Zoom Spring (`stepLogZoomSpring`)
- Integrate zoom in logarithmic space $u = \ln(z)$, $u_{\text{target}} = \ln(z_{\text{target}})$ with $\zeta = 1.0, \omega_0 = 26\text{ rad/s}$ and `16ms` max substep. The zoom range is `10%–210%` (`ZOOM_MIN = 0.1` / `ZOOM_MAX = 2.1`), clamped in log space with a soft boundary cushion so the approach to 10% decelerates instead of snapping.
- Compute $z_{\text{next}} = e^{u_{\text{next}}}$ first, then derive `panX / panY` from the locked cursor world anchor so the point under the cursor never drifts.

### 2.5 Homologous `box-shadow` Interpolation
- Containers that fade shadows in/out (such as `#obsidian-editor-pane`) must keep the exact same 4-shadow structure (2 outer + 2 `inset`) across rest and active states, setting outer shadow `rgba` alpha to `0` at rest. Never transition from/to `box-shadow: none`.

### 2.6 2D ⇄ 3D Stage Depth Zoom-Through & Crossfade (`stepViewDimensionTransition`)
- Switching between `2D` (`2d_workflow`) and `3D` (`3d_iso`, `3d_low`, `3d_west`, `3d_top`) executes a `300ms` direction-aware depth zoom-through transition (`evaluateViewDimensionTransitionMetrics`, `stepViewDimensionTransition`, `computeZoomThroughLayerTransform` in [`apps/desktop/src/browserEntry.ts`](../../apps/desktop/src/browserEntry.ts)):
  - **2D → 3D (Diving into 3D Diorama)**: Outgoing 2D layer recedes (`fromScale: 1.0 -> 0.925`) while incoming 3D diorama descends into place (`toScale: 1.075 -> 1.0`, with a subtle `cameraPitch` settle).
  - **3D → 2D (Ascending to 2D Blueprint)**: Outgoing 3D layer expands (`fromScale: 1.0 -> 1.075`) while incoming 2D blueprint rises into place (`toScale: 0.925 -> 1.0`).
  - **Offscreen Energy-Conserving Crossfade**: Incoming scene is composited via a full-resolution offscreen buffer with `toAlpha = smoothstep(0, 1, p)` (`fromAlpha + toAlpha === 1.0` at all times, preventing internal x-ray transparency artifacts) and a subtle radial cloud veil (`cloudVeilAlpha = sin(π * p) * 0.14`) at peak crossfade. Mid-flight reversal mirrors `progress` (`1 - p`) without snapping.
  - **Frame budget**: both layers render on every transition frame, so each dimension must stay well under half a frame on its own (120-node graph: 2D `~3ms`, 3D `~2.5ms`, transition `~10–15ms`). The inactive dimension's layout cache and the SDF programs are warmed in idle time (`scheduleInactiveViewDimensionPrewarm`) so the first switch after launch does not compile shaders or solve layouts mid-transition ([PIT-27](../engineering/pitfalls-playbook.md)).
