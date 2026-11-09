# Motion & Interaction Supplement

> **Authority**: Static visual tokens (colors, typography, spacing, border radius, base components) are defined in [`DESIGN.md`](../../DESIGN.md). This document defines dynamic transitions, portal patterns, spring physics, and CSS interpolation constraints.

---

## 1. Easing & Transition Tokens

- **GPU & layout-isolated rule**: Animate `transform` (`translate3d`, `scale`, `rotate`) and `opacity`. Use `grid-template-rows: 0fr -> 1fr` for height collapse. When transitioning a flex sibling's outer width (`#ks-editor-pane` `0px ⇄ var(--drawer-w)`), lock inner content containers (`.drawer-head`, `.drawer-full-body`) to `min-width: var(--drawer-w)` so wrapping text never reflows mid-transition ([PIT-06](../engineering/pitfalls-playbook.md), [PIT-44](../engineering/pitfalls-playbook.md)).
- **Standard curves**:
  - Spatial slide / popover: `cubic-bezier(0.22, 1, 0.36, 1)` (`180ms–260ms`)
  - Color / border / chevron fade: `ease` or `cubic-bezier(0.4, 0, 0.2, 1)` (`140ms–160ms`)
  - Right content drawer expand/collapse (`#ks-editor-pane`): `width 240ms cubic-bezier(0.22, 1, 0.36, 1), flex-basis 240ms cubic-bezier(0.22, 1, 0.36, 1)` (with inner `.drawer-head` / `.drawer-full-body` locked to `min-width: var(--drawer-w, 560px)`)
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
- Inside `.ks-custom-select-portal` (custom selects and the BYOK model combobox, which sit on the cool settings / modal surface) the pill fill is `#181820` with the same `rgba(255, 255, 255, 0.06)` border, matching the other settings item hovers; the warm `#242320` pill stays on the toolbar droplists. `glideMenuHoverPillToItem` moves the pill for keyboard highlights.
- `attachMenuHoverPill(menuEl, itemSelector)` resolves `:scope > .ks-menu-hover-pill` (`pointer-events: none; z-index: 0; background: #242320; border: 1px solid rgba(255, 255, 255, 0.06)`) dynamically via `ensureMenuHoverPill(menuEl)` on each hover event and glides to `offsetTop` / `offsetHeight` via `transform: translate3d(0, ${offsetTop}px, 0)` (`0.18s cubic-bezier(0.22, 1, 0.36, 1)`).
- Pre-position the hidden pill (`opacity: 0; transition: none`) onto the `.active` / `.selected` item via `snapMenuHoverPillToItem` when opening so the first hover slides from the active item without jumping from `top: 0`.
- Both `.ks-droplist-item` and `.ks-cs-option` use `:hover { color: var(--text-primary); }` (never indent/shift horizontally via `translateX`) and `.active / .selected` (`background: rgba(255, 255, 255, 0.045); border-color: rgba(255, 255, 255, 0.11); color: #faf9f5; font-weight: 600;`).

### 2.4 Critically-Damped Log-Zoom Spring (`stepCriticallyDampedZoomSpring`)
- Integrate zoom in logarithmic space $u = \ln(z)$, $u_{\text{target}} = \ln(z_{\text{target}})$ with the closed-form critically-damped step ($\zeta = 1.0$, $\omega_{\text{zoom}} = 14.5\text{ rad/s}$, `frameLoop.ts`), the frame `dt` clamped to `1–50ms`. The zoom range is `10%–210%` (`ZOOM_MIN = 0.1` / `ZOOM_MAX = 2.1`, [`cameraRig3d.ts`](../../apps/desktop/src/cameraRig3d.ts)); `applyWheelZoomImpulse` clamps the target in log space with a soft boundary cushion so the approach to 10% decelerates instead of snapping.
- Compute $z_{\text{next}} = e^{u_{\text{next}}}$ first, then pivot `panX / panY` (and their targets) around the cursor anchor by that frame's zoom ratio so the point under the cursor never drifts (skipped when `pivotAroundAnchor === false`, as in camera reset and fit). Any remaining pan offset settles on its own critically-damped spring ($\omega_{\text{pan}} = 16\text{ rad/s}$).

### 2.5 Homologous `box-shadow` Interpolation
- Containers that fade shadows in/out (such as `#ks-editor-pane`) must keep the exact same 4-shadow structure (2 outer + 2 `inset`) across rest and active states, setting outer shadow `rgba` alpha to `0` at rest. Never transition from/to `box-shadow: none`.

### 2.6 2D ⇄ 3D Card-to-Diorama Morph (`stepViewDimensionTransition`, `dimensionMorph.ts`)
- Switching between `2D` (`2d_workflow`) and `3D` (`3d_iso`, `3d_low`, `3d_west`, `3d_top`) runs a `680ms` (`VIEW_DIMENSION_TRANSITION_SEC`) morph in which every node keeps a continuous screen path. Never cross-dissolve the two layouts directly: 2D cards and 3D sculptures sit at different places, and a plain dissolve shows two unrelated graphs on top of each other.
  - **One time-symmetric phase**: `dimensionPhase` (`0` = 2D blueprint, `1` = settled 3D) drives both directions, so `3D -> 2D` is `2D -> 3D` played backwards and a mid-flight reversal (`progress -> 1 - p`) continues from the frame on screen. The running `DimensionMorphPlan` is kept on reversal.
  - **Dissolve in place (phase `0 .. 0.3`, `smoothstep`)**: the 3D layer starts from an overhead camera (`yaw` at the nearest `2π` heading, `PLAN_VIEW_PITCH = 0.95`) with each node placed on the ground point under its 2D card center (`buildDimensionMorphPlan`), so cards dissolve into sculptures without moving.
  - **Tilt and glide (phase `0.12 .. 1`, `easeInOutCubic` -> `sandboxMorph`)**: the camera tilts from overhead to the preset pose while nodes glide from their card positions to the 3D layout (`wb.dimensionMorphFrame` blends them in `scene3d.ts`; territory slabs snap to follow). One ground point stays pinned to the viewport center (`resolveDimensionMorphCamera`), and the morph ends exactly on the preset pose and re-anchored pan, with no settle afterwards.
  - **Compositing**: the outgoing layer draws on the main canvas and the incoming one is composited over it with `toAlpha` (`fromAlpha + toAlpha === 1.0`). Outside the dissolve only the visible layer is drawn; while only the inactive mode's layer is on screen, the hit boxes are cleared so the board is inert. No scale pulses or colored veils.
  - **Frame budget**: both layers render only during the dissolve, and each dimension must stay well under half a frame on its own (120-node graph: 2D `~3ms`, 3D `~2.5ms`, transition `~3–5ms` average). The inactive dimension's layout cache and the SDF programs are warmed in idle time (`scheduleInactiveViewDimensionPrewarm`) so the first switch after launch does not compile shaders or solve layouts mid-transition ([PIT-27](../engineering/pitfalls-playbook.md)).
