import { renderEntityGazeAvatarHtml } from "./entityAvatar.ts";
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
  const dimButton = (dim: "2d" | "2.5d" | "3d", label: string, preset: string) => {
    const isActive = snapshot.active_dimension === dim;
    return `<button data-ipc="set_viewport_dimension" data-dimension="${dim}" data-view-preset="${preset}" class="dim-btn ${isActive ? "active" : ""}">${label}</button>`;
  };

  const orderedFiles = [...snapshot.vault_files].sort((a, b) => {
    const rank = (k: string) => (k === "case" ? 0 : k === "principle" ? 1 : 2);
    return rank(a.kind) - rank(b.kind);
  });

  const fileListHtml = orderedFiles
    .map(
      (f) => `
      <li class="vault-file-item kind-${f.kind} ${f.rel_path === snapshot.active_file_path ? "active" : ""}" data-ipc="open_markdown_file" data-rel-path="${f.rel_path}" data-file-kind="${f.kind}" data-tooltip-title="${f.rel_path}" title="${f.rel_path}">
        <span class="file-icon">${f.kind === "principle" ? Icons.scale : f.kind === "source" ? Icons.sourceNote : Icons.fileText}</span>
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

  const entityChipsHtml = snapshot.entity_names
    .map(
      (name) => `
      <button type="button" class="entity-chip ${snapshot.highlighted_entity === name ? "active" : ""}" data-entity="${name}">
        <div class="entity-chip-top">
          <span class="entity-chip-name">${renderEntityGazeAvatarHtml(name, 20)}<span>@${name}</span></span>
        </div>
      </button>`,
    )
    .join("");

  const recentWritesHtml = snapshot.recent_mutations
    .map(
      (m) => `
      <li class="mutation-item mutation-card" data-mutation-id="${m.mutation_id}" data-mutation-case="${m.case_id}" data-action="open-mutation-diff">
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
  const worldProfile =
    snapshot.active_theme_id === "glass"
      ? "glass"
      : snapshot.active_theme_id === "tabletop"
        ? "tabletop"
        : snapshot.active_theme_id === "terrain"
          ? "terrain"
          : "maquette";

  const runtimeMode = snapshot.system_tray?.runtime_mode ?? "workbench";
  const isLightweightMcp = runtimeMode === "headless_mcp";
  const mcpScope = snapshot.system_tray?.mcp_project_scope ?? "all";
  const trayBadgeMode = snapshot.system_tray?.tray_icon_status_mode ?? "none";
  const trayShowMenuStatus = Boolean(snapshot.system_tray?.tray_menu_show_status);
  const isByokReady = Boolean(snapshot.byok?.byok_configured ?? snapshot.byok?.effective_config?.enabled);

  return `
<div class="keystave-obsidian-ide" data-ui-library="shadcn-editorial-obsidian" data-zero-left-border-highlight="true" data-plugin-architecture="plugin-first-microkernel" data-plugin-slots="sidebar,bottom-dock,right-drawer,canvas,editor,agent,toolbar,overview" data-theme="${snapshot.active_theme_id}" data-dimension="${snapshot.active_dimension}" data-stage-mode="canvas" data-app-runtime-mode="${runtimeMode}" data-system-tray="builtin-headless-mcp" data-world-profile="${worldProfile}" data-epistemic-funnel="sources-cases-principles" data-i18n-support="zh-CN,en-US">
  <header class="hud-top-bar obsidian-topbar" data-topbar-layout="in-flow-grid-centered">
    <div class="hud-top-left topbar-left">
      <span class="brand-pill brand-logo-text" id="brand-logo" data-brand-wordmark="optima-flared-humanist" aria-label="KEYSTAVE">${Icons.brandWordmark}<span class="ks-sr-only">Keystave</span></span>
      <span class="vault-badge">${Icons.vault} <strong>${snapshot.vault_name}</strong> · ${snapshot.active_mode}</span>
      <span id="save-status-badge" class="save-badge" data-sync-state="synced" title="Local Markdown ⇄ SQLite WAL (<5ms Sync)">${Icons.sync} <span id="save-status-text" data-i18n="top.synced">已同步</span></span>
    </div>
    <div class="hud-top-center topbar-center">
      <div class="stage-mode-toggle stage-mode-segmented" id="stage-mode-segmented" role="tablist" aria-label="Workspace Stage Mode" data-active-stage-tab="canvas">
        <span class="stage-seg-slider" aria-hidden="true"></span>
        <button class="stage-toggle-btn stage-seg-btn active" id="stage-toggle-canvas" data-stage="canvas" data-stage-toggle="canvas">${Icons.spatialCube} <span data-i18n="top.stageCanvas">空间画布</span></button>
        <button class="stage-toggle-btn stage-seg-btn" id="stage-toggle-preview" data-stage="preview" data-stage-toggle="preview">${Icons.fileText} <span data-i18n="top.stagePreview">文档编辑</span></button>
      </div>
    </div>
    <div class="hud-top-right topbar-right">
      <div class="ks-toolbar-dropdown view-mode-dropdown" id="view-mode-dropdown-wrap" data-hover-droplist="true" data-click-action="cycle-view-mode">
        <button type="button" class="ks-toolbar-trigger-btn" id="view-mode-cycle-btn" data-ipc="set_viewport_dimension" data-dimension="${snapshot.active_dimension}">
          <span>${snapshot.active_dimension === "2d" ? "2D Workflow" : "2.5D Iso"}</span>
        </button>
        <div class="ks-toolbar-droplist" id="view-mode-droplist-menu" role="menu">
          ${dimButton("2d", "2D Workflow", "2d_workflow")}
          ${dimButton("2.5d", "2.5D Iso Sandbox", "3d_iso")}
          ${dimButton("3d", "3D Sandbox", "3d_low")}
          <button type="button" class="ks-droplist-item" data-view-preset="3d_west">3D West Corridor</button>
          <button type="button" class="ks-droplist-item" data-view-preset="3d_top">3D Top Overview</button>
        </div>
      </div>
      <div class="ks-toolbar-dropdown layout-dropdown" id="layout-dropdown-wrap" data-hover-droplist="true" data-click-action="cycle-layout" data-active-reclick="reset-positions">
        <button type="button" class="ks-toolbar-trigger-btn" id="layout-cycle-btn" data-layout-switcher="true">
          <span>DAG Causal Layers</span>
        </button>
        <div class="ks-toolbar-droplist" id="layout-droplist-menu" role="menu" data-active-reclick="reset-positions">
          <button type="button" class="ks-droplist-item active" data-layout-opt="dag_layered" data-reclick-action="reset-positions">DAG Causal Layers</button>
          <button type="button" class="ks-droplist-item" data-layout-opt="chronological" data-reclick-action="switch-layout">Chronological Stream</button>
          <button type="button" class="ks-droplist-item" data-layout-opt="radial_hub" data-reclick-action="switch-layout">Entity Gravity Hub</button>
          <button type="button" class="ks-droplist-item" data-layout-opt="compact_matrix" data-reclick-action="switch-layout">Compact Matrix Grid</button>
        </div>
      </div>
      <div class="ks-toolbar-dropdown theme-dropdown" id="theme-dropdown-wrap" data-hover-droplist="true" data-click-action="cycle-theme">
        <button type="button" class="ks-toolbar-trigger-btn" id="theme-cycle-btn" data-theme-switcher="true">
          <span id="theme-trigger-label">宇宙星轨</span>
        </button>
        <div class="ks-toolbar-droplist" id="theme-droplist-menu" role="menu">
          <button type="button" class="ks-droplist-item active" data-theme-opt="maquette">宇宙星轨</button>
          <button type="button" class="ks-droplist-item" data-theme-opt="glass">天空浮岛</button>
          <button type="button" class="ks-droplist-item" data-theme-opt="tabletop">赛博夜城</button>
          <button type="button" class="ks-droplist-item" data-theme-opt="terrain">纪念碑绿洲</button>
        </div>
      </div>
      <div class="entity-selector">
        <select data-ipc="highlight_entity_thread">
          <option value="">All Entities</option>
          ${entityOptions}
        </select>
      </div>
      <div class="theme-selector" data-active-theme="${snapshot.active_theme_id}">
        <button data-ipc="set_visual_theme" data-theme="maquette">Maquette</button>
        <button data-ipc="set_visual_theme" data-theme="glass">Glass</button>
        <button data-ipc="set_visual_theme" data-theme="tabletop">Tabletop</button>
        <button data-ipc="set_visual_theme" data-theme="terrain">Terrain</button>
      </div>
      <button type="button" class="ks-btn ks-top-export-btn" id="top-export-project-btn" data-action="open-export-modal" title="导出当前项目或文档 (Export)">
        <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_download_2_line" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>
        <span data-i18n="top.exportBtn">导出</span>
      </button>
      <button type="button" class="ks-btn ks-right-drawer-toggle-btn active" id="toggle-right-drawer-btn" data-drawer-open="true" data-drawer-mode="temporary" data-drawer-hover="false" data-last-expand-mode="temporary" aria-expanded="true" title="临时展开">${Icons.rightSidebar}</button>
    </div>
  </header>

  <main class="obsidian-split-workspace unified-stage-workspace" data-sidebar-state="pinned" data-sidebar-hover="false" data-ribbon-repeat-click="toggle-active-collapse" data-sidebar-collapsed-hover="out-of-flow-overlay" data-sidebar-tabs="docs,entities,mutations">
    <aside class="obsidian-left-sidebar hud-case-drawer" id="obsidian-sidebar" data-sidebar-hover-tooltip="true" data-sidebar-resizable="180-420" data-sidebar-tab="docs">
      <div class="sidebar-resize-handle" id="sidebar-resize-handle"></div>
      <section class="vault-explorer-section sidebar-tab-panel sidebar-primary-docs" data-tab-panel="docs">
        <div class="sidebar-section-header" data-overflow-x="scroll-hidden">
          <h3 class="sidebar-header-label">PROJECT DOCS</h3>
          <div class="sidebar-doc-actions ks-sidebar-action-group">
            <button type="button" data-ipc="create_source_file" id="new-source-btn">+ Source Note</button>
            <button type="button" data-ipc="create_markdown_file" id="new-case-btn">+ Case Doc</button>
            <button type="button" class="ks-sidebar-action-btn ks-ai-convert-btn" id="ai-convert-sources-btn" data-action="ai-convert-sources" data-byok-ready="${isByokReady ? "true" : "false"}" ${isByokReady ? "" : "disabled"} aria-disabled="${isByokReady ? "false" : "true"}" aria-expanded="false" aria-controls="ai-convert-confirm-popover" title="${isByokReady ? "使用 AI 自动将源文件 (sources/*.md) 转化为结构化卷宗 (cases/*.md)" : "请先配置内置 AI 模型 (BYOK) 后使用 AI 转化"}">
              <svg class="ks-svg-icon" width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z"/></svg>
              <span data-i18n="sidebar.aiConvert">AI 转化</span>
            </button>
          </div>
        </div>
        <ul class="vault-file-list">${fileListHtml}</ul>
      </section>
      <section class="sidebar-tab-panel sidebar-primary-entities" data-tab-panel="entities" hidden>
        <h3>ENTITY THREADS</h3>
        <div class="entity-chips-wrap" id="sidebar-entity-list">${entityChipsHtml}</div>
      </section>
      <section class="sidebar-bottom-dock sidebar-tab-panel sidebar-primary-mutations" data-tab-panel="mutations" hidden>
        <h3>MUTATION LOG (${snapshot.recent_mutations.length})</h3>
        <ul class="sidebar-mutation-body" id="sidebar-mutation-list">${recentWritesHtml}</ul>
        <button type="button" class="sidebar-settings-trigger" data-action="open-settings-modal">
          <span>Settings &amp; Preferences</span>
        </button>
      </section>
    </aside>

    <div class="unified-main-stage" data-active-stage="canvas" data-drawer-state="expanded" data-drawer-layout="real-width-content-drawer" data-preview-layout="full-bleed">
      <section class="ks-lightweight-mcp-hud" id="ks-lightweight-mcp-hud" data-lightweight-mcp-stage="true" ${isLightweightMcp ? "" : "hidden"}>
        <div class="ks-lw-card">
          <div class="ks-lw-head">
            <span class="ks-lw-badge" data-slot="badge">
              <i class="ks-tray-status-dot" data-slot="badge-dot"></i>
              <span data-i18n="tray.lwBadge">轻量后台模式 · 纯 Headless MCP 运行中</span>
            </span>
            <span class="ks-lw-gpu-pill" id="lightweight-gpu-pill" data-i18n="tray.lwGpuSuspended">3D 渲染已挂起 · GPU 0%</span>
          </div>
          <h2 class="ks-lw-title" data-i18n="tray.lwTitle">工作台已最小化驻留至系统托盘，内置 MCP 服务持续在线</h2>
          <p class="ks-lw-desc" data-i18n="tray.lwDesc">当前仅运行轻量级 Headless MCP 引擎。外部 AI 工具（Claude Code / Cursor / Codex CLI）可随时检索、写入、证伪与回溯当前项目事实库，或点击下方按钮一键唤起完整工作台。</p>
          <div class="ks-lw-code-box">
            <span class="ks-lw-code-label" data-i18n="tray.lwStdioLabel">内置 Headless MCP 命令</span>
            <code id="lightweight-mcp-stdio-code">${snapshot.system_tray?.builtin_mcp_stdio_cmd ?? 'keystave-desktop-tauri --mcp --vault "./my-universe"'}</code>
          </div>
          <div class="ks-lw-actions">
            <button type="button" class="ks-btn cmdk-trigger" id="lightweight-wake-workbench-btn" data-ipc="wake_workbench_from_tray">
              <span data-i18n="tray.wakeWorkbench">唤起完整工作台</span>
            </button>
            <button type="button" class="ks-btn" id="lightweight-test-mcp-btn" data-ipc="dispatch_builtin_mcp_rpc">
              <span data-i18n="tray.testMcpCall">模拟外部 Agent 写入</span>
            </button>
            <button type="button" class="ks-btn" id="lightweight-copy-mcp-btn">
              <span data-i18n="tray.copyMcpCmd">复制内置 MCP 命令</span>
            </button>
            <button type="button" class="ks-btn" id="lightweight-undo-btn" data-ipc="undo_last_mutation">
              <span data-i18n="tray.undoLastWrite">撤回最近一次 MCP 写入</span>
            </button>
          </div>
        </div>
      </section>
      <section class="obsidian-graph-pane wgpu-viewport-host" id="obsidian-graph-pane" data-fps-budget="120fps" data-drift-error="${snapshot.latest_frame.max_anchor_drift_error}" data-world-sim="${worldProfile}" data-2d-ux="workflow-ports" data-3d-ux="isometric-lowpoly-sandbox" data-3d-theme-models="maquette,glass,tabletop,terrain" data-3d-node-meshes="prebuilt-indexed-polyhedra" data-3d-edge-shadow="none" data-zoom-text-jitter="none" data-layout-algorithms="dag_layered,chronological,radial_hub,compact_matrix" data-edge-ux="soft-spline-camera-reactive" data-3d-territory-padding="spacious" data-bottom-left-card="removed" data-territory-ux="faded-focus-reactive-tilted-ground" data-node-drag="free-autosave" data-hover-ux="single-node-lift-only" data-select-ux="causal-chain-highlight" data-source-provenance="optional-citation-links" data-canvas-scope="project" data-file-scope-behavior="dim-and-disable-other-docs">
        <div class="pane-tab-bar">
          <div class="pane-tab-group">
            <div class="ks-toolbar-dropdown" id="scope-dropdown-wrap" data-hover-droplist="true" data-click-action="toggle-scope">
              <button type="button" class="ks-toolbar-trigger-btn" id="scope-toggle-btn" data-canvas-scope="project">
                <span id="scope-toggle-label" data-i18n="canvas.allDocs">全部文档</span>
                <span class="scope-doc-count" id="scope-doc-count">${snapshot.vault_files.length}</span>
              </button>
              <div class="ks-toolbar-droplist ks-droplist-left" id="scope-droplist-menu" role="menu">
                <div class="ks-droplist-header" data-i18n="canvas.scopeHeader">显示范围</div>
                <button type="button" class="ks-droplist-item active" data-scope-opt="project">全部文档</button>
                <button type="button" class="ks-droplist-item" data-scope-opt="file">当前文档</button>
              </div>
            </div>
            <button type="button" class="ks-toolbar-trigger-btn" id="toggle-project-overview-btn" data-overview-open="false" data-overview-pinned="false" data-hover-expand="true">
              <span data-i18n="canvas.overview">项目总览</span>
            </button>
          </div>
        </div>
        <div class="project-overview-drawer" id="project-overview-drawer" data-overview-layout="floating-overlay" data-hover-auto-collapse="true" data-card-hover="in-place-visual-expand"></div>
        <div class="wgpu-telemetry-pill">
          wgpu ${(snapshot.latest_frame.frame_time_micros / 1000).toFixed(2)}ms · ${snapshot.latest_frame.node_count} nodes · ${snapshot.latest_frame.edge_count} edges
        </div>
        <div class="canvas-zoom-hud" id="canvas-zoom-hud">
          <button type="button" class="canvas-zoom-readout" id="canvas-zoom-label" data-hud-action="reset-view" data-i18n-title="canvas.resetView" title="重置视角" aria-label="Reset canvas view to 92%">92%</button>
          <button type="button" class="canvas-help-btn" id="canvas-help-btn" aria-label="Canvas Legend and Shortcuts">?</button>
          <div class="canvas-help-popover" id="canvas-help-popover" role="dialog"></div>
        </div>
        <div class="aeon-scrubber-dock time-travel-scrubber kinetic-timeline-dock" id="aeon-scrubber-dock" data-scrubber="${scrubberLabel}" data-timeline-gradients="none" data-timeline-layout="two-layer-bottom-dock" data-bottom-dock-layout="two-layer-expandable" data-dock-open="false" data-dock-pinned="false" data-active-dock-tab="timeline" data-dock-hover-expand="slide-up" data-dock-leave-close="true" data-dock-inside-click="keep-open-pin" data-dock-outside-click="close" data-timeline-item-truncation="none" data-timeline-item-max-lines="2" data-temporal-transition="smooth-node-morph">
          <div class="aeon-dock-sheet">
            <div class="timeline-hover-popover" id="timeline-hover-popover"></div>
            <div class="whatif-confirm-popover" id="whatif-confirm-popover" role="dialog" aria-modal="false" data-confirm-action="" hidden></div>
            <div class="aeon-dock-layer-header" id="bottom-dock-header" data-dock-layer="1">
              <div class="aeon-dock-tabs" id="bottom-dock-tabs" role="tablist" aria-label="Bottom Dock Features" data-overflow-x="scroll-hidden">
                <span class="aeon-dock-tab-slider" aria-hidden="true"></span>
                <button type="button" class="aeon-dock-tab-btn active" id="bottom-dock-tab-timeline" role="tab" aria-selected="true" data-bottom-dock-tab="timeline">
                  <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_time_line" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>
                  <span data-i18n="timeline.tabTitle">时间轴</span>
                </button>
                <button type="button" class="aeon-dock-tab-btn" id="bottom-dock-tab-whatif" role="tab" aria-selected="false" data-bottom-dock-tab="what-if">
                  <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_git_branch_line" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7"/><path d="M8.5 18H12a4 4 0 0 0 4-4v-3.5"/></svg>
                  <span data-i18n="whatif.tabTitle">平行推演</span>
                  <span class="whatif-tab-count" id="whatif-tab-count-pill">${snapshot.what_if_branches.length}</span>
                </button>
              </div>
              <div class="aeon-dock-summary" id="bottom-dock-summary" data-has-summary="true">
                <div class="aeon-dock-summary-slot" data-bottom-dock-summary-for="timeline">
                  <span id="time-scrubber-label" title="点击回到最新状态 (Time-Travel Scrubber)">
                    <i class="tl-led"></i>
                    <span id="time-scrubber-text">${scrubberLabel === "LIVE" ? "最新状态" : `历史回看 · ${scrubberLabel}`}</span>
                  </span>
                  <span class="tl-active-summary-badge" id="timeline-active-summary">展示当前全部进展与结论</span>
                  <div class="timeline-metrics-strip" id="timeline-metrics-strip">
                    <span class="tl-metric-pill">展示 <strong>${snapshot.latest_frame.active_visible_nodes_at_scrubber}</strong> 项</span>
                    ${snapshot.latest_frame.restored_falsified_nodes_at_scrubber > 0 ? `<span class="tl-metric-pill restored-active">当时仍有效 <strong>${snapshot.latest_frame.restored_falsified_nodes_at_scrubber}</strong> 项</span>` : ""}
                  </div>
                </div>
                <div class="aeon-dock-summary-slot" data-bottom-dock-summary-for="what-if" hidden>
                  <span class="whatif-active-branch-pill" id="whatif-active-branch-pill" title="点击返回主线">
                    <i class="wi-led"></i>
                    <span id="whatif-active-branch-text">${snapshot.active_branch_id === "main" ? "主线" : `推演中 · ${snapshot.active_branch_id.replace(/^what-if\//, "")}`}</span>
                  </span>
                  <span class="tl-active-summary-badge" id="whatif-active-summary">当前处于主线视图，可随时对比或新建平行方案</span>
                  <div class="timeline-metrics-strip" id="whatif-metrics-strip">
                    <span class="tl-metric-pill">${snapshot.what_if_branches.length > 0 ? `共 <strong>${snapshot.what_if_branches.length}</strong> 个推演方案` : "暂无推演方案"}</span>
                    <span class="tl-metric-pill ${snapshot.active_branch_id !== "main" ? "restored-active" : ""}"><strong>${snapshot.active_branch_id === "main" ? "主线内容 · 实时保存" : "独立试算 · 不改动原文档"}</strong></span>
                  </div>
                </div>
              </div>
            </div>
            <div class="aeon-dock-layer-content" id="bottom-dock-content-drawer" data-dock-layer="2">
              <div class="aeon-dock-layer-content-inner">
                <div class="aeon-dock-panel active" id="bottom-dock-panel-timeline" role="tabpanel" data-bottom-dock-panel="timeline">
                  <div class="timeline-transport timeline-transport-group">
                    <button type="button" class="tl-transport-btn" id="timeline-prev-btn" data-timeline-action="step-prev" title="上一时间节点">|&lt;</button>
                    <button type="button" class="tl-transport-btn" id="timeline-play-btn" data-timeline-action="play-toggle" title="自动回放时间演进">Play</button>
                    <button type="button" class="tl-transport-btn" id="timeline-next-btn" data-timeline-action="step-next" title="下一时间节点">&gt;|</button>
                    <button type="button" class="tl-transport-btn" id="timeline-speed-btn" title="切换回放倍速">1.0×</button>
                  </div>
                  <div class="kinetic-track-wrap" id="kinetic-track-wrap">
                    <div class="kinetic-track-rail">
                      <div class="kinetic-track-fill" id="kinetic-track-fill"></div>
                    </div>
                    <div class="kinetic-track-ghost" id="kinetic-track-ghost"></div>
                    <div class="kinetic-thumb-beacon" id="kinetic-thumb-beacon"></div>
                    <input type="range" id="time-scrubber-input" min="0" max="5" step="1" value="5" />
                    <div class="aeon-timeline-ticks" id="aeon-timeline-ticks"></div>
                  </div>
                </div>
                <div class="aeon-dock-panel" id="bottom-dock-panel-whatif" role="tabpanel" data-bottom-dock-panel="what-if">
                  <div class="timeline-transport-group whatif-transport-group">
                    <button type="button" class="tl-transport-btn active" id="whatif-main-branch-btn" data-whatif-action="switch-main" title="返回主线">
                      <i class="wi-branch-dot main"></i>
                      <span data-i18n="whatif.mainline">主线</span>
                    </button>
                    <button type="button" class="tl-transport-btn whatif-show-all-btn" id="whatif-show-all-toggle-btn" data-whatif-action="toggle-show-all" data-show-all="false" aria-pressed="false" title="在画布同屏对比全部推演方案">
                      <i class="wi-branch-dot whatif"></i>
                      <span data-i18n="whatif.showAllBranches">同屏对比全部方案</span>
                    </button>
                    <button type="button" class="tl-transport-btn whatif-new-btn" id="whatif-new-branch-btn" data-whatif-action="open-create-modal" title="从指定节点新建假设推演方案">
                      <span data-i18n="whatif.newBranch">+ 新建推演</span>
                    </button>
                  </div>
                  <div class="whatif-branches-well" id="whatif-branches-well">
                    <div class="whatif-branches-track" id="whatif-branches-track"></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="obsidian-editor-pane canvas-doc-drawer" id="obsidian-editor-pane" data-drawer-state="expanded" data-drawer-expand-mode="temporary" data-drawer-cycle="temporary-pinned-closed" data-drawer-layout="real-width-content-drawer" data-expand-trigger="hover-plus-click" data-drawer-container="pure-doc-drag-width" data-drawer-border="faded-unhovered" data-drawer-rest="tucked-ghosted" data-drawer-shadow="hover-or-expanded-only" data-drawer-resizable="300-920" data-drawer-resize-snap="expand@360,collapse@300,tuck@48" data-drawer-grip="faded-expanded-hover-reveal" data-drawer-dismiss="esc,canvas-background-click,cmd-k-toggle,grip-click" data-drawer-state-memory="preserved" data-view-switch="gpu-translate3d-crossfade" data-preview-bleed="100%" data-right-view="doc" data-agent-workbench="true" data-external-agent-bridge="true">
        <header class="drawer-head">
          <div class="drawer-view-seg" id="drawer-view-seg" role="tablist" data-overflow-x="scroll-hidden">
            <span class="drawer-seg-slider" aria-hidden="true"></span>
            <button type="button" class="drawer-seg-btn active" data-right-view-btn="doc">${Icons.fileText} Document</button>
            <button type="button" class="drawer-seg-btn" data-right-view-btn="agent" data-byok-ready="${snapshot.byok?.byok_configured ? "true" : "false"}">${Icons.robot} Agent</button>
          </div>
          <div class="drawer-head-actions active" data-for="doc"></div>
        </header>
        <div class="drawer-full-body">
          <div class="drawer-view drawer-view-doc" data-diff-open="false">
          <div class="doc-mutation-diff-panel" id="doc-mutation-diff-panel" data-mutation-diff-view="true" hidden>
            <div class="doc-diff-header">
              <div class="doc-diff-title-col">
                <div class="doc-diff-badge-row">
                  <span class="doc-diff-mode-pill"><i class="doc-diff-dot"></i><span data-i18n="diff.badge">变更对比 (Diff)</span></span>
                  <span class="doc-diff-channel-pill" id="diff-mut-channel">mcp-cc</span>
                  <span class="doc-diff-stats-pill" id="diff-mut-stats"></span>
                </div>
                <div class="doc-diff-summary" id="diff-mut-title"></div>
                <div class="doc-diff-meta" id="diff-mut-meta"></div>
              </div>
              <div class="doc-diff-actions">
                <button type="button" class="ks-btn doc-diff-revert-btn" id="diff-revert-mutation-btn" data-ipc="undo_last_mutation">
                  <span data-i18n="diff.revertBtn">还原到此变更前</span>
                </button>
                <button type="button" class="ks-btn doc-diff-close-btn" id="diff-close-btn">
                  <span data-i18n="diff.exitBtn">返回编辑</span>
                </button>
              </div>
            </div>
            <div class="doc-diff-body" id="doc-mutation-diff-body"></div>
          </div>
          <div class="doc-whatif-sandbox-bar" id="doc-whatif-sandbox-bar" data-whatif-sandbox-bar="true" ${snapshot.active_branch_id !== "main" ? "" : "hidden"}></div>
          <div class="editor-tab-bar">
            <span class="active-tab">${Icons.fileText} ${snapshot.active_file_path}</span>
            <button type="button" data-ipc="extract_from_source_to_case" id="extract-source-to-case-btn">Extract to Case</button>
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
        </div>
        <div class="drawer-view drawer-view-agent" id="agent-panel-view" data-agent-subview="chat" data-byok-ready="${snapshot.byok?.byok_configured ? "true" : "false"}" data-pi-web-ui="pi-user-message,pi-assistant-message,pi-tool-message,pi-thinking-block" data-agent-skills="audit_project,inspect_stale,trace_entities,propose_what_if,distill_principle,extract_source">
          <div class="ap-context-bar" id="agent-context-bar"></div>
          <div class="ap-feed" id="agent-chat-feed"></div>
          <div class="ap-byok-hijack" id="agent-byok-hijack-view" data-byok-hijack-view="mcp-first-onboarding">
            <div class="ap-hijack-sheet">
              <div class="ap-hijack-badge-row">
                <span class="ap-hijack-status-tag" id="agent-hijack-status-tag" data-i18n="agent.hijackBadge">内置对话模型未开启 · 推荐使用外部 AI 工具</span>
                <button type="button" class="ks-btn" id="agent-hijack-open-mcp-btn"><span data-i18n="agent.hijackOpenMcp">MCP 接入设置</span></button>
              </div>
              <div class="ap-hijack-title" data-i18n="agent.hijackTitle">连接你常用的 AI 工具，或开启内置对话模型</div>
              <div class="ap-hijack-desc" data-i18n="agent.hijackDesc">推荐将 Claude Code、Cursor 或 Codex CLI 通过 MCP 直接连接到当前项目，无需重复配置密钥；也可以开启内置模型在右侧直接对话。</div>
              <div class="ap-hijack-mcp-list">
                <button type="button" class="ks-btn" data-copy-mcp="claude_code">Claude Code</button>
                <button type="button" class="ks-btn" data-copy-mcp="cursor">Cursor</button>
                <button type="button" class="ks-btn" data-copy-mcp="codex">Codex CLI</button>
              </div>
              <div class="ap-hijack-fallback-bar">
                <span class="ap-hijack-fallback-label" data-i18n="agent.hijackFallbackHint">如果你没有使用外部 AI 工具，也可以配置内置模型在右侧直接对话。</span>
                <button type="button" class="ks-btn cmdk-trigger" id="agent-hijack-open-byok-btn"><span data-i18n="agent.hijackOpenByokBtn">配置内置模型 (BYOK) →</span></button>
              </div>
            </div>
          </div>
          <div class="ap-activity" id="agent-activity-view" data-external-agents="claude-code,cursor,codex-cli"></div>
          <div class="ap-composer">
            <textarea id="agent-composer-input" rows="1" placeholder="Ask or weave..."></textarea>
            <div class="ap-composer-right">
              <div class="ap-model-switcher-popover" id="agent-model-switcher-popover"></div>
              <button type="button" class="ap-model-pill" id="agent-model-pill">
                <span id="agent-model-pill-label">${snapshot.byok?.byok_configured ? `${snapshot.byok?.effective_config.provider ?? "openai-compatible"} · ${snapshot.byok?.effective_config.model ?? "qwen2.5:14b"}` : "BYOK 未启用"}</span>
                <span class="ap-model-scope-tag ${snapshot.byok?.byok_configured ? "" : "is-unconfigured"}" id="agent-model-scope-tag">${snapshot.byok?.byok_configured ? (snapshot.byok?.project_override_enabled ? "PROJECT" : "GLOBAL") : "STANDBY"}</span>
              </button>
            </div>
          </div>
        </div>
        </div>
      </section>
    </div>
  </main>

  <div class="ks-sidebar-tooltip" id="ks-sidebar-tooltip" role="tooltip"></div>
  <div class="ks-right-drawer-tooltip" id="ks-right-drawer-tooltip" role="tooltip"></div>
  <div class="ai-convert-confirm-popover" id="ai-convert-confirm-popover" role="dialog" aria-modal="false" data-confirm-open="false" hidden></div>
  <div class="ks-modal-backdrop" id="create-project-modal" data-project-mode-selector="humanistic-cards" data-active-theme-tab="universal">
    <form class="ks-modal-card" id="create-project-form">
      <div class="ks-modal-header">
        <div class="ks-modal-title-group">
          <span class="ks-modal-title" data-i18n="modal.newProjTitle">新建项目</span>
          <span class="ks-modal-subtitle" data-i18n="modal.newProjSubtitle">创建独立的项目空间，管理文档、时间演进与平行推演</span>
        </div>
        <button type="button" class="ks-modal-close-btn" id="close-project-modal-btn" aria-label="Close"></button>
      </div>
      <div class="ks-form-field">
        <span data-i18n="modal.projMode">适用场景（按主题分类选择思维脉络，通用场景支持混用全部标签与自由衍生）</span>
        <div class="ks-proj-theme-tabs" id="new-proj-theme-tabs" role="tablist" aria-label="适用场景主题分类">
          <span class="ks-proj-theme-slider" aria-hidden="true"></span>
          <button type="button" class="ks-proj-theme-tab active" role="tab" aria-selected="true" data-proj-theme-tab="universal">
            <svg class="ks-svg-icon ks-proj-theme-tab-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>
            <span data-i18n="mode.tabUniversal">通用全景</span>
          </button>
          <button type="button" class="ks-proj-theme-tab" role="tab" aria-selected="false" data-proj-theme-tab="humanistic">
            <svg class="ks-svg-icon ks-proj-theme-tab-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7" r="3.5"/><path d="M2.5 20c0-3.2 2.9-5.5 6.5-5.5s6.5 2.3 6.5 5.5"/><circle cx="17" cy="8.5" r="2.8"/><path d="M16.5 14.8c2.6.4 4.5 2.2 4.5 5.2"/></svg>
            <span data-i18n="mode.tabHumanistic">修身与识人</span>
          </button>
          <button type="button" class="ks-proj-theme-tab" role="tab" aria-selected="false" data-proj-theme-tab="strategy">
            <svg class="ks-svg-icon ks-proj-theme-tab-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/></svg>
            <span data-i18n="mode.tabStrategy">筹划与求真</span>
          </button>
          <button type="button" class="ks-proj-theme-tab" role="tab" aria-selected="false" data-proj-theme-tab="creative">
            <svg class="ks-svg-icon ks-proj-theme-tab-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>
            <span data-i18n="mode.tabCreative">思想与叙事</span>
          </button>
        </div>
        <div class="ks-proj-mode-grid" id="new-proj-mode-cards" role="radiogroup" aria-label="适用场景">
          <button type="button" class="ks-proj-mode-card is-full-span active" role="radio" aria-checked="true" data-proj-mode-card="universal_core" data-proj-theme-group="universal">
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.universalCore">全维通用 · 个人万象记录</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.universalEntity">@人物/地点/领域 · 支持自定义标签</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.universalDesc">不设限的个人主库，记录自身遇到的所有事件、思考与决定；支持混用全部专项标签，或直接写 [自定义词] 衍生任意新场景</div>
            <div class="ks-mode-chain-row">
              <span class="ks-mode-tag-pill l1">记录</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">剖析</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">灵感</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">定夺</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">准则</span>
            </div>
          </button>
          <button type="button" class="ks-proj-mode-card" role="radio" aria-checked="false" data-proj-mode-card="decision_os" data-proj-theme-group="humanistic" hidden>
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.decisionOs">知行破局 · 习惯与心智重塑</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.decisionOsEntity">@习惯/技能/触发点</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.decisionOsDesc">攻克自身弱点、改掉坏习惯、刻意练习某项能力，走“抓痛点→找盲区→做小步实验→内化习惯”的破局闭环</div>
            <div class="ks-mode-chain-row">
              <span class="ks-mode-tag-pill l1">痛点</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">盲区</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">实验</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">验证</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">内化</span>
            </div>
          </button>
          <button type="button" class="ks-proj-mode-card" role="radio" aria-checked="false" data-proj-mode-card="relationship_bond" data-proj-theme-group="humanistic" hidden>
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7" r="3.5"/><path d="M2.5 20c0-3.2 2.9-5.5 6.5-5.5s6.5 2.3 6.5 5.5"/><circle cx="17" cy="8.5" r="2.8"/><path d="M16.5 14.8c2.6.4 4.5 2.2 4.5 5.2"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.relationshipBond">观人于微 · 关系经营与识人</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.relationshipEntity">@人物/圈层/阶段</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.relationshipDesc">通过长期的言行细节看清品性底色，在伴侣、挚友、重要合作者之间把控交往分寸与边界</div>
            <div class="ks-mode-chain-row">
              <span class="ks-mode-tag-pill l1">言行</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">底色</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">磨合</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">分寸</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">识人经</span>
            </div>
          </button>
          <button type="button" class="ks-proj-mode-card is-full-span" role="radio" aria-checked="false" data-proj-mode-card="kinship_chronicle" data-proj-theme-group="humanistic" hidden>
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M12 7.5v4.5"/><path d="M6 16.5v-2a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.kinshipChronicle">家族寻根 · 口述史与人物立传</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.kinshipEntity">@家人/辈分/故地</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.kinshipDesc">抢救式记录长辈口述历史、老照片史料、考证家族疑云、梳理几代人迁徙与命运脉络</div>
            <div class="ks-mode-chain-row">
              <span class="ks-mode-tag-pill l1">口述</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">渊源</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">疑云</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">考证</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">家训</span>
            </div>
          </button>
          <button type="button" class="ks-proj-mode-card" role="radio" aria-checked="false" data-proj-mode-card="venture_decision" data-proj-theme-group="strategy" hidden>
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="M7 21h10"/><path d="M12 3v18"/><path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.ventureDecision">筹划博弈 · 商业与财富操盘</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.ventureEntity">@项目/标的/对手方</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.ventureDesc">专为创业立项、商业谈判、资产配置/投资交易与重大利益博弈设计，盯住局势筹码、变数与止损纪律</div>
            <div class="ks-mode-chain-row">
              <span class="ks-mode-tag-pill l1">局势</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">推演</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">变数</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">拍板</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">纪律</span>
            </div>
          </button>
          <button type="button" class="ks-proj-mode-card" role="radio" aria-checked="false" data-proj-mode-card="research_inquiry" data-proj-theme-group="strategy" hidden>
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.35-4.35"/><path d="M11 8v6"/><path d="M8 11h6"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.researchInquiry">抽丝剥茧 · 深度背调与求真</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.researchEntity">@主体/信源/维度</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.researchDesc">如侦探般做深度调查与求真（寻医问药、买房移居背调、行业尽调、复杂事件查清真相），用新线索排雷证伪</div>
            <div class="ks-mode-chain-row">
              <span class="ks-mode-tag-pill l1">线索</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">推论</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">疑点</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">定论</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">模型</span>
            </div>
          </button>
          <button type="button" class="ks-proj-mode-card" role="radio" aria-checked="false" data-proj-mode-card="knowledge_inquiry" data-proj-theme-group="creative" hidden>
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.knowledgeInquiry">格物致知 · 读书与思想碰撞</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.inquiryEntity">@著作/命题/作者</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.inquiryDesc">经典精读、哲学/历史思辨、跨书观点交锋与个人通识思维模型构建</div>
            <div class="ks-mode-chain-row">
              <span class="ks-mode-tag-pill l1">摘录</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">思辨</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">存疑</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">新解</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">通识</span>
            </div>
          </button>
          <button type="button" class="ks-proj-mode-card" role="radio" aria-checked="false" data-proj-mode-card="narrative_engine" data-proj-theme-group="creative" hidden>
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><line x1="16" x2="2" y1="8" y2="22"/><line x1="17.5" x2="9" y1="15" y2="15"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.narrativeEngine">造物叙事 · 故事与世界观构建</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.narrativeEntity">@角色/阵营/地点</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.narrativeDesc">长篇小说、剧本大纲、多线人物命运交织与跨章节草蛇灰线伏笔回收</div>
            <div class="ks-mode-chain-row">
              <span class="ks-mode-tag-pill l1">设定</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">伏笔</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">脑洞</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">名场面</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">法则</span>
            </div>
          </button>
        </div>
        <select id="new-proj-mode" class="ks-sr-only" tabindex="-1" aria-hidden="true">
          <option value="universal_core" selected data-i18n="mode.universalCore">全维通用 · 个人万象记录</option>
          <option value="decision_os" data-i18n="mode.decisionOs">知行破局 · 习惯与心智重塑</option>
          <option value="self_mastery" data-i18n="mode.decisionOs">知行破局 · 习惯与心智重塑</option>
          <option value="relationship_bond" data-i18n="mode.relationshipBond">观人于微 · 关系经营与识人</option>
          <option value="kinship_chronicle" data-i18n="mode.kinshipChronicle">家族寻根 · 口述史与人物立传</option>
          <option value="venture_decision" data-i18n="mode.ventureDecision">筹划博弈 · 商业与财富操盘</option>
          <option value="research_inquiry" data-i18n="mode.researchInquiry">抽丝剥茧 · 深度背调与求真</option>
          <option value="knowledge_inquiry" data-i18n="mode.knowledgeInquiry">格物致知 · 读书与思想碰撞</option>
          <option value="narrative_engine" data-i18n="mode.narrativeEngine">造物叙事 · 故事与世界观构建</option>
        </select>
      </div>
      <div class="ks-form-field" id="new-proj-import-md-field">
        <span data-i18n="modal.projImportMdLabel">批量导入文件或目录（可选 · 支持多个 .md、文件夹及图片等附件兼容）</span>
        <div class="ks-import-md-bar" id="new-proj-import-md-zone" data-batch-import="files-and-directory" data-asset-compat="md,image,document,data,binary">
          <input type="file" id="new-proj-import-md-input" class="ks-sr-only" accept=".md,.markdown,.txt,.png,.jpg,.jpeg,.webp,.svg,.pdf,.csv,.json,text/markdown,text/plain,*/*" multiple tabindex="-1" aria-hidden="true" />
          <input type="file" id="new-proj-import-dir-input" class="ks-sr-only" webkitdirectory directory multiple tabindex="-1" aria-hidden="true" />
          <button type="button" class="ks-btn ks-import-md-btn" id="new-proj-import-md-btn">
            <svg class="ks-svg-icon" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/></svg>
            <span data-i18n="modal.projImportMdBtn">选择多个文件</span>
          </button>
          <button type="button" class="ks-btn ks-import-md-btn" id="new-proj-import-dir-btn">
            <svg class="ks-svg-icon" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h3.8a2 2 0 0 1 1.6.8l1.2 1.6a1 1 0 0 0 .8.4h5.6A2.5 2.5 0 0 1 21 9.3v8.2a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11Z"/></svg>
            <span data-i18n="modal.projImportDirBtn">选择目录导入</span>
          </button>
          <span class="ks-import-md-status" id="new-proj-import-md-status" data-i18n="modal.projImportMdEmpty">支持拖拽或选择多个 .md 文件 / 整个目录导入，应用内将使用 AI 自动转化为结构化卷宗（并兼容图片等非 MD 附件）</span>
          <button type="button" class="ks-btn ks-import-md-clear-btn" id="new-proj-import-md-clear-btn" hidden>
            <span data-i18n="modal.projImportMdClear">清除</span>
          </button>
        </div>
        <div class="ks-import-file-list" id="new-proj-import-file-list" hidden></div>
      </div>
      <input type="text" id="new-proj-name" value="2026 个人万象主库与人生复盘" />
      <input type="text" id="new-proj-id" value="proj-2026-life-panorama" />
      <input type="text" id="new-proj-desc" value="不设限记录个人经历的所有重要事件、思考、关系与决策，沉淀长期经验准则" />
      <div class="ks-modal-footer">
        <button type="button" class="ks-modal-cancel-btn" id="cancel-project-modal-btn">取消</button>
        <button type="submit" class="ks-modal-submit-btn">创建并进入项目</button>
      </div>
    </form>
  </div>
  <div class="ks-modal-backdrop" id="ai-convert-overwrite-modal" data-ai-convert-dialog="true">
    <div class="ks-modal-card" id="ai-convert-overwrite-card">
      <div class="ks-modal-header">
        <div class="ks-modal-title-group">
          <span class="ks-modal-title" data-i18n="modal.aiConvertTitle">AI 自动转化源文件</span>
          <span class="ks-modal-subtitle" data-i18n="modal.aiConvertSubtitle">将项目内的源文件 (sources/*.md) 与关联附件通过 AI 自动转化为结构化因果卷宗 (cases/*.md)</span>
        </div>
        <button type="button" class="ks-modal-close-btn" id="close-ai-convert-modal-btn" aria-label="Close"></button>
      </div>
      <div class="ks-ai-convert-warning" id="ai-convert-overwrite-warning">
        <span data-i18n="modal.aiConvertOverwriteHint">检测到部分目标结构化卷宗已存在。继续转化将覆盖已有同名卷宗（覆盖前会自动记入变更历史，可随时一键撤回）。</span>
      </div>
      <div class="ks-import-md-bar" id="ai-convert-batch-import-bar">
        <button type="button" class="ks-btn ks-import-md-btn" id="ai-convert-import-files-btn">
          <span data-i18n="modal.aiConvertAddFilesBtn">+ 追加导入文件</span>
        </button>
        <button type="button" class="ks-btn ks-import-md-btn" id="ai-convert-import-dir-btn">
          <span data-i18n="modal.aiConvertAddDirBtn">+ 追加导入目录</span>
        </button>
      </div>
      <div class="ks-ai-convert-target-list" id="ai-convert-target-list"></div>
      <div class="ks-modal-footer">
        <button type="button" class="ks-modal-cancel-btn" id="cancel-ai-convert-modal-btn"><span data-i18n="modal.cancelBtn">取消</span></button>
        <button type="button" class="ks-btn" id="skip-overwrite-ai-convert-btn"><span data-i18n="modal.aiConvertSkipBtn">仅转化未生成文件</span></button>
        <button type="button" class="ks-modal-submit-btn" id="confirm-overwrite-ai-convert-btn"><span data-i18n="modal.aiConvertOverwriteBtn">覆盖并重新 AI 转化</span></button>
      </div>
    </div>
  </div>
  <div class="ks-modal-backdrop" id="export-project-modal" data-export-dialog="true" data-export-multi-file="true" data-export-asset-compat="true">
    <div class="ks-modal-card" id="export-project-card">
      <div class="ks-modal-header">
        <div class="ks-modal-title-group">
          <span class="ks-modal-title" data-i18n="modal.exportTitle">批量导出项目与源文件</span>
          <span class="ks-modal-subtitle" data-i18n="modal.exportSubtitle">支持仅导出原始源文件 (sources/*.md)，或连同结构化卷宗、经验准则与非 MD 附件资源一并多文件导出</span>
        </div>
        <button type="button" class="ks-modal-close-btn" id="close-export-modal-btn" aria-label="Close"></button>
      </div>
      <div class="ks-export-summary-strip" id="export-project-summary">${snapshot.vault_name} · ${snapshot.vault_files.length} Docs</div>
      <div class="ks-export-scope-grid" id="export-scope-cards" role="radiogroup">
        <button type="button" class="ks-proj-mode-card active" role="radio" aria-checked="true" data-export-scope="sources_only">
          <div class="ks-proj-mode-card-head">
            <span class="ks-proj-mode-title-wrap">
              <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z"/><path d="M14 3v5a1 1 0 0 0 1 1h5"/></svg>
              <span class="ks-proj-mode-title" data-i18n="modal.exportSourcesOnly">仅导出源文件 (sources/*.md)</span>
            </span>
          </div>
          <div class="ks-proj-mode-card-desc" data-i18n="modal.exportSourcesOnlyDesc">仅导出原始 Markdown 源文件，不包含 AI 衍生卷宗与图谱元数据，保持纯粹的原始笔记目录</div>
        </button>
        <button type="button" class="ks-proj-mode-card" role="radio" aria-checked="false" data-export-scope="project_bundle">
          <div class="ks-proj-mode-card-head">
            <span class="ks-proj-mode-title-wrap">
              <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>
              <span class="ks-proj-mode-title" data-i18n="modal.exportAllDocs">整体导出项目包 (含源文件以外内容)</span>
            </span>
          </div>
          <div class="ks-proj-mode-card-desc" data-i18n="modal.exportAllDocsDesc">按目录结构批量导出源文件 (sources/)、结构化因果卷宗 (cases/)、经验准则 (principles/) 及非 MD 附件资源</div>
        </button>
        <button type="button" class="ks-proj-mode-card is-full-span" role="radio" aria-checked="false" data-export-scope="active_doc">
          <div class="ks-proj-mode-card-head">
            <span class="ks-proj-mode-title-wrap">
              <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
              <span class="ks-proj-mode-title" data-i18n="modal.exportActiveDoc">仅导出当前活动文档 (.md)</span>
            </span>
          </div>
          <div class="ks-proj-mode-card-desc" data-i18n="modal.exportActiveDocDesc">单独导出当前编辑器正在打开的文档</div>
        </button>
      </div>
      <div class="ks-export-options-bar" id="export-content-options">
        <label class="ks-export-opt-pill">
          <input type="checkbox" id="export-include-sources-cb" checked />
          <span data-i18n="modal.exportOptSources">包含源文件 (sources/*.md)</span>
        </label>
        <label class="ks-export-opt-pill">
          <input type="checkbox" id="export-include-derived-cb" />
          <span data-i18n="modal.exportOptDerived">包含源文件以外的结构化内容 (cases/*.md · principles/*.md)</span>
        </label>
        <label class="ks-export-opt-pill">
          <input type="checkbox" id="export-include-assets-cb" checked />
          <span data-i18n="modal.exportOptAssets">包含非 MD 附件与媒体资源 (assets/* · 图片/PDF等兼容)</span>
        </label>
      </div>
      <div class="ks-export-file-list" id="export-file-list-preview"></div>
      <div class="ks-modal-footer">
        <button type="button" class="ks-modal-cancel-btn" id="cancel-export-modal-btn"><span data-i18n="modal.cancelBtn">取消</span></button>
        <button type="button" class="ks-btn" id="copy-export-markdown-btn"><span data-i18n="modal.exportCopyBtn">复制清单与内容</span></button>
        <button type="button" class="ks-modal-submit-btn" id="confirm-export-project-btn"><span data-i18n="modal.exportConfirmBtn">批量导出文件</span></button>
      </div>
    </div>
  </div>
  <div class="ks-modal-backdrop" id="create-doc-modal" data-unified-doc-dialog="case,source" data-design-system="editorial-obsidian" data-doc-modal-kind="case">
    <form class="ks-modal-card" id="create-doc-form" data-slot="dialog-content">
      <div class="ks-modal-header">
        <div class="ks-modal-title-group">
          <span class="ks-modal-title" id="create-doc-modal-title">Create Case or Source Document</span>
          <span class="ks-modal-subtitle" id="create-doc-kind-hint">Parsed into bi-temporal causal nodes</span>
        </div>
        <button type="button" class="ks-modal-close-btn" id="close-doc-modal-btn" aria-label="Close"></button>
      </div>
      <div class="ks-doc-kind-switch" role="tablist" data-slot="tabs-list">
        <span class="ks-doc-kind-slider" aria-hidden="true"></span>
        <button type="button" class="ks-doc-kind-tab active" data-slot="tabs-trigger" data-doc-kind-tab="case"><i class="kind-dot"></i><span>Case</span></button>
        <button type="button" class="ks-doc-kind-tab" data-slot="tabs-trigger" data-doc-kind-tab="source"><i class="kind-dot"></i><span>Source</span></button>
      </div>
      <input type="text" id="new-doc-title" data-slot="input" />
      <span id="new-doc-path-preview">${snapshot.vault_name}/cases/new-case.md</span>
      <div class="ks-input-affix-wrap">
        <span class="ks-input-prefix" id="new-doc-path-prefix">${snapshot.vault_name}/cases/</span>
        <input type="text" id="new-doc-slug" data-slot="input" />
        <span class="ks-input-suffix">.md</span>
      </div>
      <div class="ks-doc-source-collapse" id="new-doc-source-fields">
        <div class="ks-doc-source-collapse-inner">
          <select id="new-doc-linked-case"></select>
          <textarea id="new-doc-body" rows="3"></textarea>
        </div>
      </div>
      <div class="ks-modal-footer">
        <button type="button" class="ks-modal-cancel-btn" data-slot="button" id="cancel-doc-modal-btn">Cancel</button>
        <button type="submit" class="ks-modal-submit-btn" data-slot="button" id="submit-doc-modal-btn">Create</button>
      </div>
    </form>
  </div>
  <div class="ks-modal-backdrop" id="create-whatif-modal" data-whatif-dialog="true">
    <form class="ks-modal-card" id="create-whatif-form">
      <div class="ks-modal-header">
        <div class="ks-modal-title-group">
          <span class="ks-modal-title" data-i18n="whatif.modalTitle">新建假设推演</span>
          <span class="ks-modal-subtitle" data-i18n="whatif.modalSubtitle">从指定节点出发推演「如果当初换一种做法会怎样」，推演过程不会改动原文档，满意后可随时合入主线</span>
        </div>
        <button type="button" class="ks-modal-close-btn" id="close-whatif-modal-btn" aria-label="Close"></button>
      </div>
      <select id="whatif-pivot-select"></select>
      <span id="whatif-branch-preview">what-if/escrow-guard</span>
      <input type="text" id="whatif-slug-input" value="escrow-guard" />
      <input type="text" id="whatif-hypothesis-input" />
      <textarea id="whatif-decision-input" rows="2"></textarea>
      <div class="ks-modal-footer">
        <button type="button" class="ks-modal-cancel-btn" id="cancel-whatif-modal-btn">Cancel</button>
        <button type="submit" class="ks-modal-submit-btn" id="submit-whatif-modal-btn">Create What-If</button>
      </div>
    </form>
  </div>
  <div class="ks-modal-backdrop" id="whatif-step-modal" data-whatif-step-dialog="true">
    <form class="ks-modal-card" id="whatif-step-form">
      <div class="ks-modal-header">
        <div class="ks-modal-title-group">
          <span class="ks-modal-title" id="whatif-step-modal-title" data-i18n="whatif.stepModalTitle">继续推演下一步</span>
          <span class="ks-modal-subtitle" id="whatif-step-modal-subtitle" data-i18n="whatif.stepModalSubtitle">在沙盒分支中追加后续因果推演或试算假设证伪，全程不改动原 Markdown 文档</span>
        </div>
        <button type="button" class="ks-modal-close-btn" id="close-whatif-step-btn" aria-label="Close"></button>
      </div>
      <div class="whatif-step-branch-context" id="whatif-step-branch-pill"></div>
      <input type="hidden" id="whatif-step-branch-input" value="" />
      <input type="hidden" id="whatif-step-node-id-input" value="" />
      <select id="whatif-step-target-select"></select>
      <select id="whatif-step-relation-select">
        <option value="causes" data-i18n="whatif.relCauses">推导产生 (正向 · &lt;- causes)</option>
        <option value="supports" data-i18n="whatif.relSupports">佐证支撑 (正向 · &lt;- supports)</option>
        <option value="depends_on" data-i18n="whatif.relDependsOn">依赖前提 (正向 · -&gt; depends_on)</option>
        <option value="falsifies" data-i18n="whatif.relFalsifies">推翻证伪 (负向 · ! falsifies · 试算连锁待复核)</option>
        <option value="supersedes" data-i18n="whatif.relSupersedes">替代原方案 (负向 · ~ supersedes)</option>
      </select>
      <select id="whatif-step-type-select">
        <option value="decision" data-i18n="whatif.typeDecision">行动决策 [decision]</option>
        <option value="outcome" data-i18n="whatif.typeOutcome">预期结果 [outcome]</option>
        <option value="note" data-i18n="whatif.typeNote">假设推论 [note]</option>
        <option value="fact" data-i18n="whatif.typeFact">推演事件 [fact]</option>
      </select>
      <textarea id="whatif-step-content-input" rows="3"></textarea>
      <div class="ks-modal-footer">
        <button type="button" class="ks-modal-cancel-btn" id="cancel-whatif-step-btn"><span data-i18n="modal.cancelBtn">取消</span></button>
        <button type="submit" class="ks-modal-submit-btn" id="submit-whatif-step-btn"><span id="submit-whatif-step-label" data-i18n="whatif.stepSubmitBtn">写入沙盒推演</span></button>
      </div>
    </form>
  </div>
  <div class="ks-modal-backdrop" id="ks-settings-modal" data-settings-modal="true" data-settings-size="large" data-active-settings-tab="workspace" data-byok-scope-view="global" data-mcp-settings="claude-code,cursor,codex-cli">
    <div class="ks-settings-nav" role="tablist" data-slot="tabs-list">
      <div class="ks-settings-nav-track">
        <span class="ks-settings-nav-slider" aria-hidden="true"></span>
        <button type="button" class="ks-settings-nav-btn active" data-slot="tabs-trigger" data-settings-tab="workspace"><span data-i18n="settings.tabWorkspace">通用</span></button>
        <button type="button" class="ks-settings-nav-btn" data-slot="tabs-trigger" data-settings-tab="mcp"><span data-i18n="settings.tabMcp">MCP 接入 (推荐)</span></button>
        <button type="button" class="ks-settings-nav-btn" data-slot="tabs-trigger" data-settings-tab="byok"><span data-i18n="settings.tabByok">内置模型 (BYOK)</span></button>
        <button type="button" class="ks-settings-nav-btn" data-slot="tabs-trigger" data-settings-tab="plugins"><span data-i18n="settings.tabPlugins">插件扩展</span></button>
      </div>
    </div>
    <div class="ks-settings-pane" data-slot="tabs-content" data-settings-pane="workspace">
      <div class="ks-settings-group">
        <div class="ks-settings-group-title" data-i18n="settings.groupGeneral">外观与语言</div>
        <div class="ks-settings-row">
          <select class="lang-selector" id="lang-select" data-i18n-switcher="true" aria-label="Interface Language">
            <option value="zh">简体中文</option>
            <option value="en">English</option>
          </select>
        </div>
      </div>
      <div class="ks-settings-group">
        <div class="ks-settings-group-title" data-i18n="settings.groupSandbox">画布与视图偏好</div>
        <div class="ks-settings-row">
          <select id="settings-layout-select">
            <option value="dag_layered">逻辑层级排列</option>
            <option value="chronological">时间先后排列</option>
            <option value="radial_hub">核心主题聚合</option>
            <option value="compact_matrix">紧凑网格平铺</option>
          </select>
        </div>
      </div>
    </div>
    <div class="ks-settings-pane" data-slot="tabs-content" data-settings-pane="mcp" hidden>
      <div class="ks-byok-effective-strip ks-mcp-runtime-strip" id="settings-mcp-runtime-strip">
        <div class="ks-mcp-runtime-info">
          <span class="ks-mcp-runtime-title" data-i18n="settings.mcpBuiltinTitle">内置 Headless MCP 服务与系统托盘轻量模式</span>
          <span class="ks-mcp-runtime-desc" data-i18n="settings.mcpBuiltinDesc">桌面端已内置完整 Headless MCP 引擎，可一键切换至后台轻量模式常驻系统托盘运行（释放桌面窗口与 3D 渲染资源，仅保留纯 MCP 服务）。</span>
        </div>
        <button type="button" class="ks-btn" id="settings-enter-lightweight-btn" data-ipc="enter_lightweight_mcp_mode">
          <span data-i18n="tray.switchToLightweight">切换为轻量后台模式 (纯 MCP)</span>
        </button>
      </div>
      <div class="ks-settings-group" id="settings-tray-config-group">
        <div class="ks-settings-group-title" data-i18n="settings.trayGroupTitle">系统托盘与项目托管配置</div>
        <div class="ks-settings-row">
          <div class="ks-settings-label-col">
            <span class="ks-settings-title" data-i18n="settings.mcpScopeLabel">MCP 托管项目范围</span>
            <span class="ks-settings-desc" data-i18n="settings.mcpScopeDesc">默认托管全部项目（允许外部 Agent 自主选择目标项目），也可固定锁定到单个项目</span>
          </div>
          <select id="settings-mcp-scope-select" data-ipc="set_mcp_project_scope">
            <option value="all" ${mcpScope === "all" ? "selected" : ""} data-i18n="tray.scopeAll">全部项目 (默认 · Agent 自选)</option>
            <option value="${snapshot.vault_name}" ${mcpScope === snapshot.vault_name ? "selected" : ""}>${snapshot.vault_name}</option>
          </select>
        </div>
        <div class="ks-settings-row">
          <div class="ks-settings-label-col">
            <span class="ks-settings-title" data-i18n="settings.trayBadgeModeLabel">托盘图标自定义状态显示</span>
            <span class="ks-settings-desc" data-i18n="settings.trayBadgeModeDesc">自定义系统托盘图标旁显示的状态徽标（默认仅显示干净图标，不显示状态文字）</span>
          </div>
          <select id="settings-tray-badge-mode-select">
            <option value="none" ${trayBadgeMode === "none" ? "selected" : ""} data-i18n="settings.trayBadgeNone">不显示状态文字 (仅图标 · 默认)</option>
            <option value="mode" ${trayBadgeMode === "mode" ? "selected" : ""} data-i18n="settings.trayBadgeMode">显示运行形态 (桌面 / MCP)</option>
            <option value="mcp_calls" ${trayBadgeMode === "mcp_calls" ? "selected" : ""} data-i18n="settings.trayBadgeCalls">显示 MCP 调用次数 (MCP·N)</option>
            <option value="stale_nodes" ${trayBadgeMode === "stale_nodes" ? "selected" : ""} data-i18n="settings.trayBadgeStale">显示待重验节点提醒 (!N)</option>
            <option value="project" ${trayBadgeMode === "project" ? "selected" : ""} data-i18n="settings.trayBadgeProject">显示当前托管项目简称</option>
          </select>
        </div>
        <div class="ks-settings-row">
          <div class="ks-settings-label-col">
            <span class="ks-settings-title" data-i18n="settings.trayMenuStatusLabel">托盘菜单顶部状态行</span>
            <span class="ks-settings-desc" data-i18n="settings.trayMenuStatusDesc">是否在系统托盘下拉菜单顶部额外展示运行状态与认识论法庭节点统计</span>
          </div>
          <select id="settings-tray-menu-status-select">
            <option value="off" ${trayShowMenuStatus ? "" : "selected"} data-i18n="settings.trayMenuStatusOff">隐藏状态行 (极简菜单 · 默认)</option>
            <option value="on" ${trayShowMenuStatus ? "selected" : ""} data-i18n="settings.trayMenuStatusOn">显示运行与节点状态摘要</option>
          </select>
        </div>
      </div>
      <div class="ks-mcp-intro">
        <span class="ks-mcp-intro-title" data-i18n="settings.mcpSection">连接你正在使用的 AI 工具（推荐）</span>
        <span class="ks-mcp-intro-desc" data-i18n="settings.mcpDesc">无需在应用内重复填写 API Key，复制下方命令或配置即可让外部 AI 助手直接读写当前项目文档。</span>
      </div>
      <div class="ks-settings-row">
        <select id="settings-follow-select">
          <option value="on">开启</option>
          <option value="off">关闭</option>
        </select>
      </div>
    </div>
    <div class="ks-settings-pane ks-settings-section" id="settings-byok-section" data-slot="tabs-content" data-settings-pane="byok" data-byok-config="global-default-plus-project-override" data-byok-storage="direct-config-toml-multi-model" hidden>
      <div class="ks-byok-effective-strip">
        <span id="byok-effective-route-summary">${snapshot.byok?.effective_config.provider ?? "openai-compatible"} · ${snapshot.byok?.effective_config.model ?? "qwen2.5:14b"}</span>
        <span class="ks-byok-scope-badge" data-slot="badge" id="settings-byok-effective-badge">${snapshot.byok?.byok_configured ? (snapshot.byok?.project_override_enabled ? "当前项目" : "全局生效") : "未开启"}</span>
        <button type="button" class="ks-byok-enable-toggle-btn" data-slot="switch" id="byok-enabled-toggle-btn"><span id="byok-enabled-toggle-label">开启内置模型</span></button>
        <input type="checkbox" id="settings-byok-enabled-checkbox" class="ks-sr-only" ${snapshot.byok?.effective_config.enabled ? "checked" : ""} />
      </div>
      <div class="ks-byok-scope-switcher" role="tablist" data-slot="tabs-list">
        <span class="ks-byok-scope-slider" aria-hidden="true"></span>
        <button type="button" class="ks-byok-scope-tab active" data-slot="tabs-trigger" data-byok-scope-tab="global">全局默认配置</button>
        <button type="button" class="ks-byok-scope-tab" data-slot="tabs-trigger" data-byok-scope-tab="project">当前项目配置</button>
      </div>
      <input type="checkbox" id="settings-byok-override-checkbox" class="ks-sr-only" ${snapshot.byok?.project_override_enabled ? "checked" : ""} />
      <div class="ks-byok-project-policy-bar" id="byok-project-policy-bar">
        <button type="button" class="ks-byok-policy-btn ${snapshot.byok?.project_override_enabled ? "" : "active"}" data-byok-proj-policy="inherit">使用全局默认</button>
        <button type="button" class="ks-byok-policy-btn ${snapshot.byok?.project_override_enabled ? "active" : ""}" data-byok-proj-policy="custom">为此项目单独设置</button>
      </div>
      <div class="ks-byok-inherited-card" id="byok-project-inherited-card">
        <span id="byok-inherit-val-provider">${snapshot.byok?.global_config.provider ?? "openai-compatible"}</span>
        <span id="byok-inherit-val-model">${snapshot.byok?.global_config.model ?? "qwen2.5:14b"}</span>
      </div>
      <div class="ks-byok-card" id="byok-endpoint-editor-card">
        <div class="ks-byok-provider-cards" id="byok-provider-preset-cards" data-byok-providers="openai-compatible,openai,anthropic">
          <button type="button" class="ks-provider-preset-btn active" data-provider-preset="openai-compatible">OpenAI 兼容服务</button>
          <button type="button" class="ks-provider-preset-btn" data-provider-preset="openai">OpenAI</button>
          <button type="button" class="ks-provider-preset-btn" data-provider-preset="anthropic">Anthropic</button>
        </div>
        <select id="settings-byok-provider-select" class="ks-sr-only">
          <option value="openai-compatible">OpenAI 兼容服务</option>
          <option value="openai">OpenAI</option>
          <option value="anthropic">Anthropic</option>
        </select>
        <input type="text" id="settings-byok-baseurl-input" data-slot="input" value="${snapshot.byok?.effective_config.base_url ?? "http://127.0.0.1:11434/v1"}" />
        <input type="password" id="settings-byok-apikey-input" data-slot="input" placeholder="${snapshot.byok?.effective_config.api_key_set ? `已保存 ${snapshot.byok.effective_config.api_key_hint ?? ""}（留空保持不变）` : "输入 sk-... 密钥，本地免密服务可留空"}" autocomplete="off" />
        <div class="ks-byok-models-chips" id="byok-models-chip-list"></div>
        <select id="byok-catalog-model-select"></select>
        <input type="text" id="settings-byok-model-input" data-slot="input" value="${snapshot.byok?.effective_config.model ?? "qwen2.5:14b"}" />
        <button type="button" id="byok-add-model-btn" data-slot="button">+ 添加模型</button>
        <input type="hidden" id="settings-byok-keyenv-input" value="" />
      </div>
      <button type="button" id="settings-byok-save-btn" data-slot="button"><span id="settings-byok-save-label">保存设置</span></button>
    </div>
    <div class="ks-settings-pane ks-settings-section" id="settings-plugins-section" data-slot="tabs-content" data-settings-pane="plugins" data-plugin-manager="url-loader-and-registry" hidden>
      <div class="ks-byok-effective-strip ks-plugins-master-strip" id="plugins-third-party-master-strip">
        <div class="ks-plugins-master-info">
          <span class="ks-plugins-master-title" data-i18n="settings.pluginsThirdPartyTitle">允许加载第三方插件</span>
          <span class="ks-plugins-master-desc" data-i18n="settings.pluginsThirdPartyDesc">开启后可从指定 URL 链接动态加载并挂载第三方扩展插件（支持左侧栏、底部栏、右侧抽屉与画布联动）。</span>
        </div>
        <div class="ks-plugins-master-actions">
          <span class="ks-byok-scope-badge" data-slot="badge" id="plugins-third-party-status-badge"><span class="ks-badge-dot" data-slot="badge-dot"></span><span id="plugins-third-party-status-text">已关闭</span></span>
          <button type="button" class="ks-byok-enable-toggle-btn" data-slot="switch" id="plugins-third-party-toggle-btn" aria-pressed="false">
            <span class="ks-toggle-track"><span class="ks-toggle-thumb"></span></span>
            <span id="plugins-third-party-toggle-label" data-i18n="settings.pluginsEnableThirdParty">开启第三方加载</span>
          </button>
          <input type="checkbox" id="settings-plugins-third-party-checkbox" class="ks-sr-only" />
        </div>
      </div>
      <div class="ks-plugins-url-loader-bar" id="plugins-url-loader-bar" data-third-party-ready="false">
        <div class="ks-plugins-url-row">
          <input type="url" class="ks-input" id="plugin-install-url-input" data-slot="input" placeholder="https://plugins.keystave.dev/causal-heatmap-plugin.js" />
          <button type="button" class="ks-btn ks-btn-primary" id="plugin-install-url-btn" data-slot="button"><span data-i18n="settings.pluginsInstallFromUrl">从链接加载</span></button>
        </div>
        <div class="ks-plugins-preset-row">
          <span class="ks-plugins-preset-label" data-i18n="settings.pluginsQuickPresets">快速填入示例链接：</span>
          <button type="button" class="ks-btn ks-plugin-preset-url-btn" data-preset-plugin-url="https://plugins.keystave.dev/causal-heatmap-plugin.js">causal-heatmap-plugin.js</button>
          <button type="button" class="ks-btn ks-plugin-preset-url-btn" data-preset-plugin-url="https://plugins.keystave.dev/evidence-matrix-plugin.js">evidence-matrix-plugin.js</button>
        </div>
      </div>
      <div class="ks-plugins-registry-list" id="settings-plugins-list"></div>
    </div>
  </div>
</div>`.trim();
}
