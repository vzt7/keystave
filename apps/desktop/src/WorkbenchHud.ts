import { splitMarkdownFrontmatterAndBody } from "./frontmatterParser.ts";
import { Icons } from "./icons.ts";
import type { WorkbenchHudSnapshot } from "./types.ts";

/**
 * Renders the Obsidian Minimal + Linear Dark Split IDE Workbench:
 * - Zero system emojis (100% 1.5px stroke monochrome SVG icons)
 * - Obsidian 1.5+ Properties Header (structured metadata grid above CodeMirror 6 body)
 * - Heptabase Card Whiteboard + Aeon Precision Timeline Ruler on the right split pane
 */
export function renderWorkbenchHudHtml(snapshot: WorkbenchHudSnapshot): string {
  const dimButton = (dim: "2d" | "2.5d" | "3d", label: string) => {
    const isActive = snapshot.active_dimension === dim;
    return `<button data-ipc="set_viewport_dimension" data-dimension="${dim}" class="dim-btn ${isActive ? "active" : ""}">${label}</button>`;
  };

  const fileListHtml = snapshot.vault_files
    .map(
      (f) => `
      <li class="vault-file-item ${f.rel_path === snapshot.active_file_path ? "active" : ""}" data-ipc="open_markdown_file" data-rel-path="${f.rel_path}">
        <span class="file-icon">${f.kind === "principle" ? Icons.scale : Icons.fileText}</span>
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
        <span>${m.summary} (${m.source_channel})</span>
        <button data-ipc="undo_last_mutation" data-mutation-id="${m.mutation_id}">${Icons.undo} Undo This Write</button>
      </li>`,
    )
    .join("");

  const parsedDoc = splitMarkdownFrontmatterAndBody(snapshot.active_file_content);
  const propRowsHtml = Object.entries(parsedDoc.properties)
    .map(([k, v]) => {
      const valRendered = Array.isArray(v)
        ? v.map((item) => `<span class="prop-tag-pill">${item}</span>`).join(" ")
        : `<span class="prop-text-val">${v}</span>`;
      return `<div class="obs-prop-row"><span class="obs-prop-key">${k}</span><div class="obs-prop-val">${valRendered}</div></div>`;
    })
    .join("");

  const scrubberLabel = snapshot.scrubber_timestamp ?? "LIVE";

  return `
<div class="keystone-obsidian-ide" data-theme="${snapshot.active_theme_id}" data-dimension="${snapshot.active_dimension}">
  <header class="hud-top-bar">
    <div class="hud-top-left">
      <span class="vault-badge">${Icons.vault} <strong>${snapshot.vault_name}</strong> · ${snapshot.active_mode}</span>
    </div>
    <div class="hud-top-right">
      <div class="dimension-switcher" role="group" aria-label="Viewport Dimension">
        ${dimButton("2d", "2D")} ${dimButton("2.5d", "2.5D")} ${dimButton("3d", "3D")}
      </div>
      <div class="entity-selector">
        <select data-ipc="highlight_entity_thread">
          <option value="">All Entities</option>
          ${entityOptions}
        </select>
      </div>
      <div class="theme-selector" data-active-theme="${snapshot.active_theme_id}">
        <button data-ipc="set_visual_theme" data-theme="tva_timeline">Linear Dark</button>
        <button data-ipc="set_visual_theme" data-theme="blueprint_cad">Blueprint</button>
        <button data-ipc="set_visual_theme" data-theme="outer_wilds_stars">Cosmos</button>
      </div>
      <button class="undo-top-btn" data-ipc="undo_last_mutation">${Icons.undo} Undo</button>
    </div>
  </header>

  <main class="obsidian-split-workspace">
    <aside class="obsidian-left-sidebar hud-case-drawer">
      <section class="vault-explorer-section">
        <h3>VAULT EXPLORER</h3>
        <ul class="vault-file-list">${fileListHtml}</ul>
      </section>
      <section class="recent-agent-writes">
        <h3>CASE &amp; ACTIVITY DRAWER</h3>
        <ul>${recentWritesHtml}</ul>
      </section>
    </aside>

    <section class="obsidian-editor-pane">
      <div class="editor-tab-bar">
        <span class="active-tab">${Icons.fileText} ${snapshot.active_file_path}</span>
        <span class="editor-mode-pill">Live Preview</span>
      </div>
      <div class="obsidian-properties-panel">
        <h1 class="obsidian-doc-title">${parsedDoc.title}</h1>
        <div class="obsidian-properties-grid">${propRowsHtml}</div>
      </div>
      <div class="codemirror-mount" data-active-file="${snapshot.active_file_path}"></div>
      <form class="cmd-k-dump-bar" data-ipc="submit_cmd_k_dump">
        <input type="text" name="raw_text" placeholder="Cmd+K Inline AI Weave..." />
      </form>
    </section>

    <section class="obsidian-graph-pane wgpu-viewport-host" data-fps-budget="120fps" data-drift-error="${snapshot.latest_frame.max_anchor_drift_error}">
      <div class="wgpu-telemetry-pill">
        wgpu ${(snapshot.latest_frame.frame_time_micros / 1000).toFixed(2)}ms · ${snapshot.latest_frame.node_count} nodes · ${snapshot.latest_frame.edge_count} edges
      </div>
      <div class="time-travel-scrubber" data-scrubber="${scrubberLabel}">
        Time-Travel Scrubber: <strong>${scrubberLabel}</strong>
        (Visible: ${snapshot.latest_frame.active_visible_nodes_at_scrubber}, Restored: ${snapshot.latest_frame.restored_falsified_nodes_at_scrubber})
      </div>
    </section>
  </main>
</div>`.trim();
}
