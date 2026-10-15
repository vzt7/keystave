import type { WorkbenchHudSnapshot } from "./types.ts";

/**
 * Renders the Obsidian-Style Split IDE Workbench HTML structure:
 * - Left Sidebar: Vault File Tree (`cases/*.md`, `principles/*.md`), `@Entity` Tags, & Recent Agent Writes (`CASE & ACTIVITY DRAWER`)
 * - Center Pane: CodeMirror 6 Live-Preview Markdown Editor + Inline `Cmd+K` Floating Bar
 * - Right Split Pane: Pure Rust `wgpu` 120fps Bi-Temporal Timeline/Graph Viewport + `Time-Travel Scrubber`
 */
export function renderWorkbenchHudHtml(snapshot: WorkbenchHudSnapshot): string {
  const dimButton = (dim: "2d" | "2.5d" | "3d", label: string) => {
    const isActive = snapshot.active_dimension === dim;
    return `<button data-ipc="set_viewport_dimension" data-dimension="${dim}" class="dim-btn ${isActive ? "active" : ""}">[${label}${isActive ? "*" : ""}]</button>`;
  };

  const fileListHtml = snapshot.vault_files
    .map(
      (f) => `
      <li class="vault-file-item ${f.rel_path === snapshot.active_file_path ? "active" : ""}" data-ipc="open_markdown_file" data-rel-path="${f.rel_path}">
        <span class="file-icon">${f.kind === "principle" ? "⚖️" : "📄"}</span>
        <span class="file-name">${f.rel_path}</span>
      </li>`,
    )
    .join("");

  const entityOptions = snapshot.entity_names
    .map(
      (name) =>
        `<option value="${name}" ${snapshot.highlighted_entity === name ? "selected" : ""}>@${name}</option>`,
    )
    .join("");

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
<div class="keystone-obsidian-ide" data-theme="${snapshot.active_theme_id}" data-dimension="${snapshot.active_dimension}">
  <!-- Top Workspace Header -->
  <header class="hud-top-bar">
    <div class="hud-top-left">
      <span class="vault-badge">🟣 <strong>Keystone Vault</strong> · ${snapshot.vault_name} (${snapshot.active_mode})</span>
    </div>
    <div class="hud-top-right">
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
      <button class="undo-top-btn" data-ipc="undo_last_mutation">[↺ Undo Last Write]</button>
    </div>
  </header>

  <main class="obsidian-split-workspace">
    <!-- Pane 1: Obsidian Left File Explorer & Activity Drawer -->
    <aside class="obsidian-left-sidebar hud-case-drawer">
      <section class="vault-explorer-section">
        <h3>📁 VAULT EXPLORER</h3>
        <ul class="vault-file-list">${fileListHtml}</ul>
      </section>
      <section class="recent-agent-writes">
        <h3>📖 CASE &amp; ACTIVITY DRAWER</h3>
        <ul>${recentWritesHtml}</ul>
      </section>
    </aside>

    <!-- Pane 2: Center CodeMirror 6 Live-Preview Markdown Editor + Inline Cmd+K Bar -->
    <section class="obsidian-editor-pane">
      <div class="editor-tab-bar">
        <span class="active-tab">📄 ${snapshot.active_file_path}</span>
        <span class="editor-mode-pill">CodeMirror 6 · Live Preview</span>
      </div>
      <div class="codemirror-mount" data-active-file="${snapshot.active_file_path}"></div>
      <form class="cmd-k-dump-bar" data-ipc="submit_cmd_k_dump">
        <input type="text" name="raw_text" placeholder="⌘K  行内 AI 归档（输入自然语言自动结构化织入当前 .md 并高亮新节点）..." />
      </form>
    </section>

    <!-- Pane 3: Right Split Bi-Temporal Timeline & Causal Graph (wgpu 120fps) -->
    <section class="obsidian-graph-pane wgpu-viewport-host" data-fps-budget="120fps" data-drift-error="${snapshot.latest_frame.max_anchor_drift_error}">
      <div class="wgpu-telemetry-pill">
        🌌 BI-TEMPORAL GRAPH (${snapshot.active_dimension.toUpperCase()}) ·
        ${snapshot.latest_frame.node_count} nodes · ${snapshot.latest_frame.edge_count} edges ·
        ${(snapshot.latest_frame.frame_time_micros / 1000).toFixed(2)}ms/frame
      </div>
      <div class="time-travel-scrubber" data-scrubber="${scrubberLabel}">
        ⏪ Time-Travel Scrubber: [====●──────] <strong>${scrubberLabel}</strong>
        (Visible: ${snapshot.latest_frame.active_visible_nodes_at_scrubber}, Restored: ${snapshot.latest_frame.restored_falsified_nodes_at_scrubber})
      </div>
    </section>
  </main>
</div>`.trim();
}
