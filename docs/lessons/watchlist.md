# Engineering Watchlist, Known Limits & Ongoing Trade-Offs

- **Scope**: cross-cutting architectural watchpoints, unguarded invariants, platform quirks, and open design trade-offs
- **Related**: recurring bug history (`PIT-01..61`): [`pitfalls.md`](pitfalls.md); HUD & React Islands rules: [`frontend-and-canvas.md`](../standards/frontend-and-canvas.md); visual system: [`DESIGN.md`](../../DESIGN.md); canvas engine: [`canvas-engine.md`](../modules/canvas-engine.md); plugin kernel: [`plugin-kernel.md`](../modules/plugin-kernel.md)

While [`pitfalls.md`](pitfalls.md) records fixed regressions that must never recur, this watchlist tracks **active constraints, invariants without automated test coverage, and deliberate architectural boundaries** reviewers and agents must keep in mind.

---

## Auto-extract on large projects

- Profile both cold indexing and reuse on each target, including low-memory machines. CPU runtime binaries, allocator behavior and retained file-backed pages vary by OS. Measure resident memory independently of the compressed model size.
- The [local causal check](../arch/storage-and-bitemporal.md#31-automatic-extraction) can miss ambiguous references, indirect corrections and sarcasm. Keep extraction checkpoints. A legacy writer can discard the only record of the reviewed observation. Replaying Markdown recovers recorded stamps and decisions, but cannot recreate lost evidence. Historical duplicates without a verifiable common incident require individual review. Without an original date, matching checkpoint or recoverable local snapshot, a dated stamp alone cannot identify an undated retelling. If a named primary account is lost, a differently worded report may no longer establish the original subject. Upgrade all writers before editing the same project. Undo needs a saved proposal in the checkpoint or Markdown.
- [Organizer history](../arch/storage-and-bitemporal.md) shares unchanged blocks for new snapshots. Existing inline history keeps its original size. Older builds cannot undo the compact entries. Profile both the mutation log and its block store, separately from vectors. Previewing recent history still requires reconstructing previous versions in memory.

## Native window release

- **Tray extraction.** A hidden workbench retains WebView memory. Check [background extraction](../arch/system-and-host.md#4-system-tray--lightweight-background-mode) on each target with a response longer than one 45-second renewal, a new note while hidden and a tray restore. Verify one request per unchanged note. System sleep or process suspension can delay both timers and native events.

- Recheck macOS Dock Quit with a dirty editor and a conflicting draft when upgrading Tao or AppKit. The [termination hook](../arch/system-and-host.md#4-system-tray--lightweight-background-mode) relies on the delegate having no existing `applicationShouldTerminate:` implementation. On Windows check a stalled updater download and an install veto with a real update package. Mock tests cover ordering and cancellation.

## 1. Invariants Reliant on Code Review (No Automated Guard Yet)

1. **Opaque, flush-left CodeMirror gutter (`PIT-11`).** `.cm-gutters` must keep `background: var(--bg-drawer)` with `.cm-scroller` left padding `0` and `.drawer-view-doc` `inset: 0` in `canvas` mode so scrolled lines never bleed behind line numbers. Check visually after editing `drawer-editor.css`.
2. **Zero CSS gradients in `#aeon-scrubber-dock`.** `workbench.test.ts` checks `data-timeline-gradients="none"` on markup, not computed rules in `bottom-dock.css` or inline JS styles. Inspect any new dock styling manually.
3. **Assistant excluded-tool boundary.** Settings (including canvas themes), API keys, project switching/mounting, and domain modes must never be exposed as LLM tools (`classifyToolCall` covers registered tools, not whether a new tool violates scope).
4. **Release CSP parity (`PIT-24`).** `brand_assets_and_frontend_entry` scans `index.html` for inline `onclick=`, but does not statically scan `.ts`/`.tsx` bundles for `eval` or `new Function`, and `pnpm dev` runs without the release CSP header. Always verify new asset origins or worker scripts against `tauri.conf.json`.
5. **Configured-model prompt pass-through (`PIT-33`).** `piHostTools.test.ts` tests `hasLlmProvider()`, while the caller branch in `answerAgentQuestion` (`agentSkills.ts`) that bypasses keyword shortcuts when a provider is configured relies on code review and full-stack Agentic E2E.

---

## 2. Incremental React Islands & CSS Debt

- **React Islands steady-state boundary**: `<HudRoot>`, `<Toaster>`, `<PluginModalHost>`, and Base UI `src/components/ui/*.tsx` primitives power all declarative HUD surfaces (5-tab `<SettingsDialog>`, all business dialogs/overlays, sidebar panels, dock/drawer chrome, and assistant launchpad/chrome) via pure `.ts` leaf stores with zero modals left in `index.html` (mounted in `hudRoot.tsx`; coexistence rules in [`frontend-and-canvas.md` §2](../standards/frontend-and-canvas.md#2-react-islands--tailwind-v4-coexistence)).
  - Intentional imperative steady-state hosts: WebGL2/2D canvas (`#bitemporal-graph-canvas` / `#ks-canvas-view-host`), CodeMirror 6 (`#cm6-editor-host`), 120Hz timeline scrubber & spectrum canvas (`#kinetic-track-wrap`), streaming `<pi-assistant-message>` chat feed (`#agent-chat-feed`) & offscreen-mirror composer textarea (`#agent-composer-input`), static topbar/toolbar frame (`#project-select` via `customSelect.ts`), floating hover tooltips, and `PluginDomMounter` plugin hosts. Legacy DOM walkers must respect `isReactOwned()` (`REACT_OWNED_SELECTOR`), while outside-click handlers for docked surfaces exempt only `#ks-react-portal` (`isInReactPortal()`).
- **Literal hex colors in component stylesheets**: [`tokens.css`](../../apps/desktop/src/styles/tokens.css) and all floating popovers/confirm cards are now converged on the Cool Editorial Obsidian surface variables (`--surface-popover`, `--border-popover`, `--surface-well`, `--border-well`, `--shadow-popover`, guarded by [PIT-49](pitfalls.md)); some older docked CSS blocks still carry literal hex values—prefer existing variables in `tokens.css` over introducing new literals ([`DESIGN.md`](../../DESIGN.md)).

---

## 3. Platform, Runtime & Offline Constraints

- **Mixed desktop versions.** An older process can reclassify links just by opening the project. Some historical builds insert rows by column position and cannot sync to a wider table. Close older writers before upgrading. The [current host](../arch/system-and-host.md#2-host-layout--run-modes) checks committed generations. It cannot change the view in that process or guarantee both windows show the same state while another commit is in flight.
- **Native tray copy.** With an isolated test profile, verify [MCP configuration copy](../arch/system-and-host.md#4-system-tray--lightweight-background-mode) after window release on macOS, Windows, X11 and Wayland. Check rejection as well as successful paste. Avoid recording credentials.
- **Native IME.** In the macOS WebView, confirm and cancel a Chinese candidate during file rename, document search and conversation search. Check that the first Enter selects a candidate and the next activates the field. [Synthetic key tests](../../apps/desktop/src/workbench/sidebar/sidebarExplorerDom.test.tsx) cover composition and code 229 separately, but cannot exercise the system candidate window.
- **Host M3 benchmark vs WebView frame rate**: `m3_acceptance.rs` measures the Rust `SceneView` CPU step (`<8.3ms`), not WebGL2 GPU frame time. On macOS, Tauri's `WKWebView` caps `requestAnimationFrame` near `60Hz`; canvas GPU/CPU pass budgets (`stress-10k` p95 ≤ `16.6ms`, `stress-3k` p95 ≤ `8.3ms`) are guarded structurally in CI by operation counts in [`canvasPerf.test.ts`](../../apps/desktop/src/workbench/canvas/canvasPerf.test.ts) and timed interactively via `window.__ksPerf`.
- **Dense graph layout and CPU fallback keep graph completeness first**: the browser walkthrough records dense 3K (`24K` edges) separately from the standard 3K graph. Every renderable node and edge remains in the scene and route preparation. Use `KS_PERF_HARD_BUDGET=1 pnpm test:projects --stress` as an observation tool, never as a reason to drop graph elements.
- **Dense overview**. The [hardware tests](../../tests/datasets/README.md#replaying-the-desktop-import) use a fixed 10% scale for comparison. The [interactive camera](../modules/canvas-engine.md#4-camera-reveal-dispatcher--canvasview-host) can fit much larger layouts. At sub-percent scales, the distance between adjacent targets may be less than one pixel. Zoom in before selecting individual nodes. Stopped draws and renderer task time indicate idle behavior but do not measure device power.
- **10K cross-document click latency.** With the document drawer pinned and all 10,000 nodes and 20,000 edges visible, repeat the [rapid click scenarios](../../tests/datasets/README.md#replaying-the-desktop-import) against the same targets. Track P95 from the last click to the correct highlighted editor line, including a separate reading from scheduled input time. Check input backlog, overlapping opens and file activation when slow clicks recur. Verify the final node, host file and editor line agree.
- **Native Tauri WebView interaction.** Chromium WebGL2 submission times do not measure native presentation. In a desktop window, check rotation, zoom and rapid cross-document clicks with the drawer both pinned and closed. Record the platform, WebView version and display refresh rate alongside visible stalls or delayed selection. Reopen the drawer to check the last target.
- **Memory during long sessions.** The [lifecycle probe](../../tests/project-e2e/webglLifecycle.mjs) covers short project switches and the Chromium page heap. On large real projects, repeat navigation, view changes and project switches over a sustained session. Compare host, WebView and GPU memory where available after returning to the same idle view. Investigate continued growth across cycles after warmup.
- **Main-thread canvas rendering**: [Worker offload](../modules/canvas-engine.md#6-performance-architecture-stress-10k-at-60fps) covers eligible toolbar changes. A cold synchronous geometry query, a 2D to 3D morph or inactive-view warmup may still solve on the main thread. WebGL2 rendering stays on the main thread to preserve zero-lag synchronous affine hit-testing (`PIT-19`), `canvas.decorator` plugin evaluation, and jitter-free drawer width holds (`PIT-44`).
- **Windows WebView2 window creation**: Creating or destroying `WebviewWindow` synchronously inside Tauri tray/window event handlers deadlocks on Windows; `release_to_tray` and `wake_or_mount` in `desktop_shell.rs` must always dispatch shell window operations onto a worker thread.
- **macOS dev bundle signing**: [`apps/desktop/scripts/dev.mjs`](../../apps/desktop/scripts/dev.mjs) signs the materialized dev `Keystave.app` bundle with an installed `Keystave Dev`, `Apple Development:`, or `Developer ID Application:` certificate (override or disable via `KEYSTAVE_MACOS_DEV_SIGN_IDENTITY`) so Login Keychain ACLs and TCC grants survive incremental Rust rebuilds instead of failing ad-hoc CDHash checks.
- **Offline typography fallback**: `index.html` loads Plus Jakarta Sans and JetBrains Mono from Google Fonts; offline environments fall back cleanly to `Inter`, `SF Pro` / `PingFang SC`, and `SF Mono` / system monospace.

---

## 4. Open Design Boundaries

1. **Vault-wide vs per-project canvas themes**: `[vault] default_theme` lives in `~/.keystave/config.toml` so switching projects never unexpectedly flashes the visual world; per-project theme pinning remains intentionally unimplemented unless user workflows demand it.
2. **Dark-only HUD & fixed status hues**: Editorial Obsidian chrome and status colors (`#F43F5E` rose, `#F59E0B` amber) assume dark surfaces. Any future light canvas preset (`paper`) would require a dedicated light ink ladder and contrast validation against the dark HUD frame.
3. **Third-party plugin sandboxing**: `KeystavePluginHost` runs trusted bundled modules in-process with full webview IPC reach. Supporting external/community plugins in the future requires an isolated Worker or `sandbox` iframe over `postMessage` RPC with declarative manifest contributions—never dynamic `import()` into this kernel.
