import type { WorkbenchHudSnapshot } from "./types.ts";

/**
 * Renders the 4-zone peripheral HTML HUD layout around the central Pure Rust `wgpu` 120fps viewport.
 * All node cards inside the 3D viewport are rendered as GPU texture quads inside `keystone-renderer`
 * (never floating DOM nodes), guaranteeing 0ms jelly lag.
 */
export function renderWorkbenchHudHtml(snapshot: WorkbenchHudSnapshot): string {
  const dimButton = (dim: "2d" | "2.5d" | "3d", label: string) => {
    const isActive = snapshot.active_dimension === dim;
    return `<button data-ipc="set_viewport_dimension" data-dimension="${dim}" class="dim-btn ${isActive ? "active" : ""}">[${label}${isActive ? "*" : ""}]</button>`;
  };

  const entityOptions = snapshot.entity_names
    .map(
      (name) =>
        `<option value="${name}" ${snapshot.highlighted_entity === name ? "selected" : ""}>@${name}</option>`,
    )
    .join("");

  const activeCase = snapshot.cases[0];
  const recentWritesHtml = snapshot.recent_mutations
    .map(
      (m) => `
      <li class="mutation-item" data-mutation-id="${m.mutation_id}">
        <span>• ${m.summary} (${m.source_channel})</span>
        <button data-ipc="undo_last_mutation" data-mutation-id="${m.mutation_id}">[↺ Undo This Write]</button>
      </li>`,
    )
    .join("");

  const scrubberLabel = snapshot.scrubber_timestamp ?? "LIVE (Now)";

  return `
<div class="keystone-workbench" data-theme="${snapshot.active_theme_id}" data-dimension="${snapshot.active_dimension}">
  <!-- Zone 1: Top Control Bar -->
  <header class="hud-top-bar">
    <div class="hud-top-row">
      <span class="vault-badge">[Vault: ${snapshot.vault_name}] Mode: ${snapshot.active_mode} ▾</span>
      <div class="dimension-switcher" role="group" aria-label="Viewport Dimension">
        🎥 ${dimButton("2d", "2D")} ${dimButton("2.5d", "2.5D")} ${dimButton("3d", "3D")}
      </div>
      <div class="entity-selector">
        👤 <select data-ipc="highlight_entity_thread">
          <option value="">All @Entity</option>
          ${entityOptions}
        </select>
      </div>
      <div class="theme-selector" data-active-theme="${snapshot.active_theme_id}">
        🎨 <button data-ipc="set_visual_theme" data-theme="tva_timeline">TVA</button>
        <button data-ipc="set_visual_theme" data-theme="blueprint_cad">Blueprint</button>
        <button data-ipc="set_visual_theme" data-theme="outer_wilds_stars">OuterWilds</button>
      </div>
    </div>
    <div class="hud-branch-row">
      <span class="branch-selector">🔀 Branch: [${snapshot.active_branch_id} ▾]</span>
      <label class="what-if-toggle">
        <input type="checkbox" data-ipc="set_active_branch" ${snapshot.show_what_if_overlay ? "checked" : ""} />
        Show What-If (${snapshot.what_if_branches.length})
      </label>
      <button class="undo-top-btn" data-ipc="undo_last_mutation">[↺ Undo Last Write]</button>
    </div>
  </header>

  <main class="hud-main-stage">
    <!-- Zone 2: Central Pure Rust wgpu 120fps Viewport -->
    <section class="wgpu-viewport-host" data-fps-budget="120fps" data-drift-error="${snapshot.latest_frame.max_anchor_drift_error}">
      <div class="wgpu-telemetry-pill">
        🌌 PURE RUST WGPU 120FPS VIEWPORT (${snapshot.active_dimension.toUpperCase()}) ·
        ${snapshot.latest_frame.node_count} nodes · ${snapshot.latest_frame.edge_count} edges ·
        ${(snapshot.latest_frame.frame_time_micros / 1000).toFixed(2)}ms/frame
      </div>
      <!-- Bottom Floating Scrubber & Cmd+K Bar (Zone 4) -->
      <div class="hud-bottom-dock">
        <div class="time-travel-scrubber" data-scrubber="${scrubberLabel}">
          ⏪ Time-Travel Scrubber: [====●──────] <strong>${scrubberLabel}</strong>
          (Visible: ${snapshot.latest_frame.active_visible_nodes_at_scrubber}, Restored: ${snapshot.latest_frame.restored_falsified_nodes_at_scrubber})
        </div>
        <form class="cmd-k-dump-bar" data-ipc="submit_cmd_k_dump">
          <input type="text" name="raw_text" placeholder="⌘K  随手倾倒经历/想法，或输入 /what-if 推演..." />
        </form>
      </div>
    </section>

    <!-- Zone 3: Right Case & Activity Undo Drawer -->
    <aside class="hud-case-drawer">
      <h2>📖 CASE &amp; ACTIVITY DRAWER</h2>
      ${
        activeCase
          ? `<article class="active-case-card" data-case-id="${activeCase.case_id}">
              <h3># ${activeCase.title}</h3>
              <p class="case-track">Track: ${activeCase.track} · Status: ${activeCase.status}</p>
              <p class="case-summary">${activeCase.summary ?? ""}</p>
            </article>`
          : ""
      }
      <section class="recent-agent-writes">
        <h3>🕒 Recent Agent Writes</h3>
        <ul>${recentWritesHtml}</ul>
      </section>
    </aside>
  </main>
</div>`.trim();
}
